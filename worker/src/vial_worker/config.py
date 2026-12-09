from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class WorkerSettings(BaseSettings):
    """Configuración del worker cargada desde variables de entorno."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    supabase_url: str
    supabase_service_role_key: SecretStr
    database_url: SecretStr
    worker_id: str = "local-cpu-1"
    worker_cache_dir: str = "/tmp/vial-worker-cache"
    poll_interval_seconds: int = 5
    lease_seconds: int = 60
    heartbeat_interval_seconds: int = 15
    segment_duration_seconds: int = 120
    backoff_base_seconds: int = 30
    simulate_step_delay_seconds: float = 0.0
