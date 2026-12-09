from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import cv2
import numpy as np


@dataclass(frozen=True)
class FrameQualityResult:
    blur_score: float
    brightness_mean: float
    overexposed_ratio: float
    discard_reason: Literal["blur", "exposure"] | None


def compute_blur_score(bgr: np.ndarray) -> float:
    """Varianza del laplaciano sobre luminancia; valores bajos indican desenfoque/movimiento."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def evaluate_frame_quality(
    bgr: np.ndarray,
    *,
    min_blur_variance: float = 30.0,
    min_brightness: float = 22.0,
    max_brightness: float = 225.0,
    max_overexposed_ratio: float = 0.35,
) -> FrameQualityResult:
    """Evalúa nitidez y exposición de un fotograma completo sin modificar la imagen."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    blur = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    brightness = float(np.mean(gray))
    overexposed_ratio = float(np.mean(gray >= 250))

    discard_reason: Literal["blur", "exposure"] | None = None
    if (
        brightness < min_brightness
        or brightness > max_brightness
        or overexposed_ratio > max_overexposed_ratio
    ):
        discard_reason = "exposure"
    elif blur < min_blur_variance:
        discard_reason = "blur"

    return FrameQualityResult(
        blur_score=blur,
        brightness_mean=brightness,
        overexposed_ratio=overexposed_ratio,
        discard_reason=discard_reason,
    )


def downsample_gray_for_motion(bgr: np.ndarray) -> np.ndarray:
    """Reduce a escala de grises 320x180 solo para comparar movimiento entre cuadros."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    return cv2.resize(gray, (320, 180), interpolation=cv2.INTER_AREA)


def is_visually_stopped(
    prev_gray_small: np.ndarray | None,
    curr_gray_small: np.ndarray,
    threshold: float = 2.0,
) -> bool:
    """Detecta vehículo detenido sin GPS mediante diferencia media absoluta entre cuadros."""
    if prev_gray_small is None:
        return False
    diff = cv2.absdiff(prev_gray_small, curr_gray_small)
    mad = float(np.mean(diff))
    return mad < threshold
