from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import onnx
import pytest
from onnx import TensorProto, helper

from vial_worker.config import WorkerSettings
from vial_worker.paint_segmenter import (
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
