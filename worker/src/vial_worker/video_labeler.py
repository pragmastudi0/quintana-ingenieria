from __future__ import annotations

import hashlib
import math
import subprocess
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from vial_worker.chainage import (
    ChainageCalibrationResult,
    GpxTrackIndex,
    evaluate_chainage_at_timestamp,
    format_chainage_km_plus_m,
)
from vial_worker.gps import (
    GpsPoint,
    compute_position_confidence,
    estimate_chainage_km,
    interpolate_position,
)

# Zona horaria de Argentina / Córdoba (UTC-3 sin DST) para mostrar fecha/hora en el rótulo
_AR_TZ = timezone(timedelta(hours=-3))


@dataclass(frozen=True)
class LabeledVideoResult:
    output_path: Path
    sha256: str
    file_size_bytes: int
    width: int
    height: int
    duration_seconds: float
    crf: int
    encoding_ms: int


def _format_ass_time(seconds: float) -> str:
    safe = max(0.0, float(seconds))
    total_cs = int(round(safe * 100.0))
    cs = total_cs % 100
    total_s = total_cs // 100
    sec = total_s % 60
    total_m = total_s // 60
    minutes = total_m % 60
    hours = total_m // 60
    return f"{hours}:{minutes:02d}:{sec:02d}.{cs:02d}"


def _escape_ass_text(text: str) -> str:
    return text.replace("{", r"\{").replace("}", r"\}")


def _even_scale_dimensions(
    src_width: int,
    src_height: int,
    max_width: int = 1920,
) -> tuple[int, int]:
    """Escala proporcionalmente a <= max_width garantizando ancho y alto pares para libx264."""
    w = max(2, int(src_width))
    h = max(2, int(src_height))
    if w > max_width:
        scale = float(max_width) / float(w)
        out_w = max_width
        out_h = max(2, int(round((h * scale) / 2.0) * 2))
    else:
        out_w = max(2, int(round(w / 2.0) * 2))
        out_h = max(2, int(round(h / 2.0) * 2))
    return out_w, out_h


def _format_local_dt(dt_utc: datetime | None) -> str:
    if dt_utc is None:
        return "Fecha sin registro"
    aware = dt_utc.astimezone(UTC) if dt_utc.tzinfo else dt_utc.replace(tzinfo=UTC)
    local = aware.astimezone(_AR_TZ)
    return local.strftime("%Y-%m-%d %H:%M:%S")


