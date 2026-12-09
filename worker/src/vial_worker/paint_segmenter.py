from __future__ import annotations

import hashlib
import json
import math
import zlib
from abc import ABC, abstractmethod
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import onnxruntime as ort

from vial_worker.config import WorkerSettings

PAINT_CLASSES: dict[int, str] = {
    0: "fondo",
    1: "borde",
    2: "eje",
    3: "otras",
}

_FORBIDDEN_LICENSE_TOKENS = ("agpl", "non-commercial", "nc-", "by-nc")
_ESTIMATION_NOTE = (
    "Continuidad visible estimada (análisis visual; no mide retrorreflexión)"
)


@dataclass(frozen=True)
class PaintSegmenterMetadata:
    model_name: str
    model_version: str
    license_status: str
    is_simulated: bool
    license_name: str
    fallback_reason: str | None = None


@dataclass(frozen=True)
class PaintSegmentationResult:
    mask_width: int
    mask_height: int
    mask_zlib: bytes
    mask_sha256: str
    edge_line_continuity_pct: float
    center_line_continuity_pct: float
    other_marking_continuity_pct: float
    estimation_note: str = _ESTIMATION_NOTE


class PaintSegmenter(ABC):
    """Interfaz única para segmentación visual de demarcación horizontal."""

    @property
    @abstractmethod
    def metadata(self) -> PaintSegmenterMetadata:
        raise NotImplementedError

    @abstractmethod
    def segment(self, bgr: np.ndarray, *, frame_key: str) -> PaintSegmentationResult:
        raise NotImplementedError


def compress_mask(mask_uint8: np.ndarray) -> tuple[bytes, str, int, int]:
    """Comprime una máscara uint8 (clases 0..3) con zlib y devuelve bytes y SHA-256."""
    arr = np.asarray(mask_uint8, dtype=np.uint8)
    if arr.ndim != 2:
        raise ValueError("La máscara de segmentación debe ser 2D (H, W)")
    height, width = arr.shape
    raw = arr.tobytes(order="C")
    compressed = zlib.compress(raw, level=6)
    digest = hashlib.sha256(compressed).hexdigest()
    return compressed, digest, width, height


def decompress_mask(mask_zlib: bytes, width: int, height: int) -> np.ndarray:
    """Reconstruye la máscara 2D uint8 desde bytes zlib."""
    raw = zlib.decompress(mask_zlib)
    expected = width * height
    if len(raw) != expected:
        raise ValueError(
            f"Tamaño de máscara descomprimida inválido: esperado {expected}, obtenido {len(raw)}"
        )
    return np.frombuffer(raw, dtype=np.uint8).reshape((height, width))


