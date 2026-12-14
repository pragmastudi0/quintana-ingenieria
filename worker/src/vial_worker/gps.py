from __future__ import annotations

import math
import re
import struct
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from bisect import bisect_right
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal

# --- Márgenes y tolerancias únicos (auditoría B-07). Deben coincidir con web/src/lib/chainage.ts;
# los casos de testdata/chainage_parity.json se prueban en los dos lenguajes.
# Margen admitido antes del primer y después del último punto del GPS.
GPS_EDGE_MARGIN_SECONDS = 1.0
# Desplazamiento mínimo respecto del último punto aceptado para acumular distancia (auditoría
# M-08). Por debajo se considera ruido del receptor con el vehículo detenido o casi detenido.
GPS_JITTER_THRESHOLD_M = 10.0


@dataclass(frozen=True)
class GpsPoint:
    timestamp_utc: datetime
    lat: float
    lon: float
    speed_kmh: float | None = None
    heading_deg: float | None = None


@dataclass(frozen=True)
class InterpolatedPosition:
    timestamp_utc: datetime
    lat: float
    lon: float
    speed_kmh: float
    heading_deg: float | None
    gap_seconds: float


SyncStatus = Literal[
    "aligned",
    "partial_overlap",
    "no_overlap",
    "anchored_no_video_timestamp",
    "no_gps",
]


@dataclass(frozen=True)
class GpsSyncAssessment:
    effective_video_start_utc: datetime | None
    sync_status: SyncStatus
    warning: str | None
    video_start_iso: str | None
    video_end_iso: str | None
    gpx_start_iso: str | None
    gpx_end_iso: str | None
    suggested_offset_seconds: float | None
    gps_coverage_pct: float
    max_gps_gap_seconds: float
    anchored_without_video_clock: bool


_EARTH_RADIUS_M = 6_371_000.0


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distancia geodésica aproximada en metros entre dos coordenadas WGS84."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    return 2.0 * _EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def bearing_degrees(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Rumbo inicial en grados (0..360) desde punto 1 hacia punto 2."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_lambda = math.radians(lon2 - lon1)
    y = math.sin(d_lambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lambda)
    deg = math.degrees(math.atan2(y, x))
    return (deg + 360.0) % 360.0


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    if cleaned.endswith("Z"):
        cleaned = f"{cleaned[:-1]}+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _derive_kinematics(points: list[GpsPoint]) -> list[GpsPoint]:
    """Ordena por tiempo y completa velocidad (km/h) y rumbo donde falten."""
    if not points:
        return []
    ordered = sorted(points, key=lambda p: p.timestamp_utc)
    deduped: list[GpsPoint] = [ordered[0]]
    for pt in ordered[1:]:
        if pt.timestamp_utc > deduped[-1].timestamp_utc:
            deduped.append(pt)

    # La velocidad se deriva de la distancia acumulada filtrada (M-08): el ruido con el
    # vehículo detenido no debe parecer movimiento ni desactivar el filtro de detenido.
    cum = cumulative_track_distances(deduped)
    enriched: list[GpsPoint] = []
    for idx, pt in enumerate(deduped):
        speed = pt.speed_kmh
        heading = pt.heading_deg
        ref_prev = deduped[idx - 1] if idx > 0 else None
        ref_next = deduped[idx + 1] if idx + 1 < len(deduped) else None

        a, b = (ref_prev, pt) if ref_prev is not None else (pt, ref_next)
        if a is not None and b is not None and b is not a:
            ia, ib = (idx - 1, idx) if ref_prev is not None else (idx, idx + 1)
            dt = (b.timestamp_utc - a.timestamp_utc).total_seconds()
            dist_m = haversine_meters(a.lat, a.lon, b.lat, b.lon)
            if speed is None and dt > 0:
                speed = ((cum[ib] - cum[ia]) / dt) * 3.6
            if heading is None and dist_m > 0.2:
                heading = bearing_degrees(a.lat, a.lon, b.lat, b.lon)

        enriched.append(
            GpsPoint(
                timestamp_utc=pt.timestamp_utc,
                lat=pt.lat,
                lon=pt.lon,
                speed_kmh=round(speed, 2) if speed is not None else None,
                heading_deg=round(heading, 2) if heading is not None else None,
            )
        )
    return enriched


