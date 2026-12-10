from __future__ import annotations

import json
import sys
import types
import uuid
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import onnx
import pytest
from onnx import TensorProto, helper

from vial_worker.config import WorkerSettings
from vial_worker.detector import (
    RDD_TO_INDICATOR,
    Detection,
    InvalidModelMetadataError,
    MockDetector,
    OnnxDetector,
    load_detector,
)
from vial_worker.grouping import FrameDetectionInput, group_consecutive_detections


def _dummy_bgr(width: int = 320, height: int = 240) -> np.ndarray:
    return np.zeros((height, width, 3), dtype=np.uint8)


def test_mock_detector_is_deterministic_and_excludes_parche() -> None:
    detector = MockDetector(model_version="0.1.0")
    assert detector.metadata.is_simulated is True
    assert detector.metadata.license_status == "simulated"
    assert set(detector.metadata.classes) == {"D00", "D10", "D20", "D40"}
    assert "parche" not in RDD_TO_INDICATOR.values()

    bgr = _dummy_bgr()
    all_codes: set[str] = set()
    for i in range(40):
        dets_a = detector.detect(bgr, frame_key=f"vid-1:{i}")
        dets_b = detector.detect(bgr, frame_key=f"vid-1:{i}")
        assert dets_a == dets_b
        for d in dets_a:
            all_codes.add(d.class_code)
            x1, y1, x2, y2 = d.bbox_xyxy
            assert 0 <= x1 < x2 <= 320
            assert 0 <= y1 < y2 <= 240
            assert 0.0 <= d.confidence <= 1.0

    assert all_codes == {
        "fisura_longitudinal",
        "fisura_transversal",
        "piel_de_cocodrilo",
        "bache",
    }


def _build_tiny_onnx_detector_model(path: Path) -> None:
    """Crea un modelo ONNX mínimo que devuelve cajas fijas [1, 3, 6] sin entrenamiento."""
    # Tres filas: [x1, y1, x2, y2, score, class_idx] normalizadas
    const_data = np.array(
        [
            [
                [0.10, 0.50, 0.40, 0.80, 0.91, 0.0],  # D00 -> aceptado
                [0.50, 0.55, 0.75, 0.75, 0.82, 3.0],  # D40 -> aceptado
                [0.20, 0.20, 0.30, 0.30, 0.15, 1.0],  # score bajo umbral -> descartado
            ]
        ],
        dtype=np.float32,
    )
    const_tensor = helper.make_tensor(
        "const_boxes", TensorProto.FLOAT, list(const_data.shape), const_data.flatten().tolist()
    )
    const_node = helper.make_node("Constant", inputs=[], outputs=["detections"], value=const_tensor)
    shape_node = helper.make_node("Shape", inputs=["images"], outputs=["img_shape"])
    # Referencia inofensiva a shape para que ONNX Runtime conserve la entrada `images`
    zero_tensor = helper.make_tensor("zero_i64", TensorProto.INT64, [1], [0])
    zero_node = helper.make_node("Constant", inputs=[], outputs=["z"], value=zero_tensor)
    _ = (shape_node, zero_node)

    graph = helper.make_graph(
        [const_node],
        "TinyRoadDetector",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
        [helper.make_tensor_value_info("detections", TensorProto.FLOAT, [1, 3, 6])],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(path))


def test_onnx_detector_loads_tiny_model_and_filters_classes(tmp_path: Path) -> None:
    onnx_path = tmp_path / "tiny_road.onnx"
    meta_path = tmp_path / "tiny_road.json"
    _build_tiny_onnx_detector_model(onnx_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rf-detr-road",
                "model_version": "0.1.0-internal",
                "license": "Apache-2.0 + RDD2022 internal review",
                "license_status": "internal_review",
                "confidence_threshold": 0.4,
                "input_size": [64, 64],
                "classes": ["D00", "D10", "D20", "D40"],
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )

    detector = OnnxDetector(onnx_path, meta_path)
    assert detector.metadata.is_simulated is False
    assert detector.metadata.license_status == "internal_review"
    assert detector.metadata.model_name == "rf-detr-road"

    dets = detector.detect(_dummy_bgr(640, 480), frame_key="f-1")
    assert len(dets) == 2
    assert dets[0].rdd_code == "D00"
    assert dets[0].class_code == "fisura_longitudinal"
    assert dets[0].bbox_xyxy == (64, 240, 256, 384)
    assert dets[1].rdd_code == "D40"
    assert dets[1].class_code == "bache"
    assert dets[1].proposed_severity == "alta"


