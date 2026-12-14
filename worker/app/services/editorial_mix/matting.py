from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from app.services.editorial_mix.planner import (
    EditorialTimedWord,
    PhraseSceneHint,
    group_editorial_words,
    load_editorial_mix_preset,
)
from app.services.reframe import YUNET_MODEL_PATH, _frame_color_hist, _is_scene_cut

logger = logging.getLogger(__name__)

RVM_MODEL_PATH = (
    Path(__file__).resolve().parents[3]
    / "assets"
    / "models"
    / "rvm_mobilenetv3_fp32.onnx"
)

_THREAD_LOCAL = threading.local()
_RVM_SESSION_LOCK = threading.Lock()
_CACHED_RVM_SESSION: Optional[Any] = None


def _get_rvm_session() -> Optional[Any]:
    """Loads and caches a thread-safe ONNX Runtime session for RVM MobileNetV3."""
    global _CACHED_RVM_SESSION
    if _CACHED_RVM_SESSION is not None:
        return _CACHED_RVM_SESSION
    if not RVM_MODEL_PATH.exists():
        logger.warning("RVM ONNX model missing at %s; behind-person layouts will fall back to A.", RVM_MODEL_PATH)
        return None
    with _RVM_SESSION_LOCK:
        if _CACHED_RVM_SESSION is not None:
            return _CACHED_RVM_SESSION
        try:
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, min(4, (cv2.getNumberOfCPUs() or 4) // 2))
            opts.inter_op_num_threads = 1
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            _CACHED_RVM_SESSION = ort.InferenceSession(
                str(RVM_MODEL_PATH),
                sess_options=opts,
                providers=["CPUExecutionProvider"],
            )
            return _CACHED_RVM_SESSION
        except Exception as exc:
            logger.warning("Failed to initialize RVM ONNX Runtime session: %s", exc)
            return None


def _get_thread_yunet(width: int, height: int) -> Optional[Any]:
    if not hasattr(cv2, "FaceDetectorYN") or not YUNET_MODEL_PATH.exists():
        return None
    det = getattr(_THREAD_LOCAL, "ed_yunet", None)
    if det is None:
        try:
            det = cv2.FaceDetectorYN.create(
                str(YUNET_MODEL_PATH),
                "",
                (width, height),
                score_threshold=0.50,
                nms_threshold=0.30,
                top_k=6,
            )
            _THREAD_LOCAL.ed_yunet = det
            _THREAD_LOCAL.ed_yunet_size = (width, height)
            return det
        except Exception:
            return None
    if getattr(_THREAD_LOCAL, "ed_yunet_size", None) != (width, height):
        try:
            det.setInputSize((width, height))
            _THREAD_LOCAL.ed_yunet_size = (width, height)
        except Exception:
            return None
    return det


class RvmPersonMatteEngine:
    """
    Streaming per-frame Robust Video Matting (MobileNetV3 ONNX) person matte engine.
    - Maintains recurrent states `(r1..r4)` across consecutive frames for rock-solid edges.
    - Resets recurrent state cleanly on shot cuts or non-contiguous frame jumps.
    - Applies light edge feathering + temporal EMA smoothing so text behind the speaker
      has clean, flicker-free contours.
    """

    def __init__(
        self,
        max_side: int = 512,
        downsample_ratio: float = 0.5,
        temporal_ema: float = 0.80,
    ) -> None:
        self._sess = _get_rvm_session()
        self.max_side = max_side
        self.downsample_ratio = np.array([downsample_ratio], dtype=np.float32)
        self.temporal_ema = temporal_ema
        self._rec: List[np.ndarray] = []
        self._prev_alpha: Optional[np.ndarray] = None
        self._last_size: Optional[Tuple[int, int]] = None
        self.reset()

    @property
    def available(self) -> bool:
        return self._sess is not None

    def reset(self) -> None:
        self._rec = [np.zeros((1, 1, 1, 1), dtype=np.float32) for _ in range(4)]
        self._prev_alpha = None
        self._last_size = None

    def _compute_work_size(self, w: int, h: int) -> Tuple[int, int]:
        scale = min(1.0, float(self.max_side) / float(max(w, h)))
        # Multiples of 16 keep MobileNetV3 encoder/decoder strides aligned cleanly
        ww = max(64, int(round((w * scale) / 16.0)) * 16)
        wh = max(64, int(round((h * scale) / 16.0)) * 16)
        return ww, wh

    def predict_alpha(
        self,
        frame_rgb: np.ndarray,
        *,
        feather_sigma: float = 1.15,
        use_temporal_ema: bool = True,
    ) -> Optional[np.ndarray]:
        """
        Returns float32 alpha matte in `[0.0, 1.0]` with shape `(H, W)` matching `frame_rgb`,
        or `None` if RVM is unavailable.
        """
        if self._sess is None:
            return None

        h, w = frame_rgb.shape[:2]
        ww, wh = self._compute_work_size(w, h)
        if self._last_size != (ww, wh):
            self.reset()
            self._last_size = (ww, wh)

        small = cv2.resize(frame_rgb, (ww, wh), interpolation=cv2.INTER_AREA)
        src = (small.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]

        _, pha, r1, r2, r3, r4 = self._sess.run(
            [],
            {
                "src": src,
                "r1i": self._rec[0],
                "r2i": self._rec[1],
                "r3i": self._rec[2],
                "r4i": self._rec[3],
                "downsample_ratio": self.downsample_ratio,
            },
        )
        self._rec = [r1, r2, r3, r4]

        alpha_small = np.clip(pha[0, 0], 0.0, 1.0).astype(np.float32)
        if (ww, wh) != (w, h):
            alpha = cv2.resize(alpha_small, (w, h), interpolation=cv2.INTER_LINEAR)
        else:
            alpha = alpha_small

        # Gentle edge feathering while preserving crisp solid core & clean zero background
        if feather_sigma > 0.0:
            blurred = cv2.GaussianBlur(alpha, (0, 0), sigmaX=feather_sigma)
            edge_band = (alpha > 0.04) & (alpha < 0.96)
            alpha = np.where(edge_band, 0.55 * alpha + 0.45 * blurred, alpha)
            # Clean tiny background noise < 0.025 and solidify solid torso > 0.975
            alpha = np.where(alpha < 0.025, 0.0, np.where(alpha > 0.975, 1.0, alpha))

        if (
            use_temporal_ema
            and self._prev_alpha is not None
            and self._prev_alpha.shape == alpha.shape
        ):
            alpha = self.temporal_ema * alpha + (1.0 - self.temporal_ema) * self._prev_alpha

        self._prev_alpha = alpha
        return alpha

    @staticmethod
    def assess_matte_reliability(
        alpha: Optional[np.ndarray],
        *,
        band_y_top: float = 0.28,
        band_y_bot: float = 0.58,
        band_x_left: float = 0.10,
        band_x_right: float = 0.90,
    ) -> Tuple[bool, float]:
        """
        Checks whether `alpha` represents a clean, reliable foreground person matte
        and computes the person's occlusion ratio over the giant-word band.
        Returns `(is_reliable, occlusion_ratio)`.
        """
        if alpha is None or alpha.size == 0:
            return False, 0.0

        h, w = alpha.shape[:2]
        p95 = float(np.percentile(alpha, 95))
        p05 = float(np.percentile(alpha, 5))
        fg_frac = float(np.mean(alpha > 0.5))

        # Must have clear foreground AND clear background, and person must occupy a sane area
        if p95 < 0.72 or p05 > 0.25 or fg_frac < 0.04 or fg_frac > 0.88:
            return False, fg_frac

        y1 = max(0, int(round(h * band_y_top)))
        y2 = min(h, int(round(h * band_y_bot)))
        x1 = max(0, int(round(w * band_x_left)))
        x2 = min(w, int(round(w * band_x_right)))
        if y2 <= y1 or x2 <= x1:
            return False, 0.0

        band = alpha[y1:y2, x1:x2]
        occlusion = float(np.mean(band > 0.45))
        return True, occlusion


def _detect_primary_face_normalized(
    small_bgr: np.ndarray,
) -> Optional[Tuple[Dict[str, float], Dict[str, float]]]:
    """
    Detects the most prominent face in `small_bgr` and returns normalized:
      (face_box={x1, y1, x2, y2}, eyes_mouth_band={yTop, yBottom})
    """
    h, w = small_bgr.shape[:2]
    det = _get_thread_yunet(w, h)
    if det is None:
        return None
    try:
        _, raw_faces = det.detect(small_bgr)
    except Exception:
        return None
    if raw_faces is None or len(raw_faces) == 0:
        return None

    best_row = None
    best_area = -1.0
    for row in raw_faces:
        fx, fy, fw, fh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
        score = float(row[14]) if len(row) >= 15 else 0.7
        if score < 0.50 or fw < w * 0.04 or fh < h * 0.05:
            continue
        area = fw * fh
        if area > best_area:
            best_area = area
            best_row = row

    if best_row is None:
        return None

    fx, fy, fw, fh = (
        float(best_row[0]),
        float(best_row[1]),
        float(best_row[2]),
        float(best_row[3]),
    )
    x1 = max(0.0, min(1.0, fx / w))
    y1 = max(0.0, min(1.0, fy / h))
    x2 = max(0.0, min(1.0, (fx + fw) / w))
    y2 = max(0.0, min(1.0, (fy + fh) / h))

    # Extract exact eye & mouth landmark vertical span when available
    if len(best_row) >= 14:
        eye_ys = [float(best_row[5]), float(best_row[7])]
        mouth_ys = [float(best_row[11]), float(best_row[13])]
        eye_top = max(0.0, (min(eye_ys) - 0.16 * fh) / h)
        mouth_bot = min(1.0, (max(mouth_ys) + 0.18 * fh) / h)
    else:
        eye_top = max(0.0, (fy + 0.22 * fh) / h)
        mouth_bot = min(1.0, (fy + 0.88 * fh) / h)

    return (
        {"x1": round(x1, 4), "y1": round(y1, 4), "x2": round(x2, 4), "y2": round(y2, 4)},
        {"yTop": round(eye_top, 4), "yBottom": round(mouth_bot, 4)},
    )


def analyze_video_scene_for_editorial(
    video_path: Path,
    words: Sequence[EditorialTimedWord],
    *,
    preset: Optional[Dict[str, Any]] = None,
    sample_fps: float = 4.0,
    enable_matte_probe: bool = True,
    time_offset_seconds: float = 0.0,
) -> Tuple[List[float], List[PhraseSceneHint]]:
    """
    Lightweight video analysis pass over the reframed clip:
      1. Detects shot cuts at ~4 fps (histogram + L1 diff).
      2. Detects YuNet face box + eyes/mouth band per sampled frame.
      3. Groups words using detected shot cuts and aggregates median face & empty side
         per phrase.
      4. Probes RVM person matte on mid-frames of candidate behind-person phrases
         (and verifies reliability + occlusion ratio).
    Returns `(shot_cuts, scene_hints_by_phrase)` in clip-relative speech time
    (shifted by `time_offset_seconds` when a narrator intro precedes the main speech).
    """
    cfg = preset or load_editorial_mix_preset()
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        groups = group_editorial_words(words, cfg, [])
        return [], [PhraseSceneHint() for _ in groups]

    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if fps <= 1.0 or fps > 120.0:
            fps = 30.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        step = max(1, int(round(fps / max(1.0, sample_fps))))

        shot_cuts: List[float] = []
        # List of (t_sec, face_box, eyes_mouth_band)
        face_samples: List[Tuple[float, Optional[Dict[str, float]], Optional[Dict[str, float]]]] = []

        prev_hist: Optional[np.ndarray] = None
        prev_gray: Optional[np.ndarray] = None

        frame_idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            if frame_idx % step == 0:
                t_sec = frame_idx / fps
                h, w = bgr.shape[:2]
                scale = min(1.0, 320.0 / float(max(w, h)))
                sw = max(64, int(round(w * scale)))
                sh = max(64, int(round(h * scale)))
                small_bgr = cv2.resize(bgr, (sw, sh), interpolation=cv2.INTER_AREA)
                small_gray = cv2.cvtColor(small_bgr, cv2.COLOR_BGR2GRAY)
                small_hsv = cv2.cvtColor(small_bgr, cv2.COLOR_BGR2HSV)
                curr_hist = _frame_color_hist(small_hsv)

                if prev_hist is not None and prev_gray is not None:
                    if _is_scene_cut(prev_hist, curr_hist, prev_gray, small_gray):
                        shot_cuts.append(round(t_sec, 3))

                prev_hist = curr_hist
                prev_gray = small_gray

                face_res = _detect_primary_face_normalized(small_bgr)
                if face_res is not None:
                    face_samples.append((t_sec, face_res[0], face_res[1]))
                else:
                    face_samples.append((t_sec, None, None))

            frame_idx += 1

        # Group words using exact shot cuts so scene hints align 1:1 with phrases
        groups = group_editorial_words(words, cfg, shot_cuts)
        matte_engine = RvmPersonMatteEngine() if enable_matte_probe else None
        can_matte = bool(matte_engine and matte_engine.available)

        scene_hints: List[PhraseSceneHint] = []
        for group in groups:
            p_start = group[0].start
            p_end = group[-1].end + 0.14
            in_win = [
                (fb, em)
                for (ts, fb, em) in face_samples
                if (p_start - 0.15) <= ts <= (p_end + 0.15) and fb is not None and em is not None
            ]
            if not in_win and face_samples:
                # Fallback to nearest sample within 0.6s
                mid_t = 0.5 * (p_start + p_end)
                nearest = min(face_samples, key=lambda x: abs(x[0] - mid_t))
                if abs(nearest[0] - mid_t) <= 0.6 and nearest[1] is not None and nearest[2] is not None:
                    in_win = [(nearest[1], nearest[2])]

            face_box: Optional[Dict[str, float]] = None
            eyes_band: Optional[Dict[str, float]] = None
            empty_side = "left"
            is_close_up = False
            has_person = False

            if in_win:
                has_person = True
                x1 = float(np.median([fb["x1"] for fb, _ in in_win]))
                y1 = float(np.median([fb["y1"] for fb, _ in in_win]))
                x2 = float(np.median([fb["x2"] for fb, _ in in_win]))
                y2 = float(np.median([fb["y2"] for fb, _ in in_win]))
                ey_top = float(np.median([em["yTop"] for _, em in in_win]))
                ey_bot = float(np.median([em["yBottom"] for _, em in in_win]))
                face_box = {
                    "x1": round(x1, 4),
                    "y1": round(y1, 4),
                    "x2": round(x2, 4),
                    "y2": round(y2, 4),
                }
                eyes_band = {"yTop": round(ey_top, 4), "yBottom": round(ey_bot, 4)}
                face_cx = 0.5 * (x1 + x2)
                face_h = y2 - y1
                empty_side = "left" if face_cx >= 0.46 else "right"
                is_close_up = face_h >= 0.28

            # Probe RVM matte reliability on a mid-phrase frame when RVM is available
            has_reliable_matte = False
            matte_occlusion: Optional[float] = None
            if can_matte and matte_engine is not None and total_frames > 0:
                mid_t = 0.5 * (p_start + p_end)
                probe_frame = max(0, min(total_frames - 1, int(round(mid_t * fps))))
                # Warm up 2 frames before probe frame so recurrent states initialize
                warm_start = max(0, probe_frame - 2)
                matte_engine.reset()
                cap.set(cv2.CAP_PROP_POS_FRAMES, warm_start)
                alpha: Optional[np.ndarray] = None
                for _ in range(probe_frame - warm_start + 1):
                    ok_p, bgr_p = cap.read()
                    if not ok_p:
                        break
                    rgb_p = cv2.cvtColor(bgr_p, cv2.COLOR_BGR2RGB)
                    alpha = matte_engine.predict_alpha(rgb_p, feather_sigma=0.0, use_temporal_ema=False)
                is_rel, occ = matte_engine.assess_matte_reliability(alpha)
                has_reliable_matte = is_rel
                matte_occlusion = round(occ, 4)
                if is_rel:
                    has_person = True

            scene_hints.append(
                PhraseSceneHint(
                    has_person=has_person,
                    has_reliable_matte=has_reliable_matte,
                    face_box=face_box,
                    eyes_mouth_band=eyes_band,
                    empty_side=empty_side,
                    is_close_up=is_close_up,
                    matte_occlusion_ratio=matte_occlusion,
                )
            )

        return shot_cuts, scene_hints
    finally:
        cap.release()