def _estimate_continuity_from_mask(mask: np.ndarray) -> tuple[float, float, float]:
    """Calcula continuidad visible estimada (%) por clase sobre la mitad inferior."""
    height, width = mask.shape
    roi = mask[height // 2 :, :]
    roi_h = max(1, roi.shape[0])

    # Cobertura por fila de calzada (más representativa de continuidad longitudinal que área pura)
    borde_rows = np.any(roi == 1, axis=1).sum()
    eje_rows = np.any(roi == 2, axis=1).sum()
    otras_cols = np.any(roi == 3, axis=0).sum()

    edge_pct = round(min(100.0, (float(borde_rows) / float(roi_h)) * 100.0), 2)
    center_pct = round(min(100.0, (float(eje_rows) / float(roi_h)) * 100.0), 2)
    other_pct = round(min(100.0, (float(otras_cols) / float(max(1, width))) * 100.0), 2)
    return edge_pct, center_pct, other_pct


class MockPaintSegmenter(PaintSegmenter):
    """Segmentador simulado determinista para probar flujo y agregación sin modelo real."""

    def __init__(
        self,
        *,
        model_version: str = "0.1.0",
        fallback_reason: str | None = None,
        mask_size: tuple[int, int] = (90, 160),
    ) -> None:
        self._mask_h, self._mask_w = mask_size
        self._metadata = PaintSegmenterMetadata(
            model_name="mock",
            model_version=model_version,
            license_status="simulated",
            is_simulated=True,
            license_name="Simulated (MockPaintSegmenter)",
            fallback_reason=fallback_reason,
        )

    @property
    def metadata(self) -> PaintSegmenterMetadata:
        return self._metadata

    def segment(self, bgr: np.ndarray, *, frame_key: str) -> PaintSegmentationResult:
        _ = bgr
        digest = hashlib.sha256(frame_key.encode("utf-8")).digest()
        h, w = self._mask_h, self._mask_w
        mask = np.zeros((h, w), dtype=np.uint8)

        # Franja inferior simulada: borde (clase 1) y eje (clase 2), más ocasionales otras (clase 3)
        y_start = h // 2
        roi_h = h - y_start

        edge_fill_rows = max(1, int(roi_h * (0.60 + (digest[0] % 35) / 100.0)))
        center_fill_rows = max(1, int(roi_h * (0.45 + (digest[1] % 45) / 100.0)))

        mask[h - edge_fill_rows : h, 12:18] = 1
        mask[h - edge_fill_rows : h, w - 18 : w - 12] = 1
        mask[h - center_fill_rows : h, w // 2 - 3 : w // 2 + 3] = 2

        if digest[2] % 4 == 0:
            span = max(8, int(w * (0.12 + (digest[3] % 20) / 100.0)))
            mask[h - 10 : h - 4, 24 : min(w - 24, 24 + span)] = 3

        compressed, mask_sha, out_w, out_h = compress_mask(mask)
        edge_pct, center_pct, other_pct = _estimate_continuity_from_mask(mask)
        return PaintSegmentationResult(
            mask_width=out_w,
            mask_height=out_h,
            mask_zlib=compressed,
            mask_sha256=mask_sha,
            edge_line_continuity_pct=edge_pct,
            center_line_continuity_pct=center_pct,
            other_marking_continuity_pct=other_pct,
        )


class OnnxPaintSegmenter(PaintSegmenter):
    """Segmentador real de pintura en ONNX Runtime CPU vía MODEL_PATH_PAINT + metadatos JSON."""

    def __init__(
        self,
        model_path: str | Path,
        metadata_path: str | Path | None = None,
    ) -> None:
        mpath = Path(model_path)
        if not mpath.is_file():
            raise FileNotFoundError(f"No se encontró el modelo ONNX de pintura en {mpath}")

        meta_path = Path(metadata_path) if metadata_path else mpath.with_suffix(".json")
        if not meta_path.is_file():
            raise FileNotFoundError(
                f"Falta el archivo de metadatos del modelo ONNX de pintura en {meta_path}"
            )

        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        license_name = str(meta.get("license") or meta.get("license_name") or "").strip()
        lower_lic = license_name.lower()
        if any(tok in lower_lic for tok in _FORBIDDEN_LICENSE_TOKENS):
            raise ValueError(f"Licencia no permitida para modelo de pintura: {license_name}")

        lic_status = str(meta.get("license_status") or "internal_review")
        if lic_status not in ("internal_review", "verified"):
            lic_status = "internal_review"

        self._input_size = tuple(int(v) for v in (meta.get("input_size") or [256, 256]))[:2]
        self._metadata = PaintSegmenterMetadata(
            model_name=str(meta.get("model_name") or mpath.stem),
            model_version=str(meta.get("model_version") or "0.1.0"),
            license_status=lic_status,
            is_simulated=False,
            license_name=license_name or "Apache-2.0 / internal_review",
        )
        self._session = ort.InferenceSession(str(mpath), providers=["CPUExecutionProvider"])
        self._input_name = self._session.get_inputs()[0].name

    @property
    def metadata(self) -> PaintSegmenterMetadata:
        return self._metadata

    def segment(self, bgr: np.ndarray, *, frame_key: str) -> PaintSegmentationResult:
        _ = frame_key
        in_h, in_w = self._input_size
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        resized = cv2.resize(rgb, (in_w, in_h), interpolation=cv2.INTER_LINEAR)
        tensor = (resized.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]

        outputs = self._session.run(None, {self._input_name: tensor})
        if not outputs:
            empty = np.zeros((in_h, in_w), dtype=np.uint8)
            compressed, mask_sha, out_w, out_h = compress_mask(empty)
            return PaintSegmentationResult(
                mask_width=out_w,
                mask_height=out_h,
                mask_zlib=compressed,
                mask_sha256=mask_sha,
                edge_line_continuity_pct=0.0,
                center_line_continuity_pct=0.0,
                other_marking_continuity_pct=0.0,
            )

        raw = np.asarray(outputs[0])
        if raw.ndim == 4 and raw.shape[0] == 1:
            # Logits o probabilidades (1, C, H, W)
            mask = np.argmax(raw[0], axis=0).astype(np.uint8)
        elif raw.ndim == 3 and raw.shape[0] == 1:
            mask = np.clip(raw[0], 0, 3).astype(np.uint8)
        else:
            raise ValueError(f"Salida ONNX de segmentación inesperada: shape={raw.shape}")

        compressed, mask_sha, out_w, out_h = compress_mask(mask)
        edge_pct, center_pct, other_pct = _estimate_continuity_from_mask(mask)
        return PaintSegmentationResult(
            mask_width=out_w,
            mask_height=out_h,
            mask_zlib=compressed,
            mask_sha256=mask_sha,
            edge_line_continuity_pct=edge_pct,
            center_line_continuity_pct=center_pct,
            other_marking_continuity_pct=other_pct,
        )


def load_paint_segmenter(
    settings: WorkerSettings,
    *,
    requested_model_name: str | None = None,
    requested_model_version: str | None = None,
) -> PaintSegmenter:
    """Devuelve OnnxPaintSegmenter si existe MODEL_PATH_PAINT válido; si no, MockPaintSegmenter."""
    if requested_model_name == "mock" and not settings.model_path_paint:
        return MockPaintSegmenter(model_version=requested_model_version or "0.1.0")

    if settings.model_path_paint:
        model_file = Path(settings.model_path_paint)
        if model_file.is_file():
            try:
                return OnnxPaintSegmenter(model_file, settings.model_metadata_path_paint)
            except Exception as exc:
                return MockPaintSegmenter(
                    model_version="0.1.0",
                    fallback_reason=(
                        f"No se pudo cargar MODEL_PATH_PAINT={model_file} ({exc}); "
                        "usando segmentador simulado de pintura."
                    ),
                )
        return MockPaintSegmenter(
            model_version="0.1.0",
            fallback_reason=(
                f"No existe MODEL_PATH_PAINT={model_file}; "
                "usando segmentador simulado de pintura."
            ),
        )

    return MockPaintSegmenter(
        model_version="0.1.0",
        fallback_reason=(
            "No hay modelo ONNX de pintura configurado (MODEL_PATH_PAINT vacío); "
            "usando segmentador simulado de pintura."
        ),
    )


def aggregate_paint_segments(
    frame_rows: list[dict[str, Any]],
    *,
    segment_length_m: int = 100,
) -> list[dict[str, Any]]:
    """Agrupa métricas de pintura por tramo fijo (p. ej. 100 m) excluyendo fuera de ruta."""
    if segment_length_m <= 0:
        raise ValueError("segment_length_m debe ser mayor a 0")

    step_km = segment_length_m / 1000.0
    buckets: dict[tuple[float, str], list[float]] = defaultdict(list)

    for row in frame_rows:
        if row.get("is_off_route"):
            continue
        chainage_raw = row.get("chainage_km")
        if chainage_raw is None:
            continue
        chainage_km = float(chainage_raw)
        bin_idx = math.floor((chainage_km + 1e-9) / step_km)
        seg_start = round(bin_idx * step_km, 3)

        buckets[(seg_start, "borde")].append(float(row["edge_line_continuity_pct"]))
        buckets[(seg_start, "eje")].append(float(row["center_line_continuity_pct"]))
        buckets[(seg_start, "otras")].append(float(row["other_marking_continuity_pct"]))

    aggregates: list[dict[str, Any]] = []
    for (seg_start, marking_type), values in sorted(buckets.items()):
        seg_end = round(seg_start + step_km, 3)
        avg_val = round(sum(values) / len(values), 2)
        aggregates.append(
            {
                "segment_km_start": seg_start,
                "segment_km_end": seg_end,
                "segment_length_m": segment_length_m,
                "marking_type": marking_type,
                "avg_visible_continuity_pct": min(100.0, max(0.0, avg_val)),
                "frames_count": len(values),
            }
        )
    return aggregates
