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
CLASSIC_PAINT_MODEL_NAME = "classic_color_threshold"
CLASSIC_PAINT_ESTIMATION_NOTE = (
    "Método clásico (umbral de color) – estimación visual (no mide retrorreflexión)"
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
    # Auditoría M-12: None = no evaluable (zona tapada, muy oscura o sobreexpuesta).
    # 0 % = asfalto visible sin línea.
    edge_line_continuity_pct: float | None
    center_line_continuity_pct: float | None
    other_marking_continuity_pct: float
    estimation_note: str = _ESTIMATION_NOTE
    edge_left_pct: float | None = None
    edge_right_pct: float | None = None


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


def _edge_sides_from_mask(mask: np.ndarray) -> tuple[float, float]:
    """Continuidad (%) del borde izquierdo y derecho, separados por la posición del eje."""
    height, width = mask.shape
    roi = mask[height // 2 :, :]
    roi_h = max(1, roi.shape[0])
    eje_cols = np.where(np.any(roi == 2, axis=0))[0]
    split = int(round(float(np.mean(eje_cols)))) if eje_cols.size else width // 2
    split = max(1, min(width - 1, split))
    left_rows = np.any(roi[:, :split] == 1, axis=1).sum()
    right_rows = np.any(roi[:, split:] == 1, axis=1).sum()
    return (
        round(min(100.0, float(left_rows) / float(roi_h) * 100.0), 2),
        round(min(100.0, float(right_rows) / float(roi_h) * 100.0), 2),
    )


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
        left_pct, right_pct = _edge_sides_from_mask(mask)
        return PaintSegmentationResult(
            mask_width=out_w,
            mask_height=out_h,
            mask_zlib=compressed,
            mask_sha256=mask_sha,
            edge_line_continuity_pct=edge_pct,
            center_line_continuity_pct=center_pct,
            other_marking_continuity_pct=other_pct,
            edge_left_pct=left_pct,
            edge_right_pct=right_pct,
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
        left_pct, right_pct = _edge_sides_from_mask(mask)
        return PaintSegmentationResult(
            mask_width=out_w,
            mask_height=out_h,
            mask_zlib=compressed,
            mask_sha256=mask_sha,
            edge_line_continuity_pct=edge_pct,
            center_line_continuity_pct=center_pct,
            other_marking_continuity_pct=other_pct,
            edge_left_pct=left_pct,
            edge_right_pct=right_pct,
        )


class ClassicPaintSegmenter(PaintSegmenter):
    """Segmentador de demarcación sin IA: ROI trapezoidal + HSV/Lab adaptativo + morfología."""

    def __init__(
        self,
        *,
        roi_top_y_ratio: float = 0.56,
        roi_bottom_y_ratio: float = 0.96,
        roi_top_width_ratio: float = 0.44,
        roi_bottom_width_ratio: float = 0.92,
        white_delta_l: float = 22.0,
        white_max_sat: int = 62,
        yellow_min_b: int = 146,
        yellow_min_sat: int = 72,
        mask_size: tuple[int, int] = (90, 160),
        fallback_reason: str | None = None,
    ) -> None:
        self._roi_top_y = float(roi_top_y_ratio)
        self._roi_bot_y = max(self._roi_top_y + 0.05, float(roi_bottom_y_ratio))
        self._roi_top_w = float(roi_top_width_ratio)
        self._roi_bot_w = float(roi_bottom_width_ratio)
        self._white_delta_l = float(white_delta_l)
        self._white_max_sat = int(white_max_sat)
        self._yellow_min_b = int(yellow_min_b)
        self._yellow_min_sat = int(yellow_min_sat)
        self._out_h, self._out_w = mask_size
        self._metadata = PaintSegmenterMetadata(
            model_name=CLASSIC_PAINT_MODEL_NAME,
            model_version="1.0.0",
            license_status="verified",
            is_simulated=False,
            license_name="Método clásico OpenCV HSV/Lab (BSD-3-Clause)",
            fallback_reason=fallback_reason,
        )

    @property
    def metadata(self) -> PaintSegmenterMetadata:
        return self._metadata

    def roi_polygon_px(self, width: int, height: int) -> np.ndarray:
        """Devuelve los 4 vértices (x, y) del trapecio ROI para la resolución dada."""
        y_top = max(0, min(height - 2, int(round(height * self._roi_top_y))))
        y_bot = max(y_top + 1, min(height - 1, int(round(height * self._roi_bot_y))))
        top_half = (width * self._roi_top_w) / 2.0
        bot_half = (width * self._roi_bot_w) / 2.0
        cx = width / 2.0
        pts = np.array(
            [
                [int(round(max(0.0, cx - top_half))), y_top],
                [int(round(min(width - 1.0, cx + top_half))), y_top],
                [int(round(min(width - 1.0, cx + bot_half))), y_bot],
                [int(round(max(0.0, cx - bot_half))), y_bot],
            ],
            dtype=np.int32,
        )
        return pts

    def segment(self, bgr: np.ndarray, *, frame_key: str) -> PaintSegmentationResult:
        _ = frame_key
        if bgr.size == 0 or bgr.shape[0] < 16 or bgr.shape[1] < 16:
            empty = np.zeros((self._out_h, self._out_w), dtype=np.uint8)
            compressed, mask_sha, out_w, out_h = compress_mask(empty)
            return PaintSegmentationResult(
                mask_width=out_w,
                mask_height=out_h,
                mask_zlib=compressed,
                mask_sha256=mask_sha,
                edge_line_continuity_pct=0.0,
                center_line_continuity_pct=0.0,
                other_marking_continuity_pct=0.0,
                estimation_note=CLASSIC_PAINT_ESTIMATION_NOTE,
            )

        work_w, work_h = 640, 360
        work = cv2.resize(bgr, (work_w, work_h), interpolation=cv2.INTER_AREA)
        # Suavizado leve para atenuar grano de árido/asfalto sin borrar trazos de pintura
        smooth = cv2.GaussianBlur(work, (5, 3), 0)

        poly = self.roi_polygon_px(work_w, work_h)
        roi_mask = np.zeros((work_h, work_w), dtype=np.uint8)
        cv2.fillConvexPoly(roi_mask, poly, 255)
        roi_bool = roi_mask > 0

        lab = cv2.cvtColor(smooth, cv2.COLOR_BGR2LAB)
        hsv = cv2.cvtColor(smooth, cv2.COLOR_BGR2HSV)
        l_chan, a_chan, b_chan = cv2.split(lab)
        h_chan, s_chan, v_chan = cv2.split(hsv)

        # Realce local con CLAHE + Top-Hat sobre imagen suavizada: suprime grano y banquina
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        l_clahe = clahe.apply(l_chan)

        # Kernel horizontal (27x3) y vertical (3x25) preservan trazos longitudinales y transversales
        k_horiz = cv2.getStructuringElement(cv2.MORPH_RECT, (27, 3))
        k_vert = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 25))
        tophat_raw_h = cv2.morphologyEx(l_chan, cv2.MORPH_TOPHAT, k_horiz)
        tophat_raw_v = cv2.morphologyEx(l_chan, cv2.MORPH_TOPHAT, k_vert)
        tophat_clahe_h = cv2.morphologyEx(l_clahe, cv2.MORPH_TOPHAT, k_horiz)

        ridge_raw = np.maximum(tophat_raw_h, tophat_raw_v).astype(np.float32)
        ridge_clahe = tophat_clahe_h.astype(np.float32)

        b_float = b_chan.astype(np.float32)
        b_tophat = cv2.morphologyEx(b_chan, cv2.MORPH_TOPHAT, k_horiz).astype(np.float32)

        # 1. Máscara amarilla (eje central)
        yellow_mask = (
            roi_bool
            & (h_chan >= 14)
            & (h_chan <= 36)
            & (s_chan >= self._yellow_min_sat)
            & (v_chan >= 55)
            & (
                (b_float >= float(self._yellow_min_b))
                | ((b_float >= 138.0) & (b_tophat >= 10.0))
            )
            & ((ridge_raw >= 6.0) | (ridge_clahe >= 8.0) | (b_tophat >= 10.0))
        )

        # 2. Máscara blanca adaptativa: CLAHE refuerza solo zonas oscuras de sombra (L < 120)
        a_diff = np.abs(a_chan.astype(np.float32) - 128.0)
        b_neutral = np.abs(b_float - 128.0)
        white_contrast_ok = (ridge_raw >= self._white_delta_l) | (
            (l_chan < 120) & (ridge_clahe >= (self._white_delta_l + 6.0)) & (l_clahe >= 115)
        )
        white_chroma_ok = (
            (s_chan <= self._white_max_sat)
            & (a_diff <= 14.0)
            & (b_neutral <= 18.0)
            & (l_clahe >= 115)
        )
        white_mask = roi_bool & (~yellow_mask) & white_contrast_ok & white_chroma_ok

        # 3. Limpieza morfológica por canal
        k_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        k_close = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 5))
        y_u8 = cv2.morphologyEx(
            yellow_mask.astype(np.uint8) * 255, cv2.MORPH_OPEN, k_open
        )
        y_u8 = cv2.morphologyEx(y_u8, cv2.MORPH_CLOSE, k_close)
        w_u8 = cv2.morphologyEx(
            white_mask.astype(np.uint8) * 255, cv2.MORPH_OPEN, k_open
        )
        w_u8 = cv2.morphologyEx(w_u8, cv2.MORPH_CLOSE, k_close)

        # 4. Separación borde (1) / eje (2) / otras (3). Auditoría M-12: la posición lateral sale
        # de las líneas detectadas (no de cortes fijos en x) y cada borde se mide por separado.
        work_classes = np.zeros((work_h, work_w), dtype=np.uint8)
        side_map = np.zeros((work_h, work_w), dtype=np.uint8)  # 1 = borde izq., 2 = borde der.
        y_top_px = int(poly[0][1])
        y_bot_px = int(poly[2][1])
        span_y = max(1.0, float(y_bot_px - y_top_px))

        # Mapa de coordenada lateral normalizada [0..1] dentro del trapecio por fila
        rows_idx = np.arange(work_h, dtype=np.float32)[:, None]
        t_row = np.clip((rows_idx - float(y_top_px)) / span_y, 0.0, 1.0)
        left_x = float(poly[0][0]) + t_row * float(poly[3][0] - poly[0][0])
        right_x = float(poly[1][0]) + t_row * float(poly[2][0] - poly[1][0])
        trap_w = np.maximum(1.0, right_x - left_x)
        cols_idx = np.arange(work_w, dtype=np.float32)[None, :]
        x_norm = (cols_idx - left_x) / trap_w

        # Amarillo: siempre eje (clase 2), filtrando partículas diminutas
        yellow_comps: list[tuple[np.ndarray, float]] = []
        num_y, labels_y, stats_y, _ = cv2.connectedComponentsWithStats(y_u8, connectivity=8)
        for comp_id in range(1, num_y):
            if int(stats_y[comp_id, cv2.CC_STAT_AREA]) >= 18:
                comp_mask = labels_y == comp_id
                ys, xs = np.where(comp_mask)
                yellow_comps.append((comp_mask, float(np.mean(x_norm[ys, xs]))))

        # Blanco: marcas transversales (sendas / pare) -> otras (3); el resto son líneas
        # longitudinales que se ubican después según su posición relativa.
        white_lines: list[tuple[np.ndarray, float]] = []
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(w_u8, connectivity=8)
        for comp_id in range(1, num_labels):
            area = int(stats[comp_id, cv2.CC_STAT_AREA])
            if area < 30:
                continue
            comp_mask = labels == comp_id
            comp_w = int(stats[comp_id, cv2.CC_STAT_WIDTH])
            comp_h = int(stats[comp_id, cv2.CC_STAT_HEIGHT])
            ys, xs = np.where(comp_mask)
            mean_x_norm = float(np.mean(x_norm[ys, xs]))
            mean_trap_w = float(np.mean(trap_w[ys, 0]))
            bbox_area = max(1, comp_w * comp_h)
            is_transverse = (
                comp_w > max(36, int(mean_trap_w * 0.18))
                and comp_w > 2.4 * max(1, comp_h)
                and (area / bbox_area) >= 0.42
            )
            if is_transverse:
                work_classes[comp_mask] = 3
            else:
                white_lines.append((comp_mask, mean_x_norm))

        for comp_mask, _x in yellow_comps:
            work_classes[comp_mask] = 2
        for comp_mask, side in _classify_white_lines(white_lines, yellow_comps):
            if side == "eje":
                work_classes[comp_mask] = 2
            else:
                work_classes[comp_mask] = 1
                side_map[comp_mask] = 1 if side == "izquierdo" else 2

        # Continuidad visible estimada (%) por filas del trapecio, solo sobre filas evaluables
        roi_rows = slice(y_top_px, y_bot_px + 1)
        roi_slice = work_classes[roi_rows, :]
        side_slice = side_map[roi_rows, :]
        x_roi = np.broadcast_to(x_norm[roi_rows, :], roi_slice.shape)
        l_roi = l_chan[roi_rows, :]
        eval_left = _evaluable_rows(l_roi, (x_roi >= 0.0) & (x_roi < 0.5))
        eval_right = _evaluable_rows(l_roi, (x_roi >= 0.5) & (x_roi <= 1.0))
        eval_center = _evaluable_rows(l_roi, (x_roi >= 0.3) & (x_roi <= 0.7))

        left_pct = _row_continuity(np.sum(side_slice == 1, axis=1) >= 2, eval_left)
        right_pct = _row_continuity(np.sum(side_slice == 2, axis=1) >= 2, eval_right)
        center_pct = _row_continuity(np.sum(roi_slice == 2, axis=1) >= 2, eval_center)
        sides = [v for v in (left_pct, right_pct) if v is not None]
        edge_pct = round(sum(sides) / len(sides), 2) if sides else None

        other_cols_mask = (np.sum(roi_slice == 3, axis=0) >= 2)
        other_pct = round(
            min(100.0, (float(other_cols_mask.sum()) / float(max(1, work_w))) * 100.0),
            2,
        )

        out_mask = cv2.resize(
            work_classes,
            (self._out_w, self._out_h),
            interpolation=cv2.INTER_NEAREST,
        )
        compressed, mask_sha, out_w, out_h = compress_mask(out_mask)
        return PaintSegmentationResult(
            mask_width=out_w,
            mask_height=out_h,
            mask_zlib=compressed,
            mask_sha256=mask_sha,
            edge_line_continuity_pct=edge_pct,
            center_line_continuity_pct=center_pct,
            other_marking_continuity_pct=other_pct,
            estimation_note=CLASSIC_PAINT_ESTIMATION_NOTE,
            edge_left_pct=left_pct,
            edge_right_pct=right_pct,
        )


