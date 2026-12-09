import math
from dataclasses import dataclass


@dataclass(frozen=True)
class TimeSegment:
    """Tramo temporal de un video para procesamiento e idempotencia por segmento."""

    index: int
    start_seconds: float
    end_seconds: float | None


def build_time_segments(
    duration_seconds: float | None,
    segment_duration_seconds: int = 120,
) -> list[TimeSegment]:
    """Divide la duración total en tramos de N segundos (2 min por defecto)."""
    if segment_duration_seconds <= 0:
        raise ValueError("segment_duration_seconds debe ser positivo")

    if duration_seconds is None or duration_seconds <= 0:
        return [TimeSegment(index=0, start_seconds=0.0, end_seconds=None)]

    total_segments = max(1, math.ceil(duration_seconds / segment_duration_seconds))
    segments: list[TimeSegment] = []
    for idx in range(total_segments):
        start = float(idx * segment_duration_seconds)
        end = min(float(duration_seconds), float((idx + 1) * segment_duration_seconds))
        segments.append(
            TimeSegment(
                index=idx,
                start_seconds=round(start, 3),
                end_seconds=round(end, 3),
            )
        )
    return segments
