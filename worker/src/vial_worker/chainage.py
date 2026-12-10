from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from vial_worker.gps import (
    GPS_EDGE_MARGIN_SECONDS,
    GpsPoint,
    bearing_degrees,
    cumulative_track_distances,
)

# Tolerancia para considerar que un punto está «en» un mojón y no extrapolado (auditoría B-07).
# Cubre el redondeo de la distancia guardada (3 decimales en Python, 2 en la web).
MILESTONE_EDGE_TOLERANCE_M = 0.01


class CalibrationError(ValueError):
    """Error bloqueante en mojones de referencia (por ejemplo instante en tramo sin GPS)."""


@dataclass(frozen=True)
class MilestoneInput:
    slot: Literal["A", "B"]
    km: float
    method: Literal["video_time", "coordinate"] = "video_time"
    video_time_seconds: float | None = None
    ahead_offset_meters: float = 0.0
    lat: float | None = None
    lon: float | None = None
    snapshot_storage_path: str | None = None
    snapshot_sha256: str | None = None


@dataclass(frozen=True)
class ResolvedMilestone:
    slot: Literal["A", "B"]
    km: float
    method: Literal["video_time", "coordinate"]
    video_time_seconds: float | None
    ahead_offset_meters: float
    track_distance_m: float
    lat: float
    lon: float


@dataclass(frozen=True)
class ChainageEvaluation:
    chainage_km: float | None
    position_confidence: Literal["B", "C", "none"]
    is_extrapolated: bool
    track_distance_m: float | None
    lat: float | None
    lon: float | None
    heading_deg: float | None


@dataclass(frozen=True)
class ChainageCalibrationResult:
    mode: Literal["single_milestone", "two_milestones"]
    direction: Literal["ascendente", "descendente"]
    correction_factor: float
    sync_assumed_start: bool
    suggested_offset_seconds: float | None
    milestones: tuple[ResolvedMilestone, ...]
    warnings: tuple[str, ...]
    d_a_m: float
    d_b_m: float | None
    km_a: float
    km_b: float | None

    def evaluate_at_distance(self, d_m: float) -> tuple[float, Literal["B", "C"], bool]:
        if self.mode == "single_milestone":
            s = 1.0 if self.direction == "ascendente" else -1.0
            km_val = self.km_a + s * self.correction_factor * ((d_m - self.d_a_m) / 1000.0)
            return round(km_val, 3), "C", False

        assert self.d_b_m is not None and self.km_b is not None
        # Auditoría M-07: con 2 mojones manda la pendiente con signo de los datos, no el sentido
        # declarado (la web y la base bloquean guardar una calibración contradictoria).
        sign = 1.0 if (self.km_b - self.km_a) * (self.d_b_m - self.d_a_m) > 0 else -1.0
        km_val = self.km_a + sign * self.correction_factor * ((d_m - self.d_a_m) / 1000.0)
        lo = min(self.d_a_m, self.d_b_m) - MILESTONE_EDGE_TOLERANCE_M
        hi = max(self.d_a_m, self.d_b_m) + MILESTONE_EDGE_TOLERANCE_M
        is_extrapolated = not (lo <= d_m <= hi)
        if self.sync_assumed_start or is_extrapolated:
            conf: Literal["B", "C"] = "C"
        else:
            conf = "B"
        return round(km_val, 3), conf, is_extrapolated


def format_chainage_km_plus_m(km: float | None) -> str:
    """Formatea una progresiva en km con resolución al metro: 'km 12+340'."""
    if km is None or math.isnan(km):
        return "Sin progresiva"
    total_m = round(float(km) * 1000.0)
    sign = "-" if total_m < 0 else ""
    km_int, meters = divmod(abs(total_m), 1000)
    return f"km {sign}{km_int}+{meters:03d}"


def parse_mmss_seconds(raw: str) -> float:
    """Convierte 'mm:ss' o 'mm:ss.s' (admite coma o punto) a segundos."""
    cleaned = raw.strip().replace(",", ".")
    if ":" not in cleaned:
        raise ValueError("Formato esperado mm:ss (por ejemplo 03:15.5)")
    parts = cleaned.split(":")
    if len(parts) != 2:
        raise ValueError("Formato esperado mm:ss")
    mm_str, ss_str = parts[0].strip(), parts[1].strip()
    if not mm_str or not ss_str:
        raise ValueError("Minutos y segundos requeridos")
    mm = int(mm_str)
    ss = float(ss_str)
    if mm < 0 or ss < 0 or ss >= 60.0:
        raise ValueError("Segundos deben estar entre 0 y 59.9")
    return round(mm * 60.0 + ss, 3)


