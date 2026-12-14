from typing import Any

from pydantic import Field, SecretStr, field_validator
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

    # SOLO PARA PRUEBAS LOCALES: mantener apagado (0) por defecto y nunca configurar en la nube.
    simulate_step_delay_seconds: float = Field(default=0.0, ge=0.0)

    # Parámetros de extracción de fotogramas y GPS (Hito 1.3)
    sample_distance_meters: float = Field(default=3.0, gt=0.0)
    sample_interval_seconds_no_gps: float = Field(default=1.0, gt=0.0)
    stopped_speed_kmh: float = Field(default=3.0, ge=0.0)
    max_gps_gap_seconds: float = Field(default=10.0, gt=0.0)
    min_blur_variance: float = Field(default=30.0, ge=0.0)
    min_brightness_mean: float = Field(default=22.0, ge=0.0)
    max_brightness_mean: float = Field(default=225.0, le=255.0)
    max_overexposed_ratio: float = Field(default=0.35, ge=0.0, le=1.0)
    visual_stopped_mad_threshold: float = Field(default=2.0, ge=0.0)
    jpeg_quality: int = Field(default=95, ge=50, le=100)

    # Parámetros de detección y agrupamiento (Hito 1.4)
    model_path: str | None = None
    model_metadata_path: str | None = None
    model_confidence_threshold: float | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("model_confidence_threshold", mode="before")
    @classmethod
    def _empty_str_to_none(cls, value: Any) -> Any:
        if isinstance(value, str) and value.strip() == "":
            return None
        return value
    group_max_distance_meters: float = Field(default=12.0, ge=0.0)
    group_max_frame_gap: int = Field(default=2, ge=0)
    group_max_time_gap_ms: int = Field(default=5000, ge=0)
    # Auditoría A-07: largo máximo de una observación agrupada, medido desde su primer cuadro.
    group_max_length_meters: float = Field(default=25.0, gt=0.0)

    # Auditoría M-09: recolector de caché local por antigüedad y tamaño.
    cache_max_bytes: int = Field(default=50 * 1024**3, gt=0)
    cache_max_age_hours: float = Field(default=72.0, gt=0.0)

    # Referencia lineal y fuera de ruta (Hito 2.1)
    off_route_threshold_m: float = Field(default=30.0, gt=0.0)

    # Segmentación de pintura (Hito 2.3 + Método clásico HSV/Lab por defecto)
    model_path_paint: str | None = None
    model_metadata_path_paint: str | None = None
    paint_segment_length_m: int = Field(default=100, ge=10, le=1000)
    paint_roi_top_y_ratio: float = Field(default=0.56, ge=0.1, le=0.9)
    paint_roi_bottom_y_ratio: float = Field(default=0.96, ge=0.5, le=1.0)
    paint_roi_top_width_ratio: float = Field(default=0.44, ge=0.1, le=1.0)
    paint_roi_bottom_width_ratio: float = Field(default=0.92, ge=0.2, le=1.0)
    paint_white_delta_l: float = Field(default=22.0, ge=4.0, le=80.0)
    paint_white_max_sat: int = Field(default=62, ge=10, le=200)
    paint_yellow_min_b: int = Field(default=146, ge=128, le=220)
    paint_yellow_min_sat: int = Field(default=72, ge=15, le=200)

    # Mojones de referencia y video rotulado derivado
    chainage_factor_tolerance: float = Field(default=0.05, gt=0.0, lt=0.5)
    route_milestone_diff_threshold_m: float = Field(default=50.0, gt=0.0)
    video_label_crf: int = Field(default=22, ge=14, le=35)
    video_label_preset: str = "veryfast"
    video_label_max_width: int = Field(default=1920, ge=640, le=3840)
