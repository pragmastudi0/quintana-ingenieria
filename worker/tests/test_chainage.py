from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from vial_worker.chainage import (
    CalibrationError,
    GpxTrackIndex,
    MilestoneInput,
    calibrate_chainage,
    compare_with_route_milestones,
    evaluate_chainage_at_timestamp,
    format_chainage_km_plus_m,
    parse_mmss_seconds,
)
from vial_worker.gps import GpsPoint


def _straight_north_track(
    *,
    num_seconds: int = 120,
    speed_mps: float = 20.0,
    start_utc: datetime | None = None,
    gap_slice: tuple[int, int] | None = None,
) -> GpxTrackIndex:
    """Traza un GPX recto hacia el norte a `speed_mps` m/s (1 punto/s)."""
    t0 = start_utc or datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    lat0 = -31.420000
    lon0 = -64.188000
    deg_per_meter = 1.0 / 111_194.9

    pts: list[GpsPoint] = []
    for sec in range(num_seconds + 1):
        if gap_slice is not None and gap_slice[0] <= sec <= gap_slice[1]:
            continue
        pts.append(
            GpsPoint(
                timestamp_utc=t0 + timedelta(seconds=sec),
                lat=lat0 + (sec * speed_mps) * deg_per_meter,
                lon=lon0,
                speed_kmh=speed_mps * 3.6,
                heading_deg=0.0,
            )
        )
    return GpxTrackIndex(pts)


def test_format_and_mmss_helpers() -> None:
    assert format_chainage_km_plus_m(12.340) == "km 12+340"
    assert format_chainage_km_plus_m(12.9999) == "km 13+000"
    assert parse_mmss_seconds("03:15.5") == 195.5
    assert parse_mmss_seconds("1:05,2") == 65.2
    with pytest.raises(ValueError):
        parse_mmss_seconds("01:65")


def test_single_milestone_calibration_is_confidence_C() -> None:
    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    track = _straight_north_track(num_seconds=100, speed_mps=20.0, start_utc=t0)
    res = calibrate_chainage(
        track,
        [MilestoneInput(slot="A", km=50.0, method="video_time", video_time_seconds=25.0)],
        direction="ascendente",
        effective_video_start_utc=t0,
    )
    assert res.mode == "single_milestone"
    assert res.correction_factor == 1.0

    # A los 25 s -> km 50.000; a los 75 s (1000 m más adelante) -> km 51.000, conf C
    ev = evaluate_chainage_at_timestamp(track, res, t0 + timedelta(seconds=75))
    assert ev.chainage_km == 51.000
    assert ev.position_confidence == "C"


def test_two_milestones_ascending_descending_factor_extrapolation_and_ahead_offset() -> None:
    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    # 20 m/s: en t=20s d=400m; en t=70s d=1400m -> dd = 1000 m
    track = _straight_north_track(num_seconds=100, speed_mps=20.0, start_utc=t0)

    # Caso ascendente con diferencia 1.020 km sobre 1.000 km GPS -> f = 1.020
    # Además el cartel A estaba 20 m adelante (+20 m => dA = 420 m)
    cal = calibrate_chainage(
        track,
        [
            MilestoneInput(
                slot="A",
                km=10.000,
                method="video_time",
                video_time_seconds=20.0,
                ahead_offset_meters=20.0,
            ),
            MilestoneInput(
                slot="B",
                km=11.020,
                method="video_time",
                video_time_seconds=71.0,  # d_raw = 1420 m -> dd = 1000 m
                ahead_offset_meters=0.0,
            ),
        ],
        direction="ascendente",
        effective_video_start_utc=t0,
    )
    assert cal.mode == "two_milestones"
    assert cal.correction_factor == pytest.approx(1.02, abs=1e-3)
    assert cal.warnings == ()

    # Punto medio entre A y B -> confianza B
    ev_mid = evaluate_chainage_at_timestamp(track, cal, t0 + timedelta(seconds=46))  # d=920m
    assert ev_mid.position_confidence == "B"
    assert ev_mid.is_extrapolated is False
    assert ev_mid.chainage_km == pytest.approx(10.510, abs=0.002)

    # Fuera de A..B (t=90s, d=1800m) -> extrapolado -> confianza C
    ev_ext = evaluate_chainage_at_timestamp(track, cal, t0 + timedelta(seconds=90))
    assert ev_ext.position_confidence == "C"
    assert ev_ext.is_extrapolated is True
    assert ev_ext.chainage_km == pytest.approx(11.408, abs=0.003)

    # Caso descendente: km baja al avanzar
    cal_desc = calibrate_chainage(
        track,
        [
            MilestoneInput(slot="A", km=25.000, method="video_time", video_time_seconds=20.0),
            MilestoneInput(slot="B", km=24.000, method="video_time", video_time_seconds=70.0),
        ],
        direction="descendente",
        effective_video_start_utc=t0,
    )
    assert cal_desc.correction_factor == pytest.approx(1.0, abs=1e-3)
    assert cal_desc.warnings == ()
    ev_desc = evaluate_chainage_at_timestamp(track, cal_desc, t0 + timedelta(seconds=45))
    assert ev_desc.chainage_km == pytest.approx(24.500, abs=0.002)
    assert ev_desc.position_confidence == "B"