def test_load_detector_falls_back_to_mock_when_model_missing(tmp_path: Path) -> None:
    settings = WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        model_path=str(tmp_path / "inexistente.onnx"),
    )
    det = load_detector(settings, requested_model_name="rf-detr-road")
    assert det.metadata.is_simulated is True
    assert det.metadata.model_name == "mock"
    assert det.metadata.fallback_reason is not None
    assert "inexistente.onnx" in det.metadata.fallback_reason


def test_group_consecutive_detections_picks_best_frame_and_splits_by_distance() -> None:
    f1, f2, f3 = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    det_low = Detection("D00", "fisura_longitudinal", "fisuras", 0.72, (10, 20, 50, 60), "media")
    det_high = Detection("D00", "fisura_longitudinal", "fisuras", 0.91, (12, 22, 52, 62), "alta")
    det_far = Detection("D00", "fisura_longitudinal", "fisuras", 0.85, (10, 20, 50, 60), "alta")

    frames = [
        FrameDetectionInput(
            frame_id=f1,
            frame_index=0,
            timestamp_ms=0,
            survey_timestamp_ms=0,
            storage_path="org/s/r/f0.jpg",
            sha256="a" * 64,
            width=640,
            height=480,
            lat=-31.42000,
            lon=-64.18800,
            chainage_km=10.000,
            chainage_is_estimated=True,
            position_confidence="B",
            captured_at=datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC),
            blur_score=90.0,
            detections=[det_low],
        ),
        FrameDetectionInput(
            frame_id=f2,
            frame_index=300,
            timestamp_ms=300,
            survey_timestamp_ms=300,
            storage_path="org/s/r/f300.jpg",
            sha256="b" * 64,
            width=640,
            height=480,
            lat=-31.41997,  # ~3.3 m del anterior -> se agrupa en el mismo deterioro
            lon=-64.18800,
            chainage_km=10.003,
            chainage_is_estimated=True,
            position_confidence="B",
            captured_at=datetime(2026, 12, 9, 12, 0, 1, tzinfo=UTC),
            blur_score=110.0,
            detections=[det_high],
        ),
        FrameDetectionInput(
            frame_id=f3,
            frame_index=2500,
            timestamp_ms=2500,
            survey_timestamp_ms=2500,
            storage_path="org/s/r/f2500.jpg",
            sha256="c" * 64,
            width=640,
            height=480,
            lat=-31.41950,  # ~52 m más adelante -> nuevo deterioro distinto
            lon=-64.18800,
            chainage_km=10.055,
            chainage_is_estimated=True,
            position_confidence="B",
            captured_at=datetime(2026, 12, 9, 12, 0, 3, tzinfo=UTC),
            blur_score=100.0,
            detections=[det_far],
        ),
    ]

    grouped = group_consecutive_detections(frames, max_distance_m=12.0)
    assert len(grouped) == 2
    assert grouped[0].representative_frame.frame_id == f2
    assert grouped[0].detection.confidence == 0.91
    assert grouped[0].grouped_frames_count == 2
    assert grouped[1].representative_frame.frame_id == f3
    assert grouped[1].grouped_frames_count == 1


