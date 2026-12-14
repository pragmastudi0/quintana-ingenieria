"""Auditoría 2026-12-10 — Tanda 3, evaluación del modelo (A-08, M-10).

A-08: evaluate-model.py reemplazaba una imagen faltante por una imagen negra sin aviso y
      buscaba las imágenes en dataset_dir/images aunque estuvieran en la raíz.
M-10: el AP se calculaba solo con detecciones por encima del umbral de operación (0,25).
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
from types import ModuleType

import cv2
import numpy as np
import pytest
from test_detector_and_grouping import _build_tiny_rfdetr_onnx_model

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "evaluate-model.py"


def _load_script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("evaluate_model_script", SCRIPT)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _model(tmp_path: Path) -> tuple[Path, Path]:
    onnx_path = tmp_path / "m.onnx"
    meta_path = tmp_path / "m.json"
    _build_tiny_rfdetr_onnx_model(onnx_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-small-rdd2022",
                "model_version": "0.1.0-rdd2022",
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D00", "D10", "D20", "D40"],
                "confidence_threshold": 0.25,
                "input_size": [64, 64],
                "output_format": "rfdetr",
                "normalization": "imagenet",
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )
    return onnx_path, meta_path


def _dataset(root: Path, *, images_subdir: bool, write: tuple[str, ...]) -> Path:
    """Dos imágenes 100x100 con 2 fisuras D00 cada una.

    El modelo diminuto devuelve una D00 con confianza ~0,90 en (10..40, 50..80) y otra D00 con
    confianza ~0,047 en (45..55, 45..55). Con umbral 0,25 solo se ve la primera.
    """
    root.mkdir(parents=True, exist_ok=True)
    img_dir = root / "images" if images_subdir else root
    img_dir.mkdir(parents=True, exist_ok=True)
    names = ("a.jpg", "b.jpg")
    images, annotations, manifest = [], [], []
    for i, name in enumerate(names, start=1):
        ok, buf = cv2.imencode(".jpg", np.full((100, 100, 3), 90, dtype=np.uint8))
        assert ok
        data = buf.tobytes()
        if name in write:
            (img_dir / name).write_bytes(data)
        images.append({"id": i, "file_name": name, "width": 100, "height": 100})
        manifest.append(
            {
                "file_name": name,
                "sha256": hashlib.sha256(data).hexdigest(),
                "route_segment_key": f"tramo-{i}",
                "split": "test",
            }
        )
        annotations.append(
            {"id": i * 10 + 1, "image_id": i, "category_id": 1, "bbox": [10, 50, 30, 30]}
        )
        annotations.append(
            {"id": i * 10 + 2, "image_id": i, "category_id": 1, "bbox": [45, 45, 10, 10]}
        )
    (root / "annotations.json").write_text(
        json.dumps(
            {
                "images": images,
                "annotations": annotations,
                "categories": [{"id": 1, "name": "D00"}, {"id": 4, "name": "D40"}],
            }
        ),
        encoding="utf-8",
    )
    (root / "manifest.json").write_text(json.dumps({"images": manifest}), encoding="utf-8")
    return root


def test_a08_missing_image_fails_instead_of_using_a_black_image(tmp_path: Path) -> None:
    mod = _load_script()
    onnx_path, meta_path = _model(tmp_path)
    ds = _dataset(tmp_path / "ds", images_subdir=True, write=("a.jpg",))
    with pytest.raises(FileNotFoundError, match="b.jpg"):
        mod.evaluate_directory(
            task="pavement",
            model_path=onnx_path,
            metadata_path=meta_path,
            dataset_dir=ds,
            images_dir=None,
        )


def test_a08_undecodable_image_fails(tmp_path: Path) -> None:
    mod = _load_script()
    onnx_path, meta_path = _model(tmp_path)
    ds = _dataset(tmp_path / "ds", images_subdir=True, write=("a.jpg", "b.jpg"))
    (ds / "images" / "b.jpg").write_bytes(b"esto no es un jpeg")
    with pytest.raises(ValueError, match="b.jpg"):
        mod.evaluate_directory(
            task="pavement",
            model_path=onnx_path,
            metadata_path=meta_path,
            dataset_dir=ds,
            images_dir=None,
        )


def test_a08_images_at_dataset_root_are_found_and_counted(tmp_path: Path) -> None:
    mod = _load_script()
    onnx_path, meta_path = _model(tmp_path)
    ds = _dataset(tmp_path / "ds", images_subdir=False, write=("a.jpg", "b.jpg"))
    metrics, _name, _version = mod.evaluate_directory(
        task="pavement",
        model_path=onnx_path,
        metadata_path=meta_path,
        dataset_dir=ds,
        images_dir=None,
    )
    assert metrics["images_evaluated"] == 2


def test_m10_ap_uses_threshold_0001_and_pr_at_operating_threshold(tmp_path: Path) -> None:
    mod = _load_script()
    onnx_path, meta_path = _model(tmp_path)
    ds = _dataset(tmp_path / "ds", images_subdir=True, write=("a.jpg", "b.jpg"))
    metrics, _name, _version = mod.evaluate_directory(
        task="pavement",
        model_path=onnx_path,
        metadata_path=meta_path,
        dataset_dir=ds,
        images_dir=None,
    )
    assert metrics["ap_confidence_threshold"] == 0.001
    assert metrics["operating_threshold"] == 0.25
    # Con todas las detecciones (>= 0,001) se recuperan las 4 fisuras: AP 1,0.
    assert metrics["per_class"]["D00"]["ap50"] == 1.0
    # Al umbral de operación solo se ven 2 de 4: recall 0,5 y precisión 1,0.
    op = metrics["operating_point"]["per_class"]["D00"]
    assert op["recall"] == 0.5
    assert op["precision"] == 1.0
