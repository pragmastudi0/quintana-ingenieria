"""Auditoría 2026-12-10, M-16: la plantilla versionada de metadata del modelo debe ser válida
y los artefactos pesados de models/ deben quedar fuera de git."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

from test_detector_and_grouping import _build_tiny_rfdetr_onnx_model

from vial_worker.detector import EXPECTED_RDD_CLASSES, OnnxDetector

REPO_ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = REPO_ROOT / "models" / "rfdetr_rdd2022.example.json"


def test_m16_metadata_template_is_versioned_and_loads_in_onnx_detector(tmp_path: Path) -> None:
    assert TEMPLATE.is_file(), "falta models/rfdetr_rdd2022.example.json"
    meta = json.loads(TEMPLATE.read_text(encoding="utf-8"))
    assert meta["class_index_offset"] == 0
    assert meta["classes"] == list(EXPECTED_RDD_CLASSES)
    assert meta["license_status"] == "internal_review"

    model_path = tmp_path / "rfdetr_rdd2022.onnx"
    _build_tiny_rfdetr_onnx_model(model_path)
    meta_path = tmp_path / "rfdetr_rdd2022.json"
    shutil.copyfile(TEMPLATE, meta_path)
    detector = OnnxDetector(model_path, meta_path)
    assert detector.metadata.classes == EXPECTED_RDD_CLASSES
    assert detector.metadata.is_simulated is False


def test_m16_heavy_model_artifacts_are_git_ignored() -> None:
    heavy = [
        "models/rfdetr_rdd2022.onnx",
        "models/rfdetr_rdd2022.json",
        "models/rdd2022_test_coco.zip",
        "models/exports-20261210T020714Z-1-001.zip",
        "models/exports/rfdetr_rdd2022.onnx",
        "models/exports/_raw_onnx/model.onnx",
        "models/cualquier_cosa.bin",
    ]
    for rel in heavy:
        res = subprocess.run(
            ["git", "check-ignore", "-q", "--no-index", rel],
            cwd=REPO_ROOT,
            check=False,
        )
        assert res.returncode == 0, f"{rel} no está ignorado por .gitignore"

    for rel in ["models/.gitkeep", "models/rfdetr_rdd2022.example.json"]:
        res = subprocess.run(
            ["git", "check-ignore", "-q", "--no-index", rel],
            cwd=REPO_ROOT,
            check=False,
        )
        assert res.returncode == 1, f"{rel} no debería estar ignorado"