# Una fila es evaluable si en su franja la luminancia mediana no es casi negra ni saturada.
_EVAL_MIN_L = 20.0
_EVAL_MAX_L = 240.0
# Un lado es evaluable si al menos la mitad de sus filas lo son.
_EVAL_MIN_ROWS_RATIO = 0.5
# Separación mínima (en ancho de trapecio) entre líneas para considerarlas distintas.
_LINE_GROUP_GAP = 0.12


def _evaluable_rows(l_roi: np.ndarray, band: np.ndarray) -> np.ndarray:
    """Filas cuya franja se puede leer (ni tapada/oscura ni sobreexpuesta)."""
    out = np.zeros(l_roi.shape[0], dtype=bool)
    for i in range(l_roi.shape[0]):
        vals = l_roi[i][band[i]]
        if vals.size < 4:
            continue
        med = float(np.median(vals))
        out[i] = _EVAL_MIN_L <= med <= _EVAL_MAX_L
    return out


def _row_continuity(has_line: np.ndarray, evaluable: np.ndarray) -> float | None:
    """% de filas evaluables con línea; None si el lado no es evaluable."""
    total = int(evaluable.sum())
    if total == 0 or total < _EVAL_MIN_ROWS_RATIO * max(1, evaluable.size):
        return None
    hits = int((has_line & evaluable).sum())
    return round(min(100.0, hits / total * 100.0), 2)


