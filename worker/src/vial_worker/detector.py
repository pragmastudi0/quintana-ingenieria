from __future__ import annotations

import hashlib
import json
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import onnxruntime as ort

from vial_worker.config import WorkerSettings

EXPECTED_RDD_CLASSES: tuple[str, ...] = ("D00", "D10", "D20", "D40")

# Primer modelo entrenado (Hito 1.4): estrictamente D00, D10, D20 y D40 (nada de parche).
RDD_TO_INDICATOR: dict[str, tuple[str, str]] = {
    "D00": ("fisura_longitudinal", "fisuras"),
    "D10": ("fisura_transversal", "fisuras"),
    "D20": ("piel_de_cocodrilo", "fisuras"),
    "D40": ("bache", "baches"),
}


class InvalidModelMetadataError(ValueError):
    """Error no recuperable cuando el JSON de metadatos del modelo ONNX es inválido."""


class DetectorUnavailableError(RuntimeError):
    """Error no recuperable: el detector que pide la corrida no está disponible en este worker.

    Auditoría M-13: el detector queda fijo por corrida. Nunca se cae al simulado ni se usa
    otro modelo u otra versión que la pedida.
    """

_FORBIDDEN_LICENSE_TOKENS = ("agpl", "non-commercial", "nc-", "by-nc")
_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape((1, 1, 3))
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape((1, 1, 3))


def _sigmoid(x: np.ndarray) -> np.ndarray:
    clipped = np.clip(x, -60.0, 60.0)
    return 1.0 / (1.0 + np.exp(-clipped))


@dataclass(frozen=True)
class Detection:
    rdd_code: str
    class_code: str
    indicator_group: str
    confidence: float
    bbox_xyxy: tuple[int, int, int, int]
    proposed_severity: str


@dataclass(frozen=True)
class DetectorMetadata:
    model_name: str
    model_version: str
    license_status: str
    is_simulated: bool
    classes: tuple[str, ...]
    confidence_threshold: float
    license_name: str
    fallback_reason: str | None = None


class Detector(ABC):
    """Interfaz única e intercambiable de detección sobre un fotograma BGR."""

    @property
    @abstractmethod
    def metadata(self) -> DetectorMetadata:
        raise NotImplementedError

    @abstractmethod
    def detect(self, bgr: np.ndarray, *, frame_key: str) -> list[Detection]:
        raise NotImplementedError


def _severity_for_confidence(confidence: float, rdd_code: str) -> str:
    if rdd_code == "D40" and confidence >= 0.78:
        return "alta"
    if confidence >= 0.85:
        return "alta"
    if confidence >= 0.68:
        return "media"
    return "baja"


