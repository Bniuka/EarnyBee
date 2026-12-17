from __future__ import annotations

import base64
import json
import logging
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import httpx
import numpy as np

from app.config import Settings

logger = logging.getLogger(__name__)

# Curated fallback viral quotes per vibe (styled directly after the @viral reference edits)
FALLBACK_VIRAL_QUOTES: Dict[str, List[str]] = {
    "luxury_money": [
        "Trust me bro, 2027 is personal.",
        "No celebration until I shut every mouth that doubted me.",
        "Silent moves. Loud results.",
        "Remember the days you prayed for what you're building now.",
        "They laughed at the vision. Watch them study the blueprint.",
        "Your future self is watching. Don't fold.",
        "Different mindset. Different rooms. Different life.",
        "Build in private until the results speak for themselves.",
        "Not luck. Just obsession with the standard.",
        "Level up so quietly they think it happened overnight.",
    ],
    "calm_environment": [
        "Peace hits different when you stop rushing.",
        "Slow down. This is the life you once dreamed about.",
        "Breathe it in. Not everything needs to be loud to be real.",
        "A quiet mind is the rarest luxury on earth.",
        "Some moments don't need captions. Just presence.",
        "Protect your peace like your life depends on it.",
        "Soft mornings. Clear mind. Grateful heart.",
        "Distance yourself from noise until you hear yourself again.",
        "Let nature remind you how effortless beauty really is.",
        "Calm is a superpower in a loud world.",
    ],
    "happy_vibes": [
        "Collect moments that feel like sunlight.",
        "Keep the people who make ordinary days unforgettable.",
        "This is your sign to smile and enjoy where you are.",
        "Good energy only. Everything else stays outside.",
        "Life gets better the moment you decide to actually live it.",
        "Laugh loud. Travel far. Stay grateful.",
        "Here's to the nights we'll never forget.",
        "Pure joy needs no permission.",
        "Surround yourself with warmth and watch everything bloom.",
        "Romanticize every single chapter.",
    ],
    "hustle_grind": [
        "Man to man.\nLet them party, we have our own path.",
        "If I lost it all and started at zero, I'd still win.",
        "Discipline when nobody is watching builds the life everyone wants.",
        "Late nights now so your family never worries later.",
        "Outwork your doubts before sunrise.",
        "Comfort is the quietest enemy of greatness.",
        "No excuses. No shortcuts. Just reps.",
        "Stay locked in. The payoff is closer than you think.",
        "Be the version of yourself you'd actually respect.",
        "Every day you show up, you separate from the crowd.",
    ],
    "aesthetic_mix": [
        "One day you'll realize every small step mattered.",
        "Main character energy, zero apologies.",
        "Keep creating a life you don't need a vacation from.",
        "The shift happens the moment you choose yourself.",
        "Make it cinematic. You only get this chapter once.",
        "Everything aligns when you stop settling.",
        "Watch how fast life changes when your standards do.",
        "Craft the life you used to daydream about.",
        "Unmatched focus. Unbothered energy.",
        "Proof that consistency always wins.",
    ],
}

VIBE_VISION_DESCRIPTIONS: Dict[str, str] = {
    "luxury_money": (
        "Luxury, wealth, high-status lifestyle, supercars, sports cars, watches, jewelry, "
        "cash, designer fashion, penthouses, private travel, upscale restaurants, confident main-character portraits."
    ),
    "calm_environment": (
        "Calm, peaceful, serene environment: nature, ocean, sunset, sunrise, trees, mountains, "
        "rain, coffee, aesthetic architecture, cozy warm lighting, peaceful skies, tranquil scenic views."
    ),
    "happy_vibes": (
        "Happy, joyful, uplifting good vibes: genuine smiles, laughter, friends hanging out, "
        "sunshine, beach, travel fun, celebrations, dancing, warm bright energetic moments."
    ),
    "hustle_grind": (
        "Hustle, discipline, late-night grind, workouts, running, gym, neon desk setups, coding/working on laptops, "
        "focused ambition, dark moody cinematic dedication, early morning training."
    ),
    "aesthetic_mix": (
        "Visually striking, cinematic, sharp, well-composed highlight frames with strong lighting, "
        "clean framing, dynamic movement, and viral aesthetic appeal."
    ),
}