def _build_tiny_rfdetr_onnx_model(path: Path) -> None:
    """Modelo ONNX diminuto estilo RF-DETR: dos salidas ('dets' cxcywh + 'labels' logits)."""
    # Query 0: D00 (logit +2.2 -> sigmoid ~0.90), centro (0.25, 0.65), tamaño (0.30, 0.30)
    # Query 1: D40 (logit +1.4 -> sigmoid ~0.80), centro (0.625, 0.65), tamaño (0.25, 0.20)
    # Query 2: descartada (todos logits -3.0 -> sigmoid ~0.047)
    dets_data = np.array(
        [
            [
                [0.25, 0.65, 0.30, 0.30],
                [0.625, 0.65, 0.25, 0.20],
                [0.50, 0.50, 0.10, 0.10],
            ]
        ],
        dtype=np.float32,
    )
    labels_data = np.array(
        [
            [
                [2.2, -3.0, -3.0, -3.0],
                [-3.0, -3.0, -3.0, 1.4],
                [-3.0, -3.0, -3.0, -3.0],
            ]
        ],
        dtype=np.float32,
    )
    dets_tensor = helper.make_tensor(
        "c_dets", TensorProto.FLOAT, list(dets_data.shape), dets_data.flatten().tolist()
    )
    labels_tensor = helper.make_tensor(
        "c_labels", TensorProto.FLOAT, list(labels_data.shape), labels_data.flatten().tolist()
    )
    n1 = helper.make_node("Constant", inputs=[], outputs=["dets"], value=dets_tensor)
    n2 = helper.make_node("Constant", inputs=[], outputs=["labels"], value=labels_tensor)
    graph = helper.make_graph(
        [n1, n2],
        "TinyRFDETR",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
        [
            helper.make_tensor_value_info("dets", TensorProto.FLOAT, [1, 3, 4]),
            helper.make_tensor_value_info("labels", TensorProto.FLOAT, [1, 3, 4]),
        ],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(path))


def test_onnx_detector_supports_rfdetr_two_output_format(tmp_path: Path) -> None:
    onnx_path = tmp_path / "rfdetr_rdd2022.onnx"
    meta_path = tmp_path / "rfdetr_rdd2022.json"
    _build_tiny_rfdetr_onnx_model(onnx_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-base-rdd2022",
                "model_version": "0.1.0-rdd2022",
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D00", "D10", "D20", "D40"],
                "confidence_threshold": 0.40,
                "input_size": [64, 64],
                "output_format": "rfdetr",
                "normalization": "imagenet",
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )

    detector = OnnxDetector(onnx_path, meta_path)
    assert detector.metadata.is_simulated is False
    assert detector.metadata.license_status == "internal_review"
    assert detector.metadata.model_name == "rfdetr-base-rdd2022"

    dets = detector.detect(_dummy_bgr(640, 480), frame_key="rf-1")
    assert len(dets) == 2
    assert dets[0].rdd_code == "D00"
    assert dets[0].bbox_xyxy == (64, 240, 256, 384)
    assert 0.89 <= dets[0].confidence <= 0.91
    assert dets[1].rdd_code == "D40"
    assert dets[1].bbox_xyxy == (320, 264, 480, 360)
    assert dets[1].proposed_severity == "alta"


def test_load_detector_uses_onnx_with_threshold_override_and_mock_when_missing(
    tmp_path: Path,
) -> None:
    onnx_path = tmp_path / "rfdetr_rdd2022.onnx"
    meta_path = tmp_path / "rfdetr_rdd2022.json"
    _build_tiny_rfdetr_onnx_model(onnx_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-small-rdd2022",
                "model_version": "0.1.0-rdd2022",
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D00", "D10", "D20", "D40"],
                "confidence_threshold": 0.35,
                "input_size": [64, 64],
                "output_format": "rfdetr",
                "normalization": "imagenet",
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )

    settings_real = WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        model_path=str(onnx_path),
        model_metadata_path=str(meta_path),
        model_confidence_threshold=0.25,
    )
    det_real = load_detector(
        settings_real,
        requested_model_name="rfdetr-small-rdd2022",
        requested_model_version="0.1.0-rdd2022",
    )
    assert isinstance(det_real, OnnxDetector)
    assert det_real.metadata.is_simulated is False
    assert det_real.metadata.license_status == "internal_review"
    assert det_real.metadata.confidence_threshold == 0.25

    settings_missing = WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        model_path=str(tmp_path / "no_existe.onnx"),
        model_confidence_threshold=0.25,
    )
    det_fallback = load_detector(
        settings_missing,
        requested_model_name="rfdetr-small-rdd2022",
        requested_model_version="0.1.0-rdd2022",
    )
    assert isinstance(det_fallback, MockDetector)
    assert det_fallback.metadata.is_simulated is True
    assert det_fallback.metadata.license_status == "simulated"
    assert det_fallback.metadata.fallback_reason is not None
    assert "simulado" in det_fallback.metadata.fallback_reason.lower()