class MockDetector(Detector):
    """Detector determinista simulado; nunca genera resultados reales ni clase parche."""

    def __init__(
        self,
        *,
        model_version: str = "0.1.0",
        confidence_threshold: float = 0.50,
        fallback_reason: str | None = None,
    ) -> None:
        self._metadata = DetectorMetadata(
            model_name="mock",
            model_version=model_version,
            license_status="simulated",
            is_simulated=True,
            classes=tuple(RDD_TO_INDICATOR.keys()),
            confidence_threshold=confidence_threshold,
            license_name="Simulated (MockDetector)",
            fallback_reason=fallback_reason,
        )

    @property
    def metadata(self) -> DetectorMetadata:
        return self._metadata

    def detect(self, bgr: np.ndarray, *, frame_key: str) -> list[Detection]:
        height, width = bgr.shape[:2]
        if width <= 4 or height <= 4:
            return []

        digest = hashlib.sha256(frame_key.encode("utf-8")).digest()
        seq_idx: int | None = None
        if ":" in frame_key:
            tail = frame_key.rsplit(":", 1)[-1]
            if tail.isdigit():
                seq_idx = int(tail)

        selector = seq_idx if seq_idx is not None else digest[0]
        slot = selector % 8

        # Ventanas consecutivas (1,2) y (4,5) permiten probar el agrupamiento determinista
        if slot in (1, 2):
            rdd_code = "D00"
        elif slot in (4, 5):
            cycle = ("D10", "D20", "D40")
            bucket = (selector // 8) % len(cycle)
            rdd_code = cycle[bucket]
        else:
            return []

        class_code, indicator_group = RDD_TO_INDICATOR[rdd_code]
        conf_jitter = (digest[1] % 22) / 100.0
        confidence = round(min(0.95, 0.70 + conf_jitter), 4)
        if confidence < self._metadata.confidence_threshold:
            return []

        # Caja determinista dentro del tercio inferior/central (zona de calzada)
        x1 = int(width * (0.20 + (digest[2] % 25) / 100.0))
        y1 = int(height * (0.48 + (digest[3] % 18) / 100.0))
        box_w = max(24, int(width * (0.18 + (digest[4] % 12) / 100.0)))
        box_h = max(20, int(height * (0.14 + (digest[5] % 10) / 100.0)))
        x2 = min(width - 1, x1 + box_w)
        y2 = min(height - 1, y1 + box_h)

        return [
            Detection(
                rdd_code=rdd_code,
                class_code=class_code,
                indicator_group=indicator_group,
                confidence=confidence,
                bbox_xyxy=(x1, y1, x2, y2),
                proposed_severity=_severity_for_confidence(confidence, rdd_code),
            )
        ]


class OnnxDetector(Detector):
    """Detector real sobre ONNX Runtime (CPU) configurado vía MODEL_PATH + metadata JSON."""

    def __init__(
        self,
        model_path: str | Path,
        metadata_path: str | Path | None = None,
        *,
        confidence_threshold_override: float | None = None,
    ) -> None:
        mpath = Path(model_path)
        if not mpath.is_file():
            raise FileNotFoundError(f"No se encontró el modelo ONNX en {mpath}")

        meta_path = Path(metadata_path) if metadata_path else mpath.with_suffix(".json")
        if not meta_path.is_file():
            raise FileNotFoundError(
                f"Falta el archivo de metadatos del modelo ONNX en {meta_path}"
            )

        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise InvalidModelMetadataError(
                f"Metadatos de modelo inválidos ({meta_path.name}): JSON mal formado ({exc})."
            ) from exc
        if not isinstance(meta, dict):
            raise InvalidModelMetadataError(
                f"Metadatos de modelo inválidos ({meta_path.name}): el JSON debe ser un objeto."
            )

        license_name = str(meta.get("license") or meta.get("license_name") or "").strip()
        lower_lic = license_name.lower()
        if any(tok in lower_lic for tok in _FORBIDDEN_LICENSE_TOKENS):
            raise InvalidModelMetadataError(
                f"Licencia no permitida para modelo ONNX: {license_name}"
            )

        raw_classes = meta.get("classes")
        if not isinstance(raw_classes, list) or not raw_classes:
            raise InvalidModelMetadataError(
                "El archivo de metadatos del modelo debe definir 'classes' como "
                f"{list(EXPECTED_RDD_CLASSES)} en ese orden."
            )
        normalized_classes = [str(cls_name).strip().upper() for cls_name in raw_classes]
        expected_classes = list(EXPECTED_RDD_CLASSES)
        if normalized_classes != expected_classes:
            raise InvalidModelMetadataError(
                "El archivo de metadatos del modelo debe declarar exactamente las clases "
                f"{expected_classes} en ese orden; recibido: {normalized_classes}."
            )

        if "class_index_offset" not in meta:
            raise InvalidModelMetadataError(
                "El archivo de metadatos del modelo debe definir 'class_index_offset' "
                "(entero >= 0, típicamente 0 para RF-DETR)."
            )
        raw_offset = meta.get("class_index_offset")
        if not isinstance(raw_offset, int) or isinstance(raw_offset, bool) or raw_offset < 0:
            raise InvalidModelMetadataError(
                "El campo 'class_index_offset' en los metadatos del modelo debe ser un entero >= 0 "
                f"(recibido: {raw_offset!r})."
            )

        self._raw_classes = normalized_classes
        self._input_size = tuple(int(v) for v in (meta.get("input_size") or [640, 640]))[:2]
        self._output_format = str(meta.get("output_format") or "auto").strip().lower()
        self._normalization = str(meta.get("normalization") or "auto").strip().lower()
        self._class_index_offset = raw_offset
        threshold = (
            float(confidence_threshold_override)
            if confidence_threshold_override is not None
            else float(meta.get("confidence_threshold", 0.25))
        )
        lic_status = str(meta.get("license_status") or "internal_review")
        if lic_status not in ("internal_review", "verified"):
            lic_status = "internal_review"

        self._metadata = DetectorMetadata(
            model_name=str(meta.get("model_name") or mpath.stem),
            model_version=str(meta.get("model_version") or "0.1.0"),
            license_status=lic_status,
            is_simulated=False,
            classes=EXPECTED_RDD_CLASSES,
            confidence_threshold=threshold,
            license_name=license_name or "Apache-2.0 / internal_review",
        )
        self._session = ort.InferenceSession(
            str(mpath),
            providers=["CPUExecutionProvider"],
        )
        self._input_name = self._session.get_inputs()[0].name
        self._output_names = [o.name for o in self._session.get_outputs()]

        if self._output_format == "auto":
            lowered = [n.lower() for n in self._output_names]
            if len(self._output_names) >= 2 and ("dets" in lowered or "labels" in lowered):
                self._output_format = "rfdetr"
            else:
                self._output_format = "xyxy_score_cls"

        if self._normalization == "auto":
            self._normalization = (
                "imagenet" if self._output_format == "rfdetr" else "unit"
            )

    @property
    def metadata(self) -> DetectorMetadata:
        return self._metadata

    def detect(self, bgr: np.ndarray, *, frame_key: str) -> list[Detection]:
        _ = frame_key
        orig_h, orig_w = bgr.shape[:2]
        if orig_w <= 0 or orig_h <= 0:
            return []

        in_h, in_w = self._input_size
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        resized = cv2.resize(rgb, (in_w, in_h), interpolation=cv2.INTER_LINEAR)
        norm = resized.astype(np.float32) / 255.0
        if self._normalization == "imagenet":
            norm = (norm - _IMAGENET_MEAN) / _IMAGENET_STD
        tensor = norm.transpose(2, 0, 1)[None, ...]

        outputs = self._session.run(None, {self._input_name: tensor})
        if not outputs:
            return []

        if self._output_format == "rfdetr" or (
            len(outputs) >= 2
            and np.asarray(outputs[0]).ndim == 3
            and np.asarray(outputs[0]).shape[-1] == 4
        ):
            return self._decode_rfdetr(outputs, orig_w=orig_w, orig_h=orig_h)

        return self._decode_xyxy_score_cls(
            outputs[0], orig_w=orig_w, orig_h=orig_h, in_w=in_w, in_h=in_h
        )

    def _decode_rfdetr(
        self,
        outputs: list[Any],
        *,
        orig_w: int,
        orig_h: int,
    ) -> list[Detection]:
        by_name = {
            name.lower(): np.asarray(val, dtype=np.float32)
            for name, val in zip(self._output_names, outputs, strict=False)
        }
        dets_arr = by_name.get("dets")
        labels_arr = by_name.get("labels")
        if dets_arr is None or labels_arr is None:
            dets_arr = np.asarray(outputs[0], dtype=np.float32)
            labels_arr = np.asarray(outputs[1], dtype=np.float32)

        if dets_arr.ndim == 3 and dets_arr.shape[0] == 1:
            dets_arr = dets_arr[0]
        if labels_arr.ndim == 3 and labels_arr.shape[0] == 1:
            labels_arr = labels_arr[0]
        if dets_arr.ndim != 2 or labels_arr.ndim != 2 or dets_arr.shape[0] != labels_arr.shape[0]:
            return []

        probs = _sigmoid(labels_arr)
        detections: list[Detection] = []
        for idx in range(dets_arr.shape[0]):
            cx, cy, bw, bh = (float(v) for v in dets_arr[idx, :4])
            cls_scores = probs[idx]
            raw_cls_idx = int(np.argmax(cls_scores))
            score = float(cls_scores[raw_cls_idx])
            if score < self._metadata.confidence_threshold:
                continue

            mapped_idx = raw_cls_idx - self._class_index_offset
            if mapped_idx < 0 or mapped_idx >= len(self._raw_classes):
                continue
            rdd_code = self._raw_classes[mapped_idx]
            if rdd_code not in RDD_TO_INDICATOR:
                continue

            x1 = max(0, min(orig_w - 1, int(round((cx - bw / 2.0) * orig_w))))
            y1 = max(0, min(orig_h - 1, int(round((cy - bh / 2.0) * orig_h))))
            x2 = max(x1 + 1, min(orig_w, int(round((cx + bw / 2.0) * orig_w))))
            y2 = max(y1 + 1, min(orig_h, int(round((cy + bh / 2.0) * orig_h))))

            class_code, indicator_group = RDD_TO_INDICATOR[rdd_code]
            conf = round(score, 4)
            detections.append(
                Detection(
                    rdd_code=rdd_code,
                    class_code=class_code,
                    indicator_group=indicator_group,
                    confidence=conf,
                    bbox_xyxy=(x1, y1, x2, y2),
                    proposed_severity=_severity_for_confidence(conf, rdd_code),
                )
            )
        return detections

    def _decode_xyxy_score_cls(
        self,
        raw_output: Any,
        *,
        orig_w: int,
        orig_h: int,
        in_w: int,
        in_h: int,
    ) -> list[Detection]:
        raw = np.asarray(raw_output, dtype=np.float32)
        if raw.ndim == 3 and raw.shape[0] == 1:
            raw = raw[0]
        if raw.ndim != 2 or raw.shape[1] < 6:
            return []

        detections: list[Detection] = []
        for row in raw:
            x1_raw, y1_raw, x2_raw, y2_raw, score_raw, cls_raw = (float(v) for v in row[:6])
            if score_raw < self._metadata.confidence_threshold or score_raw > 1.0:
                continue
            cls_idx = int(round(cls_raw))
            if cls_idx < 0 or cls_idx >= len(self._raw_classes):
                continue
            rdd_code = self._raw_classes[cls_idx]
            if rdd_code not in RDD_TO_INDICATOR:
                continue

            # Soporta coordenadas normalizadas [0..1] o en espacio de entrada [0..in_w/in_h]
            normalized = max(abs(x1_raw), abs(y1_raw), abs(x2_raw), abs(y2_raw)) <= 1.5
            scale_x = float(orig_w) if normalized else float(orig_w) / float(in_w)
            scale_y = float(orig_h) if normalized else float(orig_h) / float(in_h)

            x1 = max(0, min(orig_w - 1, int(round(x1_raw * scale_x))))
            y1 = max(0, min(orig_h - 1, int(round(y1_raw * scale_y))))
            x2 = max(x1 + 1, min(orig_w, int(round(x2_raw * scale_x))))
            y2 = max(y1 + 1, min(orig_h, int(round(y2_raw * scale_y))))

            class_code, indicator_group = RDD_TO_INDICATOR[rdd_code]
            conf = round(score_raw, 4)
            detections.append(
                Detection(
                    rdd_code=rdd_code,
                    class_code=class_code,
                    indicator_group=indicator_group,
                    confidence=conf,
                    bbox_xyxy=(x1, y1, x2, y2),
                    proposed_severity=_severity_for_confidence(conf, rdd_code),
                )
            )
        return detections


def load_detector(
    settings: WorkerSettings,
    *,
    requested_model_name: str | None = None,
    requested_model_version: str | None = None,
) -> Detector:
    """Carga exactamente el detector que pide la corrida.

    Solo una corrida pedida explícitamente como «mock» usa el detector simulado. Para un modelo
    real, si no hay MODEL_PATH válido o el nombre/versión de sus metadatos no coincide con lo
    pedido, falla con DetectorUnavailableError (no recuperable) en vez de caer al simulado.
    """
    if requested_model_name == "mock":
        return MockDetector(model_version=requested_model_version or "0.1.0")

    pedido = requested_model_name or "(sin nombre)"
    if requested_model_version:
        pedido = f"{pedido} {requested_model_version}"

    if not settings.model_path:
        raise DetectorUnavailableError(
            f"La corrida pide el modelo {pedido} pero el worker no tiene MODEL_PATH configurado."
        )
    model_file = Path(settings.model_path)
    if not model_file.is_file():
        raise DetectorUnavailableError(
            f"La corrida pide el modelo {pedido} pero no existe MODEL_PATH={model_file}."
        )
    try:
        detector = OnnxDetector(
            model_file,
            settings.model_metadata_path,
            confidence_threshold_override=settings.model_confidence_threshold,
        )
    except InvalidModelMetadataError:
        raise
    except Exception as exc:
        raise DetectorUnavailableError(
            f"No se pudo cargar el modelo ONNX {model_file} pedido por la corrida ({exc})."
        ) from exc

    ensure_detector_matches(
        detector.metadata,
        requested_model_name=requested_model_name,
        requested_model_version=requested_model_version,
    )
    return detector


def ensure_detector_matches(
    metadata: DetectorMetadata,
    *,
    requested_model_name: str | None,
    requested_model_version: str | None,
) -> None:
    """Auditoría M-13: el detector cargado debe ser exactamente el que fija la corrida."""
    if requested_model_name is not None and metadata.model_name != requested_model_name:
        raise DetectorUnavailableError(
            f"El detector cargado es {metadata.model_name} {metadata.model_version} y la corrida "
            f"pide {requested_model_name} {requested_model_version or ''}".rstrip() + "."
        )
    if requested_model_version is not None and metadata.model_version != requested_model_version:
        raise DetectorUnavailableError(
            f"El detector cargado es {metadata.model_name} {metadata.model_version} y la corrida "
            f"pide la versión {requested_model_version}."
        )