PACING_SHOT_DURATION: Dict[str, Tuple[float, float]] = {
    "fast": (1.25, 1.85),
    "balanced": (1.85, 2.55),
    "calm": (2.55, 3.55),
}


@dataclass
class SourceVideoInput:
    source_index: int
    path: Path
    filename: str
    duration_seconds: float = 0.0
    width: int = 0
    height: int = 0
    fps: float = 30.0


@dataclass
class CandidateShot:
    shot_id: str
    source_index: int
    source_path: Path
    source_filename: str
    start_time: float
    end_time: float
    mid_time: float
    width: int
    height: int
    fps: float
    focus_x: float
    focus_y: float
    sharpness: float
    brightness: float
    saturation: float
    contrast: float
    motion: float
    warmth: float
    has_face: bool
    cv_vibe_score: float
    thumb_bgr: np.ndarray


@dataclass
class PlannedShot:
    shot_id: str
    source_index: int
    source_path: Path
    source_filename: str
    start_time: float
    end_time: float
    duration: float
    width: int
    height: int
    focus_x: float
    focus_y: float
    label: str = ""


@dataclass
class MontagePlan:
    clip_index: int
    vibe: str
    overlay_quote: str
    reason: str
    score: float
    shots: List[PlannedShot]
    total_duration: float


def _load_yunet_detector() -> Optional[Any]:
    """Loads bundled YuNet ONNX face detector if present (fast CPU face centering)."""
    model_path = (
        Path(__file__).resolve().parents[3]
        / "assets"
        / "models"
        / "face_detection_yunet_2023mar.onnx"
    )
    if not model_path.exists():
        return None
    try:
        return cv2.FaceDetectorYN.create(str(model_path), "", (320, 320), 0.65, 0.3, 10)
    except Exception:
        return None


def _detect_focus_point(
    frame_bgr: np.ndarray,
    yunet: Optional[Any],
) -> Tuple[float, float, bool]:
    """
    Finds the best normalized (x, y) focus center in [0.0..1.0] for smart cropping:
      1. Largest/highest-confidence face via YuNet (biased slightly above chin)
      2. Fallback: Sobel gradient/saliency center of mass so cars, watches,
         buildings, laptops, and scenery remain centered.
    """
    h, w = frame_bgr.shape[:2]
    if h <= 0 or w <= 0:
        return (0.5, 0.45, False)

    # Downscale for ultra-fast detection
    scale = min(1.0, 360.0 / float(max(w, h)))
    sw = max(32, int(round(w * scale)))
    sh = max(32, int(round(h * scale)))
    small = cv2.resize(frame_bgr, (sw, sh), interpolation=cv2.INTER_AREA)

    if yunet is not None:
        try:
            yunet.setInputSize((sw, sh))
            _, faces = yunet.detect(small)
            if faces is not None and len(faces) > 0:
                best = max(faces, key=lambda f: float(f[2] * f[3]) * float(f[14]))
                fx = (float(best[0]) + float(best[2]) * 0.5) / float(sw)
                fy = (float(best[1]) + float(best[3]) * 0.45) / float(sh)
                return (
                    max(0.15, min(0.85, fx)),
                    max(0.15, min(0.75, fy)),
                    True,
                )
        except Exception:
            pass

    # Visual saliency / edge energy centroid fallback
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    # Weight center slightly higher to avoid extreme corner HUD/logos pulling focus
    ys = np.linspace(-1.0, 1.0, sh, dtype=np.float32)[:, None]
    xs = np.linspace(-1.0, 1.0, sw, dtype=np.float32)[None, :]
    center_prior = np.exp(-(xs * xs * 0.6 + ys * ys * 0.6))
    weight = mag * center_prior
    total = float(weight.sum())
    if total > 1e-4:
        col_indices = np.arange(sw, dtype=np.float32)[None, :]
        row_indices = np.arange(sh, dtype=np.float32)[:, None]
        cx = float((weight * col_indices).sum() / total) / float(sw)
        cy = float((weight * row_indices).sum() / total) / float(sh)
        # Blend gently toward center so crops stay rock-steady
        cx = 0.72 * cx + 0.28 * 0.5
        cy = 0.72 * cy + 0.28 * 0.48
        return (
            max(0.18, min(0.82, cx)),
            max(0.18, min(0.78, cy)),
            False,
        )

    return (0.5, 0.48, False)