def test_colab_notebook_export_cell_writes_zero_offset_and_025_threshold(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Punto 1: la celda de exportación del notebook genera offset=0 y umbral=0.25."""
    nb_path = Path(__file__).resolve().parents[2] / "training" / "rfdetr_rdd2022.ipynb"
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    by_id = {c["id"]: "".join(c["source"]) for c in nb["cells"] if c.get("id")}

    assert "CONFIDENCE_THRESHOLD = 0.25" in by_id["train-rfdetr-resumable"]

    ckpt_dir = tmp_path / "checkpoints"
    export_dir = tmp_path / "exports"
    ckpt_dir.mkdir()
    export_dir.mkdir()
    (ckpt_dir / "checkpoint_best_ema.pth").write_bytes(b"stub-ckpt")

    # Simular modelo ONNX de 5 canales de salida (como RF-DETR real sobre 4 clases COCO)
    sample_onnx = tmp_path / "sample_5cls.onnx"
    dets_data = np.array([[[0.25, 0.65, 0.30, 0.30]]], dtype=np.float32)
    labels_data = np.array([[[2.2, -3.0, -3.0, -3.0, -4.0]]], dtype=np.float32)
    graph = helper.make_graph(
        [
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["dets"],
                value=helper.make_tensor(
                    "c_dets", TensorProto.FLOAT, [1, 1, 4], dets_data.flatten().tolist()
                ),
            ),
            helper.make_node(
                "Constant",
                inputs=[],
                outputs=["labels"],
                value=helper.make_tensor(
                    "c_labels", TensorProto.FLOAT, [1, 1, 5], labels_data.flatten().tolist()
                ),
            ),
        ],
        "StubRfDetr5Class",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, [1, 3, 64, 64])],
        [
            helper.make_tensor_value_info("dets", TensorProto.FLOAT, [1, 1, 4]),
            helper.make_tensor_value_info("labels", TensorProto.FLOAT, [1, 1, 5]),
        ],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    onnx.save(model, str(sample_onnx))

    class _StubModel:
        def __init__(self, **_kwargs) -> None:
            pass

        def export(self, *, output_dir: str, **_kwargs) -> None:
            target = Path(output_dir) / "inference_model.onnx"
            target.write_bytes(sample_onnx.read_bytes())

    stub_rfdetr = types.ModuleType("rfdetr")
    stub_rfdetr.RFDETRBase = _StubModel  # type: ignore[attr-defined]
    stub_rfdetr.RFDETRSmall = _StubModel  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "rfdetr", stub_rfdetr)

    exec_ns: dict[str, object] = {
        "MODEL_VARIANT": "small",
        "RESOLUTION": 64,
        "CKPT_DIR": ckpt_dir,
        "EXPORT_DIR": export_dir,
    }
    exec(compile(by_id["export-onnx-and-metadata"], "cell_5", "exec"), exec_ns)

    meta = json.loads((export_dir / "rfdetr_rdd2022.json").read_text(encoding="utf-8"))
    assert meta["classes"] == ["D00", "D10", "D20", "D40"]
    assert meta["class_index_offset"] == 0
    assert meta["confidence_threshold"] == 0.25
    assert meta["license_status"] == "internal_review"

    detector = OnnxDetector(export_dir / "rfdetr_rdd2022.onnx", export_dir / "rfdetr_rdd2022.json")
    assert detector.metadata.confidence_threshold == 0.25
    dets = detector.detect(_dummy_bgr(320, 240), frame_key="nb-1")
    assert len(dets) == 1
    assert dets[0].rdd_code == "D00"


def test_onnx_detector_validates_exact_classes_order_and_class_index_offset(
    tmp_path: Path,
) -> None:
    """Punto 2: rechaza clases cruzadas, incompletas o sin class_index_offset sin caer a mock."""
    onnx_path = tmp_path / "rfdetr.onnx"
    _build_tiny_rfdetr_onnx_model(onnx_path)

    base_meta = {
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

    invalid_cases: list[dict[str, object]] = [
        {**base_meta, "classes": ["D10", "D00", "D20", "D40"]},
        {**base_meta, "classes": ["D00", "D10", "D20"]},
        {**base_meta, "classes": ["D00", "D10", "D20", "D40", "PARCHE"]},
        {k: v for k, v in base_meta.items() if k != "class_index_offset"},
        {**base_meta, "class_index_offset": None},
        {**base_meta, "class_index_offset": True},
        {**base_meta, "class_index_offset": "0"},
        {**base_meta, "class_index_offset": -1},
    ]

    for idx, payload in enumerate(invalid_cases):
        meta_path = tmp_path / f"invalid_{idx}.json"
        meta_path.write_text(json.dumps(payload), encoding="utf-8")
        with pytest.raises(InvalidModelMetadataError):
            OnnxDetector(onnx_path, meta_path)

        settings = WorkerSettings(
            _env_file=None,
            supabase_url="http://127.0.0.1:54521",
            supabase_service_role_key="srv-key",
            database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
            model_path=str(onnx_path),
            model_metadata_path=str(meta_path),
            model_confidence_threshold=0.25,
        )
        with pytest.raises(InvalidModelMetadataError):
            load_detector(settings, requested_model_name="rfdetr-small-rdd2022")


def test_threshold_precedence_env_var_overrides_json_and_empty_uses_json(
    tmp_path: Path,
) -> None:
    """Punto 3: MODEL_CONFIDENCE_THRESHOLD manda si tiene valor; vacío usa .json."""
    onnx_path = tmp_path / "rfdetr.onnx"
    meta_path = tmp_path / "rfdetr.json"
    _build_tiny_rfdetr_onnx_model(onnx_path)
    meta_path.write_text(
        json.dumps(
            {
                "model_name": "rfdetr-small-rdd2022",
                "model_version": "0.1.0-rdd2022",
                "license": "CC BY-SA 4.0 – RDD2022 – internal_review",
                "license_status": "internal_review",
                "classes": ["D00", "D10", "D20", "D40"],
                "confidence_threshold": 0.42,
                "input_size": [64, 64],
                "output_format": "rfdetr",
                "normalization": "imagenet",
                "class_index_offset": 0,
            }
        ),
        encoding="utf-8",
    )

    settings_env = WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        model_path=str(onnx_path),
        model_metadata_path=str(meta_path),
        model_confidence_threshold=0.25,
    )
    det_env = load_detector(settings_env, requested_model_name="rfdetr-small-rdd2022")
    assert det_env.metadata.confidence_threshold == 0.25

    settings_empty = WorkerSettings(
        _env_file=None,
        supabase_url="http://127.0.0.1:54521",
        supabase_service_role_key="srv-key",
        database_url="postgresql://postgres:postgres@127.0.0.1:54522/postgres",
        model_path=str(onnx_path),
        model_metadata_path=str(meta_path),
        model_confidence_threshold="",  # type: ignore[arg-type]
    )
    assert settings_empty.model_confidence_threshold is None
    det_json = load_detector(settings_empty, requested_model_name="rfdetr-small-rdd2022")
    assert det_json.metadata.confidence_threshold == 0.42

    doc_text = (Path(__file__).resolve().parents[2] / "docs" / "ENTRENAMIENTO.md").read_text(
        encoding="utf-8"
    )
    assert "MODEL_CONFIDENCE_THRESHOLD" in doc_text
    assert "confidence_threshold" in doc_text
    assert "sobrescribe" in doc_text.lower()
