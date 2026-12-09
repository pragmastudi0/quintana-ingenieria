from __future__ import annotations

import json
import re
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime
from fractions import Fraction
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class VideoProbeInfo:
    duration_seconds: float
    width: int
    height: int
    raw_width: int
    raw_height: int
    fps: float
    codec: str
    rotation_degrees: int
    is_vfr: bool
    has_gpmf_stream: bool
    gpmf_stream_index: int | None
    recorded_at: datetime | None


@dataclass(frozen=True)
class ExtractedFrameFile:
    pts_seconds: float
    path: Path


def _parse_fraction(raw: str | None) -> float:
    if not raw or raw in ("0/0", "N/A"):
        return 0.0
    try:
        return float(Fraction(raw))
    except (ValueError, ZeroDivisionError):
        return 0.0


def parse_media_timestamp(raw: str | None) -> datetime | None:
    """Convierte timestamps QuickTime/ISO8601 (p.ej. 2026-12-09T14:20:05-0300) a UTC."""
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


def _lookup_tag_ci(tags: dict[str, Any] | None, key: str) -> str | None:
    if not tags:
        return None
    target = key.lower()
    for k, v in tags.items():
        if str(k).lower() == target and v is not None:
            return str(v)
    return None


def _extract_rotation_degrees(stream: dict[str, Any]) -> int:
    """Extrae rotación horaria normalizada (0, 90, 180, 270) desde side_data o tag rotate."""
    for side in stream.get("side_data_list") or []:
        if "rotation" in side and side["rotation"] is not None:
            try:
                # FFmpeg Display Matrix usa ángulo antihorario; invertimos signo a horario.
                rot = int(round(-float(side["rotation"]))) % 360
                if rot in (0, 90, 180, 270):
                    return rot
                return (round(rot / 90) * 90) % 360
            except (TypeError, ValueError):
                pass

    raw_rotate = _lookup_tag_ci(stream.get("tags"), "rotate")
    if raw_rotate is not None:
        try:
            rot = int(round(float(raw_rotate))) % 360
            if rot in (0, 90, 180, 270):
                return rot
            return (round(rot / 90) * 90) % 360
        except ValueError:
            pass
    return 0


