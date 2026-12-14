"""Auditoría 2026-12-10 — Tanda 3, agrupamiento de detecciones (A-07).

A-07: un solo grupo activo por clase, sin mirar la posición de la caja y sin tope de longitud:
      dos baches lado a lado quedaban como 1 observación y 26 baches cada 8 m como 1.
"""

from __future__ import annotations

import math
import uuid
from datetime import UTC, datetime, timedelta

from vial_worker.detector import Detection
from vial_worker.grouping import (
    GROUP_MAX_LENGTH_METERS,
    FrameDetectionInput,
    group_consecutive_detections,
)

W, H = 1280, 720
LAT0, LON0 = -31.42, -64.188
M_PER_DEG_LAT = 111_320.0


def _bache(cx: float, cy: float, conf: float = 0.8, size: float = 0.06) -> Detection:
    half_w, half_h = size * W / 2, size * H / 2
    x, y = cx * W, cy * H
    return Detection(
        "D40",
        "bache",
        "baches",
        conf,
        (int(x - half_w), int(y - half_h), int(x + half_w), int(y + half_h)),
        "media",
    )


def _fisura(conf: float = 0.7) -> Detection:
    # Fisura longitudinal continua: caja fija en el centro inferior del cuadro.
    return Detection(
        "D00",
        "fisura_longitudinal",
        "fisuras",
        conf,
        (560, 420, 720, 700),
        "media",
    )


def _frame(idx: int, pos_m: float, dets: list[Detection], km0: float = 10.0) -> FrameDetectionInput:
    return FrameDetectionInput(
        frame_id=uuid.uuid4(),
        frame_index=idx,
        timestamp_ms=idx * 250,
        survey_timestamp_ms=idx * 250,
        storage_path=f"org/s/r/f{idx}.jpg",
        sha256=f"{idx:064d}",
        width=W,
        height=H,
        lat=LAT0 + pos_m / M_PER_DEG_LAT,
        lon=LON0,
        chainage_km=round(km0 + pos_m / 1000.0, 4),
        chainage_is_estimated=True,
        position_confidence="B",
        captured_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC) + timedelta(milliseconds=idx * 250),
        blur_score=100.0,
        detections=dets,
    )


def test_group_max_length_default_is_25_m() -> None:
    assert GROUP_MAX_LENGTH_METERS == 25.0


def test_a07_two_potholes_side_by_side_are_two_observations() -> None:
    # Vehículo avanzando 3 m por cuadro; dos baches a la par (izquierda y derecha) que se
    # acercan: bajan en la imagen y se abren hacia los costados.
    frames = []
    for i, d in enumerate([15.0, 12.0, 9.0, 6.0]):
        cy = 0.45 + 1.5 / d
        spread = 0.18 + 0.6 / d
        frames.append(
            _frame(i, 3.0 * i, [_bache(0.5 - spread, cy), _bache(0.5 + spread, cy)])
        )

    grouped = group_consecutive_detections(frames)
    assert len(grouped) == 2
    assert all(g.grouped_frames_count == 4 for g in grouped)


def test_a07_potholes_every_8_m_over_200_m_are_counted_one_by_one() -> None:
    # 26 baches en el centro del carril, cada 8 m (0..200 m). Fotogramas cada 3 m.
    # Un bache se ve entre 3 y 15 m por delante; su centro baja al acercarse.
    potholes = [8.0 * k for k in range(26)]
    frames = []
    idx = 0
    pos = -15.0
    while pos <= 200.0:
        dets = []
        for s in potholes:
            d = s - pos
            if 3.0 <= d <= 15.0:
                dets.append(_bache(0.5, 0.45 + 1.5 / d))
        frames.append(_frame(idx, pos, dets))
        idx += 1
        pos += 3.0

    grouped = group_consecutive_detections(frames)
    assert len(grouped) == 26


def test_a07_continuous_crack_is_split_at_max_length_with_start_and_end_km() -> None:
    # La misma fisura se ve en todos los cuadros durante 200 m.
    frames = [_frame(i, 3.0 * i, [_fisura()]) for i in range(67)]  # 0..198 m

    grouped = group_consecutive_detections(frames)
    assert len(grouped) >= 8
    for g in grouped:
        assert g.chainage_start_km is not None and g.chainage_end_km is not None
        length_m = abs(g.chainage_end_km - g.chainage_start_km) * 1000.0
        assert length_m <= GROUP_MAX_LENGTH_METERS + 1e-6
    starts = sorted(g.chainage_start_km for g in grouped)
    assert math.isclose(starts[0], 10.0, abs_tol=1e-6)
    ends = sorted(g.chainage_end_km for g in grouped)
    assert math.isclose(ends[-1], 10.198, abs_tol=1e-6)


def test_a07_max_length_is_configurable() -> None:
    frames = [_frame(i, 3.0 * i, [_fisura()]) for i in range(34)]  # 0..99 m
    grouped = group_consecutive_detections(frames, max_length_m=50.0)
    assert 2 <= len(grouped) <= 3