def generate_chainage_ass(
    *,
    duration_seconds: float,
    route_label: str,
    direction: str,
    source_sha256: str,
    effective_video_start_utc: datetime | None,
    gps_time_offset_seconds: float,
    gps_points: list[GpsPoint],
    calibration: ChainageCalibrationResult | None = None,
    km_from: float | None = None,
    km_to: float | None = None,
    sync_assumed_start: bool = False,
    max_gps_gap_seconds: float = 10.0,
    sample_step_seconds: float = 0.2,
    banner_duration_seconds: float = 3.0,
) -> str:
    """Genera un archivo ASS proporcional con rótulo de progresiva, hitos KM y pie inmutable."""
    dur = max(0.5, float(duration_seconds))
    header = "\n".join(
        [
            "[Script Info]",
            "Title: Trazabilidad Vial - Copia Derivada Rotulada",
            "ScriptType: v4.00+",
            "PlayResX: 1920",
            "PlayResY: 1080",
            "ScaledBorderAndShadow: yes",
            "WrapStyle: 2",
            "",
            "[V4+ Styles]",
            (
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
                "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, "
                "Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, "
                "MarginV, Encoding"
            ),
            (
                "Style: TopHud,DejaVu Sans,34,&H00FFFFFF,&H00FFFFFF,&H66101820,&H66101820,"
                "-1,0,0,0,100,100,0,0,3,14,0,7,36,36,28,1"
            ),
            (
                "Style: KmBanner,DejaVu Sans,54,&H0038D8FF,&H0038D8FF,&H750C2E39,&H750C2E39,"
                "-1,0,0,0,100,100,0,0,3,18,0,8,36,36,30,1"
            ),
            (
                "Style: FooterNote,DejaVu Sans,24,&H00E8ECEE,&H00E8ECEE,&H66101820,&H66101820,"
                "0,0,0,0,100,100,0,0,3,10,0,2,36,36,22,1"
            ),
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )

    gpx_index = GpxTrackIndex(gps_points) if len(gps_points) >= 2 else None
    track_origin_utc = gps_points[0].timestamp_utc if gps_points else None
    has_gps = bool(gps_points and effective_video_start_utc is not None)

    hud_spans: list[tuple[float, float, str]] = []
    banners: list[tuple[float, float, str]] = []
    prev_km: float | None = None
    last_banner_end = -1.0

    cum_m_fallback = 0.0
    prev_pos_lat_lon: tuple[float, float] | None = None

    t = 0.0
    step = max(0.1, float(sample_step_seconds))
    while t < dur - 1e-4:
        t_end = min(dur, t + step)
        km_val: float | None = None
        conf_label = "none"
        captured_at: datetime | None = None

        if has_gps and effective_video_start_utc is not None:
            captured_at = effective_video_start_utc + timedelta(
                seconds=t + float(gps_time_offset_seconds)
            )
            if calibration is not None and gpx_index is not None:
                ev = evaluate_chainage_at_timestamp(
                    gpx_index,
                    calibration,
                    captured_at,
                    max_gps_gap_seconds=max_gps_gap_seconds,
                )
                km_val = ev.chainage_km
                conf_label = ev.position_confidence
            else:
                pos = interpolate_position(
                    gps_points, captured_at, max_gap_seconds=max_gps_gap_seconds
                )
                if pos is not None:
                    if gpx_index is not None:
                        sampled = gpx_index.sample_at_time(
                            captured_at, max_gap_seconds=max_gps_gap_seconds
                        )
                        if sampled is not None:
                            cum_m_fallback = sampled[0]
                    elif prev_pos_lat_lon is not None and track_origin_utc is not None:
                        from vial_worker.gps import haversine_meters

                        cum_m_fallback += haversine_meters(
                            prev_pos_lat_lon[0], prev_pos_lat_lon[1], pos.lat, pos.lon
                        )
                    prev_pos_lat_lon = (pos.lat, pos.lon)
                    km_val = estimate_chainage_km(
                        km_from, km_to, cum_m_fallback, direction=direction
                    )
                    conf_label = compute_position_confidence(
                        True,
                        pos.gap_seconds,
                        anchored_without_video_clock=sync_assumed_start,
                    )

        if km_val is None:
            hud_text = (
                f"Sin posición GPS\\N"
                f"{_escape_ass_text(route_label)} · {_escape_ass_text(direction)}"
            )
        else:
            km_label = format_chainage_km_plus_m(km_val)
            conf_note = f"conf. {conf_label}"
            if sync_assumed_start:
                conf_note = f"{conf_note} · sync supuesta"
            dt_str = _format_local_dt(captured_at)
            hud_text = (
                f"{km_label}  ({conf_note})\\N"
                f"{_escape_ass_text(route_label)} · {_escape_ass_text(direction)} · {dt_str}"
            )

            # Aviso destacado al cruzar cada km entero
            if prev_km is not None and abs(km_val - prev_km) < 0.25:
                prev_floor = math.floor(prev_km + 1e-6)
                curr_floor = math.floor(km_val + 1e-6)
                crossed_int: int | None = None
                if curr_floor > prev_floor:
                    crossed_int = curr_floor
                elif curr_floor < prev_floor:
                    crossed_int = prev_floor
                if crossed_int is not None and t >= last_banner_end - 0.1:
                    b_start = max(t, last_banner_end)
                    b_end = min(dur, b_start + banner_duration_seconds)
                    if b_end > b_start + 0.1:
                        banners.append((b_start, b_end, f"KM {crossed_int}"))
                        last_banner_end = b_end

            prev_km = km_val

        if hud_spans and hud_spans[-1][2] == hud_text:
            s0, _, txt = hud_spans[-1]
            hud_spans[-1] = (s0, t_end, txt)
        else:
            hud_spans.append((t, t_end, hud_text))

        t = t_end

    lines = [header]
    for start_s, end_s, txt in hud_spans:
        lines.append(
            f"Dialogue: 0,{_format_ass_time(start_s)},{_format_ass_time(end_s)},"
            f"TopHud,,0,0,0,,{txt}"
        )
    for start_s, end_s, b_txt in banners:
        lines.append(
            f"Dialogue: 1,{_format_ass_time(start_s)},{_format_ass_time(end_s)},"
            f"KmBanner,,0,0,0,,{b_txt}"
        )

    short_sha = (source_sha256 or "")[:16] or "sin-hash"
    footer_text = (
        f"Progresiva estimada – copia derivada – original SHA-256: {short_sha}"
    )
    lines.append(
        f"Dialogue: 2,{_format_ass_time(0.0)},{_format_ass_time(dur)},"
        f"FooterNote,,0,0,0,,{_escape_ass_text(footer_text)}"
    )
    return "\n".join(lines) + "\n"


def _compute_sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _parse_ass_hud_timeline(
    ass_content: str,
) -> tuple[list[tuple[float, float, str]], list[tuple[float, float, str]], str]:
    """Extrae intervalos (TopHud, KmBanner, FooterNote) desde un texto ASS."""
    hud: list[tuple[float, float, str]] = []
    banners: list[tuple[float, float, str]] = []
    footer = ""

    def _to_sec(ts: str) -> float:
        h, m, s = ts.split(":")
        return int(h) * 3600.0 + int(m) * 60.0 + float(s)

    for raw_line in ass_content.splitlines():
        if not raw_line.startswith("Dialogue:"):
            continue
        parts = raw_line.split(",", 9)
        if len(parts) < 10:
            continue
        start_s = _to_sec(parts[1].strip())
        end_s = _to_sec(parts[2].strip())
        style = parts[3].strip()
        text = parts[9].replace("\\{", "{").replace("\\}", "}")
        if style == "TopHud":
            hud.append((start_s, end_s, text))
        elif style == "KmBanner":
            banners.append((start_s, end_s, text))
        elif style == "FooterNote":
            footer = text
    return hud, banners, footer


@lru_cache(maxsize=1)
def ffmpeg_supports_ass() -> bool:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-filters"],
        capture_output=True,
        text=True,
        check=False,
    )
    return " ass " in (proc.stdout or "")


