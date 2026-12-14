from __future__ import annotations

import logging
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

import cv2
import numpy as np

logger = logging.getLogger(__name__)

# Bundled OpenCV Zoo YuNet ONNX face + 5-landmark detector (~227 KB, MIT license).
# Detects frontal AND side-profile faces (up to ~70 deg), headphones, glasses, and
# returns exact left/right mouth corner landmarks for real active-speaker scoring.
YUNET_MODEL_PATH = (
    Path(__file__).resolve().parents[2]
    / "assets"
    / "models"
    / "face_detection_yunet_2023mar.onnx"
)

_THREAD_LOCAL = threading.local()
_CACHED_CASCADES: Optional[List[cv2.CascadeClassifier]] = None

# Maximum crop keyframes emitted into a single FFmpeg expression to keep parsing instant
_MAX_FFMPEG_SEGMENTS = 32


# Supported AI Reframe layout modes (matching OpusClip-grade 5 vertical layouts + Auto AI)
REFRAME_LAYOUT_MODES = (
    "auto",
    "fill",
    "split",
    "three_person",
    "gameplay",
    "screenshare",
)


def normalize_layout_mode(raw: Optional[str]) -> str:
    val = (raw or "auto").strip().lower()
    if val in REFRAME_LAYOUT_MODES:
        return val
    return "auto"


@dataclass
class CropSegment:
    """
    Horizontal crop segment active starting at relative timestamp `t_start`.
      - mode == "cut": instant snap to `crop_x` at `t_start` (used on camera cuts & speaker switches)
      - mode == "pan": smooth linear pan from `start_x` to `crop_x` across `[t_start, t_end]`
                       (used when smoothly following a moving streamer/body)
    """

    t_start: float
    crop_x: int
    mode: str = "cut"  # "cut" | "pan"
    t_end: Optional[float] = None
    start_x: Optional[int] = None


