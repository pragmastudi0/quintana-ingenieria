from __future__ import annotations

import json
import os
from pathlib import Path
from uuid import uuid4

import numpy as np
import onnx
import psycopg
import pytest
from onnx import TensorProto, helper

from vial_worker.dataset_tools import (
    DiverseFrameCandidate,
    compute_image_signature,
    compute_paint_iou,
    compute_pavement_metrics,
    export_coco_dataset,
    import_coco_dataset,
    persist_dataset_version,
    persist_model_evaluation,
    select_diverse_frames,
    split_by_route_segment,
)

DATABASE_URL = os.environ.get("DATABASE_URL")
requires_db = pytest.mark.skipif(
    not DATABASE_URL, reason="requiere DATABASE_URL (la compuerta lo define)"
)


def test_select_diverse_frames_filters_near_distance_and_similar_images() -> None:
    base_img = np.zeros((64, 64, 3), dtype=np.uint8)
    base_img[20:40, 20:40] = 150
    different_img = np.full((64, 64, 3), 220, dtype=np.uint8)
    sig_a = compute_image_signature(base_img)
    sig_diff = compute_image_signature(different_img)

    candidates = [
        DiverseFrameCandidate(
            frame_id="f1",
            route_id="r1",
            direction="ascendente",
            survey_date="2026-01-10",
            chainage_km=10.0,
            lat=-31.4200,
            lon=-64.1800,
            brightness_mean=120.0,
            has_detections=True,
            image_filename="f1.jpg",
            image_sha256="a" * 64,
            width=64,
            height=64,
            route_segment_key="r1:asc:10.000",
            signature_gray_32x32=sig_a,
        ),
        # Mismo tramo a 2 m (< 15 m) -> debe descartarse
        DiverseFrameCandidate(
            frame_id="f2_too_close",
            route_id="r1",
            direction="ascendente",
            survey_date="2026-01-10",
            chainage_km=10.002,
            lat=-31.420015,
            lon=-64.1800,
            brightness_mean=120.0,
            has_detections=True,
            image_filename="f2.jpg",
            image_sha256="b" * 64,
            width=64,
            height=64,
            route_segment_key="r1:asc:10.000",
            signature_gray_32x32=sig_diff,
        ),
        # Lejos en km pero imagen casi idéntica -> debe descartarse
        DiverseFrameCandidate(
            frame_id="f3_duplicate_visual",
            route_id="r1",
            direction="ascendente",
            survey_date="2026-01-10",
            chainage_km=10.200,
            lat=-31.4180,
            lon=-64.1800,
            brightness_mean=120.0,
            has_detections=True,
            image_filename="f3.jpg",
            image_sha256="c" * 64,
            width=64,
            height=64,
            route_segment_key="r1:asc:10.200",
            signature_gray_32x32=sig_a,
        ),
        # Lejos y visualmente distinto -> debe conservarse
        DiverseFrameCandidate(
            frame_id="f4_distinct",
            route_id="r1",
            direction="ascendente",
            survey_date="2026-01-10",
            chainage_km=10.400,
            lat=-31.4160,
            lon=-64.1800,
            brightness_mean=200.0,
            has_detections=False,
            image_filename="f4.jpg",
            image_sha256="d" * 64,
            width=64,
            height=64,
            route_segment_key="r1:asc:10.400",
            signature_gray_32x32=sig_diff,
        ),
    ]

    picked = select_diverse_frames(candidates, min_distance_m=15.0, min_image_diff=8.0)
    assert [c.frame_id for c in picked] == ["f1", "f4_distinct"]


