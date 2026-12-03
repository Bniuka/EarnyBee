from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np

logger = logging.getLogger(__name__)


@dataclass
class CropSegment:
    """Horizontal crop X coordinate active starting at relative timestamp t_start."""

    t_start: float
    crop_x: int


@dataclass
class ReframePlan:
    source_width: int
    source_height: int
    crop_w: int
    crop_h: int
    crop_y: int
    default_crop_x: int
    segments: List[CropSegment]
    faces_detected: int
    strategy: str  # "face_static" | "face_dynamic" | "center_fallback" | "native_vertical"

    def to_ffmpeg_crop_filter(self) -> str:
        """
        Builds an FFmpeg `crop` filter string.
        Uses a clean static crop when a single speaker stays in one region,
        or a piecewise step expression when speaker focus shifts across shots.
        """
        if len(self.segments) <= 1:
            return f"crop={self.crop_w}:{self.crop_h}:{self.default_crop_x}:{self.crop_y}"

        # Build nested if(lt(t, next_t), x_i, ...) expression (FFmpeg evaluates per-frame)
        expr = str(self.segments[-1].crop_x)
        for idx in range(len(self.segments) - 2, -1, -1):
            seg = self.segments[idx]
            next_t = self.segments[idx + 1].t_start
            expr = f"if(lt(t,{next_t:.2f}),{seg.crop_x},{expr})"

        return f"crop={self.crop_w}:{self.crop_h}:'{expr}':{self.crop_y}"


def _even(n: int) -> int:
    return max(2, int(n) - (int(n) % 2))


_CACHED_CASCADES: Optional[List[cv2.CascadeClassifier]] = None


def _load_face_cascades() -> List[cv2.CascadeClassifier]:
    global _CACHED_CASCADES
    if _CACHED_CASCADES is not None:
        return _CACHED_CASCADES

    cascades: List[cv2.CascadeClassifier] = []
    cascade_dir = Path(cv2.data.haarcascades)
    for filename in (
        "haarcascade_frontalface_default.xml",
        "haarcascade_frontalface_alt2.xml",
    ):
        path = cascade_dir / filename
        if path.exists():
            clf = cv2.CascadeClassifier(str(path))
            if not clf.empty():
                cascades.append(clf)
    _CACHED_CASCADES = cascades
    return cascades


def _detect_primary_face_center_x(
    frame_bgr: np.ndarray,
    cascades: List[cv2.CascadeClassifier],
) -> Optional[float]:
    """
    Detects the primary (largest foreground) face in a frame and returns
    its horizontal center coordinate in original frame pixels.
    """
    h, w = frame_bgr.shape[:2]
    # Downscale wide frames to 360px for 3x faster CPU face detection
    scale = 1.0
    if w > 360:
        scale = 360.0 / w
        small = cv2.resize(
            frame_bgr,
            (int(w * scale), int(h * scale)),
            interpolation=cv2.INTER_AREA,
        )
    else:
        small = frame_bgr

    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gray = cv2.equalizeHist(gray)

    best_box: Optional[Tuple[int, int, int, int]] = None
    best_area = 0

    for clf in cascades:
        faces = clf.detectMultiScale(
            gray,
            scaleFactor=1.18,
            minNeighbors=4,
            minSize=(20, 20),
        )
        for (fx, fy, fw, fh) in faces:
            area = int(fw) * int(fh)
            if area > best_area:
                best_area = area
                best_box = (int(fx), int(fy), int(fw), int(fh))
        if best_box is not None:
            break

    if best_box is None:
        return None

    fx, _, fw, _ = best_box
    center_x_small = fx + fw / 2.0
    return center_x_small / scale


