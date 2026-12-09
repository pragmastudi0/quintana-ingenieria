from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from vial_worker.detector import Detection
from vial_worker.gps import haversine_meters


@dataclass(frozen=True)
class FrameDetectionInput:
    frame_id: UUID
    frame_index: int
    timestamp_ms: int
    survey_timestamp_ms: int
    storage_path: str
    sha256: str
    width: int
    height: int
    lat: float | None
    lon: float | None
    chainage_km: float | None
    chainage_is_estimated: bool
    position_confidence: str
    captured_at: datetime | None
    blur_score: float
    detections: list[Detection]


@dataclass(frozen=True)
class GroupedObservation:
    representative_frame: FrameDetectionInput
    detection: Detection
    grouped_frames_count: int
    frame_ids: tuple[UUID, ...]


@dataclass
class _ActiveCluster:
    class_code: str
    last_seq_pos: int
    last_timestamp_ms: int
    last_lat: float | None
    last_lon: float | None
    best_frame: FrameDetectionInput
    best_detection: Detection
    frame_ids: list[UUID]


def _is_better_evidence(
    cand_det: Detection,
    cand_frame: FrameDetectionInput,
    cur_det: Detection,
    cur_frame: FrameDetectionInput,
) -> bool:
    if cand_det.confidence != cur_det.confidence:
        return cand_det.confidence > cur_det.confidence
    if cand_frame.blur_score != cur_frame.blur_score:
        return cand_frame.blur_score > cur_frame.blur_score
    return cand_frame.timestamp_ms < cur_frame.timestamp_ms


def group_consecutive_detections(
    frames: list[FrameDetectionInput],
    *,
    max_distance_m: float = 12.0,
    max_frame_gap: int = 2,
    max_time_gap_ms: int = 5000,
) -> list[GroupedObservation]:
    """Agrupa detecciones repetidas del mismo deterioro en fotogramas cercanos."""
    ordered = sorted(frames, key=lambda f: f.timestamp_ms)
    active_by_class: dict[str, _ActiveCluster] = {}
    finished: list[_ActiveCluster] = []

    def _matches(cluster: _ActiveCluster, seq_pos: int, frame: FrameDetectionInput) -> bool:
        if seq_pos - cluster.last_seq_pos > max_frame_gap:
            return False
        if frame.timestamp_ms - cluster.last_timestamp_ms > max_time_gap_ms:
            return False
        if (
            cluster.last_lat is not None
            and cluster.last_lon is not None
            and frame.lat is not None
            and frame.lon is not None
        ):
            dist = haversine_meters(cluster.last_lat, cluster.last_lon, frame.lat, frame.lon)
            if dist > max_distance_m:
                return False
        return True

    for seq_pos, frame in enumerate(ordered):
        for det in frame.detections:
            cluster = active_by_class.get(det.class_code)
            if cluster is not None and _matches(cluster, seq_pos, frame):
                cluster.last_seq_pos = seq_pos
                cluster.last_timestamp_ms = frame.timestamp_ms
                if frame.lat is not None and frame.lon is not None:
                    cluster.last_lat = frame.lat
                    cluster.last_lon = frame.lon
                if frame.frame_id not in cluster.frame_ids:
                    cluster.frame_ids.append(frame.frame_id)
                if _is_better_evidence(det, frame, cluster.best_detection, cluster.best_frame):
                    cluster.best_frame = frame
                    cluster.best_detection = det
            else:
                if cluster is not None:
                    finished.append(cluster)
                active_by_class[det.class_code] = _ActiveCluster(
                    class_code=det.class_code,
                    last_seq_pos=seq_pos,
                    last_timestamp_ms=frame.timestamp_ms,
                    last_lat=frame.lat,
                    last_lon=frame.lon,
                    best_frame=frame,
                    best_detection=det,
                    frame_ids=[frame.frame_id],
                )

    finished.extend(active_by_class.values())
    finished.sort(key=lambda c: (c.best_frame.timestamp_ms, c.class_code))

    return [
        GroupedObservation(
            representative_frame=c.best_frame,
            detection=c.best_detection,
            grouped_frames_count=len(c.frame_ids),
            frame_ids=tuple(c.frame_ids),
        )
        for c in finished
    ]


def detection_bbox_json(det: Detection) -> dict[str, Any]:
    x1, y1, x2, y2 = det.bbox_xyxy
    return {
        "x1": int(x1),
        "y1": int(y1),
        "x2": int(x2),
        "y2": int(y2),
        "x": int(x1),
        "y": int(y1),
        "w": max(1, int(x2 - x1)),
        "h": max(1, int(y2 - y1)),
    }
