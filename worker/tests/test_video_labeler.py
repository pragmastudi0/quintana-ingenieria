from __future__ import annotations

import hashlib
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

from vial_worker.chainage import GpxTrackIndex, MilestoneInput, calibrate_chainage
from vial_worker.gps import GpsPoint
from vial_worker.media import probe_video
from vial_worker.video_labeler import generate_chainage_ass, render_labeled_video


def _track_points(
    start_utc: datetime, num_seconds: int = 8, speed_mps: float = 150.0
) -> list[GpsPoint]:
    deg_per_m = 1.0 / 111_194.9
    return [
        GpsPoint(
            timestamp_utc=start_utc + timedelta(seconds=s),
            lat=-31.42 + s * speed_mps * deg_per_m,
            lon=-64.188,
            speed_kmh=speed_mps * 3.6,
            heading_deg=0.0,
        )
        for s in range(num_seconds + 1)
    ]


def test_generate_chainage_ass_formats_hud_km_banner_footer_and_no_gps() -> None:
    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    # 150 m/s en 8 s recorre 1.2 km -> desde km 12+600 a km 13+800 (cruza KM 13)
    pts = _track_points(t0, num_seconds=8, speed_mps=150.0)
    idx = GpxTrackIndex(pts)
    cal = calibrate_chainage(
        idx,
        [
            MilestoneInput(slot="A", km=12.600, method="video_time", video_time_seconds=0.0),
            MilestoneInput(slot="B", km=13.500, method="video_time", video_time_seconds=6.0),
        ],
        direction="ascendente",
        effective_video_start_utc=t0,
    )

    ass = generate_chainage_ass(
        duration_seconds=8.0,
        route_label="RP 34",
        direction="ascendente",
        source_sha256="abcdef0123456789" * 4,
        effective_video_start_utc=t0,
        gps_time_offset_seconds=0.0,
        gps_points=pts,
        calibration=cal,
    )
    assert "km 12+600" in ass
    assert "KM 13" in ass
    assert "Progresiva estimada – copia derivada – original SHA-256: abcdef0123456789" in ass

    ass_no_gps = generate_chainage_ass(
        duration_seconds=3.0,
        route_label="RP 34",
        direction="ascendente",
        source_sha256="9" * 64,
        effective_video_start_utc=None,
        gps_time_offset_seconds=0.0,
        gps_points=[],
    )
    assert "Sin posición GPS" in ass_no_gps


def test_render_labeled_video_single_pass_keeps_original_intact(tmp_path: Path) -> None:
    orig_path = tmp_path / "original.mp4"
    out_path = tmp_path / "derived_labeled.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=1280x720:rate=10:duration=2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(orig_path),
        ],
        check=True,
        capture_output=True,
    )
    orig_sha_before = hashlib.sha256(orig_path.read_bytes()).hexdigest()

    t0 = datetime(2026, 8, 1, 14, 0, 0, tzinfo=UTC)
    pts = _track_points(t0, num_seconds=3, speed_mps=20.0)
    ass = generate_chainage_ass(
        duration_seconds=2.0,
        route_label="RP 34",
        direction="ascendente",
        source_sha256=orig_sha_before,
        effective_video_start_utc=t0,
        gps_time_offset_seconds=0.0,
        gps_points=pts,
        km_from=12.0,
        km_to=12.1,
    )
    progress_seen: list[int] = []
    res = render_labeled_video(
        input_path=orig_path,
        output_path=out_path,
        ass_content=ass,
        src_width=1280,
        src_height=720,
        duration_seconds=2.0,
        crf=22,
        preset="ultrafast",
        on_progress=progress_seen.append,
    )

    assert out_path.is_file()
    assert res.file_size_bytes > 0
    assert res.sha256 != orig_sha_before
    assert hashlib.sha256(orig_path.read_bytes()).hexdigest() == orig_sha_before
    assert progress_seen and progress_seen[-1] == 100

    probed = probe_video(out_path)
    assert probed.codec == "h264"
    assert probed.width == 1280 and probed.height == 720
