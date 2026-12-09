from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
import onnx
import pytest
from onnx import TensorProto, helper

from vial_worker.config import WorkerSettings
from vial_worker.paint_segmenter import (
    CLASSIC_PAINT_ESTIMATION_NOTE,
    CLASSIC_PAINT_MODEL_NAME,
    ClassicPaintSegmenter,
    MockPaintSegmenter,
    OnnxPaintSegmenter,
    aggregate_paint_segments,
    decompress_mask,
    load_paint_segmenter,
)


def _settings(**overrides: object) -> WorkerSettings:
    defaults: dict[str, object] = {
        "supabase_url": "http://127.0.0.1:54521",
        "supabase_service_role_key": "test-service-key",
        "database_url": "postgresql://postgres:postgres@127.0.0.1:54522/postgres",
    }
    defaults.update(overrides)
    return WorkerSettings(**defaults)


def _build_tiny_paint_onnx(path: Path) -> None:
    """Modelo ONNX diminuto que emite máscara constante (1, 16, 16) de clases de pintura."""
    mask_data = np.zeros((1, 16, 16), dtype=np.int64)
    # Mitad inferior: borde (1), eje (2) y otras (3)
    mask_data[0, 8:16, 1:3] = 1
    mask_data[0, 8:16, 7:9] = 2
    mask_data[0, 14:16, 4:6] = 3

    x_input = helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 16, 16])
    y_output = helper.make_tensor_value_info("mask", TensorProto.INT64, [1, 16, 16])

    const_tensor = helper.make_tensor(
        name="mask_const",
        data_type=TensorProto.INT64,
        dims=[1, 16, 16],
        vals=mask_data.flatten().tolist(),
    )
    const_node = helper.make_node("Constant", inputs=[], outputs=["const_mask"], value=const_tensor)
    shape_node = helper.make_node("Shape", inputs=["images"], outputs=["_unused_shape"])
    id_node = helper.make_node("Identity", inputs=["const_mask"], outputs=["mask"])

    graph = helper.make_graph(
        [const_node, shape_node, id_node],
        "tiny-paint-seg",
        [x_input],
        [y_output],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(path))


def test_mock_paint_segmenter_is_deterministic_and_compressed() -> None:
    seg = MockPaintSegmenter()
    assert seg.metadata.is_simulated is True
    assert seg.metadata.model_name == "mock"
    assert seg.metadata.license_status == "simulated"

    img = np.zeros((180, 320, 3), dtype=np.uint8)
    r1 = seg.segment(img, frame_key="v1:1000:0")
    r2 = seg.segment(img, frame_key="v1:1000:0")
    assert r1 == r2
    assert "no mide retrorreflexión" in r1.estimation_note
    assert 0.0 <= r1.edge_line_continuity_pct <= 100.0
    assert 0.0 <= r1.center_line_continuity_pct <= 100.0
    assert 0.0 <= r1.other_marking_continuity_pct <= 100.0

    reconstructed = decompress_mask(r1.mask_zlib, r1.mask_width, r1.mask_height)
    assert reconstructed.shape == (r1.mask_height, r1.mask_width)
    assert set(np.unique(reconstructed).tolist()).issubset({0, 1, 2, 3})


def test_onnx_paint_segmenter_loads_tiny_model_and_rejects_agpl(tmp_path: Path) -> None:
    model_path = tmp_path / "paint.onnx"
    meta_path = tmp_path / "paint.json"
    _build_tiny_paint_onnx(model_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "paint-seg-test",
                "model_version": "0.2.0",
                "license": "Apache-2.0",
                "license_status": "verified",
                "input_size": [16, 16],
            }
        ),
        encoding="utf-8",
    )

    seg = load_paint_segmenter(
        _settings(model_path_paint=str(model_path), model_metadata_path_paint=str(meta_path))
    )
    assert isinstance(seg, OnnxPaintSegmenter)
    assert seg.metadata.is_simulated is False
    assert seg.metadata.model_name == "paint-seg-test"

    res = seg.segment(np.zeros((180, 320, 3), dtype=np.uint8), frame_key="k1")
    assert res.edge_line_continuity_pct == 100.0
    assert res.center_line_continuity_pct == 100.0
    assert res.other_marking_continuity_pct == 12.5

    # Licencia prohibida
    bad_meta = tmp_path / "bad.json"
    bad_meta.write_text(
        json.dumps({"model_name": "bad", "license": "AGPL-3.0"}), encoding="utf-8"
    )
    with pytest.raises(ValueError, match="Licencia no permitida"):
        OnnxPaintSegmenter(model_path, bad_meta)


def test_aggregate_paint_segments_by_100m_and_excludes_off_route() -> None:
    rows = [
        {
            "chainage_km": 10.020,
            "is_off_route": False,
            "edge_line_continuity_pct": 80.0,
            "center_line_continuity_pct": 60.0,
            "other_marking_continuity_pct": 10.0,
        },
        {
            "chainage_km": 10.080,
            "is_off_route": False,
            "edge_line_continuity_pct": 60.0,
            "center_line_continuity_pct": 40.0,
            "other_marking_continuity_pct": 30.0,
        },
        {
            "chainage_km": 10.050,
            "is_off_route": True,
            "edge_line_continuity_pct": 0.0,
            "center_line_continuity_pct": 0.0,
            "other_marking_continuity_pct": 0.0,
        },
        {
            "chainage_km": 10.120,
            "is_off_route": False,
            "edge_line_continuity_pct": 50.0,
            "center_line_continuity_pct": 50.0,
            "other_marking_continuity_pct": 0.0,
        },
    ]

    aggs = aggregate_paint_segments(rows, segment_length_m=100)
    by_key = {(a["segment_km_start"], a["marking_type"]): a for a in aggs}

    assert by_key[(10.0, "borde")]["avg_visible_continuity_pct"] == 70.0
    assert by_key[(10.0, "borde")]["frames_count"] == 2
    assert by_key[(10.0, "eje")]["avg_visible_continuity_pct"] == 50.0
    assert by_key[(10.0, "otras")]["avg_visible_continuity_pct"] == 20.0
    assert by_key[(10.1, "borde")]["avg_visible_continuity_pct"] == 50.0
    assert by_key[(10.1, "borde")]["frames_count"] == 1


