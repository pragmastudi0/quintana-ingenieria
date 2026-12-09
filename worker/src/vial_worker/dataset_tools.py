from __future__ import annotations

import json
import random
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from uuid import UUID

import cv2
import numpy as np
import psycopg

from vial_worker.gps import haversine_meters

PAVEMENT_CATEGORY_IDS: dict[str, int] = {
    "D00": 1,
    "D10": 2,
    "D20": 3,
    "D40": 4,
}
PAINT_CATEGORY_IDS: dict[str, int] = {
    "borde": 101,
    "eje": 102,
    "otras": 103,
}
ID_TO_CATEGORY: dict[int, tuple[str, str]] = {
    **{v: ("pavement", k) for k, v in PAVEMENT_CATEGORY_IDS.items()},
    **{v: ("paint", k) for k, v in PAINT_CATEGORY_IDS.items()},
}


@dataclass(frozen=True)
class DiverseFrameCandidate:
    frame_id: str
    route_id: str
    direction: str
    survey_date: str
    chainage_km: float | None
    lat: float | None
    lon: float | None
    brightness_mean: float
    has_detections: bool
    image_filename: str
    image_sha256: str
    width: int
    height: int
    route_segment_key: str
    signature_gray_32x32: np.ndarray | None = None
    image_license: str = "internal_cordoba_dataset"
    annotated_by: str = "pendiente"
    boxes: list[dict[str, Any]] = field(default_factory=list)
    paint_polygons: list[dict[str, Any]] = field(default_factory=list)


