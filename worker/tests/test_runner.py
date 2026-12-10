from __future__ import annotations

import logging
import uuid
from unittest.mock import MagicMock

import pytest

from vial_worker.config import WorkerSettings
from vial_worker.detector import InvalidModelMetadataError
from vial_worker.runner import WorkerRunner, compute_db_retry_backoff_seconds
from vial_worker.storage import NonRecoverableStorageError


def _make_settings(tmp_path) -> WorkerSettings:
    return WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        worker_id="w-test",
        worker_cache_dir=str(tmp_path),
        poll_interval_seconds=2,
        heartbeat_interval_seconds=10,
    )


def test_db_retry_backoff_doubles_up_to_60s_without_log_spam(tmp_path, caplog) -> None:
    assert [compute_db_retry_backoff_seconds(i) for i in range(1, 9)] == [
        2,
        4,
        8,
        16,
        32,
        60,
        60,
        60,
    ]

    queue = MagicMock()
    queue.claim_next_job.side_effect = RuntimeError("connection refused")
    runner = WorkerRunner(_make_settings(tmp_path), queue=queue)

    with caplog.at_level(logging.INFO):
        waits = [runner.poll_cycle() for _ in range(12)]

        assert waits == [2.0, 4.0, 8.0, 16.0, 32.0, 60.0, 60.0, 60.0, 60.0, 60.0, 60.0, 60.0]
        # Intentos 7, 8, 9 se suprimen; el 10 sí se registra (sin inundar logs)
        error_records = [r for r in caplog.records if r.levelno >= logging.ERROR]
        assert len(error_records) == 7

        # Al recuperar conexión, reinicia contador y avisa una sola vez
        queue.claim_next_job.side_effect = None
        queue.claim_next_job.return_value = None
        wait_after_recovery = runner.poll_cycle()

    assert wait_after_recovery == 2.0
    assert runner._db_error_streak == 0
    assert any("restablecida" in r.message for r in caplog.records)


def test_non_recoverable_storage_error_fails_immediately_without_retries(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    queue = MagicMock()
    job_id = str(uuid.uuid4())
    run_id = str(uuid.uuid4())
    video_id = str(uuid.uuid4())
    queue.claim_next_job.return_value = {
        "id": job_id,
        "run_id": run_id,
        "video_id": video_id,
        "org_id": str(uuid.uuid4()),
        "job_type": "validate_video",
        "segment_index": 0,
    }

    def boom(*_args, **_kwargs):
        raise NonRecoverableStorageError("Archivo no encontrado: HTTP 404")

    monkeypatch.setattr("vial_worker.runner.dispatch_job", boom)
    runner = WorkerRunner(_make_settings(tmp_path), queue=queue)

    assert runner.process_one() is True
    queue.fail_job.assert_called_once_with(
        job_id,
        "w-test",
        "Archivo no encontrado: HTTP 404",
        base_backoff_seconds=0,
        non_recoverable=True,
    )


def test_invalid_model_metadata_error_fails_immediately_without_retries(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    queue = MagicMock()
    job_id = str(uuid.uuid4())
    run_id = str(uuid.uuid4())
    video_id = str(uuid.uuid4())
    queue.claim_next_job.return_value = {
        "id": job_id,
        "run_id": run_id,
        "video_id": video_id,
        "org_id": str(uuid.uuid4()),
        "job_type": "detect_defects",
        "segment_index": 0,
    }

    def boom(*_args, **_kwargs):
        raise InvalidModelMetadataError("Orden de clases inválido en JSON")

    monkeypatch.setattr("vial_worker.runner.dispatch_job", boom)
    runner = WorkerRunner(_make_settings(tmp_path), queue=queue)

    assert runner.process_one() is True
    queue.fail_job.assert_called_once_with(
        job_id,
        "w-test",
        "Orden de clases inválido en JSON",
        base_backoff_seconds=0,
        non_recoverable=True,
    )