def test_split_by_route_segment_never_leaks_segments_across_splits() -> None:
    items = []
    for seg_idx in range(10):
        seg_key = f"rp34:asc:{10.0 + seg_idx * 0.1:.3f}"
        for frame_num in range(4):
            items.append(
                {
                    "frame_id": f"f-{seg_idx}-{frame_num}",
                    "route_segment_key": seg_key,
                    "image_filename": f"img_{seg_idx}_{frame_num}.jpg",
                    "image_sha256": f"{seg_idx:064x}",
                    "width": 640,
                    "height": 480,
                }
            )

    split_items = split_by_route_segment(items, train_ratio=0.7, val_ratio=0.15, test_ratio=0.15)
    segs_by_split: dict[str, set[str]] = {"train": set(), "val": set(), "test": set()}
    for it in split_items:
        segs_by_split[it["split"]].add(it["route_segment_key"])

    assert len(segs_by_split["train"]) > 0
    assert len(segs_by_split["val"]) > 0
    assert len(segs_by_split["test"]) > 0
    assert segs_by_split["train"].isdisjoint(segs_by_split["val"])
    assert segs_by_split["train"].isdisjoint(segs_by_split["test"])
    assert segs_by_split["val"].isdisjoint(segs_by_split["test"])


def test_coco_export_import_roundtrip_is_lossless(tmp_path: Path) -> None:
    items = [
        {
            "frame_id": str(uuid4()),
            "image_filename": "frame_001.jpg",
            "image_sha256": "e" * 64,
            "width": 1280,
            "height": 720,
            "route_segment_key": "rp34:asc:10.100",
            "split": "train",
            "image_license": "Propiedad Córdoba Pilot",
            "annotated_by": "Ing. Validador",
            "boxes": [
                {"class_code": "D00", "x": 100.0, "y": 200.0, "w": 80.0, "h": 140.0},
                {"class_code": "D40", "x": 500.0, "y": 400.0, "w": 120.0, "h": 90.0},
            ],
            "paint_polygons": [
                {"marking_type": "borde", "polygon": [50.0, 400.0, 70.0, 400.0, 60.0, 700.0]}
            ],
        }
    ]

    coco_path, manifest_path = export_coco_dataset(items, tmp_path)
    restored = import_coco_dataset(coco_path, manifest_path)
    assert len(restored) == 1
    assert restored[0] == items[0]


def _known_pavement_case() -> tuple[dict, dict]:
    # Caso conocido de detección: 2 GT en D00 (1 TP, 1 FP, 1 FN) -> P=0.5, R=0.5
    gt_boxes = {
        "img1.jpg": [
            {"class_code": "D00", "x": 10.0, "y": 10.0, "w": 40.0, "h": 40.0},
            {"class_code": "D00", "x": 100.0, "y": 100.0, "w": 40.0, "h": 40.0},
        ]
    }
    pred_boxes = {
        "img1.jpg": [
            {"class_code": "D00", "confidence": 0.9, "x": 12.0, "y": 12.0, "w": 40.0, "h": 40.0},
            {"class_code": "D00", "confidence": 0.6, "x": 300.0, "y": 300.0, "w": 30.0, "h": 30.0},
        ]
    }
    return gt_boxes, pred_boxes


def test_pavement_and_paint_metrics_on_known_cases() -> None:
    gt_boxes, pred_boxes = _known_pavement_case()
    pav = compute_pavement_metrics(gt_boxes, pred_boxes, classes=("D00",), iou_threshold=0.5)
    assert pav["per_class"]["D00"]["tp"] == 1
    assert pav["per_class"]["D00"]["fp"] == 1
    assert pav["per_class"]["D00"]["precision"] == 0.5
    assert pav["per_class"]["D00"]["recall"] == 0.5
    assert pav["mAP50"] == 0.5

    # Caso conocido IoU pintura: mitad superpuesta -> IoU = 1 / 3 o 0.5 exacto
    gt_mask = np.zeros((4, 4), dtype=np.uint8)
    gt_mask[:, 0:2] = 1  # 8 píxeles borde
    pred_mask = np.zeros((4, 4), dtype=np.uint8)
    pred_mask[:, 0:1] = 1  # 4 píxeles intersección, unión = 8 -> IoU = 0.5
    paint_res = compute_paint_iou([gt_mask], [pred_mask], class_ids=(1, 2, 3))
    assert paint_res["per_class_iou"]["borde"] == 0.5
    assert paint_res["mIoU"] == 0.5