def compute_9x16_reframe_plan(
    video_path: Path,
    start_time: float,
    end_time: float,
    target_aspect: float = 9.0 / 16.0,
    sample_interval_sec: float = 2.0,
) -> ReframePlan:
    """
    Analyzes a clip segment [start_time, end_time] and computes a smooth,
    speaker/face-focused 9:16 crop plan for FFmpeg.
    """
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"OpenCV could not open source video: {video_path}")

    try:
        src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if src_w <= 0 or src_h <= 0:
            raise RuntimeError(f"Invalid source video dimensions: {src_w}x{src_h}")

        src_aspect = src_w / src_h

        # Source is already vertical (9:16 or narrower): crop vertically centered
        if src_aspect <= target_aspect + 0.02:
            crop_w = _even(src_w)
            crop_h = _even(min(src_h, int(round(crop_w / target_aspect))))
            crop_y = max(0, (src_h - crop_h) // 2)
            return ReframePlan(
                source_width=src_w,
                source_height=src_h,
                crop_w=crop_w,
                crop_h=crop_h,
                crop_y=crop_y,
                default_crop_x=0,
                segments=[CropSegment(t_start=0.0, crop_x=0)],
                faces_detected=0,
                strategy="native_vertical",
            )

        # Horizontal / square source -> crop width to match 9:16 using full height
        crop_h = _even(src_h)
        crop_w = _even(min(src_w, int(round(crop_h * target_aspect))))
        crop_y = max(0, (src_h - crop_h) // 2)
        max_crop_x = max(0, src_w - crop_w)
        center_crop_x = max_crop_x // 2

        cascades = _load_face_cascades()
        clip_duration = max(0.5, end_time - start_time)
        num_samples = max(1, min(24, int(clip_duration / sample_interval_sec) + 1))

        # Sample frames across [start_time, end_time]
        samples: List[Tuple[float, float]] = []  # (rel_t, face_center_x)
        for i in range(num_samples):
            rel_t = min(clip_duration - 0.1, i * sample_interval_sec)
            abs_t = start_time + max(0.0, rel_t)
            frame_idx = int(abs_t * fps)
            cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue

            cx = _detect_primary_face_center_x(frame, cascades)
            if cx is not None:
                samples.append((rel_t, cx))

        if not samples:
            logger.info(
                "No faces detected in [%.2f-%.2f]; using center 9:16 crop.",
                start_time,
                end_time,
            )
            return ReframePlan(
                source_width=src_w,
                source_height=src_h,
                crop_w=crop_w,
                crop_h=crop_h,
                crop_y=crop_y,
                default_crop_x=center_crop_x,
                segments=[CropSegment(t_start=0.0, crop_x=center_crop_x)],
                faces_detected=0,
                strategy="center_fallback",
            )

        def center_to_crop_x(cx: float) -> int:
            raw_x = int(round(cx - crop_w / 2.0))
            return max(0, min(max_crop_x, raw_x))

        # Median center for rock-steady framing
        all_centers = [cx for _, cx in samples]
        median_cx = float(np.median(all_centers))
        static_crop_x = center_to_crop_x(median_cx)

        # Check if speaker focus moves significantly (e.g. two-person podcast left/right cuts)
        spread = float(np.percentile(all_centers, 90) - np.percentile(all_centers, 10))
        if spread < crop_w * 0.35 or len(samples) < 4:
            return ReframePlan(
                source_width=src_w,
                source_height=src_h,
                crop_w=crop_w,
                crop_h=crop_h,
                crop_y=crop_y,
                default_crop_x=static_crop_x,
                segments=[CropSegment(t_start=0.0, crop_x=static_crop_x)],
                faces_detected=len(samples),
                strategy="face_static",
            )

        # Build smoothed dynamic segments (only switch crop_x when focus shifts > 22% of crop_w)
        shift_threshold = int(crop_w * 0.22)
        min_hold_sec = 2.0
        segments: List[CropSegment] = []
        ema_cx = samples[0][1]

        for rel_t, cx in samples:
            ema_cx = 0.45 * cx + 0.55 * ema_cx
            candidate_x = center_to_crop_x(ema_cx)
            if not segments:
                segments.append(CropSegment(t_start=0.0, crop_x=candidate_x))
            else:
                last = segments[-1]
                if (
                    abs(candidate_x - last.crop_x) >= shift_threshold
                    and (rel_t - last.t_start) >= min_hold_sec
                ):
                    segments.append(CropSegment(t_start=round(rel_t, 2), crop_x=candidate_x))

        return ReframePlan(
            source_width=src_w,
            source_height=src_h,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            default_crop_x=segments[0].crop_x,
            segments=segments,
            faces_detected=len(samples),
            strategy="face_dynamic" if len(segments) > 1 else "face_static",
        )
    finally:
        cap.release()