def compute_image_signature(bgr: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    return cv2.resize(gray, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)


def _brightness_bucket(brightness: float) -> str:
    if brightness < 80:
        return "oscuro"
    if brightness > 180:
        return "brillante"
    return "normal"


def select_diverse_frames(
    candidates: list[DiverseFrameCandidate],
    *,
    min_distance_m: float = 15.0,
    min_image_diff: float = 8.0,
    max_frames: int = 200,
) -> list[DiverseFrameCandidate]:
    """Selecciona fotogramas diversos evitando vecinos cercanos o visualmente casi iguales."""
    if max_frames <= 0 or not candidates:
        return []

    strata: dict[tuple[str, str, str, bool], list[DiverseFrameCandidate]] = defaultdict(list)
    for cand in candidates:
        key = (
            cand.route_id,
            cand.survey_date,
            _brightness_bucket(cand.brightness_mean),
            cand.has_detections,
        )
        strata[key].append(cand)

    # Intercalar round-robin por estrato para balancear rutas, fechas, iluminación y detecciones
    ordered: list[DiverseFrameCandidate] = []
    stratum_keys = sorted(strata.keys(), key=lambda k: (not k[3], k[1], k[0], k[2]))
    idx = 0
    while len(ordered) < len(candidates):
        progressed = False
        for sk in stratum_keys:
            bucket = strata[sk]
            if idx < len(bucket):
                ordered.append(bucket[idx])
                progressed = True
        if not progressed:
            break
        idx += 1

    selected: list[DiverseFrameCandidate] = []
    for cand in ordered:
        if len(selected) >= max_frames:
            break
        too_close = False
        for prev in selected:
            if (
                cand.route_id == prev.route_id
                and cand.survey_date == prev.survey_date
                and cand.lat is not None
                and cand.lon is not None
                and prev.lat is not None
                and prev.lon is not None
                and haversine_meters(cand.lat, cand.lon, prev.lat, prev.lon) < min_distance_m
            ):
                too_close = True
                break
            if (
                cand.signature_gray_32x32 is not None
                and prev.signature_gray_32x32 is not None
                and float(np.mean(np.abs(cand.signature_gray_32x32 - prev.signature_gray_32x32)))
                < min_image_diff
            ):
                too_close = True
                break
        if not too_close:
            selected.append(cand)

    return selected


def split_by_route_segment(
    items: list[dict[str, Any]],
    *,
    train_ratio: float = 0.7,
    val_ratio: float = 0.15,
    test_ratio: float = 0.15,
    seed: int = 42,
) -> list[dict[str, Any]]:
    """Asigna split train/val/test agrupado ESTRICTAMENTE por route_segment_key."""
    total_ratio = train_ratio + val_ratio + test_ratio
    if total_ratio <= 0:
        raise ValueError("La suma de ratios debe ser > 0")
    tr_norm = train_ratio / total_ratio
    val_norm = val_ratio / total_ratio

    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in items:
        seg_key = str(item["route_segment_key"]).strip()
        if not seg_key:
            raise ValueError("Cada ítem debe tener route_segment_key no vacío")
        groups[seg_key].append(item)

    seg_keys = sorted(groups.keys())
    rng = random.Random(seed)
    rng.shuffle(seg_keys)

    n = len(seg_keys)
    n_train = int(round(n * tr_norm))
    n_val = int(round(n * val_norm))
    if n >= 3:
        n_train = max(1, min(n - 2, n_train))
        n_val = max(1, min(n - n_train - 1, n_val))

    split_by_seg: dict[str, str] = {}
    for idx, seg_key in enumerate(seg_keys):
        if idx < n_train:
            split_by_seg[seg_key] = "train"
        elif idx < n_train + n_val:
            split_by_seg[seg_key] = "val"
        else:
            split_by_seg[seg_key] = "test"

    result: list[dict[str, Any]] = []
    for item in items:
        updated = dict(item)
        updated["split"] = split_by_seg[str(item["route_segment_key"]).strip()]
        result.append(updated)
    return result


def export_coco_dataset(
    items: list[dict[str, Any]],
    output_dir: str | Path,
) -> tuple[Path, Path]:
    """Exporta cajas D00/D10/D20/D40 y polígonos de pintura en COCO 1.0 + manifest SHA-256."""
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)

    categories = [
        {"id": cid, "name": code, "supercategory": "pavement"}
        for code, cid in PAVEMENT_CATEGORY_IDS.items()
    ] + [
        {"id": cid, "name": name, "supercategory": "paint"}
        for name, cid in PAINT_CATEGORY_IDS.items()
    ]

    images: list[dict[str, Any]] = []
    annotations: list[dict[str, Any]] = []
    manifest_images: list[dict[str, Any]] = []

    ann_id = 1
    for img_id, item in enumerate(items, start=1):
        filename = str(item["image_filename"])
        width = int(item["width"])
        height = int(item["height"])
        images.append(
            {
                "id": img_id,
                "file_name": filename,
                "width": width,
                "height": height,
                "license": 1,
            }
        )
        manifest_images.append(
            {
                "image_id": img_id,
                "file_name": filename,
                "sha256": str(item["image_sha256"]),
                "frame_id": item.get("frame_id"),
                "route_segment_key": str(item["route_segment_key"]),
                "split": item.get("split", "train"),
                "license": str(item.get("image_license") or "internal_cordoba_dataset"),
                "annotated_by": str(item.get("annotated_by") or "pendiente"),
            }
        )

        for box in item.get("boxes") or []:
            cls_code = str(box["class_code"]).upper()
            if cls_code not in PAVEMENT_CATEGORY_IDS:
                continue
            x, y, w, h = (
                float(box["x"]),
                float(box["y"]),
                float(box["w"]),
                float(box["h"]),
            )
            annotations.append(
                {
                    "id": ann_id,
                    "image_id": img_id,
                    "category_id": PAVEMENT_CATEGORY_IDS[cls_code],
                    "bbox": [x, y, w, h],
                    "area": round(max(0.0, w * h), 2),
                    "iscrowd": 0,
                    "segmentation": [],
                }
            )
            ann_id += 1

        for poly in item.get("paint_polygons") or []:
            marking = str(poly["marking_type"]).lower()
            if marking not in PAINT_CATEGORY_IDS:
                continue
            points = [float(v) for v in poly["polygon"]]
            if len(points) < 6:
                continue
            xs = points[0::2]
            ys = points[1::2]
            min_x, max_x = min(xs), max(xs)
            min_y, max_y = min(ys), max(ys)
            bbox = [min_x, min_y, max(0.0, max_x - min_x), max(0.0, max_y - min_y)]
            annotations.append(
                {
                    "id": ann_id,
                    "image_id": img_id,
                    "category_id": PAINT_CATEGORY_IDS[marking],
                    "bbox": bbox,
                    "area": round(bbox[2] * bbox[3], 2),
                    "iscrowd": 0,
                    "segmentation": [points],
                }
            )
            ann_id += 1

    coco_payload = {
        "info": {"description": "Quintana Ingenieria - Dataset Vial COCO"},
        "licenses": [{"id": 1, "name": "internal_review"}],
        "categories": categories,
        "images": images,
        "annotations": annotations,
    }
    manifest_payload = {
        "format": "coco_1.0_manifest",
        "images_count": len(manifest_images),
        "images": manifest_images,
    }

    coco_path = out / "annotations.json"
    manifest_path = out / "manifest.json"
    coco_path.write_text(json.dumps(coco_payload, indent=2), encoding="utf-8")
    manifest_path.write_text(json.dumps(manifest_payload, indent=2), encoding="utf-8")
    return coco_path, manifest_path


