from __future__ import annotations

import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path

import cv2
import numpy as np
import pytest

from vial_worker.media import (
    extract_frames_at_timestamps,
    parse_media_timestamp,
    probe_video,
    probe_video_frame_timestamps,
)
from vial_worker.quality import (
    downsample_gray_for_motion,
    evaluate_frame_quality,
    is_visually_stopped,
)

HAS_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def _run_ffmpeg(args: list[str]) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-v", "error", "-y", *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        pytest.fail(f"ffmpeg falló: {proc.stderr}")


def _ffmpeg_has_encoder(name: str) -> bool:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-encoders"],
        capture_output=True,
        text=True,
        check=False,
    )
    return name in proc.stdout


def test_parse_media_timestamp_timezone() -> None:
    dt = parse_media_timestamp("2026-12-09T11:15:30-0300")
    assert dt == datetime(2026, 12, 9, 14, 15, 30, tzinfo=UTC)
    assert parse_media_timestamp("2026-12-09T14:15:30Z") == dt
    assert parse_media_timestamp(None) is None


@pytest.mark.skipif(not HAS_FFMPEG, reason="ffmpeg/ffprobe no instalado")
def test_probe_video_quicktime_creationdate_and_hevc_mov(tmp_path: Path) -> None:
    codec = "libx265" if _ffmpeg_has_encoder("libx265") else "libx264"
    mov_path = tmp_path / "iphone_test.mov"
    _run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x180:rate=30:duration=2",
            "-c:v",
            codec,
            "-movflags",
            "use_metadata_tags",
            "-metadata",
            "com.apple.quicktime.creationdate=2026-12-09T10:00:00-0300",
            "-metadata",
            "creation_time=2026-12-09T00:00:00Z",
            str(mov_path),
        ]
    )

    info = probe_video(mov_path)
    assert info.duration_seconds == pytest.approx(2.0, abs=0.2)
    assert info.width == 320
    assert info.height == 180
    assert info.rotation_degrees == 0
    # Prioriza com.apple.quicktime.creationdate sobre creation_time
    assert info.recorded_at == datetime(2026, 12, 9, 13, 0, 0, tzinfo=UTC)


@pytest.mark.skipif(not HAS_FFMPEG, reason="ffmpeg/ffprobe no instalado")
def test_rotation_metadata_produces_upright_evidence_frames(tmp_path: Path) -> None:
    base_path = tmp_path / "base.mov"
    vid_path = tmp_path / "rotated.mov"
    _run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x180:rate=10:duration=2",
            "-c:v",
            "libx264",
            str(base_path),
        ]
    )
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-display_rotation",
            "90",
            "-i",
            str(base_path),
            "-c",
            "copy",
            str(vid_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        # Respaldo para versiones antiguas de ffmpeg (< 5.1)
        _run_ffmpeg(
            [
                "-i",
                str(base_path),
                "-c",
                "copy",
                "-metadata:s:v:0",
                "rotate=90",
                str(vid_path),
            ]
        )

    info = probe_video(vid_path)
    assert info.rotation_degrees in (90, 270)
    assert info.width == 180
    assert info.height == 320

    pts = probe_video_frame_timestamps(vid_path, 0.0, 2.0)
    assert len(pts) >= 5
    frames = extract_frames_at_timestamps(vid_path, [pts[0], pts[-1]], tmp_path / "out")
    assert len(frames) == 2

    img = cv2.imread(str(frames[0].path))
    assert img is not None
    # El JPEG extraído queda derecho (vertical 320 alto x 180 ancho)
    assert img.shape[0] == 320
    assert img.shape[1] == 180


@pytest.mark.skipif(not HAS_FFMPEG, reason="ffmpeg/ffprobe no instalado")
def test_vfr_timestamps_matched_by_real_pts(tmp_path: Path) -> None:
    # Concatena tramo de 2 fps (2s) con tramo de 10 fps (2s) para forzar video VFR real.
    p1 = tmp_path / "p1.mp4"
    p2 = tmp_path / "p2.mp4"
    vfr_vid = tmp_path / "vfr.mp4"
    _run_ffmpeg(
        ["-f", "lavfi", "-i", "testsrc=size=160x120:rate=2:duration=2", "-c:v", "libx264", str(p1)]
    )
    _run_ffmpeg(
        ["-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=2", "-c:v", "libx264", str(p2)]
    )

    concat_list = tmp_path / "list.txt"
    concat_list.write_text(f"file '{p1}'\nfile '{p2}'\n", encoding="utf-8")
    _run_ffmpeg(["-f", "concat", "-safe", "0", "-i", str(concat_list), "-c", "copy", str(vfr_vid)])

    pts = probe_video_frame_timestamps(vfr_vid, 0.0, 4.5)
    # En p1 (0..2s) hay ~4 frames (0.0, 0.5, 1.0, 1.5); en p2 hay ~20 frames cada 0.1s.
    assert any(abs(t - 0.5) < 0.05 for t in pts)
    assert any(abs(t - 2.3) < 0.05 for t in pts)

    target_late = next(t for t in pts if abs(t - 2.3) < 0.05)
    extracted = extract_frames_at_timestamps(vfr_vid, [pts[0], target_late], tmp_path / "vfr_out")
    assert len(extracted) == 2
    assert extracted[1].pts_seconds == pytest.approx(target_late, abs=0.01)


def test_quality_filters_blur_exposure_and_visual_motion() -> None:
    # Textura nítida con tablero de alto contraste
    sharp = np.zeros((240, 320, 3), dtype=np.uint8)
    for y in range(0, 240, 16):
        for x in range(0, 320, 16):
            if ((x // 16) + (y // 16)) % 2 == 0:
                sharp[y : y + 16, x : x + 16] = 200
            else:
                sharp[y : y + 16, x : x + 16] = 40

    res_sharp = evaluate_frame_quality(sharp)
    assert res_sharp.discard_reason is None
    assert res_sharp.blur_score > 100.0

    # Imagen muy borrosa
    blurred = cv2.GaussianBlur(sharp, (31, 31), 15.0)
    res_blur = evaluate_frame_quality(blurred, min_blur_variance=30.0)
    assert res_blur.discard_reason == "blur"

    # Imagen sobreexpuesta (blanca) y subexpuesta (oscura)
    over = np.full((240, 320, 3), 252, dtype=np.uint8)
    assert evaluate_frame_quality(over).discard_reason == "exposure"

    under = np.full((240, 320, 3), 8, dtype=np.uint8)
    assert evaluate_frame_quality(under).discard_reason == "exposure"

    # Vehículo detenido visualmente (cuadros idénticos) vs movimiento
    g1 = downsample_gray_for_motion(sharp)
    assert is_visually_stopped(g1, g1.copy(), threshold=2.0) is True
    shifted = np.roll(sharp, 12, axis=1)
    g2 = downsample_gray_for_motion(shifted)
    assert is_visually_stopped(g1, g2, threshold=2.0) is False
