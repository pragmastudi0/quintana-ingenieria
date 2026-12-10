"""Auditoría 2026-12-10 — Tanda 2 (progresivas y GPS).

A-04: el instante del mojón se ancla al video de la calibración y vale para todos los capítulos.
A-09: el origen de la traza (track_origin) incluye gps_time_offset_seconds.
M-07: con 2 mojones se usa la pendiente con signo de los datos.
M-08: el ruido GPS con el vehículo detenido no acumula distancia.
B-07: márgenes y tolerancias únicos entre Python y TS (casos en testdata/chainage_parity.json);
      falla si falta la duración del video.
"""

from __future__ import annotations

import json
import statistics
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from vial_worker.chainage import (
    GpxTrackIndex,
    MilestoneInput,
    calibrate_chainage,
    evaluate_chainage_at_timestamp,
)
from vial_worker.gps import (
    GpsPoint,
    assess_gps_sync,
    distance_along_track_meters,
    interpolate_position,
    parse_gpx,
)
from vial_worker.handlers import _resolve_active_calibration
from vial_worker.queue import SurveyRecord, VideoRecord

DEG_PER_M = 1.0 / 111_194.9
FIXTURE = json.loads(
    (Path(__file__).resolve().parents[2] / "testdata" / "chainage_parity.json").read_text()
)


def _north_track(t0: datetime, seconds: int, speed_mps: float = 20.0) -> list[GpsPoint]:
    return [
        GpsPoint(
            timestamp_utc=t0 + timedelta(seconds=s),
            lat=-31.42 + s * speed_mps * DEG_PER_M,
            lon=-64.188,
            speed_kmh=speed_mps * 3.6,
            heading_deg=0.0,
        )
        for s in range(seconds + 1)
    ]


def _video(vid: uuid.UUID, chapter: int, recorded_at: datetime, offset_s: float) -> VideoRecord:
    return VideoRecord(
        id=vid,
        org_id=uuid.UUID(int=1),
        survey_id=uuid.UUID(int=2),
        chapter_index=chapter,
        time_offset_seconds=offset_s,
        storage_bucket="survey-videos",
        storage_path=f"o/s/{vid}.mp4",
        original_filename=f"GX0{chapter}.MP4",
        sha256="a" * 64,
        duration_seconds=600.0,
        recorded_at=recorded_at,
    )


def _survey(offset_s: float = 0.0) -> SurveyRecord:
    return SurveyRecord(
        id=uuid.UUID(int=2),
        org_id=uuid.UUID(int=1),
        km_from=None,
        km_to=None,
        direction="ascendente",
        gps_source="gpx",
        external_gps_path="o/s/gpx/x.gpx",
        gps_time_offset_seconds=offset_s,
        quality_config={},
    )


class _CalQueue:
    def __init__(self, cal_row: dict[str, Any]) -> None:
        self.cal_row = cal_row

    def get_active_chainage_calibration(self, _survey_id: Any) -> dict[str, Any]:
        return self.cal_row

    def update_calibration_analysis(self, *_a: Any, **_k: Any) -> None:
        return None

    def log_event(self, **_k: Any) -> None:
        return None


_SETTINGS = SimpleNamespace(
    chainage_factor_tolerance=0.05,
    route_milestone_diff_threshold_m=50.0,
    max_gps_gap_seconds=10.0,
)