def import_coco_dataset(
    coco_path: str | Path,
    manifest_path: str | Path,
    *,
    default_license: str = "internal_cordoba_dataset",
    annotated_by: str = "validador",
) -> list[dict[str, Any]]:
    """Reconstruye ítems y anotaciones COCO (cajas + polígonos) conservando SHA-256 y licencia."""
    coco = json.loads(Path(coco_path).read_text(encoding="utf-8"))
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))

    manifest_by_file: dict[str, dict[str, Any]] = {
        str(m["file_name"]): m for m in (manifest.get("images") or [])
    }
    ann_by_image: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for ann in coco.get("annotations") or []:
        ann_by_image[int(ann["image_id"])].append(ann)

    cat_map: dict[int, tuple[str, str]] = dict(ID_TO_CATEGORY)
    for cat in coco.get("categories") or []:
        cid = int(cat["id"])
        cname = str(cat["name"])
        if cname.upper() in PAVEMENT_CATEGORY_IDS:
            cat_map[cid] = ("pavement", cname.upper())
        elif cname.lower() in PAINT_CATEGORY_IDS:
            cat_map[cid] = ("paint", cname.lower())

    reconstructed: list[dict[str, Any]] = []
    for img in coco.get("images") or []:
        img_id = int(img["id"])
        file_name = str(img["file_name"])
        meta = manifest_by_file.get(file_name)
        if not meta or not meta.get("sha256"):
            raise ValueError(f"Falta sha256 en manifest para {file_name}")

        boxes: list[dict[str, Any]] = []
        paint_polygons: list[dict[str, Any]] = []
        for ann in ann_by_image.get(img_id, []):
            cat_info = cat_map.get(int(ann["category_id"]))
            if not cat_info:
                continue
            kind, label = cat_info
            if kind == "pavement":
                x, y, w, h = (float(v) for v in ann["bbox"][:4])
                boxes.append({"class_code": label, "x": x, "y": y, "w": w, "h": h})
            elif kind == "paint":
                seg_list = ann.get("segmentation") or []
                if seg_list and isinstance(seg_list[0], list):
                    paint_polygons.append(
                        {"marking_type": label, "polygon": [float(v) for v in seg_list[0]]}
                    )

        reconstructed.append(
            {
                "frame_id": meta.get("frame_id"),
                "image_filename": file_name,
                "image_sha256": str(meta["sha256"]),
                "width": int(img["width"]),
                "height": int(img["height"]),
                "route_segment_key": str(meta["route_segment_key"]),
                "split": str(meta.get("split") or "train"),
                "image_license": str(meta.get("license") or default_license),
                "annotated_by": str(meta.get("annotated_by") or annotated_by),
                "boxes": boxes,
                "paint_polygons": paint_polygons,
            }
        )
    return reconstructed