@dataclass
class CropRegion:
    """
    One cropped source sub-region placed into a vertical multi-region layout slot.
      - `slot`: "top" | "bottom" | "bottom_left" | "bottom_right"
      - `fit_mode`: "cover" (fill slot cleanly) | "contain" (letterbox full screen so text isn't cut)
    """

    src_x: int
    src_y: int
    src_w: int
    src_h: int
    slot: str = "top"
    fit_mode: str = "cover"  # "cover" | "contain"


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
    # "active_speaker" | "body_follow" | "face_dynamic" | "face_static" | "center_fallback"
    # | "native_vertical" | "split_2p" | "three_person_3p" | "gameplay_cam" | "screenshare_cam"
    strategy: str
    # Resolved layout: "fill" | "split" | "three_person" | "gameplay" | "screenshare"
    layout: str = "fill"
    regions: List[CropRegion] = field(default_factory=list)

    def to_ffmpeg_crop_filter(self) -> str:
        """
        Builds an FFmpeg `crop` filter string for single-region (`fill`) layouts.
        - Single segment: crisp static `crop=w:h:x:y`.
        - Multi-segment: nested piecewise `if(lt(t, next_t), seg_expr, ...)` supporting
          both instant cuts (camera switches / active speaker switches) and smooth
          linear pans (following a moving solo streamer).
        """
        if not self.segments or len(self.segments) <= 1:
            x = self.segments[0].crop_x if self.segments else self.default_crop_x
            return f"crop={self.crop_w}:{self.crop_h}:{x}:{self.crop_y}"

        segs = self.segments[:_MAX_FFMPEG_SEGMENTS]

        def _seg_expr(seg: CropSegment) -> str:
            if (
                seg.mode == "pan"
                and seg.start_x is not None
                and seg.t_end is not None
                and seg.t_end > seg.t_start + 0.05
                and seg.start_x != seg.crop_x
            ):
                dx = seg.crop_x - seg.start_x
                dur = max(0.08, seg.t_end - seg.t_start)
                return (
                    f"({seg.start_x}+({dx})*min(1,max(0,(t-{seg.t_start:.2f})/{dur:.2f})))"
                )
            return str(seg.crop_x)

        expr = _seg_expr(segs[-1])
        for idx in range(len(segs) - 2, -1, -1):
            seg = segs[idx]
            next_t = segs[idx + 1].t_start
            expr = f"if(lt(t,{next_t:.2f}),{_seg_expr(seg)},{expr})"

        return f"crop={self.crop_w}:{self.crop_h}:'{expr}':{self.crop_y}"

    def build_ffmpeg_video_filter(
        self,
        input_label: str,
        output_label: str,
        target_w: int,
        target_h: int,
        *,
        post_vf: str = "",
        static_only: bool = False,
        tag_prefix: str = "rf",
    ) -> List[str]:
        """
        Generates an FFmpeg filter_complex chain taking `[input_label]` (16:9 or vertical)
        and producing `[output_label]` at exact `(target_w, target_h)` for ALL 5 layouts:
          - `fill`: single full-frame dynamic crop + scale
          - `split`: 2-person vertical 50/50 vstack
          - `three_person`: 1 top (50%) + 2 bottom side-by-side (50%) via hstack + vstack
          - `gameplay`: corner facecam top (~36%) + gameplay bottom (~64%) via vstack
          - `screenshare`: speaker top (~45%) + letterboxed full screen bottom (~55%) via vstack
        """
        w_out = _even(target_w)
        h_out = _even(target_h)
        suffix = f",{post_vf.lstrip(',')}" if post_vf.strip() else ""

        def _region_chain(reg: CropRegion, slot_w: int, slot_h: int) -> str:
            sw = _even(slot_w)
            sh = _even(slot_h)
            cw = max(2, min(self.source_width, _even(reg.src_w)))
            ch = max(2, min(self.source_height, _even(reg.src_h)))
            cx = max(0, min(self.source_width - cw, int(reg.src_x)))
            cy = max(0, min(self.source_height - ch, int(reg.src_y)))
            if reg.fit_mode == "contain":
                return (
                    f"crop={cw}:{ch}:{cx}:{cy},"
                    f"scale={sw}:{sh}:force_original_aspect_ratio=decrease:flags=lanczos,"
                    f"pad={sw}:{sh}:(ow-iw)/2:(oh-ih)/2:color=#07080d,"
                    f"setsar=1"
                )
            return (
                f"crop={cw}:{ch}:{cx}:{cy},"
                f"scale={sw}:{sh}:force_original_aspect_ratio=increase:flags=lanczos,"
                f"crop={sw}:{sh},setsar=1"
            )

        # Layout 2: Split (2-person 50/50), Layout 4: Gameplay (36/64), Layout 5: ScreenShare (45/55)
        if self.layout in ("split", "gameplay", "screenshare") and len(self.regions) >= 2:
            if self.layout == "gameplay":
                top_h = _even(int(round(h_out * 0.36)))
            elif self.layout == "screenshare":
                top_h = _even(int(round(h_out * 0.45)))
            else:
                top_h = _even(h_out // 2)
            bot_h = _even(h_out - top_h)
            top_h = h_out - bot_h  # Guarantee exact sum == h_out

            reg_top = self.regions[0]
            reg_bot = self.regions[1]
            p = tag_prefix
            return [
                f"[{input_label}]split=2[{p}_in0][{p}_in1]",
                f"[{p}_in0]{_region_chain(reg_top, w_out, top_h)}[{p}_top]",
                f"[{p}_in1]{_region_chain(reg_bot, w_out, bot_h)}[{p}_bot]",
                f"[{p}_top][{p}_bot]vstack=inputs=2,setsar=1{suffix}[{output_label}]",
            ]

        # Layout 3: Three-person (1 top 50% + 2 bottom side-by-side 50%)
        if self.layout == "three_person" and len(self.regions) >= 3:
            top_h = _even(h_out // 2)
            bot_h = h_out - top_h
            left_w = _even(w_out // 2)
            right_w = w_out - left_w

            p = tag_prefix
            return [
                f"[{input_label}]split=3[{p}_in0][{p}_in1][{p}_in2]",
                f"[{p}_in0]{_region_chain(self.regions[0], w_out, top_h)}[{p}_top]",
                f"[{p}_in1]{_region_chain(self.regions[1], left_w, bot_h)}[{p}_bl]",
                f"[{p}_in2]{_region_chain(self.regions[2], right_w, bot_h)}[{p}_br]",
                f"[{p}_bl][{p}_br]hstack=inputs=2[{p}_bot]",
                f"[{p}_top][{p}_bot]vstack=inputs=2,setsar=1{suffix}[{output_label}]",
            ]

        # Layout 1: Fill (single dynamic/static 9:16 crop)
        if static_only:
            static_x = (
                self.segments[0].crop_x if self.segments else self.default_crop_x
            )
            crop_expr = f"crop={self.crop_w}:{self.crop_h}:{static_x}:{self.crop_y}"
        else:
            crop_expr = self.to_ffmpeg_crop_filter()

        return [
            f"[{input_label}]{crop_expr},"
            f"scale={w_out}:{h_out}:flags=fast_bilinear,setsar=1{suffix}[{output_label}]"
        ]


def _even(n: int) -> int:
    return max(2, int(n) - (int(n) % 2))


def _load_face_cascades() -> List[cv2.CascadeClassifier]:
    """Legacy Haar fallback (used only if YuNet ONNX file is unavailable)."""
    global _CACHED_CASCADES
    if _CACHED_CASCADES is not None:
        return _CACHED_CASCADES

    cascades: List[cv2.CascadeClassifier] = []
    try:
        cascade_dir = Path(cv2.data.haarcascades)
        for filename in (
            "haarcascade_frontalface_default.xml",
            "haarcascade_frontalface_alt2.xml",
            "haarcascade_profileface.xml",
        ):
            path = cascade_dir / filename
            if path.exists():
                clf = cv2.CascadeClassifier(str(path))
                if not clf.empty():
                    cascades.append(clf)
    except Exception:
        pass
    _CACHED_CASCADES = cascades
    return cascades


def _get_thread_yunet_detector(width: int, height: int) -> Optional[object]:
    """
    Returns a thread-local `cv2.FaceDetectorYN` instance configured for `(width, height)`.
    Thread-local caching keeps parallel clip rendering 100% thread-safe and fast.
    """
    if not hasattr(cv2, "FaceDetectorYN") or not YUNET_MODEL_PATH.exists():
        return None

    detector = getattr(_THREAD_LOCAL, "yunet_detector", None)
    if detector is None:
        try:
            detector = cv2.FaceDetectorYN.create(
                str(YUNET_MODEL_PATH),
                "",
                (width, height),
                score_threshold=0.52,
                nms_threshold=0.30,
                top_k=12,
            )
            _THREAD_LOCAL.yunet_detector = detector
            _THREAD_LOCAL.yunet_size = (width, height)
            return detector
        except Exception as exc:
            logger.warning("Could not initialize YuNet FaceDetectorYN: %s", exc)
            return None

    if getattr(_THREAD_LOCAL, "yunet_size", None) != (width, height):
        try:
            detector.setInputSize((width, height))
            _THREAD_LOCAL.yunet_size = (width, height)
        except Exception:
            return None

    return detector


@dataclass
class _DetectedFace:
    cx: float  # center x in small-frame pixels
    cy: float
    fw: float
    fh: float
    score: float
    mouth_patch: Optional[np.ndarray]  # normalized 24x16 grayscale mouth/jaw crop
    torso_hist: Optional[np.ndarray]  # 16-bin Hue histogram of upper torso below face
    torso_box: Tuple[int, int, int, int]  # (x1, y1, x2, y2) in small-frame coords


def _extract_normalized_mouth_patch(
    gray: np.ndarray,
    fx: float,
    fy: float,
    fw: float,
    fh: float,
    mouth_rx: Optional[float],
    mouth_ry: Optional[float],
    mouth_lx: Optional[float],
    mouth_ly: Optional[float],
) -> Optional[np.ndarray]:
    """
    Extracts an aligned, contrast-normalized 24x16 grayscale crop around the
    mouth & jaw using YuNet's exact mouth-corner landmarks (or lower-face fallback).
    Aligning to each face's own mouth coordinates suppresses normal head bobbing
    so frame-to-frame deltas isolate real speech (lip/jaw articulation).
    """
    h, w = gray.shape[:2]
    if (
        mouth_rx is not None
        and mouth_ry is not None
        and mouth_lx is not None
        and mouth_ly is not None
    ):
        mcx = 0.5 * (mouth_rx + mouth_lx)
        mcy = 0.5 * (mouth_ry + mouth_ly) + 0.06 * fh
        mw = max(10.0, max(abs(mouth_lx - mouth_rx) * 1.9, fw * 0.56))
        mh = max(8.0, fh * 0.38)
    else:
        mcx = fx + fw * 0.5
        mcy = fy + fh * 0.76
        mw = max(10.0, fw * 0.56)
        mh = max(8.0, fh * 0.36)

    x1 = max(0, int(round(mcx - mw * 0.5)))
    y1 = max(0, int(round(mcy - mh * 0.5)))
    x2 = min(w, int(round(mcx + mw * 0.5)))
    y2 = min(h, int(round(mcy + mh * 0.5)))
    if x2 - x1 < 4 or y2 - y1 < 4:
        return None

    patch = cv2.resize(gray[y1:y2, x1:x2], (24, 16), interpolation=cv2.INTER_AREA).astype(
        np.float32
    )
    mean = float(patch.mean())
    std = float(patch.std())
    if std < 3.0:
        return patch - mean
    return (patch - mean) / std


def _extract_torso_signature(
    hsv: np.ndarray,
    cx: float,
    fy: float,
    fw: float,
    fh: float,
) -> Tuple[Optional[np.ndarray], Tuple[int, int, int, int]]:
    h, w = hsv.shape[:2]
    x1 = max(0, int(round(cx - fw * 1.1)))
    x2 = min(w, int(round(cx + fw * 1.1)))
    y1 = max(0, int(round(fy + fh * 0.95)))
    y2 = min(h, int(round(fy + fh * 2.8)))
    box = (x1, y1, x2, y2)
    if x2 - x1 < 6 or y2 - y1 < 6:
        return None, box

    roi = hsv[y1:y2, x1:x2]
    hist = cv2.calcHist([roi], [0], None, [16], [0, 180])
    cv2.normalize(hist, hist, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)
    return hist.astype(np.float32), box


def _detect_all_faces(
    small_bgr: np.ndarray,
    small_gray: np.ndarray,
    small_hsv: np.ndarray,
) -> List[_DetectedFace]:
    """Detects all prominent faces in a downscaled frame using YuNet (or Haar fallback)."""
    h, w = small_bgr.shape[:2]
    min_fw = max(14.0, w * 0.032)
    min_fh = max(16.0, h * 0.055)
    results: List[_DetectedFace] = []

    yunet = _get_thread_yunet_detector(w, h)
    if yunet is not None:
        try:
            _, raw_faces = yunet.detect(small_bgr)
        except Exception as exc:
            logger.debug("YuNet detect failed: %s", exc)
            raw_faces = None

        if raw_faces is not None and len(raw_faces) > 0:
            for row in raw_faces:
                fx, fy, fw, fh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                score = float(row[14]) if len(row) >= 15 else 0.7
                if fw < min_fw or fh < min_fh or score < 0.52:
                    continue
                cx = fx + fw * 0.5
                cy = fy + fh * 0.5
                # Reject impossible out-of-frame artifacts
                if cx < 0 or cx > w or cy < 0 or cy > h:
                    continue

                mouth_rx = float(row[10]) if len(row) >= 14 else None
                mouth_ry = float(row[11]) if len(row) >= 14 else None
                mouth_lx = float(row[12]) if len(row) >= 14 else None
                mouth_ly = float(row[13]) if len(row) >= 14 else None

                mouth_patch = _extract_normalized_mouth_patch(
                    small_gray, fx, fy, fw, fh, mouth_rx, mouth_ry, mouth_lx, mouth_ly
                )
                torso_hist, torso_box = _extract_torso_signature(
                    small_hsv, cx, fy, fw, fh
                )
                results.append(
                    _DetectedFace(
                        cx=cx,
                        cy=cy,
                        fw=fw,
                        fh=fh,
                        score=score,
                        mouth_patch=mouth_patch,
                        torso_hist=torso_hist,
                        torso_box=torso_box,
                    )
                )
            return results

    # Fallback if YuNet ONNX model isn't present
    cascades = _load_face_cascades()
    if cascades:
        eq = cv2.equalizeHist(small_gray)
        for clf in cascades:
            boxes = clf.detectMultiScale(
                eq, scaleFactor=1.16, minNeighbors=4, minSize=(int(min_fw), int(min_fh))
            )
            for (bx, by, bw, bh) in boxes:
                cx = bx + bw * 0.5
                cy = by + bh * 0.5
                mouth_patch = _extract_normalized_mouth_patch(
                    small_gray, bx, by, bw, bh, None, None, None, None
                )
                torso_hist, torso_box = _extract_torso_signature(
                    small_hsv, cx, by, bw, bh
                )
                results.append(
                    _DetectedFace(
                        cx=cx,
                        cy=cy,
                        fw=float(bw),
                        fh=float(bh),
                        score=0.65,
                        mouth_patch=mouth_patch,
                        torso_hist=torso_hist,
                        torso_box=torso_box,
                    )
                )
            if results:
                break

    return results


def _frame_color_hist(small_hsv: np.ndarray) -> np.ndarray:
    hist = cv2.calcHist([small_hsv], [0, 1], None, [16, 8], [0, 180, 0, 256])
    cv2.normalize(hist, hist, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)
    return hist.astype(np.float32)


def _is_scene_cut(
    prev_hist: np.ndarray,
    curr_hist: np.ndarray,
    prev_gray: np.ndarray,
    curr_gray: np.ndarray,
) -> bool:
    """
    Fast shot-boundary / camera-angle-cut detector.
    Prevents podcast camera switches (Host <-> Guest <-> Wide) from blending
    two shots together into the empty middle.
    """
    corr = float(cv2.compareHist(prev_hist, curr_hist, cv2.HISTCMP_CORREL))
    if corr < 0.56:
        return True
    if corr < 0.74:
        l1 = float(np.mean(cv2.absdiff(prev_gray, curr_gray)))
        if l1 > 28.0:
            return True
    return False


def _detect_body_motion_center_x(
    prev_gray: np.ndarray,
    curr_gray: np.ndarray,
    curr_hsv: np.ndarray,
    reference_cx: Optional[float],
    reference_torso_hist: Optional[np.ndarray],
) -> Optional[float]:
    """
    Lightweight human-body motion fallback when a streamer turns sideways/around
    or walks out of view of face detection.
    - Ignores top/bottom 10% margins (stream tickers/chat banners).
    - Rejects tiny background noise (<1.0% frame area) and full-frame camera
      flashes/pans (>58% frame area).
    - Uses column-wise vertical motion energy + optional torso color affinity
      to lock onto the moving person's horizontal center.
    """
    h, w = curr_gray.shape[:2]
    diff = cv2.absdiff(prev_gray, curr_gray)
    diff = cv2.GaussianBlur(diff, (5, 5), 0)
    _, mask = cv2.threshold(diff, 22, 255, cv2.THRESH_BINARY)

    # Ignore top/bottom 10% overlay strips
    y_top = int(h * 0.10)
    y_bot = int(h * 0.90)
    roi_mask = mask[y_top:y_bot, :]
    active_ratio = float(np.count_nonzero(roi_mask)) / max(1, roi_mask.size)
    if active_ratio < 0.008 or active_ratio > 0.58:
        return None

    # Horizontal motion projection smoothed with a human-body-width kernel
    col_energy = roi_mask.sum(axis=0).astype(np.float32) / 255.0
    kernel_w = max(7, int(w * 0.12) | 1)
    kernel = np.ones(kernel_w, dtype=np.float32) / kernel_w
    smoothed = np.convolve(col_energy, kernel, mode="same")

    # Find top candidate peak(s)
    best_x = int(np.argmax(smoothed))
    peak_val = float(smoothed[best_x])
    if peak_val < max(2.0, (y_bot - y_top) * 0.045):
        return None

    # If we know the speaker's torso color and recent position, gently score candidate
    # horizontal windows so background TV/gameplay flashes don't hijack the streamer.
    if reference_cx is not None and reference_torso_hist is not None:
        # Compare peak window vs local neighborhood around reference_cx
        cand_xs = [best_x]
        ref_x = int(max(0, min(w - 1, round(reference_cx))))
        if abs(ref_x - best_x) > w * 0.15 and smoothed[ref_x] > peak_val * 0.45:
            cand_xs.append(ref_x)

        best_score = -1.0
        chosen_x = float(best_x)
        half_w = max(12, int(w * 0.09))
        for cx_cand in cand_xs:
            x1 = max(0, cx_cand - half_w)
            x2 = min(w, cx_cand + half_w)
            patch_hsv = curr_hsv[y_top:y_bot, x1:x2]
            if patch_hsv.size == 0:
                continue
            hist = cv2.calcHist([patch_hsv], [0], None, [16], [0, 180])
            cv2.normalize(hist, hist, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)
            color_sim = max(
                0.0,
                float(
                    cv2.compareHist(
                        reference_torso_hist, hist.astype(np.float32), cv2.HISTCMP_CORREL
                    )
                ),
            )
            proximity = max(0.0, 1.0 - abs(cx_cand - reference_cx) / max(1.0, w * 0.75))
            motion_norm = float(smoothed[cx_cand]) / max(1e-5, peak_val)
            score = 0.50 * motion_norm + 0.30 * color_sim + 0.20 * proximity
            if score > best_score:
                best_score = score
                chosen_x = float(cx_cand)
        return chosen_x

    return float(best_x)


@dataclass
class _FrameSample:
    rel_t: float
    small_gray: np.ndarray
    small_hsv: np.ndarray
    faces: List[_DetectedFace]
    is_cut: bool = False


@dataclass
class _PersonTrack:
    track_id: int
    cx: float
    cy: float
    fw: float
    fh: float
    last_frame_idx: int
    last_t: float
    seen_count: int = 1
    face_seen_count: int = 1
    last_mouth_patch: Optional[np.ndarray] = None
    torso_hist: Optional[np.ndarray] = None
    torso_box: Tuple[int, int, int, int] = (0, 0, 0, 0)
    speech_ema: float = 0.0
    total_speech: float = 0.0
    # History of (rel_t, cx_small, speech_ema, from_face)
    points: List[Tuple[float, float, float, bool]] = field(default_factory=list)


def _analyze_shot_segments(
    shot_frames: List[_FrameSample],
    *,
    scale: float,
    small_w: int,
    crop_w_src: int,
    max_crop_x: int,
    is_first_shot: bool,
) -> Tuple[List[CropSegment], str, int]:
    """
    Runs multi-person active-speaker + body-motion tracking inside a single
    continuous camera shot (between two scene cuts).

    Returns `(segments, strategy_hint, total_face_detections)`.
    """
    if not shot_frames:
        return [], "center_fallback", 0

    crop_w_small = crop_w_src * scale

    def cx_to_crop_x(cx_small: float) -> int:
        cx_src = cx_small / scale
        raw_x = int(round(cx_src - crop_w_src / 2.0))
        return max(0, min(max_crop_x, raw_x))

    tracks: List[_PersonTrack] = []
    next_track_id = 1
    total_faces = 0

    # Per-frame snapshot of (rel_t, active_track_ids_and_scores)
    frame_records: List[Tuple[float, List[Tuple[int, float, float, bool]]]] = []

    for idx, frame in enumerate(shot_frames):
        prev_gray = shot_frames[idx - 1].small_gray if idx > 0 else None
        faces = frame.faces
        total_faces += len(faces)

        matched_track_ids: set[int] = set()
        used_face_indices: set[int] = set()

        # Greedy closest-pair matching between existing tracks and current YuNet faces
        if faces and tracks:
            pairs: List[Tuple[float, int, int]] = []
            for t_idx, tr in enumerate(tracks):
                if idx - tr.last_frame_idx > 14:  # ~3.5s stale track
                    continue
                max_dist = max(tr.fw * 2.5, small_w * 0.16)
                for f_idx, face in enumerate(faces):
                    dx = abs(face.cx - tr.cx)
                    dy = abs(face.cy - tr.cy)
                    dist = float(np.hypot(dx, dy * 1.15))
                    if dist <= max_dist:
                        pairs.append((dist, t_idx, f_idx))
            pairs.sort(key=lambda p: p[0])

            for _, t_idx, f_idx in pairs:
                tr = tracks[t_idx]
                if tr.track_id in matched_track_ids or f_idx in used_face_indices:
                    continue
                face = faces[f_idx]
                matched_track_ids.add(tr.track_id)
                used_face_indices.add(f_idx)

                # Compute TRUE active-speaker score:
                #   80% aligned mouth/jaw articulation delta + 20% subtle torso/head speech energy
                mouth_delta = 0.0
                if face.mouth_patch is not None and tr.last_mouth_patch is not None:
                    mouth_delta = float(
                        np.mean(np.abs(face.mouth_patch - tr.last_mouth_patch))
                    )
                    # Suppress extreme spike from momentary occlusion/blink
                    mouth_delta = min(2.0, mouth_delta)

                torso_motion = 0.0
                if prev_gray is not None:
                    x1, y1, x2, y2 = face.torso_box
                    if x2 - x1 >= 6 and y2 - y1 >= 6:
                        raw_tm = float(
                            np.mean(
                                cv2.absdiff(
                                    prev_gray[y1:y2, x1:x2],
                                    frame.small_gray[y1:y2, x1:x2],
                                )
                            )
                        )
                        torso_motion = min(1.5, raw_tm / 25.0)

                raw_speech = 0.80 * mouth_delta + 0.20 * torso_motion
                tr.speech_ema = 0.45 * raw_speech + 0.55 * tr.speech_ema
                tr.total_speech += raw_speech

                # Smoothly update track position & appearance
                tr.cx = 0.70 * face.cx + 0.30 * tr.cx
                tr.cy = 0.70 * face.cy + 0.30 * tr.cy
                tr.fw = 0.50 * face.fw + 0.50 * tr.fw
                tr.fh = 0.50 * face.fh + 0.50 * tr.fh
                tr.last_frame_idx = idx
                tr.last_t = frame.rel_t
                tr.seen_count += 1
                tr.face_seen_count += 1
                if face.mouth_patch is not None:
                    tr.last_mouth_patch = face.mouth_patch
                if face.torso_hist is not None:
                    tr.torso_hist = (
                        0.3 * face.torso_hist + 0.7 * tr.torso_hist
                        if tr.torso_hist is not None
                        else face.torso_hist
                    )
                tr.torso_box = face.torso_box
                tr.points.append((frame.rel_t, tr.cx, tr.speech_ema, True))

        # Spawn new tracks for unmatched faces
        for f_idx, face in enumerate(faces):
            if f_idx in used_face_indices:
                continue
            tr = _PersonTrack(
                track_id=next_track_id,
                cx=face.cx,
                cy=face.cy,
                fw=face.fw,
                fh=face.fh,
                last_frame_idx=idx,
                last_t=frame.rel_t,
                seen_count=1,
                face_seen_count=1,
                last_mouth_patch=face.mouth_patch,
                torso_hist=face.torso_hist,
                torso_box=face.torso_box,
                speech_ema=0.05,
                total_speech=0.05,
                points=[(frame.rel_t, face.cx, 0.05, True)],
            )
            next_track_id += 1
            tracks.append(tr)
            matched_track_ids.add(tr.track_id)

        # Body-Motion Follow Fallback: when 0 faces were detected on this frame
        # (e.g., streamer turned around or walked across the room), track the moving body!
        if not faces and prev_gray is not None:
            recent_tracks = [
                t for t in tracks if idx - t.last_frame_idx <= 12
            ]
            # Only apply body-motion continuation if 0 or 1 active subject (solo streamer / no-face shot)
            if len(recent_tracks) <= 1:
                ref_tr = recent_tracks[0] if recent_tracks else None
                motion_cx = _detect_body_motion_center_x(
                    prev_gray,
                    frame.small_gray,
                    frame.small_hsv,
                    reference_cx=ref_tr.cx if ref_tr else None,
                    reference_torso_hist=ref_tr.torso_hist if ref_tr else None,
                )
                if motion_cx is not None:
                    if ref_tr is not None:
                        ref_tr.cx = 0.55 * motion_cx + 0.45 * ref_tr.cx
                        ref_tr.last_frame_idx = idx
                        ref_tr.last_t = frame.rel_t
                        ref_tr.seen_count += 1
                        ref_tr.points.append((frame.rel_t, ref_tr.cx, ref_tr.speech_ema, False))
                        matched_track_ids.add(ref_tr.track_id)
                    else:
                        tr = _PersonTrack(
                            track_id=next_track_id,
                            cx=motion_cx,
                            cy=frame.small_gray.shape[0] * 0.45,
                            fw=small_w * 0.14,
                            fh=frame.small_gray.shape[0] * 0.22,
                            last_frame_idx=idx,
                            last_t=frame.rel_t,
                            seen_count=1,
                            face_seen_count=0,
                            speech_ema=0.10,
                            total_speech=0.10,
                            points=[(frame.rel_t, motion_cx, 0.10, False)],
                        )
                        next_track_id += 1
                        tracks.append(tr)
                        matched_track_ids.add(tr.track_id)

        # Snapshot active tracks for this frame
        snap: List[Tuple[int, float, float, bool]] = []
        for tr in tracks:
            if idx - tr.last_frame_idx <= 3:
                snap.append((tr.track_id, tr.cx, tr.speech_ema, tr.face_seen_count > 0))
        frame_records.append((frame.rel_t, snap))

    shot_start_t = 0.0 if is_first_shot else round(shot_frames[0].rel_t, 2)

    # Filter out 1-frame noise tracks when longer tracks exist
    min_seen = 2 if len(shot_frames) >= 4 else 1
    valid_tracks = [t for t in tracks if t.seen_count >= min_seen]
    if not valid_tracks:
        valid_tracks = tracks

    if not valid_tracks:
        center_x = max_crop_x // 2
        return [CropSegment(t_start=shot_start_t, crop_x=center_x, mode="cut")], "center_fallback", total_faces

    valid_ids = {t.track_id for t in valid_tracks}
    track_by_id = {t.track_id: t for t in valid_tracks}

    # Determine whether this shot contains 2+ spatially separated speakers (wide podcast shot)
    face_tracks = [t for t in valid_tracks if t.face_seen_count >= min_seen]
    is_multi_speaker_wide = False
    if len(face_tracks) >= 2:
        medians = [float(np.median([p[1] for p in t.points])) for t in face_tracks]
        if max(medians) - min(medians) > crop_w_small * 0.42:
            is_multi_speaker_wide = True

    # =========================================================================
    # CASE A: MULTI-SPEAKER WIDE SHOT (e.g., 2-person podcast!) -> CAPTURE WHO SPEAKS!
    # NEVER average left + right into the empty middle. Lock onto the active speaker
    # using aligned mouth/jaw speech score with clean editor-style hysteresis cuts.
    # =========================================================================
    if is_multi_speaker_wide:
        # Compute stable median horizontal position per speaker track in this shot
        track_anchor_x: dict[int, int] = {}
        for t in face_tracks:
            med_cx = float(np.median([p[1] for p in t.points]))
            track_anchor_x[t.track_id] = cx_to_crop_x(med_cx)

        # Pick initial active speaker from the first ~1.5s of the shot (highest speech score)
        init_scores: dict[int, float] = {}
        for rel_t, snap in frame_records:
            if rel_t - shot_frames[0].rel_t > 1.75 and init_scores:
                break
            for tid, _, sp, has_face in snap:
                if tid in track_anchor_x and has_face:
                    init_scores[tid] = init_scores.get(tid, 0.0) + sp + 0.01

        if init_scores:
            active_tid = max(init_scores.items(), key=lambda kv: kv[1])[0]
        else:
            active_tid = max(face_tracks, key=lambda t: (t.total_speech, t.fw * t.fh)).track_id

        segments: List[CropSegment] = [
            CropSegment(t_start=shot_start_t, crop_x=track_anchor_x[active_tid], mode="cut")
        ]
        last_switch_t = shot_frames[0].rel_t
        challenger_tid: Optional[int] = None
        challenger_streak = 0

        min_hold_sec = 1.65  # Hold each speaker at least 1.65s so editing feels crisp, not jumpy
        switch_streak_needed = 2  # Challenger must lead for >= 2 consecutive samples (~0.5s)

        for rel_t, snap in frame_records:
            visible = {
                tid: (cx, sp)
                for tid, cx, sp, has_face in snap
                if tid in track_anchor_x and has_face
            }
            if not visible:
                continue

            best_tid = max(visible.items(), key=lambda kv: kv[1][1])[0]
            best_sp = visible[best_tid][1]

            if active_tid not in visible:
                # Current speaker disappeared -> switch promptly
                if rel_t - last_switch_t >= 0.75:
                    active_tid = best_tid
                    last_switch_t = rel_t
                    challenger_tid = None
                    challenger_streak = 0
                    new_x = track_anchor_x[active_tid]
                    if abs(new_x - segments[-1].crop_x) >= int(crop_w_src * 0.08):
                        segments.append(CropSegment(t_start=round(rel_t, 2), crop_x=new_x, mode="cut"))
                continue

            active_sp = visible[active_tid][1]
            if best_tid != active_tid and best_sp > active_sp * 1.28 + 0.06:
                if challenger_tid == best_tid:
                    challenger_streak += 1
                else:
                    challenger_tid = best_tid
                    challenger_streak = 1

                if (
                    challenger_streak >= switch_streak_needed
                    and (rel_t - last_switch_t) >= min_hold_sec
                ):
                    active_tid = best_tid
                    last_switch_t = rel_t
                    challenger_tid = None
                    challenger_streak = 0
                    new_x = track_anchor_x[active_tid]
                    if abs(new_x - segments[-1].crop_x) >= int(crop_w_src * 0.08):
                        segments.append(CropSegment(t_start=round(rel_t, 2), crop_x=new_x, mode="cut"))
            else:
                challenger_tid = None
                challenger_streak = 0

        return segments, "active_speaker", total_faces

    # =========================================================================
    # CASE B: SINGLE SUBJECT / SOLO STREAMER / BODY MOTION FOLLOW
    # Steady static lock if they sit still; smooth gimbal pan if they walk/move!
    # =========================================================================
    primary_track = max(
        valid_tracks,
        key=lambda t: (t.face_seen_count > 0, t.seen_count, t.fw * t.fh),
    )
    pts = primary_track.points
    if not pts:
        center_x = max_crop_x // 2
        return [CropSegment(t_start=shot_start_t, crop_x=center_x, mode="cut")], "center_fallback", total_faces

    xs = [p[1] for p in pts]
    med_x = cx_to_crop_x(float(np.median(xs)))
    spread_small = float(np.percentile(xs, 92) - np.percentile(xs, 8))

    # Rock-steady framing when speaker stays within normal seating/head-bob range
    if spread_small < crop_w_small * 0.16 or len(pts) < 4:
        strat = "face_static" if primary_track.face_seen_count > 0 else "body_follow"
        return [CropSegment(t_start=shot_start_t, crop_x=med_x, mode="cut")], strat, total_faces

    # Moving subject (e.g., streamer pacing, jumping out of chair, moving across room!)
    # Build smooth gimbal-style linear pan keyframes!
    pan_trigger_px = max(18, int(crop_w_src * 0.12))
    min_pan_step_sec = 0.55

    segments = [CropSegment(t_start=shot_start_t, crop_x=cx_to_crop_x(pts[0][1]), mode="cut")]
    ema_cx = pts[0][1]

    for rel_t, cx_small, _, _ in pts[1:]:
        ema_cx = 0.42 * cx_small + 0.58 * ema_cx
        cand_x = cx_to_crop_x(ema_cx)
        prev = segments[-1]
        if abs(cand_x - prev.crop_x) >= pan_trigger_px and (rel_t - prev.t_start) >= min_pan_step_sec:
            # Smooth linear glide over 0.45s so motion feels cinematic like a camera operator
            pan_start_t = max(prev.t_start + 0.05, round(rel_t - 0.35, 2))
            pan_end_t = round(pan_start_t + 0.45, 2)
            segments.append(
                CropSegment(
                    t_start=pan_start_t,
                    crop_x=cand_x,
                    mode="pan",
                    t_end=pan_end_t,
                    start_x=prev.crop_x,
                )
            )

    strat = "body_follow" if primary_track.face_seen_count < len(pts) else "face_dynamic"
    return segments, strat, total_faces


@dataclass
class _FaceCluster:
    cx: float
    cy: float
    fw: float
    fh: float
    count: int
    xs: List[float] = field(default_factory=list)
    ys: List[float] = field(default_factory=list)
    fws: List[float] = field(default_factory=list)
    fhs: List[float] = field(default_factory=list)
    speech_energy: float = 0.0

    def std_x(self) -> float:
        return float(np.std(self.xs)) if len(self.xs) >= 2 else 0.0

    def std_y(self) -> float:
        return float(np.std(self.ys)) if len(self.ys) >= 2 else 0.0


def _cluster_persistent_faces(
    samples: Sequence[_FrameSample],
    small_w: int,
    small_h: int,
) -> Tuple[List[_FaceCluster], int, int, int]:
    """
    Clusters YuNet face detections across the entire clip into persistent people/tiles.
    Returns `(clusters, frames_with_any_face, frames_with_2plus, frames_with_3plus)`.
    """
    clusters: List[_FaceCluster] = []
    frames_any = 0
    frames_2plus = 0
    frames_3plus = 0

    merge_dx = max(24.0, small_w * 0.14)
    merge_dy = max(20.0, small_h * 0.18)

    prev_gray_for_mouth: Optional[np.ndarray] = None

    for sample in samples:
        faces = sample.faces
        if faces:
            frames_any += 1
        if len(faces) >= 2:
            # Count spatially distinct faces on this frame
            distinct_cnt = 0
            picked: List[_DetectedFace] = []
            for f in sorted(faces, key=lambda fb: fb.fw * fb.fh, reverse=True):
                if all(
                    abs(f.cx - p.cx) > small_w * 0.14 or abs(f.cy - p.cy) > small_h * 0.18
                    for p in picked
                ):
                    picked.append(f)
                    distinct_cnt += 1
            if distinct_cnt >= 2:
                frames_2plus += 1
            if distinct_cnt >= 3:
                frames_3plus += 1

        used_clusters: set[int] = set()
        for f in faces:
            best_idx = -1
            best_dist = 1e9
            for idx, cl in enumerate(clusters):
                if idx in used_clusters:
                    continue
                dx = abs(f.cx - cl.cx)
                dy = abs(f.cy - cl.cy)
                if dx <= merge_dx and dy <= merge_dy:
                    d = dx + dy * 1.2
                    if d < best_dist:
                        best_dist = d
                        best_idx = idx

            # Lightweight mouth/face motion energy for picking primary speaker in 3-person layout
            energy = 0.0
            if prev_gray_for_mouth is not None:
                fx = f.cx - f.fw * 0.5
                fy = f.cy - f.fh * 0.5
                x1 = max(0, int(fx))
                y1 = max(0, int(fy + f.fh * 0.45))
                x2 = min(small_w, int(fx + f.fw))
                y2 = min(small_h, int(fy + f.fh))
                if x2 - x1 >= 4 and y2 - y1 >= 4:
                    p1 = prev_gray_for_mouth[y1:y2, x1:x2]
                    p2 = sample.small_gray[y1:y2, x1:x2]
                    if p1.shape == p2.shape:
                        energy = float(np.mean(cv2.absdiff(p1, p2)))

            if best_idx >= 0:
                cl = clusters[best_idx]
                cl.xs.append(f.cx)
                cl.ys.append(f.cy)
                cl.fws.append(f.fw)
                cl.fhs.append(f.fh)
                cl.count += 1
                cl.cx = float(np.median(cl.xs))
                cl.cy = float(np.median(cl.ys))
                cl.fw = float(np.median(cl.fws))
                cl.fh = float(np.median(cl.fhs))
                cl.speech_energy += energy
                used_clusters.add(best_idx)
            else:
                clusters.append(
                    _FaceCluster(
                        cx=f.cx,
                        cy=f.cy,
                        fw=f.fw,
                        fh=f.fh,
                        count=1,
                        xs=[f.cx],
                        ys=[f.cy],
                        fws=[f.fw],
                        fhs=[f.fh],
                        speech_energy=energy,
                    )
                )
                used_clusters.add(len(clusters) - 1)

        prev_gray_for_mouth = sample.small_gray

    min_presence = max(2, int(round(max(1, frames_any) * 0.28)))
    persistent = [c for c in clusters if c.count >= min_presence]
    persistent.sort(key=lambda c: (c.count, c.fw * c.fh), reverse=True)
    return persistent, frames_any, frames_2plus, frames_3plus


def _make_cover_crop_region(
    *,
    src_w: int,
    src_h: int,
    focus_cx: float,
    focus_cy: float,
    target_aspect: float,
    desired_w: float,
    min_w: Optional[float] = None,
    max_w: Optional[float] = None,
    slot: str = "top",
    fit_mode: str = "cover",
) -> CropRegion:
    """
    Computes an even, strictly in-bounds source rectangle matching `target_aspect`
    centered smoothly around `(focus_cx, focus_cy)`.
    """
    lo_w = max(64.0, float(min_w or 64.0))
    hi_w = min(float(src_w), float(max_w or src_w))
    if hi_w < lo_w:
        lo_w = hi_w

    cw = max(lo_w, min(hi_w, float(desired_w)))
    ch = cw / max(0.2, target_aspect)
    if ch > src_h:
        ch = float(src_h)
        cw = min(float(src_w), ch * target_aspect)

    cw_i = _even(max(32, min(src_w, int(round(cw)))))
    ch_i = _even(max(32, min(src_h, int(round(ch)))))
    cx_i = int(round(focus_cx - cw_i / 2.0))
    cy_i = int(round(focus_cy - ch_i / 2.0))
    cx_i = max(0, min(src_w - cw_i, cx_i))
    cy_i = max(0, min(src_h - ch_i, cy_i))

    return CropRegion(
        src_x=cx_i,
        src_y=cy_i,
        src_w=cw_i,
        src_h=ch_i,
        slot=slot,
        fit_mode=fit_mode,
    )


def _detect_corner_webcam_box(
    samples: Sequence[_FrameSample],
    cam_cluster: _FaceCluster,
    small_w: int,
    small_h: int,
    scale: float,
    src_w: int,
    src_h: int,
) -> Tuple[int, int, int, int, str]:
    """
    Estimates the bounding rectangle `(x, y, w, h)` in source pixels of a fixed corner/side
    webcam overlay around `cam_cluster`, plus which side it occupies (`"left"` or `"right"`).
    Uses strong horizontal/vertical edge lines around the face quadrant when visible, with
    a clean proportional portrait fallback for borderless webcams.
    """
    side = "left" if cam_cluster.cx < small_w * 0.5 else "right"
    is_top = cam_cluster.cy < small_h * 0.5

    # Default tight proportional webcam box around the corner face (16:10 cam aspect)
    est_w = max(cam_cluster.fw * 3.1, small_w * 0.22)
    est_w = min(small_w * 0.36, est_w)
    est_h = max(cam_cluster.fh * 2.5, est_w * 0.68)
    est_h = min(small_h * 0.44, est_h)

    x1 = max(0.0, cam_cluster.cx - est_w * 0.5)
    y1 = max(0.0, cam_cluster.cy - est_h * 0.42)
    if side == "left" and x1 < small_w * 0.06:
        x1 = 0.0
    elif side == "right" and (x1 + est_w) > small_w * 0.94:
        x1 = max(0.0, small_w - est_w)
    if is_top and y1 < small_h * 0.07:
        y1 = 0.0
    elif (not is_top) and (y1 + est_h) > small_h * 0.93:
        y1 = max(0.0, small_h - est_h)

    x2 = min(float(small_w), x1 + est_w)
    y2 = min(float(small_h), y1 + est_h)

    # Refine inner edge using vertical/horizontal gradient projections on a representative frame
    if samples:
        mid_gray = samples[len(samples) // 2].small_gray
        gx = np.abs(cv2.Sobel(mid_gray, cv2.CV_32F, 1, 0, ksize=3))
        gy = np.abs(cv2.Sobel(mid_gray, cv2.CV_32F, 0, 1, ksize=3))

        iy1, iy2 = max(0, int(y1)), min(small_h, int(y2))
        if iy2 - iy1 >= 12:
            col_profile = np.mean(gx[iy1:iy2, :], axis=0)
            if side == "left":
                s_lo = min(small_w - 2, max(int(cam_cluster.cx + cam_cluster.fw * 0.6), int(small_w * 0.14)))
                s_hi = min(small_w - 1, int(small_w * 0.40))
                if s_hi > s_lo + 4:
                    peak_x = s_lo + int(np.argmax(col_profile[s_lo:s_hi]))
                    if col_profile[peak_x] > float(np.mean(col_profile[s_lo:s_hi])) * 2.1:
                        x2 = float(peak_x)
            else:
                s_lo = max(1, int(small_w * 0.60))
                s_hi = max(s_lo + 1, min(int(cam_cluster.cx - cam_cluster.fw * 0.6), int(small_w * 0.86)))
                if s_hi > s_lo + 4:
                    peak_x = s_lo + int(np.argmax(col_profile[s_lo:s_hi]))
                    if col_profile[peak_x] > float(np.mean(col_profile[s_lo:s_hi])) * 2.1:
                        x1 = float(peak_x)

        ix1, ix2 = max(0, int(x1)), min(small_w, int(x2))
        if ix2 - ix1 >= 12:
            row_profile = np.mean(gy[:, ix1:ix2], axis=1)
            if is_top:
                s_lo = min(small_h - 2, max(int(cam_cluster.cy + cam_cluster.fh * 0.55), int(small_h * 0.16)))
                s_hi = min(small_h - 1, int(small_h * 0.52))
                if s_hi > s_lo + 4:
                    peak_y = s_lo + int(np.argmax(row_profile[s_lo:s_hi]))
                    if row_profile[peak_y] > float(np.mean(row_profile[s_lo:s_hi])) * 2.1:
                        y2 = float(peak_y)
            else:
                s_lo = max(1, int(small_h * 0.48))
                s_hi = max(s_lo + 1, min(int(cam_cluster.cy - cam_cluster.fh * 0.55), int(small_h * 0.84)))
                if s_hi > s_lo + 4:
                    peak_y = s_lo + int(np.argmax(row_profile[s_lo:s_hi]))
                    if row_profile[peak_y] > float(np.mean(row_profile[s_lo:s_hi])) * 2.1:
                        y1 = float(peak_y)

    # Convert back to source pixel coordinates
    inv_s = 1.0 / max(1e-6, scale)
    sx1 = max(0, min(src_w - 64, int(round(x1 * inv_s))))
    sy1 = max(0, min(src_h - 64, int(round(y1 * inv_s))))
    sx2 = max(sx1 + 64, min(src_w, int(round(x2 * inv_s))))
    sy2 = max(sy1 + 64, min(src_h, int(round(y2 * inv_s))))
    return sx1, sy1, _even(sx2 - sx1), _even(sy2 - sy1), side


def _measure_main_region_motion(
    samples: Sequence[_FrameSample],
    exclude_box_small: Tuple[int, int, int, int],
) -> float:
    """
    Measures average frame-to-frame luminance motion outside the webcam overlay box.
    High values (~8–35) indicate live Gameplay (FPS/action/sports); low values (<7.5)
    indicate ScreenShare / YouTube / Slides / Code walkthroughs.
    """
    if len(samples) < 2:
        return 0.0
    ex1, ey1, ex2, ey2 = exclude_box_small
    h, w = samples[0].small_gray.shape[:2]
    mask = np.ones((h, w), dtype=np.uint8)
    mask[max(0, ey1) : min(h, ey2), max(0, ex1) : min(w, ex2)] = 0
    valid_px = float(np.count_nonzero(mask))
    if valid_px < 100:
        return 0.0

    diffs: List[float] = []
    prev = samples[0].small_gray
    for s in samples[1:]:
        if s.is_cut:
            prev = s.small_gray
            continue
        diff = cv2.absdiff(prev, s.small_gray)
        mean_val = float(np.sum(diff[mask > 0]) / valid_px)
        diffs.append(mean_val)
        prev = s.small_gray

    return float(np.median(diffs)) if diffs else 0.0


def _build_multi_layout_plan(
    *,
    requested_layout: str,
    samples: Sequence[_FrameSample],
    src_w: int,
    src_h: int,
    small_w: int,
    small_h: int,
    scale: float,
    crop_w: int,
    crop_h: int,
    crop_y: int,
    center_crop_x: int,
    target_aspect: float = 9.0 / 16.0,
) -> Optional[ReframePlan]:
    """
    Classifies (when `requested_layout == "auto"`) or constructs (when forced) one of the
    4 multi-region vertical layouts:
      - `three_person`: 1 top speaker (50%) + 2 bottom speakers side-by-side (50%)
      - `split`: 2 speakers stacked 50% top / 50% bottom
      - `gameplay`: corner facecam top (36%) + main gameplay bottom (64%)
      - `screenshare`: side/corner speaker top (45%) + uncropped letterboxed screen bottom (55%)
    Returns `None` if `fill` (single dynamic crop) should be used instead.
    """
    if requested_layout == "fill":
        return None

    clusters, frames_any, frames_2plus, frames_3plus = _cluster_persistent_faces(
        samples, small_w, small_h
    )
    total_samples = max(1, len(samples))
    inv_s = 1.0 / max(1e-6, scale)

    resolved_layout: Optional[str] = None
    cam_box_src: Optional[Tuple[int, int, int, int, str]] = None

    if requested_layout != "auto":
        resolved_layout = requested_layout
    else:
        # 1. Three-person layout: >=3 persistent faces visible together in >=32% of frames
        if (
            len(clusters) >= 3
            and (frames_3plus / total_samples) >= 0.32
            and all(c.fw >= small_w * 0.055 for c in clusters[:3])
        ):
            resolved_layout = "three_person"

        # 2. Two-person Split layout: 2 persistent faces clearly separated horizontally
        elif (
            len(clusters) >= 2
            and (frames_2plus / total_samples) >= 0.35
            and abs(clusters[0].cx - clusters[1].cx) >= small_w * 0.26
            and clusters[0].fw >= small_w * 0.065
            and clusters[1].fw >= small_w * 0.065
        ):
            resolved_layout = "split"

        # 3. Single fixed corner/side webcam -> Gameplay vs ScreenShare
        elif len(clusters) == 1 and (frames_any / total_samples) >= 0.45:
            c0 = clusters[0]
            near_horizontal_edge = c0.cx <= small_w * 0.28 or c0.cx >= small_w * 0.72
            compact_cam_face = c0.fw <= small_w * 0.175
            rock_steady_box = c0.std_x() <= small_w * 0.045 and c0.std_y() <= small_h * 0.045
            if near_horizontal_edge and compact_cam_face and rock_steady_box:
                cam_box_src = _detect_corner_webcam_box(
                    samples, c0, small_w, small_h, scale, src_w, src_h
                )
                ex1 = int(round(cam_box_src[0] * scale))
                ey1 = int(round(cam_box_src[1] * scale))
                ex2 = int(round((cam_box_src[0] + cam_box_src[2]) * scale))
                ey2 = int(round((cam_box_src[1] + cam_box_src[3]) * scale))
                main_motion = _measure_main_region_motion(samples, (ex1, ey1, ex2, ey2))
                resolved_layout = "gameplay" if main_motion >= 7.5 else "screenshare"

    if resolved_layout is None:
        return None

    total_faces = sum(len(s.faces) for s in samples)

    # -------------------------------------------------------------------------
    # BUILD REGIONS FOR: THREE-PERSON LAYOUT (1 Top + 2 Bottom)
    # -------------------------------------------------------------------------
    if resolved_layout == "three_person":
        top_aspect = target_aspect * 2.0  # 9:8 = 1.125
        bot_half_aspect = target_aspect   # 9:16 = 0.5625

        if len(clusters) >= 3:
            top3 = clusters[:3]
            # Prefer top-row speaker or most active speaker for the wide Top hero tile
            primary = max(
                top3,
                key=lambda c: (c.cy < small_h * 0.52, c.speech_energy, c.count),
            )
            others = [c for c in top3 if c is not primary]
            others.sort(key=lambda c: c.cx)
            ordered = [primary, others[0], others[1]]
            regions = [
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=ordered[0].cx * inv_s,
                    focus_cy=(ordered[0].cy + ordered[0].fh * 0.16) * inv_s,
                    target_aspect=top_aspect,
                    desired_w=max(ordered[0].fw * inv_s * 3.4, src_w * 0.38),
                    min_w=src_w * 0.28,
                    max_w=src_w * 0.52,
                    slot="top",
                ),
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=ordered[1].cx * inv_s,
                    focus_cy=(ordered[1].cy + ordered[1].fh * 0.18) * inv_s,
                    target_aspect=bot_half_aspect,
                    desired_w=max(ordered[1].fw * inv_s * 2.3, src_w * 0.25),
                    min_w=src_w * 0.20,
                    max_w=src_w * 0.36,
                    slot="bottom_left",
                ),
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=ordered[2].cx * inv_s,
                    focus_cy=(ordered[2].cy + ordered[2].fh * 0.18) * inv_s,
                    target_aspect=bot_half_aspect,
                    desired_w=max(ordered[2].fw * inv_s * 2.3, src_w * 0.25),
                    min_w=src_w * 0.20,
                    max_w=src_w * 0.36,
                    slot="bottom_right",
                ),
            ]
        else:
            # Geometric 3-tile fallback when user forces 3-person layout manually
            regions = [
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=src_w * 0.26,
                    focus_cy=src_h * 0.28,
                    target_aspect=top_aspect,
                    desired_w=src_w * 0.46,
                    slot="top",
                ),
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=src_w * 0.74,
                    focus_cy=src_h * 0.28,
                    target_aspect=bot_half_aspect,
                    desired_w=src_w * 0.30,
                    slot="bottom_left",
                ),
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=src_w * 0.50,
                    focus_cy=src_h * 0.74,
                    target_aspect=bot_half_aspect,
                    desired_w=src_w * 0.30,
                    slot="bottom_right",
                ),
            ]

        return ReframePlan(
            source_width=src_w,
            source_height=src_h,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            default_crop_x=center_crop_x,
            segments=[CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")],
            faces_detected=total_faces,
            strategy="three_person_3p",
            layout="three_person",
            regions=regions,
        )

    # -------------------------------------------------------------------------
    # BUILD REGIONS FOR: SPLIT LAYOUT (2-Person 50% Top / 50% Bottom)
    # -------------------------------------------------------------------------
    if resolved_layout == "split":
        half_aspect = target_aspect * 2.0  # 9:8 = 1.125
        if len(clusters) >= 2:
            pair = sorted(clusters[:2], key=lambda c: c.cx)
            gap_src = max(src_w * 0.36, abs(pair[1].cx - pair[0].cx) * inv_s)
            max_tile_w = min(src_w * 0.54, gap_src * 0.96)
            regions = [
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=pair[0].cx * inv_s,
                    focus_cy=(pair[0].cy + pair[0].fh * 0.20) * inv_s,
                    target_aspect=half_aspect,
                    desired_w=max(pair[0].fw * inv_s * 3.5, src_w * 0.44),
                    min_w=src_w * 0.32,
                    max_w=max_tile_w,
                    slot="top",
                ),
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=pair[1].cx * inv_s,
                    focus_cy=(pair[1].cy + pair[1].fh * 0.20) * inv_s,
                    target_aspect=half_aspect,
                    desired_w=max(pair[1].fw * inv_s * 3.5, src_w * 0.44),
                    min_w=src_w * 0.32,
                    max_w=max_tile_w,
                    slot="bottom",
                ),
            ]
        else:
            regions = [
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=src_w * 0.25,
                    focus_cy=src_h * 0.46,
                    target_aspect=half_aspect,
                    desired_w=src_w * 0.50,
                    slot="top",
                ),
                _make_cover_crop_region(
                    src_w=src_w,
                    src_h=src_h,
                    focus_cx=src_w * 0.75,
                    focus_cy=src_h * 0.46,
                    target_aspect=half_aspect,
                    desired_w=src_w * 0.50,
                    slot="bottom",
                ),
            ]

        return ReframePlan(
            source_width=src_w,
            source_height=src_h,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            default_crop_x=center_crop_x,
            segments=[CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")],
            faces_detected=total_faces,
            strategy="split_2p",
            layout="split",
            regions=regions,
        )

    # -------------------------------------------------------------------------
    # BUILD REGIONS FOR: GAMEPLAY LAYOUT (Top 36% Facecam + Bottom 64% Game)
    # -------------------------------------------------------------------------
    if resolved_layout == "gameplay":
        cam_aspect = target_aspect / 0.36  # ~1.56
        game_aspect = target_aspect / 0.64  # ~0.88

        if cam_box_src is None and clusters:
            cam_box_src = _detect_corner_webcam_box(
                samples, clusters[0], small_w, small_h, scale, src_w, src_h
            )

        if cam_box_src is not None:
            bx, by, bw, bh, _ = cam_box_src
            top_region = CropRegion(
                src_x=bx,
                src_y=by,
                src_w=bw,
                src_h=bh,
                slot="top",
                fit_mode="cover",
            )
        else:
            # Manual fallback: classic top-left streamer webcam corner
            top_region = _make_cover_crop_region(
                src_w=src_w,
                src_h=src_h,
                focus_cx=src_w * 0.14,
                focus_cy=src_h * 0.18,
                target_aspect=cam_aspect,
                desired_w=src_w * 0.28,
                slot="top",
            )

        # Center gameplay action crop (full height for maximum HUD + crosshair visibility)
        game_h = _even(src_h)
        game_w = _even(min(src_w, int(round(game_h * game_aspect))))
        game_x = max(0, (src_w - game_w) // 2)
        bot_region = CropRegion(
            src_x=game_x,
            src_y=0,
            src_w=game_w,
            src_h=game_h,
            slot="bottom",
            fit_mode="cover",
        )

        return ReframePlan(
            source_width=src_w,
            source_height=src_h,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            default_crop_x=center_crop_x,
            segments=[CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")],
            faces_detected=total_faces,
            strategy="gameplay_cam",
            layout="gameplay",
            regions=[top_region, bot_region],
        )

    # -------------------------------------------------------------------------
    # BUILD REGIONS FOR: SCREENSHARE LAYOUT (Top 45% Speaker + Bottom 55% Screen)
    # -------------------------------------------------------------------------
    if resolved_layout == "screenshare":
        cam_aspect = target_aspect / 0.45  # 1.25
        if cam_box_src is None and clusters:
            cam_box_src = _detect_corner_webcam_box(
                samples, clusters[0], small_w, small_h, scale, src_w, src_h
            )

        if cam_box_src is not None:
            bx, by, bw, bh, side = cam_box_src
            top_region = CropRegion(
                src_x=bx,
                src_y=by,
                src_w=bw,
                src_h=bh,
                slot="top",
                fit_mode="cover",
            )
            # Crop out narrow side webcam column if speaker is in a clean left/right sidebar
            if side == "left" and (bx + bw) < src_w * 0.36:
                scr_x = _even(min(src_w - 64, bx + bw))
                scr_w = _even(src_w - scr_x)
            elif side == "right" and bx > src_w * 0.64:
                scr_x = 0
                scr_w = _even(max(64, bx))
            else:
                scr_x = 0
                scr_w = _even(src_w)
        else:
            top_region = _make_cover_crop_region(
                src_w=src_w,
                src_h=src_h,
                focus_cx=src_w * 0.14,
                focus_cy=src_h * 0.42,
                target_aspect=cam_aspect,
                desired_w=src_w * 0.26,
                slot="top",
            )
            scr_x = _even(int(round(src_w * 0.24)))
            scr_w = _even(src_w - scr_x)

        bot_region = CropRegion(
            src_x=scr_x,
            src_y=0,
            src_w=scr_w,
            src_h=_even(src_h),
            slot="bottom",
            fit_mode="contain",
        )

        return ReframePlan(
            source_width=src_w,
            source_height=src_h,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            default_crop_x=center_crop_x,
            segments=[CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")],
            faces_detected=total_faces,
            strategy="screenshare_cam",
            layout="screenshare",
            regions=[top_region, bot_region],
        )

    return None


def compute_9x16_reframe_plan(
    video_path: Path,
    start_time: float,
    end_time: float,
    target_aspect: float = 9.0 / 16.0,
    sample_interval_sec: float = 0.25,
    smart_tracking: bool = True,
    layout_mode: str = "auto",
) -> ReframePlan:
    """
    Analyzes a clip segment `[start_time, end_time]` and computes a 9:16 crop plan for FFmpeg.

    When `smart_tracking=True` (default):
      1. Reads sequentially at ~4 fps (fast CPU decode) with hard scene-cut detection.
      2. Runs YuNet neural face + 5-landmark detection (works on frontal AND side-profile
         podcast faces, headphones, glasses, and distant wide shots).
      3. On multi-person wide shots (podcasts): scores aligned mouth/jaw + torso speech
         activity per person and locks cleanly onto whoever is speaking (zero empty-middle crops!).
      4. On solo moving streamers: smoothly pans with face + upper-body motion tracking even
         when they turn away or walk across the frame.

    When `smart_tracking=False`:
      - Returns a clean static center 9:16 crop immediately (ideal for centered slides or gameplay).
    """
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"OpenCV could not open source video: {video_path}")

    try:
        src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if fps <= 1.0 or fps > 240.0:
            fps = 30.0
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
                segments=[CropSegment(t_start=0.0, crop_x=0, mode="cut")],
                faces_detected=0,
                strategy="native_vertical",
            )

        # Horizontal / square source -> full-height 9:16 crop window
        crop_h = _even(src_h)
        crop_w = _even(min(src_w, int(round(crop_h * target_aspect))))
        crop_y = max(0, (src_h - crop_h) // 2)
        max_crop_x = max(0, src_w - crop_w)
        center_crop_x = max_crop_x // 2

        req_layout = normalize_layout_mode(layout_mode)

        if not smart_tracking and req_layout in ("auto", "fill"):
            return ReframePlan(
                source_width=src_w,
                source_height=src_h,
                crop_w=crop_w,
                crop_h=crop_h,
                crop_y=crop_y,
                default_crop_x=center_crop_x,
                segments=[CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")],
                faces_detected=0,
                strategy="center_fallback",
                layout="fill",
            )

        clip_duration = max(0.5, end_time - start_time)
        # Keep total analyzed frames bounded (~180 frames max) so long 60s clips still analyze in ~1.2s
        effective_interval = max(sample_interval_sec, clip_duration / 180.0)
        frame_stride = max(1, int(round(fps * effective_interval)))

        # Downscale width to 384px for ultra-fast YuNet + HSV histogram analysis on CPU
        scale = min(1.0, 384.0 / src_w)
        small_w = max(64, int(round(src_w * scale)))
        small_h = max(64, int(round(src_h * scale)))

        # Single seek to start_time, then fast sequential grab/read!
        start_frame = max(0, int(round(start_time * fps)))
        end_frame = max(start_frame + 1, int(round(end_time * fps)))
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

        samples: List[_FrameSample] = []
        prev_hist: Optional[np.ndarray] = None
        prev_gray: Optional[np.ndarray] = None

        cur_frame = start_frame
        while cur_frame <= end_frame:
            ok, frame = cap.read()
            if not ok or frame is None:
                break

            rel_t = max(0.0, (cur_frame - start_frame) / fps)
            if scale < 1.0:
                small_bgr = cv2.resize(frame, (small_w, small_h), interpolation=cv2.INTER_AREA)
            else:
                small_bgr = frame

            small_gray = cv2.cvtColor(small_bgr, cv2.COLOR_BGR2GRAY)
            small_hsv = cv2.cvtColor(small_bgr, cv2.COLOR_BGR2HSV)
            curr_hist = _frame_color_hist(small_hsv)

            is_cut = False
            if prev_hist is not None and prev_gray is not None:
                is_cut = _is_scene_cut(prev_hist, curr_hist, prev_gray, small_gray)

            faces = _detect_all_faces(small_bgr, small_gray, small_hsv)
            samples.append(
                _FrameSample(
                    rel_t=rel_t,
                    small_gray=small_gray,
                    small_hsv=small_hsv,
                    faces=faces,
                    is_cut=is_cut,
                )
            )
            prev_hist = curr_hist
            prev_gray = small_gray

            # Skip intermediate frames quickly using lightweight `grab()` (avoids full decode)
            next_target = cur_frame + frame_stride
            cur_frame += 1
            while cur_frame < next_target and cur_frame <= end_frame:
                if not cap.grab():
                    cur_frame = end_frame + 1
                    break
                cur_frame += 1

        if not samples:
            return ReframePlan(
                source_width=src_w,
                source_height=src_h,
                crop_w=crop_w,
                crop_h=crop_h,
                crop_y=crop_y,
                default_crop_x=center_crop_x,
                segments=[CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")],
                faces_detected=0,
                strategy="center_fallback",
                layout="fill",
            )

        # AI Multi-Layout Classifier & Builder (Split, 3-Person, Gameplay, ScreenShare)
        multi_plan = _build_multi_layout_plan(
            requested_layout=req_layout,
            samples=samples,
            src_w=src_w,
            src_h=src_h,
            small_w=small_w,
            small_h=small_h,
            scale=scale,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            center_crop_x=center_crop_x,
            target_aspect=target_aspect,
        )
        if multi_plan is not None:
            logger.info(
                "Reframe [%.2f-%.2f]: layout=%s (requested=%s), strategy=%s, regions=%d, faces=%d",
                start_time,
                end_time,
                multi_plan.layout,
                req_layout,
                multi_plan.strategy,
                len(multi_plan.regions),
                multi_plan.faces_detected,
            )
            return multi_plan

        # Partition sampled frames into discrete continuous camera shots on hard scene cuts
        shots: List[List[_FrameSample]] = []
        current_shot: List[_FrameSample] = []
        for s in samples:
            if s.is_cut and current_shot:
                shots.append(current_shot)
                current_shot = [s]
            else:
                current_shot.append(s)
        if current_shot:
            shots.append(current_shot)

        all_segments: List[CropSegment] = []
        strategies_used: List[str] = []
        total_faces = 0

        for shot_idx, shot_frames in enumerate(shots):
            shot_segs, shot_strat, shot_faces = _analyze_shot_segments(
                shot_frames,
                scale=scale,
                small_w=small_w,
                crop_w_src=crop_w,
                max_crop_x=max_crop_x,
                is_first_shot=(shot_idx == 0),
            )
            total_faces += shot_faces
            strategies_used.append(shot_strat)

            for seg in shot_segs:
                if not all_segments:
                    all_segments.append(
                        CropSegment(
                            t_start=0.0,
                            crop_x=seg.crop_x,
                            mode="cut",
                        )
                    )
                else:
                    prev = all_segments[-1]
                    # Skip redundant segments that keep essentially the same crop_x
                    if abs(seg.crop_x - prev.crop_x) < max(8, int(crop_w * 0.04)):
                        continue
                    # Enforce strictly increasing timestamps
                    if seg.t_start <= prev.t_start + 0.05:
                        all_segments[-1] = CropSegment(
                            t_start=prev.t_start,
                            crop_x=seg.crop_x,
                            mode="cut",
                        )
                    else:
                        all_segments.append(seg)

        if not all_segments:
            all_segments = [CropSegment(t_start=0.0, crop_x=center_crop_x, mode="cut")]

        # Coalesce if too many segments (preserve major cuts & pans within FFmpeg expression cap)
        if len(all_segments) > _MAX_FFMPEG_SEGMENTS:
            step = len(all_segments) / _MAX_FFMPEG_SEGMENTS
            reduced = [all_segments[0]]
            for k in range(1, _MAX_FFMPEG_SEGMENTS):
                idx_pick = min(len(all_segments) - 1, int(round(k * step)))
                if all_segments[idx_pick].t_start > reduced[-1].t_start + 0.05:
                    reduced.append(all_segments[idx_pick])
            all_segments = reduced

        # Pick most descriptive overall strategy label
        if "active_speaker" in strategies_used:
            final_strategy = "active_speaker"
        elif "body_follow" in strategies_used:
            final_strategy = "body_follow"
        elif "face_dynamic" in strategies_used or len(all_segments) > 1:
            final_strategy = "face_dynamic"
        elif "face_static" in strategies_used:
            final_strategy = "face_static"
        else:
            final_strategy = "center_fallback"

        logger.info(
            "Reframe [%.2f-%.2f]: strategy=%s, shots=%d, segments=%d, faces=%d (default_x=%d/%d)",
            start_time,
            end_time,
            final_strategy,
            len(shots),
            len(all_segments),
            total_faces,
            all_segments[0].crop_x,
            max_crop_x,
        )

        return ReframePlan(
            source_width=src_w,
            source_height=src_h,
            crop_w=crop_w,
            crop_h=crop_h,
            crop_y=crop_y,
            default_crop_x=all_segments[0].crop_x,
            segments=all_segments,
            faces_detected=total_faces,
            strategy=final_strategy,
        )
    finally:
        cap.release()
