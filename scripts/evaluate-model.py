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


# Auditoría M-10: el AP se calcula con todas las detecciones desde 0,001 (como COCO/Colab);
# precisión y recall se informan aparte, al umbral de operación del modelo.
AP_CONFIDENCE_THRESHOLD = 0.001


def _read_image(img_root: Path, fname: str) -> np.ndarray:
    """Auditoría A-08: una imagen faltante o ilegible es un error, nunca una imagen negra."""
    img_file = img_root / fname
    if not img_file.is_file():
        raise FileNotFoundError(f"Falta la imagen {fname} en {img_root}")
    bgr = cv2.imread(str(img_file), cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError(f"No se pudo decodificar la imagen {fname} ({img_file})")
    return bgr


def _default_images_root(dataset_dir: Path) -> Path:
    # Los exports COCO de prueba pueden traer las imágenes en images/ o en la raíz.
    sub = dataset_dir / "images"
    return sub if sub.is_dir() else dataset_dir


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
    img_root = images_dir or _default_images_root(dataset_dir)

    if task == "pavement":
        operating = OnnxDetector(model_path, metadata_path)
        operating_threshold = float(operating.metadata.confidence_threshold)
        detector = OnnxDetector(
            model_path,
            metadata_path,
            confidence_threshold_override=AP_CONFIDENCE_THRESHOLD,
        )
        gt_by_image: dict[str, list[dict[str, Any]]] = {}
        pred_by_image: dict[str, list[dict[str, Any]]] = {}

        for item in target_items:
            fname = item["image_filename"]
            gt_by_image[fname] = item.get("boxes") or []
            bgr = _read_image(img_root, fname)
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
        # Pasada aparte al umbral de operación: precisión y recall que verá el usuario.
        op_preds = {
            fname: [p for p in preds if p["confidence"] >= operating_threshold]
            for fname, preds in pred_by_image.items()
        }
        op_metrics = compute_pavement_metrics(gt_by_image, op_preds)
        metrics["images_evaluated"] = len(target_items)
        metrics["ap_confidence_threshold"] = AP_CONFIDENCE_THRESHOLD
        metrics["operating_threshold"] = operating_threshold
        metrics["operating_point"] = {
            "per_class": {
                cls: {k: v for k, v in vals.items() if k != "ap50"}
                for cls, vals in op_metrics["per_class"].items()
            },
        }
        return metrics, detector.metadata.model_name, detector.metadata.model_version

    if task == "paint":
        segmenter = OnnxPaintSegmenter(model_path, metadata_path)
        gt_masks: list[np.ndarray] = []
        pred_masks: list[np.ndarray] = []
        poly_cls = {"borde": 1, "eje": 2, "otras": 3}

        for item in target_items:
            h, w = int(item["height"]), int(item["width"])
            bgr = _read_image(img_root, item["image_filename"])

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
        metrics["images_evaluated"] = len(target_items)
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

    print(f"Imágenes evaluadas: {metrics['images_evaluated']}")
    print(
        json.dumps(
            {
                "task": args.task,
                "images_evaluated": metrics["images_evaluated"],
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
