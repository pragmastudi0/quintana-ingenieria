#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from vial_worker.dataset_tools import (
    compute_paint_iou,
    compute_pavement_metrics,
    import_coco_dataset,
    persist_model_evaluation,
)
from vial_worker.detector import OnnxDetector
from vial_worker.paint_segmenter import OnnxPaintSegmenter, decompress_mask


def evaluate_directory(
    *,
    task: str,
    model_path: Path,
    metadata_path: Path | None,
    dataset_dir: Path,
    images_dir: Path | None,
    split: str = "test",
) -> tuple[dict[str, Any], str, str]:
    items = import_coco_dataset(
        dataset_dir / "annotations.json",
        dataset_dir / "manifest.json",
    )
    target_items = [it for it in items if it["split"] == split] or items
    img_root = images_dir or (dataset_dir / "images")

    if task == "pavement":
        detector = OnnxDetector(model_path, metadata_path)
        gt_by_image: dict[str, list[dict[str, Any]]] = {}
        pred_by_image: dict[str, list[dict[str, Any]]] = {}

        for item in target_items:
            fname = item["image_filename"]
            gt_by_image[fname] = item.get("boxes") or []
            img_file = img_root / fname
            if img_file.is_file():
                bgr = cv2.imread(str(img_file), cv2.IMREAD_COLOR)
            else:
                bgr = np.zeros((int(item["height"]), int(item["width"]), 3), dtype=np.uint8)
            dets = detector.detect(bgr, frame_key=fname)
            pred_by_image[fname] = [
                {
                    "class_code": d.rdd_code,
                    "confidence": d.confidence,
                    "x": float(d.bbox_xyxy[0]),
                    "y": float(d.bbox_xyxy[1]),
                    "w": float(d.bbox_xyxy[2] - d.bbox_xyxy[0]),
                    "h": float(d.bbox_xyxy[3] - d.bbox_xyxy[1]),
                }
                for d in dets
            ]

        metrics = compute_pavement_metrics(gt_by_image, pred_by_image)
        return metrics, detector.metadata.model_name, detector.metadata.model_version

    if task == "paint":
        segmenter = OnnxPaintSegmenter(model_path, metadata_path)
        gt_masks: list[np.ndarray] = []
        pred_masks: list[np.ndarray] = []
        poly_cls = {"borde": 1, "eje": 2, "otras": 3}

        for item in target_items:
            h, w = int(item["height"]), int(item["width"])
            img_file = img_root / item["image_filename"]
            if img_file.is_file():
                bgr = cv2.imread(str(img_file), cv2.IMREAD_COLOR)
            else:
                bgr = np.zeros((h, w, 3), dtype=np.uint8)

            res = segmenter.segment(bgr, frame_key=item["image_filename"])
            pred_mask = decompress_mask(res.mask_zlib, res.mask_width, res.mask_height)

            gt_mask = np.zeros((h, w), dtype=np.uint8)
            for poly in item.get("paint_polygons") or []:
                cid = poly_cls.get(str(poly["marking_type"]).lower(), 0)
                if cid == 0:
                    continue
                pts = np.asarray(poly["polygon"], dtype=np.int32).reshape((-1, 2))
                cv2.fillPoly(gt_mask, [pts], cid)

            if gt_mask.shape != pred_mask.shape:
                gt_mask = cv2.resize(
                    gt_mask, (res.mask_width, res.mask_height), interpolation=cv2.INTER_NEAREST
                )
            gt_masks.append(gt_mask)
            pred_masks.append(pred_mask)

        metrics = compute_paint_iou(gt_masks, pred_masks)
        return metrics, segmenter.metadata.model_name, segmenter.metadata.model_version

    raise ValueError(f"Tarea desconocida: {task}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluar modelo ONNX sobre dataset COCO")
    parser.add_argument("--task", required=True, choices=["pavement", "paint"])
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--metadata", type=Path, default=None)
    parser.add_argument("--dataset-dir", required=True, type=Path)
    parser.add_argument("--images-dir", type=Path, default=None)
    parser.add_argument("--split", default="test")
    parser.add_argument("--database-url", default=None)
    parser.add_argument("--org-id", default=None)
    parser.add_argument("--dataset-version-id", default=None)
    args = parser.parse_args()

    metrics, model_name, model_version = evaluate_directory(
        task=args.task,
        model_path=args.model,
        metadata_path=args.metadata,
        dataset_dir=args.dataset_dir,
        images_dir=args.images_dir,
        split=args.split,
    )

    eval_id = None
    if args.database_url and args.org_id and args.dataset_version_id:
        eval_id = str(
            persist_model_evaluation(
                args.database_url,
                org_id=args.org_id,
                dataset_version_id=args.dataset_version_id,
                model_name=model_name,
                model_version=model_version,
                task_type=args.task,
                metrics=metrics,
            )
        )

    print(
        json.dumps(
            {
                "task": args.task,
                "model_name": model_name,
                "model_version": model_version,
                "evaluation_id": eval_id,
                "metrics": metrics,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