def persist_dataset_version(
    database_url: str,
    *,
    org_id: UUID | str,
    name: str,
    version: str,
    description: str | None,
    split_config: dict[str, Any],
    items: list[dict[str, Any]],
    manifest: dict[str, Any],
    created_by: UUID | str | None = None,
) -> UUID:
    with psycopg.connect(database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                insert into public.dataset_versions (
                  org_id, name, version, description, split_config, manifest, created_by
                )
                values (%s::uuid, %s, %s, %s, %s::jsonb, %s::jsonb, %s::uuid)
                returning id
                """,
                (
                    str(org_id),
                    name,
                    version,
                    description,
                    json.dumps(split_config),
                    json.dumps(manifest),
                    str(created_by) if created_by else None,
                ),
            )
            row = cur.fetchone()
            assert row is not None
            dv_id: UUID = row[0]

            for item in items:
                cur.execute(
                    """
                    insert into public.dataset_items (
                      org_id, dataset_version_id, frame_id, split,
                      route_segment_key, image_filename, image_sha256,
                      image_license, annotated_by, annotations
                    )
                    values (
                      %s::uuid, %s::uuid, %s::uuid, %s,
                      %s, %s, %s,
                      %s, %s, %s::jsonb
                    )
                    """,
                    (
                        str(org_id),
                        str(dv_id),
                        str(item["frame_id"]) if item.get("frame_id") else None,
                        item["split"],
                        item["route_segment_key"],
                        item["image_filename"],
                        item["image_sha256"],
                        item["image_license"],
                        item["annotated_by"],
                        json.dumps(
                            {
                                "boxes": item.get("boxes") or [],
                                "paint_polygons": item.get("paint_polygons") or [],
                            }
                        ),
                    ),
                )
        conn.commit()
    return dv_id


def _box_iou_xywh(a: list[float], b: list[float]) -> float:
    ax1, ay1, aw, ah = a[:4]
    bx1, by1, bw, bh = b[:4]
    ax2, ay2 = ax1 + aw, ay1 + ah
    bx2, by2 = bx1 + bw, by1 + bh
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    union = max(0.0, aw * ah) + max(0.0, bw * bh) - inter
    return inter / union if union > 0.0 else 0.0


def compute_pavement_metrics(
    gt_by_image: dict[str, list[dict[str, Any]]],
    pred_by_image: dict[str, list[dict[str, Any]]],
    *,
    classes: tuple[str, ...] = ("D00", "D10", "D20", "D40"),
    iou_threshold: float = 0.5,
) -> dict[str, Any]:
    """Calcula precisión, recall y AP@0.5 por clase, más mAP@0.5 promedio."""
    per_class: dict[str, dict[str, Any]] = {}
    ap_values: list[float] = []

    for cls_code in classes:
        gt_for_cls: dict[str, list[list[float]]] = {}
        total_gt = 0
        for img_name, gt_boxes in gt_by_image.items():
            matched_boxes = [
                [float(b["x"]), float(b["y"]), float(b["w"]), float(b["h"])]
                for b in gt_boxes
                if str(b["class_code"]).upper() == cls_code
            ]
            if matched_boxes:
                gt_for_cls[img_name] = matched_boxes
                total_gt += len(matched_boxes)

        preds: list[tuple[float, str, list[float]]] = []
        for img_name, p_boxes in pred_by_image.items():
            for pb in p_boxes:
                if str(pb["class_code"]).upper() == cls_code:
                    preds.append(
                        (
                            float(pb.get("confidence", 1.0)),
                            img_name,
                            [float(pb["x"]), float(pb["y"]), float(pb["w"]), float(pb["h"])],
                        )
                    )
        preds.sort(key=lambda t: t[0], reverse=True)

        used_gt: dict[str, set[int]] = defaultdict(set)
        tp_flags: list[int] = []
        fp_flags: list[int] = []

        for _conf, img_name, pbox in preds:
            candidates = gt_for_cls.get(img_name, [])
            best_iou = 0.0
            best_idx = -1
            for idx, gbox in enumerate(candidates):
                if idx in used_gt[img_name]:
                    continue
                iou = _box_iou_xywh(pbox, gbox)
                if iou > best_iou:
                    best_iou = iou
                    best_idx = idx
            if best_idx >= 0 and best_iou >= iou_threshold:
                used_gt[img_name].add(best_idx)
                tp_flags.append(1)
                fp_flags.append(0)
            else:
                tp_flags.append(0)
                fp_flags.append(1)

        tp_total = sum(tp_flags)
        fp_total = sum(fp_flags)
        precision = round(tp_total / (tp_total + fp_total), 4) if (tp_total + fp_total) > 0 else 0.0
        recall = round(tp_total / total_gt, 4) if total_gt > 0 else 0.0

        # AP por integración de curva precisión-recall monotónica (estilo VOC/COCO)
        ap = 0.0
        if total_gt > 0 and preds:
            cum_tp = np.cumsum(tp_flags, dtype=np.float64)
            cum_fp = np.cumsum(fp_flags, dtype=np.float64)
            recalls = cum_tp / float(total_gt)
            precisions = cum_tp / np.maximum(cum_tp + cum_fp, 1e-12)
            mrec = np.concatenate(([0.0], recalls, [1.0]))
            mpre = np.concatenate(([0.0], precisions, [0.0]))
            for i in range(mpre.size - 1, 0, -1):
                mpre[i - 1] = max(mpre[i - 1], mpre[i])
            idx_change = np.where(mrec[1:] != mrec[:-1])[0]
            area_sum = np.sum((mrec[idx_change + 1] - mrec[idx_change]) * mpre[idx_change + 1])
            ap = round(float(area_sum), 4)

        if total_gt > 0:
            ap_values.append(ap)

        per_class[cls_code] = {
            "gt_count": total_gt,
            "pred_count": len(preds),
            "tp": tp_total,
            "fp": fp_total,
            "precision": precision,
            "recall": recall,
            "ap50": ap,
        }

    map50 = round(sum(ap_values) / len(ap_values), 4) if ap_values else 0.0
    return {
        "iou_threshold": iou_threshold,
        "per_class": per_class,
        "mAP50": map50,
    }


def compute_paint_iou(
    gt_masks: list[np.ndarray],
    pred_masks: list[np.ndarray],
    *,
    class_ids: tuple[int, ...] = (1, 2, 3),
) -> dict[str, Any]:
    """Calcula IoU por clase de pintura (1=borde, 2=eje, 3=otras) y mIoU."""
    if len(gt_masks) != len(pred_masks):
        raise ValueError("La cantidad de máscaras GT y predichas debe coincidir")

    id_to_name = {1: "borde", 2: "eje", 3: "otras"}
    intersections = dict.fromkeys(class_ids, 0)
    unions = dict.fromkeys(class_ids, 0)

    for gt, pred in zip(gt_masks, pred_masks, strict=True):
        for cid in class_ids:
            g_bin = gt == cid
            p_bin = pred == cid
            intersections[cid] += int(np.logical_and(g_bin, p_bin).sum())
            unions[cid] += int(np.logical_or(g_bin, p_bin).sum())

    per_class: dict[str, float | None] = {}
    valid_ious: list[float] = []
    for cid in class_ids:
        name = id_to_name.get(cid, str(cid))
        if unions[cid] == 0:
            per_class[name] = None
        else:
            val = round(intersections[cid] / unions[cid], 4)
            per_class[name] = val
            valid_ious.append(val)

    miou = round(sum(valid_ious) / len(valid_ious), 4) if valid_ious else 0.0
    return {"per_class_iou": per_class, "mIoU": miou}


def persist_model_evaluation(
    database_url: str,
    *,
    org_id: UUID | str,
    dataset_version_id: UUID | str,
    model_name: str,
    model_version: str,
    task_type: str,
    metrics: dict[str, Any],
    evaluated_by: UUID | str | None = None,
) -> UUID:
    with psycopg.connect(database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                insert into public.model_evaluations (
                  org_id, dataset_version_id, model_name, model_version,
                  task_type, metrics, evaluated_by
                )
                values (%s::uuid, %s::uuid, %s, %s, %s, %s::jsonb, %s::uuid)
                returning id
                """,
                (
                    str(org_id),
                    str(dataset_version_id),
                    model_name,
                    model_version,
                    task_type,
                    json.dumps(metrics),
                    str(evaluated_by) if evaluated_by else None,
                ),
            )
            row = cur.fetchone()
            assert row is not None
            eval_id: UUID = row[0]
        conn.commit()
    return eval_id