def _draw_rgba_overlay_frame(
    *,
    width: int,
    height: int,
    hud_text: str,
    banner_text: str | None,
    footer_text: str,
) -> bytes:
    """Dibuja un fotograma RGBA (960x540 o proporcional) para overlay de FFmpeg."""
    bgr = np.zeros((height, width, 3), dtype=np.uint8)
    alpha = np.zeros((height, width), dtype=np.uint8)

    scale = width / 1280.0
    font = cv2.FONT_HERSHEY_SIMPLEX

    def _put_box_lines(
        lines: list[str],
        *,
        x: int,
        y: int,
        font_scale: float,
        color: tuple[int, int, int],
        thickness: int,
        centered: bool = False,
        bottom_align: bool = False,
    ) -> None:
        sizes = [cv2.getTextSize(ln, font, font_scale, thickness)[0] for ln in lines]
        max_w = max((s[0] for s in sizes), default=10)
        line_h = max((s[1] for s in sizes), default=14)
        pad_x = max(8, round(12 * scale))
        pad_y = max(6, round(8 * scale))
        gap = max(4, round(6 * scale))
        total_h = len(lines) * line_h + max(0, len(lines) - 1) * gap + 2 * pad_y
        box_w = max_w + 2 * pad_x

        bx1 = max(4, (width - box_w) // 2) if centered else x
        by1 = max(4, height - total_h - y) if bottom_align else y
        bx2 = min(width - 4, bx1 + box_w)
        by2 = min(height - 4, by1 + total_h)

        bgr[by1:by2, bx1:bx2] = (28, 22, 16)
        alpha[by1:by2, bx1:bx2] = 170

        cur_y = by1 + pad_y + line_h
        for ln, (tw, _) in zip(lines, sizes, strict=False):
            tx = bx1 + (box_w - tw) // 2 if centered else bx1 + pad_x
            cv2.putText(bgr, ln, (tx, cur_y), font, font_scale, color, thickness, cv2.LINE_AA)
            alpha_box_mask = np.any(bgr[by1:by2, bx1:bx2] != (28, 22, 16), axis=2)
            alpha[by1:by2, bx1:bx2][alpha_box_mask] = 255
            cur_y += line_h + gap

    hud_lines = [ln for ln in hud_text.split("\\N") if ln]
    if hud_lines:
        _put_box_lines(
            hud_lines,
            x=max(12, round(24 * scale)),
            y=max(10, round(18 * scale)),
            font_scale=0.68 * scale,
            color=(255, 255, 255),
            thickness=max(1, round(1.8 * scale)),
        )

    if banner_text:
        _put_box_lines(
            [banner_text],
            x=0,
            y=max(12, round(20 * scale)),
            font_scale=1.05 * scale,
            color=(56, 216, 255),
            thickness=max(2, round(2.5 * scale)),
            centered=True,
        )

    if footer_text:
        _put_box_lines(
            [footer_text],
            x=0,
            y=max(10, round(16 * scale)),
            font_scale=0.48 * scale,
            color=(235, 238, 240),
            thickness=max(1, round(1.3 * scale)),
            centered=True,
            bottom_align=True,
        )

    rgba = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGBA)
    rgba[:, :, 3] = alpha
    return rgba.tobytes()