def _compute_frame_metrics(
    frame_bgr: np.ndarray,
    prev_bgr: Optional[np.ndarray],
) -> Dict[str, float]:
    """Computes fast visual aesthetics metrics on a resized frame."""
    small = cv2.resize(frame_bgr, (240, 135), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)

    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    brightness = float(gray.mean())
    contrast = float(gray.std())
    saturation = float(hsv[:, :, 1].mean())

    # Warmth: red channel minus blue channel
    b_mean = float(small[:, :, 0].mean())
    r_mean = float(small[:, :, 2].mean())
    warmth = r_mean - b_mean

    motion = 12.0
    if prev_bgr is not None:
        prev_small = cv2.resize(prev_bgr, (240, 135), interpolation=cv2.INTER_AREA)
        prev_gray = cv2.cvtColor(prev_small, cv2.COLOR_BGR2GRAY)
        motion = float(cv2.absdiff(gray, prev_gray).mean())

    return {
        "sharpness": sharpness,
        "brightness": brightness,
        "contrast": contrast,
        "saturation": saturation,
        "warmth": warmth,
        "motion": motion,
    }


def _score_candidate_for_vibe(
    metrics: Dict[str, float],
    has_face: bool,
    vibe: str,
) -> float:
    """Heuristic visual quality & vibe-fit score in [0..100]."""
    sharpness = metrics["sharpness"]
    brightness = metrics["brightness"]
    contrast = metrics["contrast"]
    saturation = metrics["saturation"]
    warmth = metrics["warmth"]
    motion = metrics["motion"]

    # Reject near-black or completely washed-out frames
    if brightness < 16.0 or brightness > 242.0 or contrast < 10.0:
        return 5.0

    sharp_norm = min(1.0, math.log1p(max(0.0, sharpness)) / 6.0)
    contrast_norm = min(1.0, contrast / 68.0)
    sat_norm = min(1.0, saturation / 135.0)
    # Exposure bell curve centered around mid-brightness
    exp_norm = max(0.0, 1.0 - abs(brightness - 118.0) / 115.0)
    # Smooth cinematic motion sweet spot (5..32)
    motion_norm = max(0.15, 1.0 - abs(motion - 16.0) / 36.0)
    warm_norm = max(0.0, min(1.0, (warmth + 30.0) / 70.0))

    if vibe == "luxury_money":
        score = (
            30.0 * sharp_norm
            + 24.0 * contrast_norm
            + 16.0 * sat_norm
            + 14.0 * motion_norm
            + 8.0 * exp_norm
            + (10.0 if has_face else 4.0)
        )
    elif vibe == "calm_environment":
        calm_motion = max(0.2, 1.0 - abs(motion - 8.0) / 28.0)
        score = (
            26.0 * sharp_norm
            + 24.0 * sat_norm
            + 20.0 * exp_norm
            + 18.0 * calm_motion
            + 12.0 * contrast_norm
        )
    elif vibe == "happy_vibes":
        bright_bonus = max(0.0, min(1.0, (brightness - 55.0) / 110.0))
        score = (
            22.0 * sharp_norm
            + 22.0 * sat_norm
            + 18.0 * warm_norm
            + 14.0 * bright_bonus
            + 12.0 * motion_norm
            + (12.0 if has_face else 2.0)
        )
    elif vibe == "hustle_grind":
        moody_bonus = max(0.0, 1.0 - abs(brightness - 85.0) / 95.0)
        score = (
            26.0 * sharp_norm
            + 26.0 * contrast_norm
            + 18.0 * moody_bonus
            + 18.0 * motion_norm
            + (12.0 if has_face else 5.0)
        )
    else:  # aesthetic_mix
        score = (
            28.0 * sharp_norm
            + 22.0 * contrast_norm
            + 20.0 * sat_norm
            + 16.0 * motion_norm
            + 10.0 * exp_norm
            + (6.0 if has_face else 3.0)
        )

    return round(max(1.0, min(99.0, score)), 2)


