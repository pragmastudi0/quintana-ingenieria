#!/usr/bin/env python3
"""Prepara RDD2022 (Pascal VOC) a formato COCO (D00, D10, D20, D40) estratificado por país."""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import shutil
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

FIGSHARE_ARTICLE_URL = "https://api.figshare.com/v2/articles/21431547"
ALLOWED_CLASSES: tuple[str, ...] = ("D00", "D10", "D20", "D40")
CLASS_TO_ID: dict[str, int] = {cls: idx for idx, cls in enumerate(ALLOWED_CLASSES)}
CLASS_NAMES_ES: dict[str, str] = {
    "D00": "Fisura longitudinal",
    "D10": "Fisura transversal",
    "D20": "Piel de cocodrilo",
    "D40": "Bache",
}
IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png")


@dataclass(frozen=True)
class VocBox:
    class_code: str
    x: float
    y: float
    w: float
    h: float


@dataclass(frozen=True)
class AnnotatedSample:
    country: str
    image_path: Path
    xml_path: Path
    width: int
    height: int
    boxes: tuple[VocBox, ...]
    discarded_by_class: dict[str, int]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_voc_xml(xml_path: Path) -> tuple[int, int, list[VocBox], dict[str, int], str | None]:
    """Lee un XML Pascal VOC filtrando estrictamente D00/D10/D20/D40."""
    root = ET.parse(xml_path).getroot()
    filename_node = root.find("filename")
    xml_filename = filename_node.text.strip() if filename_node is not None and filename_node.text else None

    size_node = root.find("size")
    width = int(float(size_node.findtext("width", "0"))) if size_node is not None else 0
    height = int(float(size_node.findtext("height", "0"))) if size_node is not None else 0

    kept: list[VocBox] = []
    discarded: dict[str, int] = defaultdict(int)
    for obj in root.findall("object"):
        raw_name = (obj.findtext("name") or "").strip()
        norm_name = raw_name.upper()
        if norm_name not in CLASS_TO_ID:
            label_key = raw_name or "UNKNOWN"
            discarded[label_key] += 1
            continue

        bnd = obj.find("bndbox")
        if bnd is None:
            continue
        xmin = float(bnd.findtext("xmin", "0"))
        ymin = float(bnd.findtext("ymin", "0"))
        xmax = float(bnd.findtext("xmax", "0"))
        ymax = float(bnd.findtext("ymax", "0"))
        if width > 0:
            xmin = max(0.0, min(float(width), xmin))
            xmax = max(0.0, min(float(width), xmax))
        if height > 0:
            ymin = max(0.0, min(float(height), ymin))
            ymax = max(0.0, min(float(height), ymax))
        bw = xmax - xmin
        bh = ymax - ymin
        if bw <= 1.0 or bh <= 1.0:
            continue
        kept.append(
            VocBox(
                class_code=norm_name,
                x=round(xmin, 2),
                y=round(ymin, 2),
                w=round(bw, 2),
                h=round(bh, 2),
            )
        )
    return width, height, kept, dict(discarded), xml_filename


def _resolve_image_for_xml(xml_path: Path, xml_filename: str | None) -> Path | None:
    """Ubica la imagen correspondiente a un XML de anotación VOC en la estructura RDD2022."""
    parent = xml_path.parent
    candidate_dirs = [
        parent.parent.parent / "images",
        parent.parent / "images",
        parent,
    ]
    stems = [xml_path.stem]
    if xml_filename:
        stems.insert(0, Path(xml_filename).stem)

    for img_dir in candidate_dirs:
        if not img_dir.is_dir():
            continue
        if xml_filename:
            exact = img_dir / Path(xml_filename).name
            if exact.is_file():
                return exact
        for stem in stems:
            for ext in IMAGE_EXTENSIONS:
                cand = img_dir / f"{stem}{ext}"
                if cand.is_file():
                    return cand
    return None


def _infer_country(xml_path: Path, root_dir: Path) -> str:
    rel_parts = xml_path.relative_to(root_dir).parts
    for part in rel_parts:
        low = part.lower()
        if low in ("train", "valid", "val", "test", "annotations", "xmls", "images"):
            continue
        if not low.endswith(".xml"):
            return part
    return "RDD2022"


