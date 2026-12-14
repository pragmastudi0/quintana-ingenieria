"""Video rotulado a pedido (pantalla del operador, 2026-12-10).

Antes, validate_video encolaba siempre render_labeled_video. Ahora el video rotulado se genera
solo cuando alguien toca «Generar video rotulado» (RPC request_labeled_video).
"""

from __future__ import annotations

import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from vial_worker import handlers
from vial_worker.config import WorkerSettings
from vial_worker.media import VideoProbeInfo
from vial_worker.queue import VideoRecord


class _ValidateQueue:
    def __init__(self, video: VideoRecord) -> None:
        self.video = video
        self.completed: list[dict[str, Any]] = []

    def get_video_record(self, _video_id: Any) -> VideoRecord:
        return self.video

    def record_video_sha256(self, _video_id: Any, sha: str) -> str:
        return sha

    def list_survey_videos(self, _survey_id: Any) -> list[VideoRecord]:
        return [self.video]

    def update_video_probe_metadata(self, *_a: Any, **_k: Any) -> None:
        return None

    def complete_job(self, job_id: Any, worker_id: str, **kw: Any) -> None:
        self.completed.append({"job_id": job_id, **kw})


def test_validate_video_does_not_enqueue_labeled_video(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    video = VideoRecord(
        id=uuid.uuid4(),
        org_id=uuid.uuid4(),
        survey_id=uuid.uuid4(),
        chapter_index=1,
        time_offset_seconds=0.0,
        storage_bucket="survey-videos",
        storage_path="org/survey/vid/IMG_0001.MOV",
        original_filename="IMG_0001.MOV",
        sha256=None,
        duration_seconds=120.0,
    )
    sha = "a" * 64
    monkeypatch.setattr(
        handlers,
        "download_and_hash_video",
        lambda **_k: SimpleNamespace(path=tmp_path / "v.mov", sha256=sha, cache_hit=False),
    )
    monkeypatch.setattr(
        handlers,
        "probe_video",
        lambda _p: VideoProbeInfo(
            duration_seconds=120.0,
            width=1920,
            height=1080,
            raw_width=1920,
            raw_height=1080,
            fps=30.0,
            codec="hevc",
            rotation_degrees=0,
            is_vfr=False,
            has_gpmf_stream=False,
            gpmf_stream_index=None,
            recorded_at=None,
        ),
    )
    settings = WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        worker_id="w-labeled",
        worker_cache_dir=str(tmp_path),
        simulate_step_delay_seconds=0,
    )
    queue = _ValidateQueue(video)
    job = {"id": uuid.uuid4(), "run_id": uuid.uuid4(), "video_id": video.id}

    handlers.handle_validate_video(job, queue, settings, lambda: False)  # type: ignore[arg-type]

    assert len(queue.completed) == 1
    next_types = [j["job_type"] for j in queue.completed[0]["next_jobs"]]
    assert "render_labeled_video" not in next_types
    assert next_types and all(t == "extract_frames" for t in next_types)