def extract_candidate_shots(
    sources: Sequence[SourceVideoInput],
    vibe: str,
    pacing: str,
    max_candidates: int = 32,
) -> List[CandidateShot]:
    """
    Scans EVERY uploaded video with OpenCV, finds sharp, well-composed,
    non-overlapping candidate windows across the full timeline, computes
    face/saliency focus centers for smart cropping, and returns the top
    balanced pool across all uploaded videos.
    """
    if not sources:
        return []

    yunet = _load_yunet_detector()
    min_shot, max_shot = PACING_SHOT_DURATION.get(pacing, (1.6, 2.3))
    nominal_shot = round((min_shot + max_shot) * 0.5, 2)

    per_video_raw: List[List[CandidateShot]] = []
    # Aim to sample enough candidate timestamps per video to capture variety
    target_samples_per_video = max(6, min(18, int(math.ceil(48 / max(1, len(sources))))))

    for src in sources:
        cap = cv2.VideoCapture(str(src.path))
        if not cap.isOpened():
            logger.warning("Viral montage: unable to open source video %s", src.path)
            per_video_raw.append([])
            continue

        try:
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
            if fps <= 1.0 or fps > 120.0:
                fps = 30.0
            frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
            width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
            height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
            duration = frame_count / fps if frame_count > 0 else float(src.duration_seconds or 0.0)
            if duration <= 0.6 or width <= 0 or height <= 0:
                per_video_raw.append([])
                continue

            src.duration_seconds = duration
            src.width = width
            src.height = height
            src.fps = fps

            shot_len = min(nominal_shot, max(0.8, duration * 0.85))
            usable_span = max(0.0, duration - shot_len)

            if usable_span <= 0.3:
                sample_starts = [0.0]
            else:
                # Keep slight margin from very first/last 0.15s fade-in/out when video is long enough
                margin = min(0.35, usable_span * 0.05)
                span_start = margin
                span_end = max(span_start, usable_span - margin)
                n_samples = max(
                    2,
                    min(
                        target_samples_per_video,
                        int(max(2, round(duration / max(1.0, shot_len * 0.85)))),
                    ),
                )
                sample_starts = [
                    float(t) for t in np.linspace(span_start, span_end, num=n_samples)
                ]

            video_candidates: List[CandidateShot] = []
            for st in sample_starts:
                ed = min(duration, st + shot_len)
                mid = st + (ed - st) * 0.5
                prev_t = max(0.0, mid - 0.35)

                cap.set(cv2.CAP_PROP_POS_MSEC, prev_t * 1000.0)
                ok_prev, prev_frame = cap.read()

                cap.set(cv2.CAP_PROP_POS_MSEC, mid * 1000.0)
                ok_mid, mid_frame = cap.read()
                if not ok_mid or mid_frame is None:
                    continue

                metrics = _compute_frame_metrics(mid_frame, prev_frame if ok_prev else None)
                fx, fy, has_face = _detect_focus_point(mid_frame, yunet)
                score = _score_candidate_for_vibe(metrics, has_face, vibe)

                thumb = cv2.resize(mid_frame, (240, 150), interpolation=cv2.INTER_AREA)
                video_candidates.append(
                    CandidateShot(
                        shot_id="",
                        source_index=src.source_index,
                        source_path=src.path,
                        source_filename=src.filename,
                        start_time=round(st, 3),
                        end_time=round(ed, 3),
                        mid_time=round(mid, 3),
                        width=width,
                        height=height,
                        fps=fps,
                        focus_x=fx,
                        focus_y=fy,
                        sharpness=metrics["sharpness"],
                        brightness=metrics["brightness"],
                        saturation=metrics["saturation"],
                        contrast=metrics["contrast"],
                        motion=metrics["motion"],
                        warmth=metrics["warmth"],
                        has_face=has_face,
                        cv_vibe_score=score,
                        thumb_bgr=thumb,
                    )
                )

            # Sort this video's candidates by vibe score and deduplicate overlapping windows
            video_candidates.sort(key=lambda c: c.cv_vibe_score, reverse=True)
            deduped: List[CandidateShot] = []
            min_gap = max(1.6, shot_len * 1.15)
            for cand in video_candidates:
                if all(abs(cand.mid_time - kept.mid_time) >= min_gap for kept in deduped):
                    deduped.append(cand)
            if not deduped and video_candidates:
                deduped = [video_candidates[0]]
            per_video_raw.append(deduped)
        finally:
            cap.release()

    # Round-robin pick across ALL uploaded videos so every video contributes its best moments
    selected: List[CandidateShot] = []
    round_idx = 0
    while len(selected) < max_candidates:
        added_this_round = False
        for v_cands in per_video_raw:
            if round_idx < len(v_cands):
                selected.append(v_cands[round_idx])
                added_this_round = True
                if len(selected) >= max_candidates:
                    break
        if not added_this_round:
            break
        round_idx += 1

    # Assign clean sequential IDs S01, S02, ...
    for idx, cand in enumerate(selected, start=1):
        cand.shot_id = f"S{idx:02d}"

    logger.info(
        "Viral montage analyzer extracted %d candidate shots across %d uploaded video(s) for vibe=%s",
        len(selected),
        len(sources),
        vibe,
    )
    return selected