@requires_db
def test_dataset_version_and_model_evaluation_db_persistence(tmp_path: Path) -> None:
    gt_boxes, pred_boxes = _known_pavement_case()
    pav = compute_pavement_metrics(gt_boxes, pred_boxes, classes=("D00",), iou_threshold=0.5)

    # Persistencia real en dataset_versions + model_evaluations + ONNX diminuto
    onnx_path = tmp_path / "det.onnx"
    meta_path = tmp_path / "det.json"
    det_tensor = helper.make_tensor(
        "det_const", TensorProto.FLOAT, [1, 1, 6], [12.0, 12.0, 52.0, 52.0, 0.9, 0.0]
    )
    graph = helper.make_graph(
        [
            helper.make_node("Constant", [], ["c"], value=det_tensor),
            helper.make_node("Shape", ["images"], ["s"]),
            helper.make_node("Identity", ["c"], ["detections"]),
        ],
        "tiny-eval",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
        [helper.make_tensor_value_info("detections", TensorProto.FLOAT, [1, 1, 6])],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(onnx_path))
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "eval-test",
                "model_version": "0.1.0",
                "license": "Apache-2.0",
                "classes": ["D00", "D10", "D20", "D40"],
                "class_index_offset": 0,
                "confidence_threshold": 0.5,
                "input_size": [64, 64],
            }
        ),
        encoding="utf-8",
    )

    assert DATABASE_URL is not None
    db_url = DATABASE_URL
    org_id = uuid4()
    try:
        with psycopg.connect(db_url) as conn:
            conn.execute(
                "insert into public.organizations (id, name, slug) values (%s, %s, %s)",
                (org_id, "Eval Org", f"eval-org-{org_id.hex[:8]}"),
            )
            conn.commit()

        dv_id = persist_dataset_version(
            db_url,
            org_id=org_id,
            name="ds-eval",
            version="v1",
            description="Test DB dataset",
            split_config={"train": 0.7, "val": 0.15, "test": 0.15},
            items=[
                {
                    "split": "test",
                    "route_segment_key": "r1:asc:10.000",
                    "image_filename": "img1.jpg",
                    "image_sha256": "f" * 64,
                    "image_license": "Propiedad Org",
                    "annotated_by": "Ing. Test",
                    "boxes": gt_boxes["img1.jpg"],
                }
            ],
            manifest={"images_count": 1},
        )
        eval_id = persist_model_evaluation(
            db_url,
            org_id=org_id,
            dataset_version_id=dv_id,
            model_name="eval-test",
            model_version="0.1.0",
            task_type="pavement",
            metrics=pav,
        )
        with psycopg.connect(db_url) as conn:
            row = conn.execute(
                "select metrics->>'mAP50' from public.model_evaluations where id = %s",
                (eval_id,),
            ).fetchone()
            assert row is not None and float(row[0]) == 0.5
    finally:
        with psycopg.connect(db_url) as conn:
            for tbl, trg in (
                ("model_evaluations", "trg_model_evaluations_immutable"),
                ("dataset_items", "trg_dataset_items_immutable"),
                ("dataset_versions", "trg_dataset_versions_immutable"),
            ):
                conn.execute(f"alter table public.{tbl} disable trigger {trg}")
            conn.execute("delete from public.organizations where id = %s", (org_id,))
            for tbl, trg in (
                ("model_evaluations", "trg_model_evaluations_immutable"),
                ("dataset_items", "trg_dataset_items_immutable"),
                ("dataset_versions", "trg_dataset_versions_immutable"),
            ):
                conn.execute(f"alter table public.{tbl} enable trigger {trg}")
            conn.commit()
