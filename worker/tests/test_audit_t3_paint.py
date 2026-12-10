"""Auditoría 2026-12-10 — Tanda 3, pintura (M-12).

M-12: cortes fijos en x para separar borde y eje; un solo borde daba 100 %; el eje en curva
      daba 0 %; «sin línea» no se distinguía de «no evaluable».
Criterio acordado: sin línea sobre asfalto visible = 0 %; null solo si la zona no se puede
evaluar (muy oscura, sobreexpuesta o tapada).
"""

from __future__ import annotations

import cv2
import numpy as np

from vial_worker.paint_segmenter import ClassicPaintSegmenter, aggregate_paint_segments

H, W = 360, 640
Y_TOP, Y_BOT = 202, 345


def _road(
    *,
    left: bool = True,
    right: bool = True,
    center: bool = True,
    center_shift: float = 0.0,
    edge_inset: float = 0.14,
    center_white: bool = False,
) -> np.ndarray:
    """Escena sintética 360x640: asfalto texturizado, bordes blancos y eje amarillo.

    center_shift desplaza el eje hacia la derecha (fracción del ancho del trapecio), más abajo
    que arriba, para simular una curva con el carril corrido.
    """
    rng = np.random.default_rng(777)
    img = np.full((H, W, 3), 185, dtype=np.uint8)
    img[170:, :, :] = rng.normal(82.0, 4.0, size=(H - 170, W, 3)).clip(40, 120).astype(np.uint8)
    cx = W / 2.0
    for y in range(Y_TOP, Y_BOT + 1):
        t = (y - Y_TOP) / max(1, Y_BOT - Y_TOP)
        half_w = (W * (0.44 + t * (0.96 - 0.44))) / 2.0
        x0 = cx - half_w
        lx = int(round(x0 + edge_inset * 2.0 * half_w))
        rx = int(round(x0 + (1.0 - edge_inset) * 2.0 * half_w))
        ex = int(round(cx + center_shift * (0.5 + 0.5 * t) * 2.0 * half_w))
        if left:
            cv2.line(img, (lx - 3, y), (lx + 3, y), (240, 240, 240), 1)
        if right:
            cv2.line(img, (rx - 3, y), (rx + 3, y), (242, 242, 242), 1)
        if center:
            color = (238, 238, 238) if center_white else (30, 208, 242)
            cv2.line(img, (ex - 3, y), (ex + 3, y), color, 1)
    return img


def _seg() -> ClassicPaintSegmenter:
    return ClassicPaintSegmenter()


def test_m12_both_edges_are_reported_separately() -> None:
    res = _seg().segment(_road(), frame_key="k")
    assert res.edge_left_pct is not None and res.edge_left_pct >= 85.0
    assert res.edge_right_pct is not None and res.edge_right_pct >= 85.0


def test_m12_only_right_edge_does_not_report_100_percent() -> None:
    res = _seg().segment(_road(left=False), frame_key="k")
    assert res.edge_right_pct is not None and res.edge_right_pct >= 85.0
    # Asfalto visible sin línea a la izquierda: 0 %, no 100 %.
    assert res.edge_left_pct is not None and res.edge_left_pct <= 10.0
    assert res.edge_line_continuity_pct <= 60.0


def test_m12_center_line_in_a_curve_is_still_found() -> None:
    # Eje blanco que se corre hacia la derecha a medida que baja (curva). Con cortes fijos
    # en x quedaba clasificado como borde y el eje daba 0 %.
    res = _seg().segment(_road(center_shift=0.28, center_white=True), frame_key="k")
    assert res.center_line_continuity_pct is not None
    assert res.center_line_continuity_pct >= 70.0
    assert res.edge_right_pct is not None and res.edge_right_pct >= 70.0


def test_m12_unreadable_zone_is_null_not_zero() -> None:
    img = _road()
    # Mitad izquierda del cuadro tapada (negro, p. ej. un vehículo o la noche).
    img[170:, : W // 2, :] = 0
    res = _seg().segment(img, frame_key="k")
    assert res.edge_left_pct is None
    assert res.edge_right_pct is not None and res.edge_right_pct >= 85.0

    dark = np.zeros((H, W, 3), dtype=np.uint8)
    res_dark = _seg().segment(dark, frame_key="k")
    assert res_dark.edge_left_pct is None
    assert res_dark.edge_right_pct is None
    assert res_dark.edge_line_continuity_pct is None
    assert res_dark.center_line_continuity_pct is None


def test_m12_aggregates_ignore_null_and_report_each_side() -> None:
    rows = [
        {
            "chainage_km": 10.010,
            "is_off_route": False,
            "edge_left_pct": 80.0,
            "edge_right_pct": 40.0,
            "edge_line_continuity_pct": 60.0,
            "center_line_continuity_pct": None,
            "other_marking_continuity_pct": 0.0,
        },
        {
            "chainage_km": 10.020,
            "is_off_route": False,
            "edge_left_pct": None,
            "edge_right_pct": 60.0,
            "edge_line_continuity_pct": 60.0,
            "center_line_continuity_pct": 50.0,
            "other_marking_continuity_pct": 0.0,
        },
    ]
    by_key = {
        a["marking_type"]: a for a in aggregate_paint_segments(rows, segment_length_m=100)
    }
    assert by_key["borde_izquierdo"]["avg_visible_continuity_pct"] == 80.0
    assert by_key["borde_izquierdo"]["frames_count"] == 1
    assert by_key["borde_derecho"]["avg_visible_continuity_pct"] == 50.0
    assert by_key["borde_derecho"]["frames_count"] == 2
    assert by_key["eje"]["avg_visible_continuity_pct"] == 50.0
    assert by_key["eje"]["frames_count"] == 1