def discover_rdd2022_samples(
    input_dir: Path,
    *,
    include_drone: bool = False,
    countries_filter: set[str] | None = None,
) -> tuple[list[AnnotatedSample], dict[str, int]]:
    """Recorre XMLs Pascal VOC de RDD2022 por país y descarta clases fuera de D00/D10/D20/D40."""
    samples: list[AnnotatedSample] = []
    global_discarded: Counter[str] = Counter()
    seen_images: set[Path] = set()

    for xml_path in sorted(input_dir.rglob("*.xml")):
        country = _infer_country(xml_path, input_dir)
        if not include_drone and "drone" in country.lower():
            continue
        if countries_filter and country not in countries_filter:
            continue

        width, height, kept, discarded, xml_filename = parse_voc_xml(xml_path)
        for cls_k, cnt in discarded.items():
            global_discarded[cls_k] += cnt

        img_path = _resolve_image_for_xml(xml_path, xml_filename)
        if img_path is None:
            continue
        resolved_img = img_path.resolve()
        if resolved_img in seen_images:
            continue
        seen_images.add(resolved_img)

        samples.append(
            AnnotatedSample(
                country=country,
                image_path=img_path,
                xml_path=xml_path,
                width=max(1, width),
                height=max(1, height),
                boxes=tuple(kept),
                discarded_by_class=discarded,
            )
        )

    return samples, dict(global_discarded)


def stratified_split_by_country(
    samples: list[AnnotatedSample],
    *,
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
    test_ratio: float = 0.15,
    seed: int = 42,
) -> dict[str, list[AnnotatedSample]]:
    """Divide imágenes por país en train/valid/test sin mezclar ni duplicar imágenes."""
    total_ratio = train_ratio + val_ratio + test_ratio
    if abs(total_ratio - 1.0) > 1e-4:
        raise ValueError("train_ratio + val_ratio + test_ratio debe sumar 1.0")

    by_country: dict[str, list[AnnotatedSample]] = defaultdict(list)
    for sample in samples:
        by_country[sample.country].append(sample)

    rng = random.Random(seed)
    splits: dict[str, list[AnnotatedSample]] = {"train": [], "valid": [], "test": []}

    for country in sorted(by_country):
        group = list(by_country[country])
        group.sort(key=lambda s: str(s.image_path))
        rng.shuffle(group)
        n = len(group)
        if n == 0:
            continue
        if n == 1:
            splits["train"].extend(group)
            continue
        if n == 2:
            splits["train"].append(group[0])
            splits["test"].append(group[1])
            continue

        n_test = max(1, round(n * test_ratio))
        n_val = max(1, round(n * val_ratio))
        if n_test + n_val >= n:
            n_test = 1
            n_val = 1 if n >= 3 else 0
        n_train = n - n_val - n_test

        splits["train"].extend(group[:n_train])
        splits["valid"].extend(group[n_train : n_train + n_val])
        splits["test"].extend(group[n_train + n_val :])

    return splits


def _place_image(src: Path, dst: Path, mode: str) -> None:
    if dst.exists() or dst.is_symlink():
        dst.unlink()
    if mode == "copy":
        shutil.copy2(src, dst)
    elif mode == "hardlink":
        try:
            dst.hardlink_to(src)
        except OSError:
            shutil.copy2(src, dst)
    else:
        dst.symlink_to(src.resolve())