def _local_tag(tag: str) -> str:
    return tag.split("}", 1)[-1].lower()


def parse_gpx(data: bytes) -> list[GpsPoint]:
    """Parsea archivos GPX 1.0/1.1 (trkpt o rtept) a lista ordenada de GpsPoint."""
    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise ValueError(f"El archivo GPX no es XML válido: {exc}") from exc

    raw_points: list[GpsPoint] = []
    for elem in root.iter():
        if _local_tag(elem.tag) not in ("trkpt", "rtept"):
            continue
        lat_raw = elem.attrib.get("lat")
        lon_raw = elem.attrib.get("lon")
        if lat_raw is None or lon_raw is None:
            continue
        try:
            lat = float(lat_raw)
            lon = float(lon_raw)
        except ValueError:
            continue
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            continue

        time_val: datetime | None = None
        speed_val: float | None = None
        course_val: float | None = None
        for child in elem:
            ctag = _local_tag(child.tag)
            if ctag == "time":
                time_val = _parse_iso_utc(child.text)
            elif ctag == "speed" and child.text:
                try:
                    # En GPX estándar `<speed>` viene en m/s.
                    speed_val = float(child.text) * 3.6
                except ValueError:
                    pass
            elif ctag == "course" and child.text:
                try:
                    course_val = float(child.text) % 360.0
                except ValueError:
                    pass

        if time_val is not None:
            raw_points.append(
                GpsPoint(
                    timestamp_utc=time_val,
                    lat=lat,
                    lon=lon,
                    speed_kmh=speed_val,
                    heading_deg=course_val,
                )
            )

    return _derive_kinematics(raw_points)


_GPMF_TYPE_FORMATS: dict[int, tuple[str, int]] = {
    ord("b"): ("b", 1),
    ord("B"): ("B", 1),
    ord("s"): ("h", 2),
    ord("S"): ("H", 2),
    ord("l"): ("i", 4),
    ord("L"): ("I", 4),
    ord("f"): ("f", 4),
    ord("d"): ("d", 8),
}


