"""Severidad visual (pedido del 2026-12-10, reemplaza M-11).

La severidad la asigna el ingeniero al validar. El modelo informa la confianza de la
detección, nunca una severidad derivada de ella.
"""

from __future__ import annotations

import numpy as np

from vial_worker import detector as detector_module
from vial_worker.detector import MockDetector


def test_mock_detector_never_proposes_severity() -> None:
    det = MockDetector(confidence_threshold=0.0)
    found = []
    for i in range(40):
        bgr = np.full((480, 640, 3), (i * 6) % 255, dtype=np.uint8)
        found.extend(det.detect(bgr, frame_key=f"f-{i}"))
    assert found, "el detector simulado debería producir detecciones"
    assert {d.proposed_severity for d in found} == {None}
    # Hay confianzas altas y bajas: ninguna se traduce en severidad.
    assert max(d.confidence for d in found) > min(d.confidence for d in found)


def test_no_confidence_to_severity_mapping_left() -> None:
    assert not hasattr(detector_module, "_severity_for_confidence")