def build_coco_splits(
    samples: list[AnnotatedSample],
    discarded_counts: dict[str, int],
    *,
    output_dir: Path,
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
    test_ratio: float = 0.15,
    seed: int = 42,
    copy_mode: str = "copy",
) -> dict[str, Any]:
    """Escribe splits COCO compatibles con RF-DETR y manifest compatible con evaluate-model.py."""
    splits = stratified_split_by_country(
        samples,
        train_ratio=train_ratio,
        val_ratio=val_ratio,
        test_ratio=test_ratio,
        seed=seed,
    )
    output_dir.mkdir(parents=True, exist_ok=True)

    categories = [
        {"id": CLASS_TO_ID[cls], "name": cls, "supercategory": "road_damage"}
        for cls in ALLOWED_CLASSES
    ]

    stats: dict[str, Any] = {
        "source": "RDD2022 (DOI 10.6084/m9.figshare.21431547)",
        "license": "CC BY-SA 4.0 (solo evaluación interna / internal_review)",
        "classes": list(ALLOWED_CLASSES),
        "discarded_annotations_by_class": dict(sorted(discarded_counts.items())),
        "total_images": len(samples),
        "splits": {},
        "countries": defaultdict(int),
    }

    for sample in samples:
        stats["countries"][sample.country] += 1
    stats["countries"] = dict(sorted(stats["countries"].items()))

    for split_name, split_samples in splits.items():
        split_dir = output_dir / split_name
        split_dir.mkdir(parents=True, exist_ok=True)

        images_json: list[dict[str, Any]] = []
        annotations_json: list[dict[str, Any]] = []
        manifest_images: list[dict[str, Any]] = []
        class_counter: Counter[str] = Counter()
        country_counter: Counter[str] = Counter()

        ann_id = 1
        for img_id, sample in enumerate(split_samples, start=1):
            out_name = f"{sample.country}__{sample.image_path.name}"
            dst_img = split_dir / out_name
            _place_image(sample.image_path, dst_img, copy_mode)

            images_json.append(
                {
                    "id": img_id,
                    "file_name": out_name,
                    "width": sample.width,
                    "height": sample.height,
                }
            )
            country_counter[sample.country] += 1

            for box in sample.boxes:
                annotations_json.append(
                    {
                        "id": ann_id,
                        "image_id": img_id,
                        "category_id": CLASS_TO_ID[box.class_code],
                        "bbox": [box.x, box.y, box.w, box.h],
                        "area": round(box.w * box.h, 2),
                        "iscrowd": 0,
                        "segmentation": [],
                    }
                )
                class_counter[box.class_code] += 1
                ann_id += 1

            if split_name == "test":
                manifest_images.append(
                    {
                        "image_id": img_id,
                        "file_name": out_name,
                        "sha256": sha256_file(sample.image_path),
                        "route_segment_key": f"{sample.country}:{sample.image_path.stem}",
                        "split": "test",
                        "license": "CC BY-SA 4.0",
                        "annotated_by": "RDD2022",
                    }
                )

        coco_payload = {
            "info": {
                "description": f"RDD2022 (CC BY-SA 4.0 - internal_review) - split {split_name}",
                "version": "2022.1",
            },
            "licenses": [{"id": 1, "name": "CC BY-SA 4.0"}],
            "categories": categories,
            "images": images_json,
            "annotations": annotations_json,
        }

        coco_bytes = json.dumps(coco_payload, indent=2)
        (split_dir / "_annotations.coco.json").write_text(coco_bytes, encoding="utf-8")

        if split_name == "test":
            (split_dir / "annotations.json").write_text(coco_bytes, encoding="utf-8")
            (split_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "format": "coco_1.0_manifest",
                        "images_count": len(manifest_images),
                        "images": manifest_images,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )

        stats["splits"][split_name] = {
            "images": len(images_json),
            "annotations_total": len(annotations_json),
            "annotations_by_class": {cls: int(class_counter[cls]) for cls in ALLOWED_CLASSES},
            "images_by_country": dict(sorted(country_counter.items())),
        }

    (output_dir / "dataset_stats.json").write_text(
        json.dumps(stats, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    _write_stats_markdown(stats, output_dir / "DATASET_STATS.md")
    return stats


def _write_stats_markdown(stats: dict[str, Any], out_path: Path) -> None:
    lines = [
        "# Estadísticas RDD2022 preparado (solo evaluación interna – CC BY-SA 4.0)",
        "",
        f"- **Imágenes totales incluidas:** {stats['total_images']}",
        f"- **Clases activas:** {', '.join(stats['classes'])}",
        "",
        "## Distribución por split y clase",
        "",
        "| Split | Imágenes | D00 (Long.) | D10 (Transv.) | D20 (Cocodrilo) | D40 (Bache) | Total cajas |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for split_name in ("train", "valid", "test"):
        sp = stats["splits"][split_name]
        by_cls = sp["annotations_by_class"]
        lines.append(
            f"| `{split_name}` | {sp['images']} | {by_cls['D00']} | "
            f"{by_cls['D10']} | {by_cls['D20']} | {by_cls['D40']} | {sp['annotations_total']} |"
        )

    lines.extend(["", "## Imágenes por país", ""])
    for country, count in stats["countries"].items():
        lines.append(f"- **{country}:** {count}")

    discarded = stats.get("discarded_annotations_by_class") or {}
    lines.extend(["", "## Anotaciones descartadas (fuera de D00/D10/D20/D40)", ""])
    if not discarded:
        lines.append("- Ninguna")
    else:
        for cls_k, cnt in discarded.items():
            lines.append(f"- `{cls_k}`: {cnt}")

    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _extract_nested_zips(root_dir: Path) -> None:
    """Descomprime archivos ZIP principales y sub-ZIPs por país si existen."""
    while True:
        zips = [z for z in sorted(root_dir.rglob("*.zip")) if not (z.with_suffix(".extracted")).exists()]
        if not zips:
            break
        for zpath in zips:
            target = zpath.parent
            with zipfile.ZipFile(zpath, "r") as zf:
                zf.extractall(target)
            zpath.with_suffix(".extracted").write_text("ok", encoding="utf-8")


def download_rdd2022_from_figshare(download_dir: Path) -> Path:
    """Descarga RDD2022 desde la API oficial de Figshare (DOI 10.6084/m9.figshare.21431547)."""
    download_dir.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        FIGSHARE_ARTICLE_URL,
        headers={"User-Agent": "quintana-ingenieria-rdd2022-prep/1.0"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        meta = json.loads(resp.read().decode("utf-8"))

    files = meta.get("files") or []
    zip_files = [f for f in files if str(f.get("name", "")).lower().endswith(".zip")]
    if not zip_files:
        raise RuntimeError("La respuesta de Figshare no contiene archivos .zip de RDD2022")

    raw_dir = download_dir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    # Preferir el paquete único si está publicado junto a subpaquetes
    all_countries = [f for f in zip_files if "all_countries" in str(f.get("name", "")).lower()]
    targets = all_countries if all_countries else zip_files

    for entry in targets:
        fname = str(entry["name"])
        url = str(entry["download_url"])
        dst = raw_dir / fname
        if not dst.is_file() or dst.stat().st_size < int(entry.get("size", 0)):
            print(f"Descargando {fname} desde Figshare...")
            with urllib.request.urlopen(url, timeout=600) as dl, dst.open("wb") as out:
                shutil.copyfileobj(dl, out, length=1024 * 1024)

    _extract_nested_zips(raw_dir)
    return raw_dir


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Prepara RDD2022 (VOC -> COCO D00/D10/D20/D40) estratificado por país."
    )
    parser.add_argument("--input-dir", type=Path, default=None, help="Ruta local ya descargada.")
    parser.add_argument(
        "--download",
        action="store_true",
        help="Descarga desde Figshare oficial (10.6084/m9.figshare.21431547).",
    )
    parser.add_argument(
        "--download-cache",
        type=Path,
        default=Path("/tmp/rdd2022_download"),
        help="Carpeta donde guardar el ZIP oficial si se usa --download.",
    )
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--include-drone", action="store_true", help="Incluir China_Drone.")
    parser.add_argument("--countries", nargs="*", default=None, help="Filtrar países concretos.")
    parser.add_argument("--train-ratio", type=float, default=0.70)
    parser.add_argument("--val-ratio", type=float, default=0.15)
    parser.add_argument("--test-ratio", type=float, default=0.15)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument(
        "--copy-mode",
        choices=["copy", "symlink", "hardlink"],
        default="copy",
    )
    args = parser.parse_args()

    if args.input_dir is None:
        if not args.download:
            raise ValueError("Especificá --input-dir <carpeta> o --download")
        source_dir = download_rdd2022_from_figshare(args.download_cache)
    else:
        source_dir = args.input_dir
        if not source_dir.is_dir():
            raise FileNotFoundError(f"No existe --input-dir: {source_dir}")

    countries_filter = set(args.countries) if args.countries else None
    samples, discarded = discover_rdd2022_samples(
        source_dir,
        include_drone=args.include_drone,
        countries_filter=countries_filter,
    )
    if not samples:
        raise RuntimeError(f"No se encontraron anotaciones VOC válidas en {source_dir}")

    stats = build_coco_splits(
        samples,
        discarded,
        output_dir=args.output_dir,
        train_ratio=args.train_ratio,
        val_ratio=args.val_ratio,
        test_ratio=args.test_ratio,
        seed=args.seed,
        copy_mode=args.copy_mode,
    )
    print(json.dumps(stats, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