def format_mmss_seconds(seconds: float) -> str:
    sec = max(0.0, float(seconds))
    mm = int(sec // 60)
    rem = sec - mm * 60
    if abs(rem - round(rem)) < 0.05:
        return f"{mm:02d}:{int(round(rem)):02d}"
    return f"{mm:02d}:{rem:04.1f}"


class GpxTrackIndex:
    """Índice espacio-temporal sobre puntos GPX con distancia acumulada e interpolación lineal."""

    def __init__(self, points: list[GpsPoint]) -> None:
        if len(points) < 2:
            raise ValueError("El GPX requiere al menos 2 puntos para calcular distancia")
        ordered = sorted(points, key=lambda p: p.timestamp_utc)
        self.points: list[GpsPoint] = ordered
        origin = ordered[0].timestamp_utc
        self.origin_utc = origin
        self.timestamps_s: list[float] = [
            (pt.timestamp_utc - origin).total_seconds() for pt in ordered
        ]
        # Distancia sin el ruido del receptor con el vehículo detenido (auditoría M-08).
        self.cum_dist_m: list[float] = cumulative_track_distances(ordered)

    @property
    def start_utc(self) -> datetime:
        return self.points[0].timestamp_utc

    @property
    def end_utc(self) -> datetime:
        return self.points[-1].timestamp_utc

    @property
    def total_length_m(self) -> float:
        return self.cum_dist_m[-1]

    def sample_at_time(
        self,
        timestamp_utc: datetime,
        *,
        max_gap_seconds: float = 10.0,
    ) -> tuple[float, float, float, float | None] | None:
        """Devuelve (dist_m, lat, lon, heading_deg) interpolado por tiempo o None si no hay GPS."""
        t_rel = (timestamp_utc - self.origin_utc).total_seconds()
        if (
            t_rel < -GPS_EDGE_MARGIN_SECONDS
            or t_rel > self.timestamps_s[-1] + GPS_EDGE_MARGIN_SECONDS
        ):
            return None

        if t_rel <= 0.0:
            p = self.points[0]
            return 0.0, p.lat, p.lon, p.heading_deg
        if t_rel >= self.timestamps_s[-1]:
            p = self.points[-1]
            return self.cum_dist_m[-1], p.lat, p.lon, p.heading_deg

        idx = bisect_right(self.timestamps_s, t_rel)
        prev_idx = max(0, idx - 1)
        next_idx = min(len(self.points) - 1, idx)
        p0 = self.points[prev_idx]
        p1 = self.points[next_idx]
        t0 = self.timestamps_s[prev_idx]
        t1 = self.timestamps_s[next_idx]
        dt = t1 - t0
        # Mismo criterio que gps.interpolate_position y la web (B-07): dentro de un hueco mayor
        # al máximo solo hay posición cerca (≤ max_gap_seconds) de un punto real.
        if dt > max_gap_seconds:
            gap_nearest = min(abs(t_rel - t0), abs(t1 - t_rel))
            if gap_nearest > max_gap_seconds:
                return None

        ratio = 0.0 if dt <= 1e-9 else (t_rel - t0) / dt
        d_m = self.cum_dist_m[prev_idx] + ratio * (
            self.cum_dist_m[next_idx] - self.cum_dist_m[prev_idx]
        )
        lat = p0.lat + ratio * (p1.lat - p0.lat)
        lon = p0.lon + ratio * (p1.lon - p0.lon)
        heading = (
            bearing_degrees(p0.lat, p0.lon, p1.lat, p1.lon)
            if p0.lat != p1.lat or p0.lon != p1.lon
            else p0.heading_deg
        )
        return d_m, lat, lon, heading

    def project_coordinate(self, lat: float, lon: float) -> tuple[float, float]:
        """Proyecta (lat, lon) sobre la polilínea del GPX devolviendo (cum_dist_m, perp_dist_m)."""
        ref_lat_rad = math.radians(lat)
        cos_lat = max(0.2, math.cos(ref_lat_rad))
        m_per_deg_lat = 111_320.0
        m_per_deg_lon = 111_320.0 * cos_lat

        def _xy(p_lat: float, p_lon: float) -> tuple[float, float]:
            return (p_lon - lon) * m_per_deg_lon, (p_lat - lat) * m_per_deg_lat

        best_perp_m = float("inf")
        best_cum_m = 0.0

        for idx in range(1, len(self.points)):
            a = self.points[idx - 1]
            b = self.points[idx]
            ax, ay = _xy(a.lat, a.lon)
            bx, by = _xy(b.lat, b.lon)
            dx = bx - ax
            dy = by - ay
            len_sq = dx * dx + dy * dy
            if len_sq <= 1e-12:
                proj_t = 0.0
            else:
                # Punto de referencia está en (0, 0) en coordenadas locales
                proj_t = max(0.0, min(1.0, -(ax * dx + ay * dy) / len_sq))
            px = ax + proj_t * dx
            py = ay + proj_t * dy
            perp_m = math.hypot(px, py)
            if perp_m < best_perp_m:
                best_perp_m = perp_m
                seg_m = self.cum_dist_m[idx] - self.cum_dist_m[idx - 1]
                best_cum_m = self.cum_dist_m[idx - 1] + proj_t * seg_m

        return best_cum_m, best_perp_m


def _resolve_single_milestone(
    track: GpxTrackIndex,
    m: MilestoneInput,
    *,
    effective_video_start_utc: datetime | None,
    offset_seconds: float,
    max_gap_seconds: float,
) -> ResolvedMilestone:
    if m.method == "video_time":
        if m.video_time_seconds is None or m.video_time_seconds < 0:
            raise CalibrationError(f"El mojón {m.slot} necesita un instante mm:ss válido")
        if effective_video_start_utc is None:
            raise CalibrationError(
                f"No hay hora de sincronización para ubicar el instante del mojón {m.slot}"
            )
        t_utc = effective_video_start_utc + timedelta(
            seconds=float(m.video_time_seconds) + float(offset_seconds)
        )
        sampled = track.sample_at_time(t_utc, max_gap_seconds=max_gap_seconds)
        if sampled is None:
            raise CalibrationError(
                f"El instante del mojón {m.slot} ({format_mmss_seconds(m.video_time_seconds)}) "
                "cae en un tramo sin GPS; elegí otro instante."
            )
        d_raw, lat, lon, _ = sampled
        return ResolvedMilestone(
            slot=m.slot,
            km=float(m.km),
            method="video_time",
            video_time_seconds=float(m.video_time_seconds),
            ahead_offset_meters=float(m.ahead_offset_meters),
            track_distance_m=round(d_raw + float(m.ahead_offset_meters), 3),
            lat=round(lat, 7),
            lon=round(lon, 7),
        )

    # Método por coordenada: proyectar sobre el recorrido del GPX
    if m.lat is None or m.lon is None:
        raise CalibrationError(f"El mojón {m.slot} por coordenada requiere latitud y longitud")
    d_raw, perp_m = track.project_coordinate(float(m.lat), float(m.lon))
    if perp_m > 500.0:
        raise CalibrationError(
            f"La coordenada del mojón {m.slot} está a {perp_m:.0f} m del recorrido GPX; "
            "verificá el punto elegido."
        )
    return ResolvedMilestone(
        slot=m.slot,
        km=float(m.km),
        method="coordinate",
        video_time_seconds=m.video_time_seconds,
        ahead_offset_meters=float(m.ahead_offset_meters),
        track_distance_m=round(d_raw + float(m.ahead_offset_meters), 3),
        lat=round(float(m.lat), 7),
        lon=round(float(m.lon), 7),
    )


def suggest_offset_for_two_milestones(
    track: GpxTrackIndex,
    m_a: MilestoneInput,
    m_b: MilestoneInput,
    *,
    effective_video_start_utc: datetime | None,
    current_offset_seconds: float,
    max_gap_seconds: float = 10.0,
) -> float | None:
    """Busca el desfase que deja f = |kmB-kmA|/|dB-dA| lo más cerca de 1.0 (solo sugerencia)."""
    if (
        effective_video_start_utc is None
        or m_a.method != "video_time"
        or m_b.method != "video_time"
        or m_a.video_time_seconds is None
        or m_b.video_time_seconds is None
    ):
        return None
    dkm = abs(float(m_b.km) - float(m_a.km))
    if dkm <= 1e-4:
        return None

    def _factor_err(off_s: float) -> float | None:
        ta = effective_video_start_utc + timedelta(seconds=float(m_a.video_time_seconds) + off_s)
        tb = effective_video_start_utc + timedelta(seconds=float(m_b.video_time_seconds) + off_s)
        sa = track.sample_at_time(ta, max_gap_seconds=max_gap_seconds)
        sb = track.sample_at_time(tb, max_gap_seconds=max_gap_seconds)
        if sa is None or sb is None:
            return None
        da = sa[0] + float(m_a.ahead_offset_meters)
        db = sb[0] + float(m_b.ahead_offset_meters)
        dd_km = abs(db - da) / 1000.0
        if dd_km < 0.05:
            return None
        f_val = dkm / dd_km
        return abs(f_val - 1.0)

    curr_err = _factor_err(current_offset_seconds)
    best_off = current_offset_seconds
    best_err = curr_err if curr_err is not None else float("inf")

    for delta in range(-120, 121):
        cand = float(current_offset_seconds) + float(delta)
        err = _factor_err(cand)
        if err is not None and err < best_err:
            best_err = err
            best_off = cand

    if math.isinf(best_err):
        return None

    # Refinamiento fino a décimas de segundo alrededor del mínimo
    center = best_off
    for tenths in range(-20, 21):
        cand = round(center + tenths * 0.1, 1)
        err = _factor_err(cand)
        if err is not None and err < best_err:
            best_err = err
            best_off = cand

    if abs(best_off - current_offset_seconds) < 0.5:
        return None
    if curr_err is not None and best_err + 0.005 >= curr_err:
        return None
    return round(best_off, 1)


def calibrate_chainage(
    track: GpxTrackIndex,
    milestones: list[MilestoneInput],
    *,
    direction: Literal["ascendente", "descendente"],
    effective_video_start_utc: datetime | None,
    gps_time_offset_seconds: float = 0.0,
    sync_assumed_start: bool = False,
    max_gps_gap_seconds: float = 10.0,
    factor_tolerance: float = 0.05,
    min_milestone_distance_m: float = 200.0,
) -> ChainageCalibrationResult:
    """Resuelve calibración con 1 o 2 mojones de referencia, factor f, confianza y advertencias."""
    if not milestones or len(milestones) > 2:
        raise CalibrationError("Debe indicarse 1 o 2 mojones de referencia")

    ordered_inputs = sorted(milestones, key=lambda m: m.slot)
    resolved = [
        _resolve_single_milestone(
            track,
            m,
            effective_video_start_utc=effective_video_start_utc,
            offset_seconds=gps_time_offset_seconds,
            max_gap_seconds=max_gps_gap_seconds,
        )
        for m in ordered_inputs
    ]

    warnings: list[str] = []
    if sync_assumed_start:
        warnings.append(
            "El video no incluye hora de grabación; la sincronización con el GPX es supuesta "
            "(anclada al inicio, confianza C)."
        )

    if len(resolved) == 1:
        r_a = resolved[0]
        return ChainageCalibrationResult(
            mode="single_milestone",
            direction=direction,
            correction_factor=1.0,
            sync_assumed_start=sync_assumed_start,
            suggested_offset_seconds=None,
            milestones=(r_a,),
            warnings=tuple(warnings),
            d_a_m=r_a.track_distance_m,
            d_b_m=None,
            km_a=r_a.km,
            km_b=None,
        )

    r_a, r_b = resolved[0], resolved[1]
    dd_m = abs(r_b.track_distance_m - r_a.track_distance_m)
    if dd_m < 1.0:
        raise CalibrationError(
            "Los mojones A y B caen prácticamente en el mismo punto del recorrido GPX."
        )

    dkm = abs(r_b.km - r_a.km)
    if dkm <= 1e-6:
        raise CalibrationError("Los mojones A y B no pueden tener el mismo kilómetro.")

    factor = dkm / (dd_m / 1000.0)
    if dd_m < min_milestone_distance_m:
        warnings.append(
            f"Los mojones están a {dd_m:.0f} m (< {min_milestone_distance_m:.0f} m); "
            "la calibración puede tener baja precisión."
        )

    if factor < (1.0 - factor_tolerance) or factor > (1.0 + factor_tolerance):
        warnings.append(
            f"Revisá los mojones: la distancia GPS no coincide con la diferencia de km "
            f"(factor f = {factor:.4f}, tolerancia {1.0 - factor_tolerance:.2f}–"
            f"{1.0 + factor_tolerance:.2f})."
        )

    # Verificar coherencia entre sentido declarado y orden (kmB - kmA) vs (dB - dA)
    s = 1.0 if direction == "ascendente" else -1.0
    delta_km = r_b.km - r_a.km
    delta_d = r_b.track_distance_m - r_a.track_distance_m
    if delta_km * delta_d * s <= 0.0:
        warnings.append(
            f"El sentido declarado («{direction}») no coincide con el orden de los mojones "
            f"(A: km {r_a.km:.3f} → B: km {r_b.km:.3f})."
        )

    suggested = suggest_offset_for_two_milestones(
        track,
        ordered_inputs[0],
        ordered_inputs[1],
        effective_video_start_utc=effective_video_start_utc,
        current_offset_seconds=gps_time_offset_seconds,
        max_gap_seconds=max_gps_gap_seconds,
    )

    return ChainageCalibrationResult(
        mode="two_milestones",
        direction=direction,
        correction_factor=round(factor, 6),
        sync_assumed_start=sync_assumed_start,
        suggested_offset_seconds=suggested,
        milestones=(r_a, r_b),
        warnings=tuple(warnings),
        d_a_m=r_a.track_distance_m,
        d_b_m=r_b.track_distance_m,
        km_a=r_a.km,
        km_b=r_b.km,
    )


def evaluate_chainage_at_timestamp(
    track: GpxTrackIndex,
    calibration: ChainageCalibrationResult,
    timestamp_utc: datetime,
    *,
    max_gps_gap_seconds: float = 10.0,
) -> ChainageEvaluation:
    """Evalúa progresiva calibrada en un instante UTC sobre el GPX."""
    sampled = track.sample_at_time(timestamp_utc, max_gap_seconds=max_gps_gap_seconds)
    if sampled is None:
        return ChainageEvaluation(
            chainage_km=None,
            position_confidence="none",
            is_extrapolated=False,
            track_distance_m=None,
            lat=None,
            lon=None,
            heading_deg=None,
        )
    d_m, lat, lon, heading = sampled
    km_val, conf, extrap = calibration.evaluate_at_distance(d_m)
    return ChainageEvaluation(
        chainage_km=km_val,
        position_confidence=conf,
        is_extrapolated=extrap,
        track_distance_m=round(d_m, 3),
        lat=lat,
        lon=lon,
        heading_deg=heading,
    )


def compare_with_route_milestones(
    ref_points: list[tuple[float, float, float]],  # (chainage_ref_km, lat, lon)
    project_fn: Callable[[float, float], float | None],  # (lon, lat) -> route_chainage_km
    *,
    threshold_m: float = 50.0,
) -> dict[str, Any] | None:
    """Compara progresivas por mojones de referencia contra mojones oficiales de ruta (Etapa 2)."""
    diffs_m: list[float] = []
    samples: list[dict[str, float]] = []
    for ref_km, lat, lon in ref_points:
        route_km = project_fn(lon, lat)
        if route_km is None:
            continue
        diff_m = abs(float(ref_km) - float(route_km)) * 1000.0
        diffs_m.append(diff_m)
        samples.append(
            {
                "reference_km": round(float(ref_km), 3),
                "route_km": round(float(route_km), 3),
                "diff_m": round(diff_m, 1),
            }
        )
    if not diffs_m:
        return None
    max_diff_m = round(max(diffs_m), 1)
    avg_diff_m = round(sum(diffs_m) / len(diffs_m), 1)
    exceeds = max_diff_m > threshold_m
    warning = (
        f"La progresiva por mojones de referencia difiere hasta {max_diff_m:.1f} m respecto de "
        f"los mojones cargados en la ruta (umbral {threshold_m:.0f} m). "
        "Para este relevamiento mandan los mojones de referencia."
        if exceeds
        else None
    )
    return {
        "compared_points": len(diffs_m),
        "max_diff_m": max_diff_m,
        "avg_diff_m": avg_diff_m,
        "threshold_m": threshold_m,
        "exceeds_threshold": exceeds,
        "warning": warning,
        "samples": samples[:5],
    }