def build_contact_sheet(
    candidates: Sequence[CandidateShot],
    output_path: Path,
    cols: int = 6,
) -> Path:
    """
    Renders a crisp, labeled contact-sheet JPEG of all candidate keyframes
    so Gemini Vision can visually inspect every moment across all uploaded videos.
    """
    if not candidates:
        raise ValueError("Cannot build contact sheet from empty candidate list.")

    tile_w, tile_h = 240, 150
    rows = int(math.ceil(len(candidates) / float(cols)))
    sheet = np.zeros((rows * tile_h, cols * tile_w, 3), dtype=np.uint8)

    for idx, cand in enumerate(candidates):
        r = idx // cols
        c = idx % cols
        y0, x0 = r * tile_h, c * tile_w
        tile = cand.thumb_bgr.copy()
        if tile.shape[0] != tile_h or tile.shape[1] != tile_w:
            tile = cv2.resize(tile, (tile_w, tile_h), interpolation=cv2.INTER_AREA)

        # Draw crisp top-left label pill: "S01 | V1 0:04"
        mins = int(cand.mid_time // 60)
        secs = int(cand.mid_time % 60)
        label = f"{cand.shot_id} V{cand.source_index + 1} {mins}:{secs:02d}"
        cv2.rectangle(tile, (4, 4), (166, 28), (12, 12, 16), -1)
        cv2.rectangle(tile, (4, 4), (166, 28), (255, 255, 255), 1)
        cv2.putText(
            tile,
            label,
            (9, 21),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.5,
            (255, 255, 255),
            1,
            cv2.LINE_AA,
        )
        sheet[y0 : y0 + tile_h, x0 : x0 + tile_w] = tile

    cv2.imwrite(str(output_path), sheet, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
    return output_path


def _parse_json_from_text(raw: str) -> Optional[Dict[str, Any]]:
    text = raw.strip()
    if not text:
        return None
    # Strip markdown code fences if present
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        data = json.loads(text)
        return data if isinstance(data, dict) else None
    except Exception:
        match = re.search(r"\{[\s\S]*\}", text)
        if match:
            try:
                data = json.loads(match.group(0))
                return data if isinstance(data, dict) else None
            except Exception:
                return None
    return None


def _call_gemini_vision_planner(
    contact_sheet_path: Path,
    candidates: Sequence[CandidateShot],
    vibe: str,
    custom_prompt: str,
    num_clips: int,
    target_duration: float,
    pacing: str,
    custom_quotes: Sequence[str],
    settings: Settings,
) -> Optional[List[Dict[str, Any]]]:
    """
    Calls Gemini Vision REST API with the candidate contact sheet to visually
    select the strongest vibe-matching moments across all uploaded videos and
    generate viral social-media overlay quotes.
    """
    api_key = settings.gemini_api_key.strip()
    if not api_key:
        return None

    image_b64 = base64.b64encode(contact_sheet_path.read_bytes()).decode("ascii")
    min_shot, max_shot = PACING_SHOT_DURATION.get(pacing, (1.6, 2.3))
    avg_shot = (min_shot + max_shot) * 0.5
    shots_per_clip = max(4, min(16, int(round(target_duration / avg_shot))))

    vibe_desc = VIBE_VISION_DESCRIPTIONS.get(vibe, VIBE_VISION_DESCRIPTIONS["aesthetic_mix"])
    shot_catalog_lines = [
        f"- {c.shot_id}: Video V{c.source_index + 1} ({c.source_filename}), "
        f"window {c.start_time:.1f}s-{c.end_time:.1f}s, cv_quality={c.cv_vibe_score:.0f}/100"
        for c in candidates
    ]

    user_quotes_note = ""
    if custom_quotes:
        quoted = "; ".join(f'Clip {i + 1}: "{q}"' for i, q in enumerate(custom_quotes))
        user_quotes_note = (
            f"\nUSER CUSTOM OVERLAY QUOTES (use these verbatim for the corresponding clip indices): {quoted}"
        )

    custom_focus_note = (
        f"\nUSER EXTRA VISUAL FOCUS: {custom_prompt}" if custom_prompt.strip() else ""
    )

    prompt = f"""You are a viral short-form video editor creating {num_clips} distinct ~{int(target_duration)}-second viral social-media montage edits (like Instagram Reels / TikTok aesthetic edits).

TARGET VIBE: {vibe}
WHAT TO LOOK FOR VISUALLY: {vibe_desc}{custom_focus_note}{user_quotes_note}

The attached contact sheet shows candidate moments labeled S01..S{len(candidates):02d} extracted from the user's uploaded videos:
{chr(10).join(shot_catalog_lines)}

TASK:
1. Inspect every tile visually. Prioritize tiles that GENUINELY match the target vibe ({vibe}) and look crisp, aesthetic, and viral. Avoid blurry, dark, awkward, or off-vibe tiles whenever better tiles exist.
2. Mix shots across ALL uploaded videos (V1, V2, ...) so each montage feels dynamic and rich.
3. Create EXACTLY {num_clips} montage plans. Each montage must list {shots_per_clip} shot_ids in an intentional cinematic arc (strongest hook visual first -> rhythmic escalation -> memorable closer). Never put the exact same shot_id twice in a row.
4. Make each of the {num_clips} variations genuinely different (different opener, different order/combination, different viral overlay quote).
5. Write a short, punchy viral overlay quote (5 to 14 words) matching the vibe and what's visible in the footage (examples: "Trust me bro, 2027 is personal." / "No celebration until I shut every mouth that doubted me" / "Peace hits different when you stop rushing.").

Return STRICT JSON ONLY with this exact structure:
{{
  "montages": [
    {{
      "overlay_quote": "Short punchy viral hook line",
      "score": 95,
      "reason": "1 sentence explaining which visual vibe moments were captured across the uploaded videos",
      "shots": [
        {{"shot_id": "S01", "duration": {avg_shot:.2f}, "label": "Short 2-4 word visual label"}}
      ]
    }}
  ]
}}"""

    models_to_try = []
    for m in (settings.gemini_model, settings.gemini_fallback_model, "gemini-2.5-flash", "gemini-2.0-flash"):
        clean = (m or "").strip()
        if clean and clean not in models_to_try:
            models_to_try.append(clean)

    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": "image/jpeg",
                            "data": image_b64,
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.75,
            "responseMimeType": "application/json",
        },
    }

    for model_name in models_to_try:
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{model_name}:generateContent?key={api_key}"
        )
        try:
            with httpx.Client(timeout=35.0) as client:
                res = client.post(url, json=payload)
            if res.status_code != 200:
                logger.warning(
                    "Gemini Vision planner (%s) returned HTTP %d: %s",
                    model_name,
                    res.status_code,
                    res.text[:220],
                )
                continue
            body = res.json()
            text = (
                body.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            )
            parsed = _parse_json_from_text(text)
            if parsed and isinstance(parsed.get("montages"), list) and parsed["montages"]:
                logger.info(
                    "Gemini Vision (%s) planned %d viral montage(s) successfully.",
                    model_name,
                    len(parsed["montages"]),
                )
                return parsed["montages"]
        except Exception as exc:
            logger.warning("Gemini Vision planner (%s) failed: %s", model_name, exc)

    return None