def render_labeled_video(
    *,
    input_path: Path,
    output_path: Path,
    ass_content: str,
    src_width: int,
    src_height: int,
    duration_seconds: float,
    crf: int = 22,
    preset: str = "veryfast",
    max_width: int = 1920,
    is_aborted: Callable[[], bool] | None = None,
    on_progress: Callable[[int], None] | None = None,
) -> LabeledVideoResult:
    """Codifica copia derivada H.264 1080p en una sola pasada FFmpeg con rótulo proporcional."""
    out_w, out_h = _even_scale_dimensions(src_width, src_height, max_width=max_width)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    dur = max(0.5, float(duration_seconds))

    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="vial-ass-") as tmp_dir:
        use_ass = ffmpeg_supports_ass()
        if use_ass:
            ass_path = Path(tmp_dir) / "overlay.ass"
            ass_path.write_text(ass_content, encoding="utf-8")
            vf_expr = f"scale={out_w}:{out_h},ass={ass_path.as_posix()}"
            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(input_path),
                "-vf",
                vf_expr,
                "-c:v",
                "libx264",
                "-crf",
                str(crf),
                "-preset",
                preset,
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-nostats",
                str(output_path),
            ]
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            pipe_writer = None
        else:
            # Fallback para builds de FFmpeg sin libass (p.ej. Homebrew macOS): overlay RGBA piped
            ov_w, ov_h = _even_scale_dimensions(out_w, out_h, max_width=960)
            ov_fps = 5.0
            hud_spans, banner_spans, footer_text = _parse_ass_hud_timeline(ass_content)
            filter_complex = (
                f"[0:v]scale={out_w}:{out_h}[base];"
                f"[1:v]scale={ov_w * 2 if ov_w < out_w else out_w}:{out_h}[ov];"
                "[base][ov]overlay=0:0:eof_action=pass[outv]"
            )
            if ov_w != out_w or ov_h != out_h:
                filter_complex = (
                    f"[0:v]scale={out_w}:{out_h}[base];"
                    f"[1:v]scale={out_w}:{out_h}[ov];"
                    "[base][ov]overlay=0:0:eof_action=pass[outv]"
                )
            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(input_path),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "-s",
                f"{ov_w}x{ov_h}",
                "-r",
                f"{ov_fps}",
                "-i",
                "pipe:0",
                "-filter_complex",
                filter_complex,
                "-map",
                "[outv]",
                "-map",
                "0:a?",
                "-c:v",
                "libx264",
                "-crf",
                str(crf),
                "-preset",
                preset,
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-nostats",
                str(output_path),
            ]
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=0,
            )

            import threading

            def _feed_overlay() -> None:
                assert proc.stdin is not None
                total_frames = max(1, int(math.ceil(dur * ov_fps)))
                hud_idx = 0
                banner_idx = 0
                try:
                    for f_idx in range(total_frames):
                        if is_aborted and is_aborted():
                            break
                        cur_t = f_idx / ov_fps
                        while hud_idx + 1 < len(hud_spans) and cur_t >= hud_spans[hud_idx][1]:
                            hud_idx += 1
                        hud_txt = hud_spans[hud_idx][2] if hud_spans else ""
                        while (
                            banner_idx < len(banner_spans)
                            and cur_t >= banner_spans[banner_idx][1]
                        ):
                            banner_idx += 1
                        b_txt = (
                            banner_spans[banner_idx][2]
                            if (
                                banner_idx < len(banner_spans)
                                and banner_spans[banner_idx][0]
                                <= cur_t
                                <= banner_spans[banner_idx][1]
                            )
                            else None
                        )
                        raw = _draw_rgba_overlay_frame(
                            width=ov_w,
                            height=ov_h,
                            hud_text=hud_txt,
                            banner_text=b_txt,
                            footer_text=footer_text,
                        )
                        proc.stdin.write(raw)
                except BrokenPipeError:
                    pass
                finally:
                    try:
                        proc.stdin.close()
                    except Exception:
                        pass

            pipe_writer = threading.Thread(target=_feed_overlay, daemon=True)
            pipe_writer.start()

        last_pct = -1
        try:
            assert proc.stdout is not None
            for raw_line in iter(proc.stdout.readline, b"" if not use_ass else ""):
                if is_aborted and is_aborted():
                    proc.kill()
                    proc.wait(timeout=5)
                    raise InterruptedError("Codificación de video rotulado abortada")
                line = (
                    raw_line.decode("utf-8", errors="ignore")
                    if isinstance(raw_line, bytes)
                    else raw_line
                ).strip()
                if line.startswith("out_time_us="):
                    val = line.split("=", 1)[1].strip()
                    if val.isdigit():
                        cur_s = int(val) / 1_000_000.0
                        pct = max(0, min(99, int((cur_s / dur) * 100.0)))
                        if on_progress and pct >= last_pct + 5:
                            last_pct = pct
                            on_progress(pct)
            _, stderr_raw = proc.communicate(timeout=30)
            if pipe_writer is not None:
                pipe_writer.join(timeout=2.0)
            if proc.returncode != 0:
                stderr_text = (
                    stderr_raw.decode("utf-8", errors="ignore")
                    if isinstance(stderr_raw, bytes)
                    else (stderr_raw or "")
                )
                raise RuntimeError(
                    f"FFmpeg falló al renderizar video rotulado (code={proc.returncode}): "
                    f"{stderr_text[-400:]}"
                )
        except Exception:
            if proc.poll() is None:
                proc.kill()
            raise

    encoding_ms = max(1, int(round((time.monotonic() - t0) * 1000.0)))
    if on_progress:
        on_progress(100)

    out_sha = _compute_sha256_file(output_path)
    out_size = output_path.stat().st_size
    return LabeledVideoResult(
        output_path=output_path,
        sha256=out_sha,
        file_size_bytes=out_size,
        width=out_w,
        height=out_h,
        duration_seconds=dur,
        crf=crf,
        encoding_ms=encoding_ms,
    )