def test_a04_milestone_is_anchored_to_calibration_video_for_every_chapter() -> None:
    t0 = datetime(2026, 8, 1, 13, 0, 0, tzinfo=UTC)
    gps = _north_track(t0, 1500)
    ch1 = _video(uuid.uuid4(), 1, t0, 0.0)
    ch2 = _video(uuid.uuid4(), 2, t0 + timedelta(minutes=10), 600.0)
    cal_row = {
        "id": uuid.uuid4(),
        "video_id": ch1.id,
        "version": 1,
        "direction": "ascendente",
        "factor_tolerance": 0.05,
        "route_diff_threshold_m": 50.0,
        "milestones": [
            {"slot": "A", "km": 10.0, "method": "video_time", "video_time_seconds": 60.0,
             "ahead_offset_meters": 0.0, "lat": None, "lon": None},
        ],
    }
    target = t0 + timedelta(minutes=11, seconds=40)
    # Mojón A en 13:01:00 → a las 13:11:40 se recorrieron 640 s × 20 m/s = 12,8 km.
    expected_km = 10.0 + 12.8

    for current in (ch1, ch2):
        sync = assess_gps_sync(
            gps, current.recorded_at, 600.0, chapter_offset_seconds=current.time_offset_seconds
        )
        gpx_index, cal_res, _ = _resolve_active_calibration(
            queue=_CalQueue(cal_row),  # type: ignore[arg-type]
            survey=_survey(),
            gps_points=gps,
            sync_effective_start=sync.effective_video_start_utc,
            sync_assumed_start=sync.anchored_without_video_clock,
            settings=_SETTINGS,  # type: ignore[arg-type]
            chapters=[ch1, ch2],
        )
        assert gpx_index is not None and cal_res is not None
        ev = evaluate_chainage_at_timestamp(gpx_index, cal_res, target)
        assert ev.chainage_km == pytest.approx(expected_km, abs=0.01), (
            f"capítulo {current.chapter_index}: {ev.chainage_km}"
        )


def test_a09_track_origin_includes_gps_time_offset() -> None:
    from vial_worker.handlers import _survey_track_origin_utc

    # Reloj de la cámara 3 h adelantado; el desfase configurado lo corrige (−10800 s).
    gps_t0 = datetime(2026, 8, 1, 10, 0, 0, tzinfo=UTC)
    gps = _north_track(gps_t0, 300)
    camera_start = gps_t0 + timedelta(hours=3)
    offset = -10800.0
    sync = assess_gps_sync(gps, camera_start, 300.0, offset_seconds=offset)
    origin = _survey_track_origin_utc(
        camera_start, gps_points=gps, sync=sync, offset_seconds=offset
    )
    assert origin is not None
    for pts in (0.0, 60.0, 120.0, 240.0):
        captured = camera_start + timedelta(seconds=pts + offset)
        pos = interpolate_position(gps, captured)
        assert pos is not None
        cum = distance_along_track_meters(gps, origin, pos)
        assert cum == pytest.approx(pts * 20.0, abs=1.0), f"pts={pts}: {cum}"


def test_m07_two_milestones_use_signed_slope_from_data() -> None:
    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    track = GpxTrackIndex(_north_track(t0, 120))
    cal = calibrate_chainage(
        track,
        [
            MilestoneInput(slot="A", km=10.0, method="video_time", video_time_seconds=10.0),
            MilestoneInput(slot="B", km=9.0, method="video_time", video_time_seconds=60.0),
        ],
        direction="ascendente",
        effective_video_start_utc=t0,
    )
    ev_b = evaluate_chainage_at_timestamp(track, cal, t0 + timedelta(seconds=60))
    assert ev_b.chainage_km == pytest.approx(9.0, abs=0.002)
    ev_mid = evaluate_chainage_at_timestamp(track, cal, t0 + timedelta(seconds=35))
    assert ev_mid.chainage_km == pytest.approx(9.5, abs=0.002)
    assert any("sentido" in w for w in cal.warnings)


def _fixture_points(rows: list[list[float]]) -> list[GpsPoint]:
    t0 = datetime.fromisoformat(FIXTURE["t0"].replace("Z", "+00:00"))
    return [
        GpsPoint(timestamp_utc=t0 + timedelta(seconds=r[0]), lat=r[1], lon=r[2])
        for r in rows
    ]