def _classify_white_lines(
    white_lines: list[tuple[np.ndarray, float]],
    yellow_comps: list[tuple[np.ndarray, float]],
) -> list[tuple[np.ndarray, str]]:
    """Ubica cada línea blanca longitudinal como borde izquierdo, borde derecho o eje.

    Las líneas se agrupan por posición lateral. Si hay eje amarillo, los blancos a su izquierda
    son borde izquierdo y a su derecha borde derecho. Sin amarillo: con 3 o más grupos, el de
    más a la izquierda y el de más a la derecha son los bordes y los del medio son eje; con 2,
    son los dos bordes si están lejos entre sí, o un borde y el eje si no; con uno solo, se
    decide por el lado en que cae.
    """
    if not white_lines:
        return []
    if yellow_comps:
        center_x = float(np.mean([x for _m, x in yellow_comps]))
        return [(m, "izquierdo" if x < center_x else "derecho") for m, x in white_lines]

    ordered = sorted(white_lines, key=lambda t: t[1])
    groups: list[list[tuple[np.ndarray, float]]] = [[ordered[0]]]
    for item in ordered[1:]:
        if item[1] - groups[-1][-1][1] > _LINE_GROUP_GAP:
            groups.append([item])
        else:
            groups[-1].append(item)
    centers = [float(np.mean([x for _m, x in g])) for g in groups]

    labels: list[str]
    if len(groups) >= 3:
        labels = ["izquierdo"] + ["eje"] * (len(groups) - 2) + ["derecho"]
    elif len(groups) == 2:
        if centers[1] - centers[0] >= 0.45:
            labels = ["izquierdo", "derecho"]
        elif abs(centers[0] - 0.5) <= abs(centers[1] - 0.5):
            labels = ["eje", "derecho"]
        else:
            labels = ["izquierdo", "eje"]
    else:
        c = centers[0]
        labels = ["izquierdo" if c < 0.35 else "derecho" if c > 0.65 else "eje"]

    out: list[tuple[np.ndarray, str]] = []
    for group, label in zip(groups, labels, strict=True):
        out.extend((m, label) for m, _x in group)
    return out