def parse_gpmf_payload(blob: bytes) -> list[GpsPoint]:
    """Parser KLV liviano para stream binario GoPro GPMF (GPS5 / GPS9 + SCAL + GPSU)."""
    points: list[GpsPoint] = []
    current_scale: tuple[float, ...] = (1e7, 1e7, 1e3, 1e3, 1e2)
    current_gpsu: datetime | None = None

    def walk(buf: bytes, start: int, end: int) -> None:
        nonlocal current_scale, current_gpsu
        pos = start
        while pos + 8 <= end:
            fourcc = buf[pos : pos + 4]
            val_type = buf[pos + 4]
            struct_size = buf[pos + 5]
            repeat = int.from_bytes(buf[pos + 6 : pos + 8], "big")
            payload_len = struct_size * repeat
            padded_len = ((payload_len + 3) // 4) * 4
            data_start = pos + 8
            data_end = min(end, data_start + payload_len)

            if val_type == 0:
                walk(buf, data_start, data_end)
            elif fourcc == b"GPSU" and payload_len >= 13:
                raw_ts = buf[data_start:data_end].decode("ascii", errors="ignore").strip("\x00 ")
                m = re.match(r"(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2}(?:\.\d+)?)", raw_ts)
                if m:
                    yy, mo, dd, hh, mi = (int(x) for x in m.groups()[:5])
                    sec_f = float(m.group(6))
                    sec = int(sec_f)
                    micros = int(round((sec_f - sec) * 1_000_000))
                    try:
                        current_gpsu = datetime(
                            2000 + yy, mo, dd, hh, mi, sec, micros, tzinfo=UTC
                        )
                    except ValueError:
                        current_gpsu = None
            elif fourcc == b"SCAL" and val_type in _GPMF_TYPE_FORMATS:
                fmt_char, item_sz = _GPMF_TYPE_FORMATS[val_type]
                if item_sz > 0 and payload_len >= item_sz:
                    count = payload_len // item_sz
                    vals = struct.unpack_from(f">{count}{fmt_char}", buf, data_start)
                    current_scale = tuple(float(v) if v != 0 else 1.0 for v in vals)
            elif fourcc == b"GPS5" and val_type == ord("l") and struct_size == 20 and repeat > 0:
                base_ts = current_gpsu
                if base_ts is not None:
                    dt_step = 1.0 / max(1, repeat)
                    for idx in range(repeat):
                        off = data_start + idx * 20
                        if off + 20 > data_end:
                            break
                        lat_i, lon_i, _alt_i, spd2d_i, _spd3d_i = struct.unpack_from(
                            ">5i", buf, off
                        )
                        lat = lat_i / (current_scale[0] if len(current_scale) > 0 else 1e7)
                        lon = lon_i / (current_scale[1] if len(current_scale) > 1 else 1e7)
                        spd_ms = spd2d_i / (current_scale[3] if len(current_scale) > 3 else 1e2)
                        valid_coords = -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0
                        if valid_coords and (lat != 0 or lon != 0):
                            points.append(
                                GpsPoint(
                                    timestamp_utc=base_ts + timedelta(seconds=idx * dt_step),
                                    lat=lat,
                                    lon=lon,
                                    speed_kmh=spd_ms * 3.6,
                                )
                            )

            pos = data_start + padded_len

    walk(blob, 0, len(blob))
    return _derive_kinematics(points)


def extract_gpmf_gps(video_path: Path, stream_index: int | None = None) -> list[GpsPoint]:
    """Extrae telemetría GPMF embebida usando ffmpeg; si no existe, devuelve lista vacía."""
    map_spec = f"0:{stream_index}" if stream_index is not None else "0:d?"
    with tempfile.NamedTemporaryFile(suffix=".gpmf", delete=True) as tmp:
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-i",
            str(video_path),
            "-map",
            map_spec,
            "-c",
            "copy",
            "-f",
            "rawvideo",
            tmp.name,
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            return []
        blob = Path(tmp.name).read_bytes()
    if not blob:
        return []
    return parse_gpmf_payload(blob)


def interpolate_position(
    points: list[GpsPoint],
    target_utc: datetime,
    max_gap_seconds: float = 10.0,
) -> InterpolatedPosition | None:
    """Interpola linealmente lat/lon/velocidad por tiempo entre los dos puntos más cercanos."""
    if not points:
        return None

    target_ts = target_utc.timestamp()
    timestamps = [p.timestamp_utc.timestamp() for p in points]

    # Margen leve en extremos para no perder el primer/último cuadro por redondeo de reloj.
    if (
        target_ts < timestamps[0] - GPS_EDGE_MARGIN_SECONDS
        or target_ts > timestamps[-1] + GPS_EDGE_MARGIN_SECONDS
    ):
        return None

    if target_ts <= timestamps[0]:
        p0 = points[0]
        return InterpolatedPosition(
            timestamp_utc=target_utc,
            lat=p0.lat,
            lon=p0.lon,
            speed_kmh=p0.speed_kmh or 0.0,
            heading_deg=p0.heading_deg,
            gap_seconds=round(timestamps[0] - target_ts, 3),
        )

    if target_ts >= timestamps[-1]:
        pn = points[-1]
        return InterpolatedPosition(
            timestamp_utc=target_utc,
            lat=pn.lat,
            lon=pn.lon,
            speed_kmh=pn.speed_kmh or 0.0,
            heading_deg=pn.heading_deg,
            gap_seconds=round(target_ts - timestamps[-1], 3),
        )

    idx = bisect_right(timestamps, target_ts)
    p_left = points[idx - 1]
    p_right = points[idx]
    span = timestamps[idx] - timestamps[idx - 1]
    # Para posicionar fotogramas no se interpola a través de un hueco mayor al máximo. (Para
    # ubicar mojones, GpxTrackIndex y la web admiten instantes cerca de un punto real.)
    if span > max_gap_seconds:
        return None

    ratio = (target_ts - timestamps[idx - 1]) / span if span > 0 else 0.0
    lat = p_left.lat + (p_right.lat - p_left.lat) * ratio
    lon = p_left.lon + (p_right.lon - p_left.lon) * ratio

    spd_l = p_left.speed_kmh if p_left.speed_kmh is not None else 0.0
    spd_r = p_right.speed_kmh if p_right.speed_kmh is not None else spd_l
    speed_kmh = spd_l + (spd_r - spd_l) * ratio

    heading = p_left.heading_deg
    if haversine_meters(p_left.lat, p_left.lon, p_right.lat, p_right.lon) > 0.2:
        heading = bearing_degrees(p_left.lat, p_left.lon, p_right.lat, p_right.lon)

    return InterpolatedPosition(
        timestamp_utc=target_utc,
        lat=lat,
        lon=lon,
        speed_kmh=round(speed_kmh, 2),
        heading_deg=round(heading, 2) if heading is not None else None,
        gap_seconds=round(span, 3),
    )


def compute_gps_quality(
    points: list[GpsPoint],
    video_start_utc: datetime | None,
    duration_seconds: float,
    offset_seconds: float = 0.0,
    max_gap_seconds: float = 10.0,
) -> dict[str, float]:
    """Calcula % de cobertura GPS exacta e intersección de huecos dentro de [win_start, win_end]."""
    if not points or video_start_utc is None or duration_seconds <= 0:
        return {
            "gps_coverage_pct": 0.0,
            "max_gps_gap_seconds": round(max(0.0, duration_seconds), 2),
            "gps_time_offset_seconds": round(offset_seconds, 3),
        }

    win_start = video_start_utc.timestamp() + offset_seconds
    win_end = win_start + duration_seconds
    timestamps = [p.timestamp_utc.timestamp() for p in points]

    if timestamps[-1] <= win_start or timestamps[0] >= win_end:
        return {
            "gps_coverage_pct": 0.0,
            "max_gps_gap_seconds": round(duration_seconds, 2),
            "gps_time_offset_seconds": round(offset_seconds, 3),
        }

    # Construimos intervalos cubiertos dentro de [win_start, win_end] (huecos > max_gap no cubren)
    covered_intervals: list[tuple[float, float]] = []
    for i in range(1, len(timestamps)):
        t_left = timestamps[i - 1]
        t_right = timestamps[i]
        if t_right - t_left > max_gap_seconds:
            continue
        inter_a = max(win_start, t_left)
        inter_b = min(win_end, t_right)
        if inter_b > inter_a:
            if covered_intervals and inter_a <= covered_intervals[-1][1] + 1e-6:
                prev_a, prev_b = covered_intervals[-1]
                covered_intervals[-1] = (prev_a, max(prev_b, inter_b))
            else:
                covered_intervals.append((inter_a, inter_b))

    if not covered_intervals:
        return {
            "gps_coverage_pct": 0.0,
            "max_gps_gap_seconds": round(duration_seconds, 2),
            "gps_time_offset_seconds": round(offset_seconds, 3),
        }

    covered = sum(b - a for a, b in covered_intervals)
    max_gap = max(0.0, covered_intervals[0][0] - win_start)
    for i in range(1, len(covered_intervals)):
        max_gap = max(max_gap, covered_intervals[i][0] - covered_intervals[i - 1][1])
    max_gap = max(max_gap, win_end - covered_intervals[-1][1])

    # Si todos los huecos grandes quedaron sin cubrir, inspeccionamos también huecos > 2 s internos.
    for i in range(1, len(timestamps)):
        t_left = max(win_start, timestamps[i - 1])
        t_right = min(win_end, timestamps[i])
        if (
            t_right > t_left
            and (t_right - t_left) > 2.0
            and (timestamps[i] - timestamps[i - 1]) > 2.0
        ):
            max_gap = max(max_gap, t_right - t_left)

    coverage_pct = min(100.0, max(0.0, (covered / duration_seconds) * 100.0))
    return {
        "gps_coverage_pct": round(coverage_pct, 1),
        "max_gps_gap_seconds": round(max_gap, 2),
        "gps_time_offset_seconds": round(offset_seconds, 3),
    }


def _iso_utc(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def assess_gps_sync(
    points: list[GpsPoint],
    video_recorded_at: datetime | None,
    duration_seconds: float,
    *,
    offset_seconds: float = 0.0,
    chapter_offset_seconds: float = 0.0,
    max_gap_seconds: float = 10.0,
) -> GpsSyncAssessment:
    """Evalúa coincidencia horaria entre video y GPX y calcula desfase sugerido/advertencias."""
    if not points:
        vid_start_iso = _iso_utc(video_recorded_at) if video_recorded_at else None
        vid_end_iso = (
            _iso_utc(video_recorded_at + timedelta(seconds=max(0.0, duration_seconds)))
            if video_recorded_at
            else None
        )
        return GpsSyncAssessment(
            effective_video_start_utc=video_recorded_at,
            sync_status="no_gps",
            warning=None,
            video_start_iso=vid_start_iso,
            video_end_iso=vid_end_iso,
            gpx_start_iso=None,
            gpx_end_iso=None,
            suggested_offset_seconds=None,
            gps_coverage_pct=0.0,
            max_gps_gap_seconds=round(max(0.0, duration_seconds), 2),
            anchored_without_video_clock=False,
        )

    gpx_start = points[0].timestamp_utc
    gpx_end = points[-1].timestamp_utc
    gpx_start_iso = _iso_utc(gpx_start)
    gpx_end_iso = _iso_utc(gpx_end)
    safe_duration = max(0.0, duration_seconds)

    if video_recorded_at is not None:
        vid_base = (
            video_recorded_at.astimezone(UTC)
            if video_recorded_at.tzinfo
            else video_recorded_at.replace(tzinfo=UTC)
        )
        vid_start = vid_base + timedelta(seconds=offset_seconds)
        vid_end = vid_start + timedelta(seconds=safe_duration)
        quality = compute_gps_quality(
            points,
            vid_base,
            safe_duration,
            offset_seconds=offset_seconds,
            max_gap_seconds=max_gap_seconds,
        )
        suggested_offset = round((gpx_start - vid_base).total_seconds(), 1)
        has_overlap = (
            min(vid_end, gpx_end) > max(vid_start, gpx_start)
            and quality["gps_coverage_pct"] > 0.0
        )

        if not has_overlap:
            return GpsSyncAssessment(
                effective_video_start_utc=None,
                sync_status="no_overlap",
                warning="El GPX no coincide con el horario del video",
                video_start_iso=_iso_utc(vid_start),
                video_end_iso=_iso_utc(vid_end),
                gpx_start_iso=gpx_start_iso,
                gpx_end_iso=gpx_end_iso,
                suggested_offset_seconds=suggested_offset,
                gps_coverage_pct=0.0,
                max_gps_gap_seconds=round(safe_duration, 2),
                anchored_without_video_clock=False,
            )

        if (
            quality["gps_coverage_pct"] < 95.0
            or gpx_start > vid_start + timedelta(seconds=2)
            or gpx_end < vid_end - timedelta(seconds=2)
        ):
            return GpsSyncAssessment(
                effective_video_start_utc=vid_base,
                sync_status="partial_overlap",
                warning=(
                    f"Solapamiento parcial entre el video y el GPX "
                    f"({quality['gps_coverage_pct']:.1f}% cubierto)."
                ),
                video_start_iso=_iso_utc(vid_start),
                video_end_iso=_iso_utc(vid_end),
                gpx_start_iso=gpx_start_iso,
                gpx_end_iso=gpx_end_iso,
                suggested_offset_seconds=suggested_offset,
                gps_coverage_pct=quality["gps_coverage_pct"],
                max_gps_gap_seconds=quality["max_gps_gap_seconds"],
                anchored_without_video_clock=False,
            )

        return GpsSyncAssessment(
            effective_video_start_utc=vid_base,
            sync_status="aligned",
            warning=None,
            video_start_iso=_iso_utc(vid_start),
            video_end_iso=_iso_utc(vid_end),
            gpx_start_iso=gpx_start_iso,
            gpx_end_iso=gpx_end_iso,
            suggested_offset_seconds=suggested_offset,
            gps_coverage_pct=quality["gps_coverage_pct"],
            max_gps_gap_seconds=quality["max_gps_gap_seconds"],
            anchored_without_video_clock=False,
        )

    # Video sin fecha embebida: alineamos t=0 con el inicio del GPX + capítulos previos
    anchored_base = gpx_start + timedelta(seconds=max(0.0, chapter_offset_seconds))
    vid_start = anchored_base + timedelta(seconds=offset_seconds)
    vid_end = vid_start + timedelta(seconds=safe_duration)
    quality = compute_gps_quality(
        points,
        anchored_base,
        safe_duration,
        offset_seconds=offset_seconds,
        max_gap_seconds=max_gap_seconds,
    )
    has_overlap = (
        min(vid_end, gpx_end) > max(vid_start, gpx_start)
        and quality["gps_coverage_pct"] > 0.0
    )
    if not has_overlap:
        return GpsSyncAssessment(
            effective_video_start_utc=None,
            sync_status="no_overlap",
            warning="El GPX no coincide con el horario del video",
            video_start_iso=_iso_utc(vid_start),
            video_end_iso=_iso_utc(vid_end),
            gpx_start_iso=gpx_start_iso,
            gpx_end_iso=gpx_end_iso,
            suggested_offset_seconds=0.0,
            gps_coverage_pct=0.0,
            max_gps_gap_seconds=round(safe_duration, 2),
            anchored_without_video_clock=False,
        )

    partial_suffix = (
        f" Cobertura parcial: {quality['gps_coverage_pct']:.1f}%."
        if quality["gps_coverage_pct"] < 95.0
        else ""
    )
    return GpsSyncAssessment(
        effective_video_start_utc=anchored_base,
        sync_status="anchored_no_video_timestamp",
        warning=(
            "El video no tiene fecha de grabación embebida (creation_time); "
            "se alineó t=0 con el inicio del GPX + desfase aplicado (confianza espacial C)."
            + partial_suffix
        ),
        video_start_iso=_iso_utc(vid_start),
        video_end_iso=_iso_utc(vid_end),
        gpx_start_iso=gpx_start_iso,
        gpx_end_iso=gpx_end_iso,
        suggested_offset_seconds=0.0,
        gps_coverage_pct=quality["gps_coverage_pct"],
        max_gps_gap_seconds=quality["max_gps_gap_seconds"],
        anchored_without_video_clock=True,
    )


def build_linestring_wkt(points: list[GpsPoint]) -> str | None:
    """Devuelve LineString EPSG:4326 WKT si hay al menos 2 puntos válidos."""
    if len(points) < 2:
        return None
    coords = ", ".join(f"{p.lon:.7f} {p.lat:.7f}" for p in points)
    return f"LINESTRING({coords})"


def filter_points_for_window(
    points: list[GpsPoint],
    start_utc: datetime | None,
    duration_seconds: float,
    offset_seconds: float = 0.0,
) -> list[GpsPoint]:
    if not points or start_utc is None or duration_seconds <= 0:
        return points
    t0 = start_utc.timestamp() + offset_seconds - 2.0
    t1 = start_utc.timestamp() + offset_seconds + duration_seconds + 2.0
    return [p for p in points if t0 <= p.timestamp_utc.timestamp() <= t1]


def estimate_chainage_km(
    km_from: float | None,
    km_to: float | None,
    cumulative_m: float,
    direction: str = "ascendente",
) -> float | None:
    """Estima progresiva en Etapa 1 a partir de distancia acumulada GPS (siempre estimada)."""
    if km_from is None:
        return None
    delta_km = cumulative_m / 1000.0
    if direction == "descendente" or (km_to is not None and km_to < km_from):
        return round(km_from - delta_km, 3)
    return round(km_from + delta_km, 3)


def compute_position_confidence(
    has_gps: bool,
    gap_seconds: float | None,
    *,
    anchored_without_video_clock: bool = False,
) -> str:
    """En Etapa 1 la confianza espacial nunca es 'A' (solo B, C o none)."""
    if not has_gps:
        return "none"
    if anchored_without_video_clock:
        return "C"
    if gap_seconds is not None and gap_seconds <= 2.5:
        return "B"
    return "C"


def cumulative_track_distances(points: list[GpsPoint]) -> list[float]:
    """Distancia acumulada (m) por punto, sin sumar el ruido del receptor (auditoría M-08).

    Se acumula solo cuando el punto se aleja al menos GPS_JITTER_THRESHOLD_M del último punto
    aceptado (ancla). Los puntos intermedios reciben la distancia de su proyección sobre el
    tramo ancla→punto, sin retroceder, para que la progresión siga siendo continua.
    """
    if not points:
        return []
    cum = [0.0] * len(points)
    anchor = 0
    for idx in range(1, len(points)):
        a = points[anchor]
        b = points[idx]
        seg = haversine_meters(a.lat, a.lon, b.lat, b.lon)
        if seg < GPS_JITTER_THRESHOLD_M:
            cum[idx] = cum[anchor]
            continue
        cos_lat = max(0.2, math.cos(math.radians(a.lat)))
        bx = (b.lon - a.lon) * 111_320.0 * cos_lat
        by = (b.lat - a.lat) * 111_320.0
        len_sq = bx * bx + by * by
        floor_m = cum[anchor]
        for mid in range(anchor + 1, idx):
            m = points[mid]
            mx = (m.lon - a.lon) * 111_320.0 * cos_lat
            my = (m.lat - a.lat) * 111_320.0
            frac = 0.0 if len_sq <= 1e-12 else max(0.0, min(1.0, (mx * bx + my * by) / len_sq))
            floor_m = max(floor_m, cum[anchor] + frac * seg)
            cum[mid] = floor_m
        cum[idx] = cum[anchor] + seg
        anchor = idx
    return cum


_CUM_CACHE: tuple[int, int, GpsPoint, GpsPoint, list[float], list[float]] | None = None


def _cumulative_with_times(points: list[GpsPoint]) -> tuple[list[float], list[float]]:
    global _CUM_CACHE
    cached = _CUM_CACHE
    if (
        cached is not None
        and cached[0] == id(points)
        and cached[1] == len(points)
        and cached[2] is points[0]
        and cached[3] is points[-1]
    ):
        return cached[4], cached[5]
    cum = cumulative_track_distances(points)
    times = [p.timestamp_utc.timestamp() for p in points]
    _CUM_CACHE = (id(points), len(points), points[0], points[-1], cum, times)
    return cum, times


def _distance_at(cum: list[float], times: list[float], ts: float) -> float:
    if ts <= times[0]:
        return cum[0]
    if ts >= times[-1]:
        return cum[-1]
    idx = bisect_right(times, ts)
    t0, t1 = times[idx - 1], times[idx]
    ratio = 0.0 if t1 <= t0 else (ts - t0) / (t1 - t0)
    return cum[idx - 1] + ratio * (cum[idx] - cum[idx - 1])


def distance_along_track_meters(
    points: list[GpsPoint],
    start_utc: datetime,
    target_pos: InterpolatedPosition,
) -> float:
    """Distancia acumulada sobre la traza GPS desde start_utc hasta target_pos.

    Usa la distancia filtrada de cumulative_track_distances (sin ruido con el vehículo detenido).
    """
    if len(points) < 2 or target_pos.timestamp_utc <= start_utc:
        return 0.0
    cum, times = _cumulative_with_times(points)
    d_start = _distance_at(cum, times, start_utc.timestamp())
    d_target = _distance_at(cum, times, target_pos.timestamp_utc.timestamp())
    return round(max(0.0, d_target - d_start), 2)
