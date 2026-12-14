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


# Auditoría A-07: tope de largo de una observación agrupada, desde su primer fotograma.
GROUP_MAX_LENGTH_METERS = 25.0
# Asociación por posición de la caja (coordenadas normalizadas 0..1 del cuadro). Al avanzar el
# vehículo, un deterioro fijo en el pavimento baja en la imagen y se abre hacia los costados:
# se tolera poca subida y un corrimiento lateral que crece con lo que bajó.
_MAX_UPWARD_SHIFT = 0.03
_MAX_DOWNWARD_SHIFT = 0.40
_BASE_LATERAL_SHIFT = 0.10
_LATERAL_PER_DOWNWARD = 0.6


@dataclass(frozen=True)
class GroupedObservation:
    representative_frame: FrameDetectionInput
    detection: Detection
    grouped_frames_count: int
    frame_ids: tuple[UUID, ...]
    first_frame: FrameDetectionInput | None = None
    last_frame: FrameDetectionInput | None = None
    chainage_start_km: float | None = None
    chainage_end_km: float | None = None
    length_m: float | None = None


@dataclass
class _ActiveCluster:
    class_code: str
    last_seq_pos: int
    last_timestamp_ms: int
    last_lat: float | None
    last_lon: float | None
    last_cx: float
    last_cy: float
    first_frame: FrameDetectionInput
    last_frame: FrameDetectionInput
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


def _box_center(det: Detection, frame: FrameDetectionInput) -> tuple[float, float]:
    x1, y1, x2, y2 = det.bbox_xyxy
    w = float(frame.width or 1)
    h = float(frame.height or 1)
    return ((x1 + x2) / 2.0 / w, (y1 + y2) / 2.0 / h)


def _frame_distance_m(a: FrameDetectionInput, b: FrameDetectionInput) -> float | None:
    if a.lat is not None and a.lon is not None and b.lat is not None and b.lon is not None:
        return haversine_meters(a.lat, a.lon, b.lat, b.lon)
    if a.chainage_km is not None and b.chainage_km is not None:
        return abs(b.chainage_km - a.chainage_km) * 1000.0
    return None


def group_consecutive_detections(
    frames: list[FrameDetectionInput],
    *,
    max_distance_m: float = 12.0,
    max_frame_gap: int = 2,
    max_time_gap_ms: int = 5000,
    max_length_m: float = GROUP_MAX_LENGTH_METERS,
) -> list[GroupedObservation]:
    """Agrupa las detecciones repetidas del mismo deterioro a lo largo de la corrida.

    Auditoría A-07: puede haber varios grupos activos por clase; cada detección se asocia al
    grupo cuya última caja queda donde se espera que esté tras el avance del vehículo (misma
    clase, centro algo más abajo y poco corrido de lado). Un grupo nunca supera `max_length_m`
    desde su primer fotograma; en ese caso empieza otro. Cada grupo guarda km de inicio y fin.
    """
    ordered = sorted(frames, key=lambda f: f.timestamp_ms)
    active: list[_ActiveCluster] = []
    finished: list[_ActiveCluster] = []

    def _still_open(cluster: _ActiveCluster, seq_pos: int, frame: FrameDetectionInput) -> bool:
        if seq_pos - cluster.last_seq_pos > max_frame_gap:
            return False
        if frame.timestamp_ms - cluster.last_timestamp_ms > max_time_gap_ms:
            return False
        step = _frame_distance_m(cluster.last_frame, frame)
        return step is None or step <= max_distance_m

    def _cost(
        cluster: _ActiveCluster, cx: float, cy: float, frame: FrameDetectionInput
    ) -> float | None:
        dy = cy - cluster.last_cy
        if dy < -_MAX_UPWARD_SHIFT or dy > _MAX_DOWNWARD_SHIFT:
            return None
        dx = abs(cx - cluster.last_cx)
        if dx > _BASE_LATERAL_SHIFT + _LATERAL_PER_DOWNWARD * max(0.0, dy):
            return None
        length = _frame_distance_m(cluster.first_frame, frame)
        if length is not None and length > max_length_m:
            return None
        return dx + 0.5 * abs(dy)

    for seq_pos, frame in enumerate(ordered):
        still_active: list[_ActiveCluster] = []
        for cluster in active:
            (still_active if _still_open(cluster, seq_pos, frame) else finished).append(cluster)
        active = still_active

        centers = [_box_center(det, frame) for det in frame.detections]
        pairs: list[tuple[float, int, int]] = []
        for ci, cluster in enumerate(active):
            for di, det in enumerate(frame.detections):
                if det.class_code != cluster.class_code:
                    continue
                cost = _cost(cluster, centers[di][0], centers[di][1], frame)
                if cost is not None:
                    pairs.append((cost, ci, di))
        pairs.sort()

        used_clusters: set[int] = set()
        used_dets: set[int] = set()
        for _cost_value, ci, di in pairs:
            if ci in used_clusters or di in used_dets:
                continue
            used_clusters.add(ci)
            used_dets.add(di)
            cluster = active[ci]
            det = frame.detections[di]
            cluster.last_seq_pos = seq_pos
            cluster.last_timestamp_ms = frame.timestamp_ms
            cluster.last_cx, cluster.last_cy = centers[di]
            cluster.last_frame = frame
            if frame.lat is not None and frame.lon is not None:
                cluster.last_lat = frame.lat
                cluster.last_lon = frame.lon
            if frame.frame_id not in cluster.frame_ids:
                cluster.frame_ids.append(frame.frame_id)
            if _is_better_evidence(det, frame, cluster.best_detection, cluster.best_frame):
                cluster.best_frame = frame
                cluster.best_detection = det

        for di, det in enumerate(frame.detections):
            if di in used_dets:
                continue
            active.append(
                _ActiveCluster(
                    class_code=det.class_code,
                    last_seq_pos=seq_pos,
                    last_timestamp_ms=frame.timestamp_ms,
                    last_lat=frame.lat,
                    last_lon=frame.lon,
                    last_cx=centers[di][0],
                    last_cy=centers[di][1],
                    first_frame=frame,
                    last_frame=frame,
                    best_frame=frame,
                    best_detection=det,
                    frame_ids=[frame.frame_id],
                )
            )

    finished.extend(active)
    finished.sort(key=lambda c: (c.first_frame.timestamp_ms, c.class_code, c.last_cx))

    out: list[GroupedObservation] = []
    for c in finished:
        km_a, km_b = c.first_frame.chainage_km, c.last_frame.chainage_km
        if km_a is not None and km_b is not None:
            km_start, km_end = min(km_a, km_b), max(km_a, km_b)
        else:
            km_start = km_end = c.best_frame.chainage_km
        out.append(
            GroupedObservation(
                representative_frame=c.best_frame,
                detection=c.best_detection,
                grouped_frames_count=len(c.frame_ids),
                frame_ids=tuple(c.frame_ids),
                first_frame=c.first_frame,
                last_frame=c.last_frame,
                chainage_start_km=km_start,
                chainage_end_km=km_end,
                length_m=_frame_distance_m(c.first_frame, c.last_frame),
            )
        )
    return out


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