def load_paint_segmenter(
    settings: WorkerSettings,
    *,
    requested_model_name: str | None = None,
    requested_model_version: str | None = None,
) -> PaintSegmenter:
    """Usa OnnxPaintSegmenter si hay MODEL_PATH_PAINT; sino ClassicPaintSegmenter por defecto."""
    if requested_model_name == "mock_paint" and not settings.model_path_paint:
        return MockPaintSegmenter(model_version=requested_model_version or "0.1.0")

    def _build_classic(fallback_reason: str | None = None) -> ClassicPaintSegmenter:
        return ClassicPaintSegmenter(
            roi_top_y_ratio=settings.paint_roi_top_y_ratio,
            roi_bottom_y_ratio=settings.paint_roi_bottom_y_ratio,
            roi_top_width_ratio=settings.paint_roi_top_width_ratio,
            roi_bottom_width_ratio=settings.paint_roi_bottom_width_ratio,
            white_delta_l=settings.paint_white_delta_l,
            white_max_sat=settings.paint_white_max_sat,
            yellow_min_b=settings.paint_yellow_min_b,
            yellow_min_sat=settings.paint_yellow_min_sat,
            fallback_reason=fallback_reason,
        )

    if settings.model_path_paint:
        model_file = Path(settings.model_path_paint)
        if model_file.is_file():
            try:
                return OnnxPaintSegmenter(model_file, settings.model_metadata_path_paint)
            except Exception as exc:
                return _build_classic(
                    fallback_reason=(
                        f"No se pudo cargar MODEL_PATH_PAINT={model_file} ({exc}); "
                        "usando ClassicPaintSegmenter (umbral de color)."
                    ),
                )
        return _build_classic(
            fallback_reason=(
                f"No existe MODEL_PATH_PAINT={model_file}; "
                "usando ClassicPaintSegmenter (umbral de color)."
            ),
        )

    return _build_classic()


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

        # Auditoría M-12: los valores null (no evaluable) no entran al promedio.
        for marking_type, key in (
            ("borde", "edge_line_continuity_pct"),
            ("borde_izquierdo", "edge_left_pct"),
            ("borde_derecho", "edge_right_pct"),
            ("eje", "center_line_continuity_pct"),
            ("otras", "other_marking_continuity_pct"),
        ):
            value = row.get(key)
            if value is not None:
                buckets[(seg_start, marking_type)].append(float(value))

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
