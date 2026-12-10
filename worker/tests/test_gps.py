from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from vial_worker.gps import (
    GpsPoint,
    assess_gps_sync,
    build_linestring_wkt,
    compute_gps_quality,
    compute_position_confidence,
    distance_along_track_meters,
    estimate_chainage_km,
    haversine_meters,
    interpolate_position,
    parse_gpx,
)

SAMPLE_GPX = b"""<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="iPhone Test" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>Ruta 9 Prueba</name>
    <trkseg>
      <trkpt lat="-31.420000" lon="-64.188000">
        <time>2026-12-09T12:00:00Z</time>
      </trkpt>
      <trkpt lat="-31.419850" lon="-64.188000">
        <time>2026-12-09T12:00:01Z</time>
      </trkpt>
      <trkpt lat="-31.419700" lon="-64.188000">
        <time>2026-12-09T12:00:02Z</time>
      </trkpt>
      <trkpt lat="-31.419700" lon="-64.188000">
        <time>2026-12-09T12:00:03Z</time>
      </trkpt>
    </trkseg>
  </trk>
</gpx>
"""


def test_parse_gpx_speeds_and_interpolate_midpoint() -> None:
    points = parse_gpx(SAMPLE_GPX)
    assert len(points) == 4
    # ~16.68 m en 1 segundo -> ~60 km/h
    assert points[1].speed_kmh is not None and points[1].speed_kmh > 50.0
    # Último punto sin movimiento -> velocidad ~0 (< 3 km/h)
    assert points[3].speed_kmh is not None and points[3].speed_kmh < 3.0

    t_mid = datetime(2026, 12, 9, 12, 0, 0, 500_000, tzinfo=UTC)
    pos = interpolate_position(points, t_mid, max_gap_seconds=10.0)
    assert pos is not None
    assert pos.lat == pytest.approx(-31.419925, abs=1e-6)
    assert pos.lon == pytest.approx(-64.188000, abs=1e-6)
    assert pos.gap_seconds == pytest.approx(1.0, abs=1e-3)


def test_interpolate_respects_max_gap_and_invalid_xml() -> None:
    p1 = GpsPoint(datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC), -31.42, -64.18, 50.0, 0.0)
    p2 = GpsPoint(datetime(2026, 12, 9, 12, 0, 20, tzinfo=UTC), -31.41, -64.18, 50.0, 0.0)
    target_mid = datetime(2026, 12, 9, 12, 0, 10, tzinfo=UTC)
    assert interpolate_position([p1, p2], target_mid, 10.0) is None

    with pytest.raises(ValueError):
        parse_gpx(b"<not-xml")


def test_gps_quality_coverage_and_gap() -> None:
    t0 = datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC)
    # Cobertura 0..4s, hueco de 6s (4..10), cobertura 10..12s -> video 12s
    pts = [
        GpsPoint(t0 + timedelta(seconds=s), -31.42 + s * 0.0001, -64.18, 40.0, 0.0)
        for s in (0, 1, 2, 3, 4, 10, 11, 12)
    ]
    stats = compute_gps_quality(
        pts, t0, duration_seconds=12.0, offset_seconds=0.0, max_gap_seconds=5.0
    )
    assert stats["gps_coverage_pct"] == pytest.approx(50.0, abs=1.0)
    assert stats["max_gps_gap_seconds"] == pytest.approx(6.0, abs=0.1)


def test_gpx_out_of_time_range_reports_warning_and_suggested_offset() -> None:
    # GPX grabado el 27 de mayo de 2025; video grabado el 9 de diciembre de 2026
    gpx_start = datetime(2025, 5, 27, 17, 0, 0, tzinfo=UTC)
    pts = [
        GpsPoint(gpx_start + timedelta(seconds=s), -31.57 + s * 0.0001, -64.58, 50.0, 0.0)
        for s in range(0, 61)
    ]
    video_recorded_at = datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC)

    sync = assess_gps_sync(pts, video_recorded_at, duration_seconds=60.0)
    assert sync.sync_status == "no_overlap"
    assert sync.warning == "El GPX no coincide con el horario del video"
    assert sync.effective_video_start_utc is None
    assert sync.gps_coverage_pct == 0.0
    assert sync.video_start_iso == "2026-12-09T12:00:00Z"
    assert sync.video_end_iso == "2026-12-09T12:01:00Z"
    assert sync.gpx_start_iso == "2025-05-27T17:00:00Z"
    assert sync.gpx_end_iso == "2025-05-27T17:01:00Z"
    assert sync.suggested_offset_seconds == pytest.approx(
        (gpx_start - video_recorded_at).total_seconds(), abs=0.2
    )


def test_partial_overlap_and_missing_creation_time_anchoring() -> None:
    gpx_start = datetime(2025, 5, 27, 17, 0, 0, tzinfo=UTC)
    pts = [
        GpsPoint(gpx_start + timedelta(seconds=s), -31.57 + s * 0.0001, -64.58, 50.0, 0.0)
        for s in range(0, 101)
    ]

    # Solapamiento completo (video 100% cubierto por el GPX)
    aligned = assess_gps_sync(pts, gpx_start, duration_seconds=100.0)
    assert aligned.sync_status == "aligned"
    assert aligned.warning is None
    assert aligned.gps_coverage_pct == pytest.approx(100.0, abs=0.5)
    assert aligned.effective_video_start_utc == gpx_start

    # Solapamiento parcial (video empieza en t=+60s por 100s -> 40% cubierto)
    partial = assess_gps_sync(
        pts, gpx_start + timedelta(seconds=60), duration_seconds=100.0
    )
    assert partial.sync_status == "partial_overlap"
    assert partial.warning is not None and "Solapamiento parcial" in partial.warning
    assert partial.gps_coverage_pct == pytest.approx(40.0, abs=1.0)

    # Video sin fecha embebida se alinea a inicio del GPX con confianza C
    anchored = assess_gps_sync(pts, None, duration_seconds=80.0)
    assert anchored.sync_status == "anchored_no_video_timestamp"
    assert anchored.anchored_without_video_clock is True
    assert anchored.effective_video_start_utc == gpx_start
    assert anchored.gps_coverage_pct == pytest.approx(100.0, abs=1.0)


def test_chainage_and_confidence_never_A() -> None:
    assert compute_position_confidence(True, 1.0) == "B"
    assert compute_position_confidence(True, 1.0, anchored_without_video_clock=True) == "C"
    assert compute_position_confidence(True, 4.0) == "C"
    assert compute_position_confidence(False, None) == "none"
    assert compute_position_confidence(True, 0.0) != "A"

    assert estimate_chainage_km(10.0, 20.0, 1500.0, "ascendente") == 11.5
    assert estimate_chainage_km(20.0, 10.0, 1500.0, "descendente") == 18.5
    assert estimate_chainage_km(None, None, 1500.0) is None


def test_distance_along_track_and_wkt() -> None:
    t0 = datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC)
    pts = [
        GpsPoint(t0, -31.4200, -64.1880, 50.0, 0.0),
        GpsPoint(t0 + timedelta(seconds=1), -31.4190, -64.1880, 50.0, 0.0),
    ]
    wkt = build_linestring_wkt(pts)
    assert wkt is not None and wkt.startswith("LINESTRING(")
    expected_m = haversine_meters(-31.4200, -64.1880, -31.4190, -64.1880)
    pos = interpolate_position(pts, t0 + timedelta(seconds=1), max_gap_seconds=10.0)
    assert pos is not None
    assert distance_along_track_meters(pts, t0, pos) == pytest.approx(expected_m, abs=1.0)