def probe_video(video_path: Path) -> VideoProbeInfo:
    """Inspecciona el video con ffprobe (acepta iPhone MOV/HEVC, VFR, rotación y GPMF)."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        err_detail = proc.stderr.strip() or "error desconocido"
        raise RuntimeError(f"ffprobe rechazó el archivo {video_path.name}: {err_detail}")

    data = json.loads(proc.stdout or "{}")
    streams: list[dict[str, Any]] = data.get("streams") or []
    fmt: dict[str, Any] = data.get("format") or {}

    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video_stream:
        raise RuntimeError(f"El archivo {video_path.name} no contiene ningún flujo de video válido")

    raw_width = int(video_stream.get("width") or 0)
    raw_height = int(video_stream.get("height") or 0)
    if raw_width <= 0 or raw_height <= 0:
        raise RuntimeError(f"Resolución de video inválida en {video_path.name}")

    rotation_degrees = _extract_rotation_degrees(video_stream)
    if rotation_degrees in (90, 270):
        width, height = raw_height, raw_width
    else:
        width, height = raw_width, raw_height

    avg_fps = _parse_fraction(video_stream.get("avg_frame_rate"))
    r_fps = _parse_fraction(video_stream.get("r_frame_rate"))
    fps = avg_fps if avg_fps > 0 else r_fps
    is_vfr = False
    if avg_fps > 0 and r_fps > 0:
        is_vfr = abs(r_fps - avg_fps) / max(r_fps, avg_fps) > 0.015

    duration_raw = fmt.get("duration") or video_stream.get("duration") or 0
    try:
        duration_seconds = max(0.0, float(duration_raw))
    except (TypeError, ValueError):
        duration_seconds = 0.0

    # Priorizar com.apple.quicktime.creationdate (con zona horaria), luego creation_time.
    fmt_tags = fmt.get("tags") or {}
    vid_tags = video_stream.get("tags") or {}
    recorded_at: datetime | None = None
    for candidate in (
        _lookup_tag_ci(fmt_tags, "com.apple.quicktime.creationdate"),
        _lookup_tag_ci(vid_tags, "com.apple.quicktime.creationdate"),
        _lookup_tag_ci(fmt_tags, "creation_time"),
        _lookup_tag_ci(vid_tags, "creation_time"),
    ):
        recorded_at = parse_media_timestamp(candidate)
        if recorded_at is not None:
            break

    gpmf_stream_index: int | None = None
    for s in streams:
        codec_tag = str(s.get("codec_tag_string") or "").lower()
        handler = str(_lookup_tag_ci(s.get("tags"), "handler_name") or "").lower()
        if codec_tag == "gpmd" or "gopro met" in handler:
            gpmf_stream_index = int(s["index"])
            break

    return VideoProbeInfo(
        duration_seconds=round(duration_seconds, 3),
        width=width,
        height=height,
        raw_width=raw_width,
        raw_height=raw_height,
        fps=round(fps, 3),
        codec=str(video_stream.get("codec_name") or "unknown"),
        rotation_degrees=rotation_degrees,
        is_vfr=is_vfr,
        has_gpmf_stream=gpmf_stream_index is not None,
        gpmf_stream_index=gpmf_stream_index,
        recorded_at=recorded_at,
    )


def _parse_ffprobe_pts_lines(stdout: str, start_seconds: float, end_seconds: float) -> list[float]:
    values: list[float] = []
    min_t = max(0.0, start_seconds - 0.001)
    for line in stdout.splitlines():
        token = line.strip().rstrip(",")
        if not token or token == "N/A":
            continue
        try:
            pts = float(token)
        except ValueError:
            continue
        if pts < min_t or pts >= end_seconds:
            continue
        values.append(pts)

    if not values:
        return []

    values.sort()
    deduped: list[float] = [values[0]]
    for pts in values[1:]:
        if pts - deduped[-1] >= 0.0005:
            deduped.append(pts)
    return deduped


def probe_video_frame_timestamps(
    video_path: Path,
    start_seconds: float,
    end_seconds: float,
) -> list[float]:
    """Obtiene los PTS reales (en segundos) dentro de [start_seconds, end_seconds)."""
    interval_start = max(0.0, start_seconds - 2.0)
    interval_arg = f"{interval_start:.3f}%{end_seconds:.3f}"

    cmd_packet = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-read_intervals",
        interval_arg,
        "-show_entries",
        "packet=pts_time",
        "-of",
        "csv=p=0",
        str(video_path),
    ]
    proc = subprocess.run(cmd_packet, capture_output=True, text=True, check=False)
    if proc.returncode == 0:
        pts_list = _parse_ffprobe_pts_lines(proc.stdout, start_seconds, end_seconds)
        if pts_list:
            return pts_list

    cmd_frame = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-read_intervals",
        interval_arg,
        "-show_entries",
        "frame=best_effort_timestamp_time",
        "-of",
        "csv=p=0",
        str(video_path),
    ]
    proc_frame = subprocess.run(cmd_frame, capture_output=True, text=True, check=False)
    if proc_frame.returncode != 0:
        raise RuntimeError(
            f"No se pudieron leer los timestamps PTS del video: {proc_frame.stderr.strip()}"
        )
    return _parse_ffprobe_pts_lines(proc_frame.stdout, start_seconds, end_seconds)


def _balanced_or_expr(clauses: list[str]) -> str:
    """Construye árbol balanceado A+B para evitar límites de profundidad de FFmpeg."""
    if len(clauses) == 1:
        return clauses[0]
    mid = len(clauses) // 2
    left = _balanced_or_expr(clauses[:mid])
    right = _balanced_or_expr(clauses[mid:])
    return f"({left}+{right})"


def _jpeg_quality_to_qscale(jpeg_quality: int) -> int:
    # q:v 1..31 donde 2 equivale a ~95% JPEG en encoder MJPEG de FFmpeg.
    if jpeg_quality >= 98:
        return 1
    if jpeg_quality >= 90:
        return 2
    if jpeg_quality >= 80:
        return 3
    return 4


_SHOWINFO_RE = re.compile(r"\bn:\s*(\d+)\b.*\bpts_time:\s*([0-9eE.+-]+)\b")


def extract_frames_at_timestamps(
    video_path: Path,
    target_pts_list: list[float],
    output_dir: Path,
    jpeg_quality: int = 95,
    chunk_size: int = 40,
) -> list[ExtractedFrameFile]:
    """Decodifica únicamente los fotogramas pedidos por PTS real en JPEG completo y derecho."""
    if not target_pts_list:
        return []

    output_dir.mkdir(parents=True, exist_ok=True)
    sorted_targets = sorted(target_pts_list)
    qscale = _jpeg_quality_to_qscale(jpeg_quality)
    extracted: list[ExtractedFrameFile] = []

    for chunk_idx in range(0, len(sorted_targets), chunk_size):
        chunk_targets = sorted_targets[chunk_idx : chunk_idx + chunk_size]
        chunk_dir = output_dir / f"chunk_{chunk_idx:05d}"
        chunk_dir.mkdir(parents=True, exist_ok=True)

        clauses = [f"between(t,{max(0.0, t - 0.004):.4f},{t + 0.004:.4f})" for t in chunk_targets]
        filter_script_path = chunk_dir / "select.filter"
        filter_script_path.write_text(
            f"select='{_balanced_or_expr(clauses)}',showinfo",
            encoding="utf-8",
        )

        seek_start = max(0.0, chunk_targets[0] - 2.0)
        chunk_end = chunk_targets[-1] + 0.5
        out_pattern = chunk_dir / "frame_%06d.jpg"

        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "info",
            "-copyts",
            "-ss",
            f"{seek_start:.3f}",
            "-i",
            str(video_path),
            "-to",
            f"{chunk_end:.3f}",
            "-filter_script:v",
            str(filter_script_path),
            "-fps_mode",
            "passthrough",
            "-q:v",
            str(qscale),
            "-f",
            "image2",
            str(out_pattern),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(
                f"ffmpeg falló extrayendo fotogramas: {proc.stderr[-600:]}"
            )

        pts_by_n: dict[int, float] = {}
        for line in proc.stderr.splitlines():
            if "Parsed_showinfo" not in line and "pts_time:" not in line:
                continue
            match = _SHOWINFO_RE.search(line)
            if match:
                pts_by_n[int(match.group(1))] = float(match.group(2))

        files = sorted(chunk_dir.glob("frame_*.jpg"))
        seen_target_indices: set[int] = set()
        for seq_idx, file_path in enumerate(files):
            actual_pts = pts_by_n.get(seq_idx)
            if actual_pts is None:
                continue
            # Asocia cada frame extraído al target más cercano para evitar duplicados por ventana.
            nearest_idx = min(
                range(len(chunk_targets)),
                key=lambda i: abs(chunk_targets[i] - actual_pts),
            )
            if abs(chunk_targets[nearest_idx] - actual_pts) > 0.02:
                continue
            if nearest_idx in seen_target_indices:
                continue
            seen_target_indices.add(nearest_idx)
            extracted.append(ExtractedFrameFile(pts_seconds=actual_pts, path=file_path))

    extracted.sort(key=lambda item: item.pts_seconds)
    return extracted