def _normalize_shot_durations(
    planned: List[PlannedShot],
    target_duration: float,
    sources_by_idx: Dict[int, SourceVideoInput],
) -> List[PlannedShot]:
    """Adjusts shot durations proportionally so the stitched clip hits target_duration (~20s) cleanly."""
    if not planned:
        return planned

    raw_total = sum(s.duration for s in planned)
    if raw_total <= 0.1:
        return planned

    scale = target_duration / raw_total
    adjusted: List[PlannedShot] = []
    for shot in planned:
        src = sources_by_idx.get(shot.source_index)
        src_dur = src.duration_seconds if src and src.duration_seconds > 0 else (shot.end_time + 2.0)
        desired = max(0.85, min(4.5, round(shot.duration * scale, 3)))
        # Keep centered around original mid_time inside source video bounds
        mid = (shot.start_time + shot.end_time) * 0.5
        st = max(0.0, mid - desired * 0.5)
        ed = min(src_dur, st + desired)
        if ed - st < desired and src_dur >= desired:
            st = max(0.0, src_dur - desired)
            ed = src_dur
        actual_dur = max(0.6, round(ed - st, 3))
        adjusted.append(
            PlannedShot(
                shot_id=shot.shot_id,
                source_index=shot.source_index,
                source_path=shot.source_path,
                source_filename=shot.source_filename,
                start_time=round(st, 3),
                end_time=round(st + actual_dur, 3),
                duration=actual_dur,
                width=shot.width,
                height=shot.height,
                focus_x=shot.focus_x,
                focus_y=shot.focus_y,
                label=shot.label,
            )
        )
    return adjusted