def _synthetic_road_bgr(
    *,
    edge_ratio: float = 1.0,
    center_ratio: float = 1.0,
    center_color: str = "yellow",
    shadow_band: bool = False,
) -> np.ndarray:
    """Genera una escena vial sintética 360x640 (BGR) con asfalto texturizado y líneas."""
    rng = np.random.default_rng(12345)
    h, w = 360, 640
    # Cielo arriba y asfalto oscuro texturizado abajo
    img = np.full((h, w, 3), 185, dtype=np.uint8)
    asphalt = rng.normal(loc=82.0, scale=4.0, size=(h - 170, w, 3)).clip(40, 120).astype(np.uint8)
    img[170:, :, :] = asphalt

    y_top, y_bot = 202, 345
    cx = w / 2.0
    # Pintar dentro de bandas geométricas del trapecio (borde derecho + eje central)
    for y in range(y_top, y_bot + 1):
        t = (y - y_top) / max(1, y_bot - y_top)
        half_w = (w * (0.44 + t * (0.96 - 0.44))) / 2.0
        left_edge_x = int(round((cx - half_w) + 0.14 * (2.0 * half_w)))
        right_edge_x = int(round((cx - half_w) + 0.86 * (2.0 * half_w)))
        center_x = int(round(cx))

        if edge_ratio >= 1.0 or (y - y_top) < int((y_bot - y_top + 1) * edge_ratio):
            cv2.line(img, (right_edge_x - 3, y), (right_edge_x + 3, y), (242, 242, 242), 1)
            cv2.line(img, (left_edge_x - 3, y), (left_edge_x + 3, y), (240, 240, 240), 1)

        if center_ratio >= 1.0 or (y - y_top) < int((y_bot - y_top + 1) * center_ratio):
            color_bgr = (30, 208, 242) if center_color == "yellow" else (240, 240, 240)
            cv2.line(img, (center_x - 3, y), (center_x + 3, y), color_bgr, 1)

    if shadow_band:
        # Sombra fuerte cruzando horizontalmente un tercio del trapecio (oscurecimiento al 42 %)
        img[235:285, :] = (img[235:285, :].astype(np.float32) * 0.42).astype(np.uint8)

    return img


def test_load_paint_segmenter_defaults_to_classic() -> None:
    seg = load_paint_segmenter(_settings())
    assert isinstance(seg, ClassicPaintSegmenter)
    assert seg.metadata.is_simulated is False
    assert seg.metadata.model_name == CLASSIC_PAINT_MODEL_NAME
    assert seg.metadata.license_status == "verified"
    assert "Método clásico (umbral de color)" in CLASSIC_PAINT_ESTIMATION_NOTE
    assert "no mide retrorreflexión" in CLASSIC_PAINT_ESTIMATION_NOTE


def test_classic_paint_continuous_lines_white_edge_and_yellow_center() -> None:
    seg = ClassicPaintSegmenter()
    img = _synthetic_road_bgr(edge_ratio=1.0, center_ratio=1.0, center_color="yellow")
    res = seg.segment(img, frame_key="synth:continuous")

    assert res.edge_line_continuity_pct >= 85.0
    assert res.center_line_continuity_pct >= 85.0
    assert res.estimation_note == CLASSIC_PAINT_ESTIMATION_NOTE

    mask = decompress_mask(res.mask_zlib, res.mask_width, res.mask_height)
    assert (mask == 1).sum() > 20
    assert (mask == 2).sum() > 20


def test_classic_paint_worn_50_percent() -> None:
    seg = ClassicPaintSegmenter()
    img = _synthetic_road_bgr(edge_ratio=0.5, center_ratio=0.5, center_color="yellow")
    res = seg.segment(img, frame_key="synth:worn50")

    assert 35.0 <= res.edge_line_continuity_pct <= 65.0
    assert 35.0 <= res.center_line_continuity_pct <= 65.0


def test_classic_paint_robust_to_crossing_shadow() -> None:
    seg = ClassicPaintSegmenter()
    img = _synthetic_road_bgr(
        edge_ratio=1.0, center_ratio=1.0, center_color="yellow", shadow_band=True
    )
    res = seg.segment(img, frame_key="synth:shadow")

    assert res.edge_line_continuity_pct >= 75.0
    assert res.center_line_continuity_pct >= 75.0


def test_classic_paint_no_lines_plain_asphalt() -> None:
    seg = ClassicPaintSegmenter()
    img = _synthetic_road_bgr(edge_ratio=0.0, center_ratio=0.0, shadow_band=True)
    res = seg.segment(img, frame_key="synth:empty")

    assert res.edge_line_continuity_pct <= 10.0
    assert res.center_line_continuity_pct <= 10.0