def _gpx_xml(rows: list[list[float]]) -> str:
    t0 = datetime.fromisoformat(FIXTURE["t0"].replace("Z", "+00:00"))
    trkpts = "".join(
        f'<trkpt lat="{r[1]}" lon="{r[2]}"><time>'
        f"{(t0 + timedelta(seconds=r[0])).strftime('%Y-%m-%dT%H:%M:%SZ')}</time></trkpt>"
        for r in rows
    )
    return f'<?xml version="1.0"?><gpx><trk><trkseg>{trkpts}</trkseg></trk></gpx>'


def test_m08_stopped_noise_does_not_accumulate_distance() -> None:
    stopped = FIXTURE["stopped_track"]
    pts = _fixture_points(stopped["points"])
    expected = stopped["expected_length_m"]
    tol = stopped["tolerance_m"]

    assert GpxTrackIndex(pts).total_length_m == pytest.approx(expected, abs=tol)

    last = interpolate_position(pts, pts[-1].timestamp_utc)
    assert last is not None
    assert distance_along_track_meters(pts, pts[0].timestamp_utc, last) == pytest.approx(
        expected, abs=tol
    )

    parsed = parse_gpx(_gpx_xml(stopped["points"]))
    t_stop = pts[0].timestamp_utc + timedelta(seconds=stopped["stopped_until_t"])
    stop_speeds = [p.speed_kmh or 0.0 for p in parsed if p.timestamp_utc < t_stop]
    assert statistics.median(stop_speeds) < 3.0


def test_b07_sampling_margins_match_shared_cases() -> None:
    pts = _fixture_points(FIXTURE["points"])
    track = GpxTrackIndex(pts)
    t0 = pts[0].timestamp_utc
    gap = float(FIXTURE["max_gap_seconds"])
    tol = float(FIXTURE["tolerance_m"])
    for case in FIXTURE["samples"]:
        when = t0 + timedelta(seconds=case["t"])
        sampled = track.sample_at_time(when, max_gap_seconds=gap)
        interp = interpolate_position(pts, when, max_gap_seconds=gap)
        frame_expected = case.get("frame_sampler", case["distance_m"])
        if case["distance_m"] is None:
            assert sampled is None, case["why"]
        else:
            assert sampled is not None, case["why"]
            assert sampled[0] == pytest.approx(case["distance_m"], abs=tol), case["why"]
        # El muestreo de fotogramas usa los mismos márgenes en los extremos.
        assert (interp is None) == (frame_expected is None), case["why"]


def test_b07_frame_exactly_at_milestone_is_not_extrapolated() -> None:
    pts = _fixture_points(FIXTURE["points"])
    track = GpxTrackIndex(pts)
    t0 = pts[0].timestamp_utc
    cal_fx = FIXTURE["calibration"]
    cal = calibrate_chainage(
        track,
        [
            MilestoneInput(slot=m["slot"], km=m["km"], method="video_time",
                           video_time_seconds=m["t"])
            for m in cal_fx["milestones"]
        ],
        direction=cal_fx["direction"],
        effective_video_start_utc=t0,
    )
    for case in cal_fx["evaluate"]:
        ev = evaluate_chainage_at_timestamp(track, cal, t0 + timedelta(seconds=case["t"]))
        assert ev.position_confidence == case["confidence"], case["why"]
        if "km" in case:
            assert ev.chainage_km == pytest.approx(case["km"], abs=0.001), case["why"]


def test_b07_missing_video_duration_fails_instead_of_processing_one_second() -> None:
    from vial_worker.handlers import _segment_bounds

    t0 = datetime(2026, 8, 1, 13, 0, 0, tzinfo=UTC)
    video = _video(uuid.uuid4(), 1, t0, 0.0)
    no_duration = VideoRecord(**{**video.__dict__, "duration_seconds": None})
    with pytest.raises(ValueError, match="duración"):
        _segment_bounds({"segment_start_seconds": 0, "segment_end_seconds": None}, no_duration)
    assert _segment_bounds({"segment_start_seconds": 0, "segment_end_seconds": None}, video) == (
        0.0,
        600.0,
    )