def plan_viral_montages(
    sources: Sequence[SourceVideoInput],
    candidates: Sequence[CandidateShot],
    *,
    vibe: str,
    custom_prompt: str,
    num_clips: int,
    target_duration: float,
    pacing: str,
    custom_quotes: Sequence[str],
    work_dir: Path,
    settings: Settings,
) -> List[MontagePlan]:
    """
    Produces `num_clips` distinct ~`target_duration`-second MontagePlan objects.
    Uses Gemini Vision on the candidate contact sheet when GEMINI_API_KEY is available,
    with a deterministic OpenCV-ranked fallback so rendering always succeeds.
    """
    if not candidates:
        raise RuntimeError("No usable video frames were found across the uploaded videos.")

    cand_map: Dict[str, CandidateShot] = {c.shot_id: c for c in candidates}
    sources_by_idx: Dict[int, SourceVideoInput] = {s.source_index: s for s in sources}
    min_shot, max_shot = PACING_SHOT_DURATION.get(pacing, (1.6, 2.3))
    avg_shot = (min_shot + max_shot) * 0.5
    desired_shot_count = max(4, min(16, int(round(target_duration / avg_shot))))

    ai_montages: Optional[List[Dict[str, Any]]] = None
    try:
        sheet_path = work_dir / "viral_montage_contact_sheet.jpg"
        build_contact_sheet(candidates, sheet_path)
        ai_montages = _call_gemini_vision_planner(
            contact_sheet_path=sheet_path,
            candidates=candidates,
            vibe=vibe,
            custom_prompt=custom_prompt,
            num_clips=num_clips,
            target_duration=target_duration,
            pacing=pacing,
            custom_quotes=custom_quotes,
            settings=settings,
        )
    except Exception as exc:
        logger.warning("Contact sheet / Gemini Vision planning failed, using CV fallback: %s", exc)

    quote_bank = FALLBACK_VIRAL_QUOTES.get(vibe, FALLBACK_VIRAL_QUOTES["aesthetic_mix"])
    ranked_pool = sorted(candidates, key=lambda c: c.cv_vibe_score, reverse=True)
    plans: List[MontagePlan] = []

    for clip_idx in range(num_clips):
        ai_entry = (
            ai_montages[clip_idx]
            if ai_montages and clip_idx < len(ai_montages) and isinstance(ai_montages[clip_idx], dict)
            else None
        )

        chosen_shots: List[PlannedShot] = []
        if ai_entry and isinstance(ai_entry.get("shots"), list):
            for raw_item in ai_entry["shots"]:
                if not isinstance(raw_item, dict):
                    continue
                sid = str(raw_item.get("shot_id") or "").strip().upper()
                cand = cand_map.get(sid)
                if not cand:
                    continue
                if chosen_shots and chosen_shots[-1].shot_id == cand.shot_id:
                    continue
                dur = float(raw_item.get("duration") or avg_shot)
                dur = max(min_shot * 0.8, min(max_shot * 1.25, dur))
                chosen_shots.append(
                    PlannedShot(
                        shot_id=cand.shot_id,
                        source_index=cand.source_index,
                        source_path=cand.source_path,
                        source_filename=cand.source_filename,
                        start_time=cand.start_time,
                        end_time=cand.end_time,
                        duration=round(dur, 3),
                        width=cand.width,
                        height=cand.height,
                        focus_x=cand.focus_x,
                        focus_y=cand.focus_y,
                        label=str(raw_item.get("label") or "").strip()[:60],
                    )
                )

        # Top up or build from CV-ranked candidates if AI returned fewer shots or fallback mode
        if len(chosen_shots) < max(4, desired_shot_count - 2):
            # Rotate offset per clip_idx so each montage variation starts with a different hero shot
            rotated = ranked_pool[clip_idx % len(ranked_pool) :] + ranked_pool[: clip_idx % len(ranked_pool)]
            # Interleave by source_index to maximize multi-video variety
            by_source: Dict[int, List[CandidateShot]] = {}
            for c in rotated:
                by_source.setdefault(c.source_index, []).append(c)
            interleaved: List[CandidateShot] = []
            max_len = max((len(v) for v in by_source.values()), default=0)
            src_keys = list(by_source.keys())
            # Rotate source order per variation
            if src_keys:
                shift = clip_idx % len(src_keys)
                src_keys = src_keys[shift:] + src_keys[:shift]
            for r in range(max_len):
                for sk in src_keys:
                    if r < len(by_source[sk]):
                        interleaved.append(by_source[sk][r])

            pool_cursor = 0
            while len(chosen_shots) < desired_shot_count and interleaved:
                cand = interleaved[pool_cursor % len(interleaved)]
                pool_cursor += 1
                if chosen_shots and chosen_shots[-1].shot_id == cand.shot_id and len(interleaved) > 1:
                    continue
                # Slight rhythmic alternation between punchy short and slightly longer hero shots
                rhythm_dur = (
                    min_shot + (max_shot - min_shot) * (0.25 if len(chosen_shots) % 2 == 0 else 0.75)
                )
                chosen_shots.append(
                    PlannedShot(
                        shot_id=cand.shot_id,
                        source_index=cand.source_index,
                        source_path=cand.source_path,
                        source_filename=cand.source_filename,
                        start_time=cand.start_time,
                        end_time=cand.end_time,
                        duration=round(rhythm_dur, 3),
                        width=cand.width,
                        height=cand.height,
                        focus_x=cand.focus_x,
                        focus_y=cand.focus_y,
                        label=f"Highlight {len(chosen_shots) + 1}",
                    )
                )
                if pool_cursor > desired_shot_count * 3:
                    break

        normalized_shots = _normalize_shot_durations(chosen_shots, target_duration, sources_by_idx)
        total_dur = round(sum(s.duration for s in normalized_shots), 3)

        # Resolve overlay quote: user custom quote > Gemini quote > curated vibe bank
        custom_q = (
            custom_quotes[clip_idx].strip()
            if clip_idx < len(custom_quotes) and custom_quotes[clip_idx].strip()
            else ""
        )
        ai_q = str(ai_entry.get("overlay_quote") or "").strip() if ai_entry else ""
        overlay_quote = custom_q or ai_q or quote_bank[clip_idx % len(quote_bank)]

        distinct_sources = len({s.source_index for s in normalized_shots})
        ai_reason = str(ai_entry.get("reason") or "").strip() if ai_entry else ""
        reason = ai_reason or (
            f"Stitched {len(normalized_shots)} top {vibe.replace('_', ' ')} shots "
            f"across {distinct_sources} uploaded video(s) into a {total_dur:.0f}s viral edit."
        )

        raw_score = float(ai_entry.get("score") or 0.0) if ai_entry else 0.0
        if raw_score < 60.0 or raw_score > 99.0:
            raw_score = max(84.0, min(97.0, 95.0 - clip_idx * 1.4))

        plans.append(
            MontagePlan(
                clip_index=clip_idx,
                vibe=vibe,
                overlay_quote=overlay_quote,
                reason=reason,
                score=round(raw_score, 1),
                shots=normalized_shots,
                total_duration=total_dur,
            )
        )

    return plans
