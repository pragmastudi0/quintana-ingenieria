import pytest
from pydantic import ValidationError

from vial_worker.config import WorkerSettings
from vial_worker.main import main


def test_worker_settings_requires_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)

    with pytest.raises(ValidationError):
        WorkerSettings(_env_file=None)


def test_worker_settings_masks_secrets_and_applies_defaults() -> None:
    settings = WorkerSettings(
        _env_file=None,
        supabase_url="https://example.supabase.co",
        supabase_service_role_key="super-secret-service-key",
        database_url="postgresql://postgres:secret@localhost:5432/postgres",
    )

    assert settings.worker_id == "local-cpu-1"
    assert settings.worker_cache_dir == "/tmp/vial-worker-cache"
    assert settings.poll_interval_seconds == 5
    assert settings.lease_seconds == 60
    assert settings.segment_duration_seconds == 120
    assert "super-secret-service-key" not in repr(settings)
    assert "secret@localhost" not in repr(settings)


def test_main_check_succeeds_with_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "secret-key")
    monkeypatch.setenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/postgres")
    assert main(["--check"]) == 0
