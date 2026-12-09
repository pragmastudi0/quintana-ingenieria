#!/usr/bin/env python3
"""Extrae N fotogramas distribuidos de un video real y superpone la máscara de ClassicPaintSegmenter."""

from __future__ import annotations

import argparse
import json
import subprocess
import tempfile
import time
from pathlib import Path

import cv2
import numpy as np
from vial_worker.config import WorkerSettings
from vial_worker.media import probe_video
from vial_worker.paint_segmenter import ClassicPaintSegmenter, decompress_mask


def extract_frame_bgr(video_path: Path, timestamp_s: float) -> np.ndarray | None:
    """Extrae un fotograma con ffmpeg respetando orientación/rotación del video."""
    with tempfile.NamedTemporaryFile(suffix=".jpg") as tmp:
        cmd = [
            "ffmpeg",
            "-y",
            "-ss",
            f"{timestamp_s:.3f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            tmp.name,
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            return None
        bgr = cv2.imread(tmp.name, cv2.IMREAD_COLOR)
        return bgr


def draw_overlay(
    bgr: np.ndarray,
    seg: ClassicPaintSegmenter,
    *,
    mask: np.ndarray,
    edge_pct: float,
    center_pct: float,
    other_pct: float,
    timestamp_s: float,
    elapsed_ms: float,
    idx: int,
) -> np.ndarray:
    """Superpone máscara de clases (1=borde cian, 2=eje amarillo, 3=otras magenta) y trapecio ROI."""
    target_w = 960
    scale = target_w / max(1, bgr.shape[1])
    target_h = max(1, round(bgr.shape[0] * scale))
    canvas = cv2.resize(bgr, (target_w, target_h), interpolation=cv2.INTER_AREA)

    mask_full = cv2.resize(mask, (target_w, target_h), interpolation=cv2.INTER_NEAREST)
    color_layer = np.zeros_like(canvas)
    # 1 = borde (cian brillante BGR: 255, 210, 0)
    color_layer[mask_full == 1] = (255, 210, 0)
    # 2 = eje (amarillo BGR: 0, 235, 255)
    color_layer[mask_full == 2] = (0, 235, 255)
    # 3 = otras (magenta BGR: 240, 80, 255)
    color_layer[mask_full == 3] = (240, 80, 255)

    active = mask_full > 0
    blended = canvas.copy()
    blended[active] = cv2.addWeighted(canvas[active], 0.40, color_layer[active], 0.60, 0)

    # Dibujar contorno del trapecio ROI
    poly = seg.roi_polygon_px(target_w, target_h)
    cv2.polylines(blended, [poly], isClosed=True, color=(80, 255, 120), thickness=2)

    # Barra superior legible con métricas
    cv2.rectangle(blended, (0, 0), (target_w, 54), (20, 28, 32), thickness=-1)
    header = (
        f"Fotograma #{idx:02d}  t={timestamp_s:6.1f}s  |  "
        f"Borde: {edge_pct:5.1f}%  Eje: {center_pct:5.1f}%  Otras: {other_pct:5.1f}%  |  "
        f"{elapsed_ms:4.1f} ms/frame"
    )
    cv2.putText(
        blended,
        header,
        (14, 24),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (245, 245, 245),
        1,
        cv2.LINE_AA,
    )
    legend = (
        "Leyenda: Cian = Borde | Amarillo = Eje | Magenta = Otras | "
        "Verde = Trapecio ROI (estimacion visual)"
    )
    cv2.putText(
        blended,
        legend,
        (14, 45),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.46,
        (180, 225, 220),
        1,
        cv2.LINE_AA,
    )
    return blended


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Genera 10 overlays reales para validar ClassicPaintSegmenter"
    )
    parser.add_argument(
        "--video",
        type=Path,
        default=Path("/Users/gaspar/Downloads/RP3404-1-km.mp4"),
    )
    parser.add_argument("--count", type=int, default=10)
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args()

    if not args.video.is_file():
        raise FileNotFoundError(f"No existe el video: {args.video}")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    probe = probe_video(args.video)
    duration_s = float(probe.duration_seconds or 0.0)
    if duration_s <= 5.0:
        raise RuntimeError(f"Duración insuficiente para muestrear: {duration_s}s")

    start_s = min(12.0, duration_s * 0.05)
    end_s = max(start_s + 1.0, duration_s - min(12.0, duration_s * 0.05))
    timestamps = np.linspace(start_s, end_s, args.count).tolist()

    settings = WorkerSettings(
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="preview-only",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
    )
    seg = ClassicPaintSegmenter(
        roi_top_y_ratio=settings.paint_roi_top_y_ratio,
        roi_bottom_y_ratio=settings.paint_roi_bottom_y_ratio,
        roi_top_width_ratio=settings.paint_roi_top_width_ratio,
        roi_bottom_width_ratio=settings.paint_roi_bottom_width_ratio,
        white_delta_l=settings.paint_white_delta_l,
        white_max_sat=settings.paint_white_max_sat,
        yellow_min_b=settings.paint_yellow_min_b,
        yellow_min_sat=settings.paint_yellow_min_sat,
    )

    records: list[dict[str, object]] = []
    for idx, ts in enumerate(timestamps, start=1):
        bgr = extract_frame_bgr(args.video, float(ts))
        if bgr is None:
            continue
        t0 = time.monotonic()
        res = seg.segment(bgr, frame_key=f"real:{idx}:{ts:.1f}")
        elapsed_ms = (time.monotonic() - t0) * 1000.0
        mask = decompress_mask(res.mask_zlib, res.mask_width, res.mask_height)
        overlay = draw_overlay(
            bgr,
            seg,
            mask=mask,
            edge_pct=res.edge_line_continuity_pct,
            center_pct=res.center_line_continuity_pct,
            other_pct=res.other_marking_continuity_pct,
            timestamp_s=float(ts),
            elapsed_ms=elapsed_ms,
            idx=idx,
        )
        out_file = args.out_dir / f"frame_{idx:02d}_t{round(ts):04d}s.jpg"
        cv2.imwrite(str(out_file), overlay, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        records.append(
            {
                "index": idx,
                "timestamp_s": round(float(ts), 1),
                "file": out_file.name,
                "path": str(out_file),
                "edge_line_continuity_pct": res.edge_line_continuity_pct,
                "center_line_continuity_pct": res.center_line_continuity_pct,
                "other_marking_continuity_pct": res.other_marking_continuity_pct,
                "elapsed_ms": round(elapsed_ms, 2),
                "orig_resolution": f"{bgr.shape[1]}x{bgr.shape[0]}",
            }
        )

    summary = {
        "video": str(args.video),
        "duration_s": round(duration_s, 2),
        "model_name": seg.metadata.model_name,
        "model_version": seg.metadata.model_version,
        "frames_processed": len(records),
        "avg_ms_per_frame": round(
            sum(float(r["elapsed_ms"]) for r in records) / max(1, len(records)), 2
        ),
        "frames": records,
    }
    (args.out_dir / "summary.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
