from __future__ import annotations

import logging
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple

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
class ReframePlan:
    source_width: int
    source_height: int
    crop_w: int
    crop_h: int
    crop_y: int
    default_crop_x: int
    segments: List[CropSegment]
    faces_detected: int
    # "active_speaker" | "body_follow" | "face_dynamic" | "face_static" | "center_fallback" | "native_vertical"
    strategy: str

    def to_ffmpeg_crop_filter(self) -> str:
        """
        Builds an FFmpeg `crop` filter string.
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


def compute_9x16_reframe_plan(
    video_path: Path,
    start_time: float,
    end_time: float,
    target_aspect: float = 9.0 / 16.0,
    sample_interval_sec: float = 0.25,
    smart_tracking: bool = True,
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

        if not smart_tracking:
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
            )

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
