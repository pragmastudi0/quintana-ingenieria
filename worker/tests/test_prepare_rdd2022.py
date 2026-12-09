from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import cv2
import numpy as np

from vial_worker.dataset_tools import import_coco_dataset

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "prepare-rdd2022.py"


def _load_prep_module():
    spec = importlib.util.spec_from_file_location("prepare_rdd2022", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    import sys

    sys.modules["prepare_rdd2022"] = mod
    spec.loader.exec_module(mod)
    return mod


def _write_voc_sample(
    root: Path,
    country: str,
    stem: str,
    objects: list[tuple[str, int, int, int, int]],
) -> None:
    xml_dir = root / country / "train" / "annotations" / "xmls"
    img_dir = root / country / "train" / "images"
    xml_dir.mkdir(parents=True, exist_ok=True)
    img_dir.mkdir(parents=True, exist_ok=True)

    img_path = img_dir / f"{stem}.jpg"
    cv2.imwrite(str(img_path), np.full((120, 160, 3), 120, dtype=np.uint8))

    obj_xml = "\n".join(
        f"""  <object>
    <name>{cls}</name>
    <bndbox><xmin>{x1}</xmin><ymin>{y1}</ymin><xmax>{x2}</xmax><ymax>{y2}</ymax></bndbox>
  </object>"""
        for cls, x1, y1, x2, y2 in objects
    )
    xml_text = f"""<annotation>
  <filename>{stem}.jpg</filename>
  <size><width>160</width><height>120</height><depth>3</depth></size>
{obj_xml}
</annotation>
"""
    (xml_dir / f"{stem}.xml").write_text(xml_text, encoding="utf-8")


def test_prepare_rdd2022_filters_classes_excludes_drone_and_stratifies_by_country(
    tmp_path: Path,
) -> None:
    mod = _load_prep_module()
    raw_dir = tmp_path / "raw_rdd"
    out_dir = tmp_path / "coco_out"

    for i in range(10):
        _write_voc_sample(
            raw_dir,
            "Japan",
            f"Japan_{i:04d}",
            [("D00", 10, 20, 50, 60), ("D50", 70, 20, 90, 40)],
        )
        _write_voc_sample(
            raw_dir,
            "Czech",
            f"Czech_{i:04d}",
            [("D10", 15, 25, 65, 55), ("D40", 80, 30, 120, 90), ("Repair", 5, 5, 20, 20)],
        )
    # China_Drone debe quedar excluido por defecto
    _write_voc_sample(
        raw_dir,
        "China_Drone",
        "Drone_0001",
        [("D20", 10, 10, 80, 80)],
    )

    samples, discarded = mod.discover_rdd2022_samples(raw_dir, include_drone=False)
    assert len(samples) == 20
    assert {s.country for s in samples} == {"Czech", "Japan"}
    assert discarded == {"D50": 10, "Repair": 10}

    stats = mod.build_coco_splits(
        samples,
        discarded,
        output_dir=out_dir,
        train_ratio=0.70,
        val_ratio=0.15,
        test_ratio=0.15,
        seed=42,
        copy_mode="copy",
    )
    assert stats["total_images"] == 20
    assert stats["splits"]["train"]["images"] > 0
    assert stats["splits"]["valid"]["images"] > 0
    assert stats["splits"]["test"]["images"] > 0

    # Cero fuga de imágenes entre splits y ambos países representados en cada split
    split_files: dict[str, set[str]] = {}
    for split_name in ("train", "valid", "test"):
        coco = json.loads((out_dir / split_name / "_annotations.coco.json").read_text("utf-8"))
        cat_names = [c["name"] for c in coco["categories"]]
        assert cat_names == ["D00", "D10", "D20", "D40"]
        split_files[split_name] = {img["file_name"] for img in coco["images"]}
        assert any(f.startswith("Japan__") for f in split_files[split_name])
        assert any(f.startswith("Czech__") for f in split_files[split_name])

    assert split_files["train"].isdisjoint(split_files["valid"])
    assert split_files["train"].isdisjoint(split_files["test"])
    assert split_files["valid"].isdisjoint(split_files["test"])

    # Verificar compatibilidad directa del split test con import_coco_dataset / evaluate-model.py
    imported = import_coco_dataset(
        out_dir / "test" / "annotations.json",
        out_dir / "test" / "manifest.json",
    )
    assert len(imported) == len(split_files["test"])
    for item in imported:
        assert item["split"] == "test"
        assert len(item["image_sha256"]) == 64
        for box in item["boxes"]:
            assert box["class_code"] in {"D00", "D10", "D20", "D40"}