def test_same_milestone_by_video_time_vs_coordinate_matches() -> None:
    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    track = _straight_north_track(num_seconds=100, speed_mps=20.0, start_utc=t0)
    sampled_a = track.sample_at_time(t0 + timedelta(seconds=20.0))
    sampled_b = track.sample_at_time(t0 + timedelta(seconds=70.0))
    assert sampled_a is not None and sampled_b is not None

    cal_time = calibrate_chainage(
        track,
        [
            MilestoneInput(slot="A", km=10.0, method="video_time", video_time_seconds=20.0),
            MilestoneInput(slot="B", km=11.0, method="video_time", video_time_seconds=70.0),
        ],
        direction="ascendente",
        effective_video_start_utc=t0,
    )
    cal_coord = calibrate_chainage(
        track,
        [
            MilestoneInput(
                slot="A", km=10.0, method="coordinate", lat=sampled_a[1], lon=sampled_a[2]
            ),
            MilestoneInput(
                slot="B", km=11.0, method="coordinate", lat=sampled_b[1], lon=sampled_b[2]
            ),
        ],
        direction="ascendente",
        effective_video_start_utc=t0,
    )
    ev1 = evaluate_chainage_at_timestamp(track, cal_time, t0 + timedelta(seconds=45))
    ev2 = evaluate_chainage_at_timestamp(track, cal_coord, t0 + timedelta(seconds=45))
    assert ev1.chainage_km is not None and ev2.chainage_km is not None
    assert abs(ev1.chainage_km - ev2.chainage_km) < 0.002


def test_all_calibration_warnings_and_no_gps_error() -> None:
    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    track = _straight_north_track(num_seconds=100, speed_mps=20.0, start_utc=t0, gap_slice=(40, 60))

    # 1. Mojón en tramo sin GPS -> error
    with pytest.raises(CalibrationError, match="sin GPS"):
        calibrate_chainage(
            track,
            [MilestoneInput(slot="A", km=10.0, method="video_time", video_time_seconds=50.0)],
            direction="ascendente",
            effective_video_start_utc=t0,
            max_gps_gap_seconds=10.0,
        )

    # 2. Factor f fuera de 0.95-1.05 + sentido invertido + <200 m + sync supuesta
    track_full = _straight_north_track(num_seconds=100, speed_mps=20.0, start_utc=t0)
    cal_warn = calibrate_chainage(
        track_full,
        [
            MilestoneInput(slot="A", km=15.0, method="video_time", video_time_seconds=10.0),
            MilestoneInput(
                slot="B", km=14.6, method="video_time", video_time_seconds=16.0
            ),  # 120 m
        ],
        direction="ascendente",  # declarado ascendente pero km baja!
        effective_video_start_utc=t0,
        sync_assumed_start=True,
    )
    joined = " | ".join(cal_warn.warnings)
    assert "Revisá los mojones" in joined
    assert "no coincide con el orden" in joined
    assert "200 m" in joined
    assert "sincronización con el GPX es supuesta" in joined
    # Aunque haya 2 mojones, sin hora de grabación la confianza nunca pasa de C
    ev = evaluate_chainage_at_timestamp(track_full, cal_warn, t0 + timedelta(seconds=13))
    assert ev.position_confidence == "C"


def test_route_milestone_comparison_warns_above_50m() -> None:
    cmp_res = compare_with_route_milestones(
        [(12.000, -31.42, -64.188)],
        lambda _lon, _lat: 12.085,  # 85 m de diferencia
        threshold_m=50.0,
    )
    assert cmp_res is not None
    assert cmp_res["exceeds_threshold"] is True
    assert cmp_res["max_diff_m"] == 85.0
    assert "mandan los mojones de referencia" in str(cmp_res["warning"])
