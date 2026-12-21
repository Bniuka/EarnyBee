from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import json
import logging
import math
import random
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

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
        "Disappear for six months and rewrite the whole story.",
        "Nobody claps while you build. Everybody stares when it lands.",
        "I didn't come this far just to settle for average.",
        "Make the life they call unrealistic your daily routine.",
        "Pressure doesn't break the ones who chose the climb.",
        "Every sacrifice has a receipt. Keep stacking.",
        "Turn the disrespect into fuel and never look back.",
        "The goal isn't to look rich. It's to own your time.",
        "Same 24 hours. Completely different hunger.",
        "When the habits change, the rooms change with them.",
        "Let the bank account answer every question they asked.",
        "Stay patient. Big moves take quiet seasons.",
        "You don't owe anyone an explanation for outgrowing them.",
        "Stop announcing the plan. Start showing the proof.",
        "Work until the things you prayed for become normal.",
        "They only see the keys, never the nights it took to earn them.",
        "High standards cost you comfort and pay you freedom.",
        "Never lower the vision to fit someone else's ceiling.",
        "One focused year can put you ten years ahead.",
        "Keep your circle tight and your ambition louder than your doubts.",
        "Don't chase validation. Chase the life that doesn't need it.",
        "Every doubt they planted just made the win sweeter.",
        "Comfort is expensive when it costs you your potential.",
        "Master the boring days and you'll own the dream ones.",
        "Nothing hits harder than keeping a promise you made to yourself.",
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
        "Nothing is urgent when your soul is finally at rest.",
        "You are allowed to outgrow chaos and choose stillness.",
        "Watch how gently life unfolds when you stop forcing it.",
        "Quiet places heal the parts noise broke.",
        "Take a deep breath. You're doing better than you think.",
        "Peace begins the second you stop chasing what drains you.",
        "Let the breeze carry everything you don't need to hold.",
        "Some chapters are meant for healing, not hurrying.",
        "Still water reflects the sky clearest.",
        "Give yourself permission to simply exist today.",
        "The best view in the world is a quiet mind.",
        "Not lost. Just taking the scenic route home.",
        "Trade urgency for presence and watch time slow down.",
        "Golden light, quiet thoughts, zero rush.",
        "Where your peace lives is where you belong.",
        "Softness is strength when the whole world is rushing.",
        "Listen closely. Silence always knows what you need.",
        "You don't have to fix everything before tonight.",
        "Slow days build the clearest minds.",
        "Leave the noise behind and meet yourself in the quiet.",
        "Happiness gets quieter as it gets deeper.",
        "Every sunset is proof that endings can be peaceful too.",
        "Let today move at the speed of your breath.",
        "Unplug from the rush. Reconnect with what feels real.",
        "A calm nervous system is the greatest wealth.",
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
        "Core memories loading. Don't blink.",
        "Good music, warm skies, zero regrets.",
        "May your days stay bright and your circle stay real.",
        "Smile like you already know how good this turns out.",
        "We're going to miss these days one day. Soak it in.",
        "Chasing sunsets and unforgettable laughs.",
        "Vibe so high the bad days can't reach it.",
        "Everything feels lighter when you're with the right people.",
        "More laughter, more flights, less overthinking.",
        "Proof that the best days really do show up out of nowhere.",
        "Golden hour hits better when your heart is full.",
        "Do more of whatever makes you forget to check your phone.",
        "Joy is contagious. Pass it everywhere you go.",
        "This is what choosing happiness actually looks like.",
        "Stay close to people who feel like sunshine.",
        "Life is too short not to celebrate the small wins.",
        "Here for good times, real smiles, and open roads.",
        "Let yourself be ridiculously happy about where you are.",
        "Sunlight on your face changes everything.",
        "Every great memory starts with saying yes to the moment.",
        "Grateful for the laughs that made my cheeks hurt.",
        "Keep your heart light and your plans spontaneous.",
        "Good vibes aren't luck. They're a daily choice.",
        "Make today a story you'll love telling later.",
        "Living in the moments I used to wish for.",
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
        "Mood doesn't decide the work. The standard does.",
        "Pain is temporary. Regret lasts forever.",
        "Train your mind to stay calm when everything gets heavy.",
        "Nobody is coming to save you. Good. Build it yourself.",
        "While they sleep on the dream, put in the shift.",
        "You don't rise to your goals. You fall to your discipline.",
        "Sweat in silence. Shine without saying a word.",
        "Hard days are just filters keeping the quitters out.",
        "Earn your rest before you ever ask for it.",
        "Consistency beats talent every time talent gets comfortable.",
        "Show up tired. Show up sore. Just show up.",
        "The person who never quits is impossible to beat.",
        "Lock in for one season and watch your whole bloodline shift.",
        "Sacrifice the weekend to own the decade.",
        "Don't talk about the grind. Let the scars and results speak.",
        "Pressure is a privilege reserved for people who refuse to fold.",
        "Keep pushing past the moment everyone else stops.",
        "Small daily reps turn into unbeatable momentum.",
        "Your excuses won't build the future you keep picturing.",
        "Respect is rented every morning and paid in effort.",
        "Stay hungry even after the first win.",
        "Fall seven times, adjust the form, stand up stronger.",
        "Built from discipline, not motivation.",
        "Do what hurts today so tomorrow feels effortless.",
        "Zero handouts. Every inch earned.",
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
        "New season. Sharper vision. Same quiet fire.",
        "Don't just exist in the frame. Direct the whole movie.",
        "Art is how you live when nobody is keeping score.",
        "Stay rare in a world obsessed with copying.",
        "Your taste changes the second you realize your worth.",
        "Quiet confidence enters the room before you do.",
        "Keep moving forward until the past looks unrecognizable.",
        "Live a story worth replaying.",
        "Every detour taught me where I actually belong.",
        "Elegance is discipline made visible.",
        "Less noise. More intention. Better results.",
        "Become the energy you keep waiting to meet.",
        "Time moves fast. Make every frame count.",
        "Not chasing trends. Building something timeless.",
        "Curate your days like they matter, because they do.",
        "The glow hits different when you're finally aligned.",
        "Keep your vision clear and your pace unhurried.",
        "Turn ordinary hours into unforgettable scenes.",
        "Growth looks quiet until the contrast becomes obvious.",
        "Some people wait for luck. Others design the moment.",
        "Hold the standard even when nobody is looking.",
        "This chapter is all about depth, clarity, and motion.",
        "Elevate your habits and your whole world edits itself.",
        "Stay grounded. Think bigger. Move cleanly.",
        "A better life starts with one bolder decision.",
    ],
}

# Compositional parts used ONLY if a user exhausts all 35+ curated quotes without Gemini API
_DYNAMIC_QUOTE_PARTS: Dict[str, Tuple[List[str], List[str]]] = {
    "luxury_money": (
        [
            "Stay quiet now.",
            "Keep stacking in silence.",
            "No shortcuts taken.",
            "Outgrow the old room.",
            "Protect the blueprint.",
            "Bet on your discipline.",
            "Earn every mile.",
            "Focus on the empire.",
            "Respect the process.",
            "Never rush the craft.",
        ],
        [
            "Let the lifestyle speak later.",
            "The results will introduce you.",
            "Freedom is worth every quiet night.",
            "Watch what one locked-in year builds.",
            "Average was never on the menu.",
            "Your future self is counting on it.",
            "Everything you prayed for is on the other side.",
            "The proof will outlast every doubt.",
            "New rooms require new habits.",
            "Make the vision undeniable.",
        ],
    ),
    "calm_environment": (
        [
            "Breathe deeper today.",
            "Step away from the noise.",
            "Choose stillness first.",
            "Slow the pace down.",
            "Let the moment settle.",
            "Unclench your mind.",
            "Follow the quiet light.",
            "Give your soul space.",
        ],
        [
            "Peace is already right in front of you.",
            "Nothing real needs to be rushed.",
            "Let nature reset your rhythm.",
            "Clarity always arrives in silence.",
            "Presence turns ordinary days into gold.",
            "Your calm is worth protecting.",
            "Soft hours heal what hurry breaks.",
            "Everything blooms in its own season.",
        ],
    ),
    "happy_vibes": (
        [
            "Soak up the sunlight.",
            "Keep laughing louder.",
            "Say yes to the detour.",
            "Stay close to good hearts.",
            "Dance through the ordinary.",
            "Chase warm horizons.",
            "Celebrate right where you are.",
            "Hold onto this feeling.",
        ],
        [
            "These are the days we'll talk about forever.",
            "Good energy always finds its way back.",
            "Joy grows wherever you choose to notice it.",
            "Life shines brighter when you stay present.",
            "Every smile rewrites the whole day.",
            "More memories, zero overthinking.",
            "Pure warmth needs no filter.",
            "Keep collecting moments that feel alive.",
        ],
    ),
    "hustle_grind": (
        [
            "Show up before sunrise.",
            "Keep your head down.",
            "Ignore the easy route.",
            "Respect the daily reps.",
            "Turn pressure into power.",
            "Stay steady under weight.",
            "Outlast every excuse.",
            "Earn the standard daily.",
        ],
        [
            "Discipline always collects its reward.",
            "Nobody can outwork relentless consistency.",
            "The tough season builds the unbreakable version.",
            "Quiet effort creates loud separation.",
            "Every rep moves the needle.",
            "Comfort never built anything iconic.",
            "Keep going until doubt goes silent.",
            "Your future depends on today's work.",
        ],
    ),
    "aesthetic_mix": (
        [
            "Move with intention.",
            "Keep the vision sharp.",
            "Choose timeless over loud.",
            "Elevate the daily standard.",
            "Stay true to the craft.",
            "Design the life you picture.",
            "Trust the quiet evolution.",
            "Own every single frame.",
        ],
        [
            "Watch the whole story shift.",
            "Clarity changes everything you attract.",
            "Greatness hides inside consistent details.",
            "Make this season unforgettable.",
            "Alignment feels effortless once you commit.",
            "Let your energy do the talking.",
            "Ordinary days become art when you care.",
            "Keep building something worth remembering.",
        ],
    ),
}


def _normalize_quote_key(text: str) -> str:
    """Canonical key for deduplicating quotes across past projects and current batch."""
    cleaned = re.sub(r"[^a-z0-9\s]+", "", (text or "").lower())
    return " ".join(cleaned.split())


def _generate_fresh_viral_quotes_via_gemini(
    *,
    vibe: str,
    custom_prompt: str,
    count: int,
    avoid_quotes: Sequence[str],
    shot_labels: Sequence[str],
    settings: Settings,
) -> List[str]:
    """
    Lightweight (~1.5s) text-only Gemini helper to write 100% original viral quotes
    whenever Vision didn't return enough non-repeating quotes.
    """
    api_key = settings.gemini_api_key.strip()
    if not api_key or count <= 0:
        return []

    avoid_sample = [q.strip() for q in avoid_quotes if q and q.strip()][:50]
    avoid_block = (
        "\nNEVER REPEAT OR PARAPHRASE ANY OF THESE ALREADY-USED QUOTES:\n"
        + "\n".join(f"- {q}" for q in avoid_sample)
        if avoid_sample
        else ""
    )
    scenes_hint = (
        f"\nSCENES IN THESE CLIPS: {', '.join(list(dict.fromkeys(shot_labels))[:18])}"
        if shot_labels
        else ""
    )
    focus_hint = f"\nUSER CUSTOM FOCUS: {custom_prompt}" if custom_prompt.strip() else ""

    prompt = f"""Write {count} COMPLETELY BRAND-NEW, ORIGINAL, punchy short-form viral video overlay quotes (5 to 13 words each) for the theme "{vibe}".{focus_hint}{scenes_hint}{avoid_block}

Rules:
- Every quote must be 100% unique, fresh, memorable, and scroll-stopping (TikTok / Instagram Reels style).
- Do NOT reuse clichés or anything similar to the already-used quotes list.
- Return STRICT JSON ONLY: {{"quotes": ["quote 1", "quote 2", ...]}}"""

    models_to_try: List[str] = []
    for m in (
        settings.gemini_model,
        settings.gemini_fallback_model,
        "gemini-3.5-flash-lite",
        "gemini-3.6-flash",
        "gemini-3.8-flash",
        "gemini-3.1-flash-lite",
        "gemini-flash-lite-latest",
    ):
        clean = (m or "").strip()
        if clean and clean not in models_to_try:
            models_to_try.append(clean)

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
        },
    }

    for round_idx in range(2):
        saw_transient = False
        for model_name in models_to_try:
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/"
                f"{model_name}:generateContent?key={api_key}"
            )
            try:
                with httpx.Client(timeout=18.0) as client:
                    res = client.post(url, json=payload)
                if res.status_code in (429, 503):
                    saw_transient = True
                    continue
                if res.status_code != 200:
                    continue
                body = res.json()
                text = (
                    body.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                )
                parsed = _parse_json_from_text(text)
                if parsed and isinstance(parsed.get("quotes"), list):
                    out = [str(q).strip() for q in parsed["quotes"] if str(q).strip()]
                    if out:
                        return out
            except Exception as exc:
                logger.warning("Gemini fresh quote generator (%s) failed: %s", model_name, exc)
        if not saw_transient or round_idx == 1:
            break
        time.sleep(3.0)

    return []


def _build_fresh_fallback_quote_pool(
    vibe: str,
    avoid_keys: Set[str],
    needed: int,
) -> List[str]:
    """
    Returns a freshly shuffled pool of guaranteed unused quotes for `vibe`.
    If all 35+ curated quotes have already been used in past projects, seamlessly
    generates unique natural two-sentence combinations so quotes never repeat.
    """
    rng = random.SystemRandom()
    curated = list(FALLBACK_VIRAL_QUOTES.get(vibe, FALLBACK_VIRAL_QUOTES["aesthetic_mix"]))
    rng.shuffle(curated)

    pool: List[str] = []
    local_seen = set(avoid_keys)
    for q in curated:
        k = _normalize_quote_key(q)
        if k and k not in local_seen:
            pool.append(q)
            local_seen.add(k)

    if len(pool) < needed:
        openers, closers = _DYNAMIC_QUOTE_PARTS.get(vibe, _DYNAMIC_QUOTE_PARTS["aesthetic_mix"])
        combos = [f"{op} {cl}" for op in openers for cl in closers]
        rng.shuffle(combos)
        for q in combos:
            k = _normalize_quote_key(q)
            if k and k not in local_seen:
                pool.append(q)
                local_seen.add(k)
                if len(pool) >= needed + 10:
                    break

    # Final safety fallback only if 200+ unique quotes were all used
    if len(pool) < needed:
        rng.shuffle(curated)
        pool.extend(curated)

    return pool

VIBE_VISION_DESCRIPTIONS: Dict[str, str] = {
    "luxury_money": (
        "LUXURY & MONEY B-ROLL ONLY: supercars, sports cars, Ferrari, Lamborghini, Rolls-Royce, Porsche, "
        "car interiors/steering wheels, luxury watches, jewelry, cash/money, yachts, private jets, helicopters, "
        "penthouses, infinity pools, exotic villas, luxury hotels, upscale restaurants, designer fashion, "
        "night city skylines, confident main-character lifestyle shots. "
        "STRICTLY REJECT: boring indoor talking-to-camera vlog closeups, podcast desks, YouTube subscribe end-screens, "
        "text/chart slides, black frames, or plain hallways."
    ),
    "calm_environment": (
        "CALM & SERENE ENVIRONMENT ONLY: nature, ocean waves, beaches, sunsets, sunrises, mountains, forests, "
        "trees, peaceful skies, rain, lakes, waterfalls, cozy coffee/morning light, scenic architecture, tranquil views. "
        "STRICTLY REJECT: loud talking heads, crowded indoor rooms, text graphics, YouTube end-screens, or blurry shots."
    ),
    "happy_vibes": (
        "HAPPY & GOOD VIBES ONLY: genuine big smiles, laughter, friends hanging out, sunny beaches, road trips, "
        "travel adventures, dancing, celebrations, golden sunlight, joyful energetic moments. "
        "STRICTLY REJECT: gloomy dark indoor monologues, text screens, YouTube end-screens, or sad/neutral faces."
    ),
    "hustle_grind": (
        "HUSTLE & GRIND ONLY: workouts, gym lifting, running, training, boxing, late-night coding/desk setups, "
        "neon monitors, studying/working intently, dark moody cinematic focus, early-morning discipline. "
        "STRICTLY REJECT: casual lounging, YouTube subscribe end-screens, blank title cards, or off-topic chatter."
    ),
    "aesthetic_mix": (
        "VISUALLY CINEMATIC AESTHETIC B-ROLL: striking lighting, sharp composition, dynamic scenes, cars, travel, "
        "architecture, nature, lifestyle highlights. STRICTLY REJECT: YouTube end-screens, text slides, or plain talking-head walls."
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
    stream_url: Optional[str] = None
    audio_stream_url: Optional[str] = None
    user_agent: str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    storyboard: Optional[Dict[str, Any]] = None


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
    face_area_ratio: float
    cv_vibe_score: float
    thumb_bgr: np.ndarray
    tiny_gray: np.ndarray  # 16x16 perceptual fingerprint to reject near-duplicate frames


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
) -> Tuple[float, float, bool, float]:
    """
    Finds the best normalized (x, y) focus center in [0.0..1.0] for smart cropping
    plus (has_face, face_area_ratio):
      1. Largest/highest-confidence face via YuNet (biased slightly above chin)
      2. Fallback: Sobel gradient/saliency center of mass so cars, watches,
         buildings, laptops, and scenery remain centered.
    """
    h, w = frame_bgr.shape[:2]
    if h <= 0 or w <= 0:
        return (0.5, 0.45, False, 0.0)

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
                face_area_ratio = float(best[2] * best[3]) / float(max(1, sw * sh))
                fx = (float(best[0]) + float(best[2]) * 0.5) / float(sw)
                fy = (float(best[1]) + float(best[3]) * 0.45) / float(sh)
                return (
                    max(0.15, min(0.85, fx)),
                    max(0.15, min(0.75, fy)),
                    True,
                    face_area_ratio,
                )
        except Exception:
            pass

    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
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
        cx = 0.72 * cx + 0.28 * 0.5
        cy = 0.72 * cy + 0.28 * 0.48
        return (
            max(0.18, min(0.82, cx)),
            max(0.18, min(0.78, cy)),
            False,
            0.0,
        )

    return (0.5, 0.48, False, 0.0)


def _compute_frame_metrics(
    frame_bgr: np.ndarray,
    prev_bgr: Optional[np.ndarray],
) -> Tuple[Dict[str, float], np.ndarray]:
    """Computes fast visual aesthetics metrics + 16x16 perceptual fingerprint."""
    small = cv2.resize(frame_bgr, (240, 135), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    tiny_gray = cv2.resize(gray, (16, 16), interpolation=cv2.INTER_AREA)

    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    brightness = float(gray.mean())
    contrast = float(gray.std())
    saturation = float(hsv[:, :, 1].mean())
    # Detect flat graphic/title-card/end-screen frames (huge ratio of identical dark/light pixels)
    dark_frac = float((gray < 18).mean())
    bright_frac = float((gray > 240).mean())

    b_mean = float(small[:, :, 0].mean())
    r_mean = float(small[:, :, 2].mean())
    warmth = r_mean - b_mean

    motion = 12.0
    if prev_bgr is not None:
        prev_small = cv2.resize(prev_bgr, (240, 135), interpolation=cv2.INTER_AREA)
        prev_gray = cv2.cvtColor(prev_small, cv2.COLOR_BGR2GRAY)
        motion = float(cv2.absdiff(gray, prev_gray).mean())

    return (
        {
            "sharpness": sharpness,
            "brightness": brightness,
            "contrast": contrast,
            "saturation": saturation,
            "warmth": warmth,
            "motion": motion,
            "dark_frac": dark_frac,
            "bright_frac": bright_frac,
        },
        tiny_gray,
    )


def _score_candidate_for_vibe(
    metrics: Dict[str, float],
    has_face: bool,
    face_area_ratio: float,
    vibe: str,
) -> float:
    """Heuristic visual quality & vibe-fit score in [0..100]."""
    sharpness = metrics["sharpness"]
    brightness = metrics["brightness"]
    contrast = metrics["contrast"]
    saturation = metrics["saturation"]
    warmth = metrics["warmth"]
    motion = metrics["motion"]
    dark_frac = metrics["dark_frac"]
    bright_frac = metrics["bright_frac"]

    # Reject near-black, blown-out, static graphic/title cards, or frozen end-screens
    if (
        brightness < 22.0
        or brightness > 238.0
        or contrast < 14.0
        or dark_frac > 0.55
        or bright_frac > 0.65
    ):
        return 3.0

    # Cap Laplacian variance so sharp graphic text boxes don't beat real cinematic footage
    sharp_norm = min(1.0, math.log1p(min(800.0, max(0.0, sharpness))) / 6.7)
    contrast_norm = min(1.0, contrast / 68.0)
    sat_norm = min(1.0, saturation / 135.0)
    exp_norm = max(0.0, 1.0 - abs(brightness - 118.0) / 115.0)
    # Penalize completely frozen frames (< 1.5 diff = static title card / end-screen)
    if motion < 1.5:
        motion_norm = 0.1
    else:
        motion_norm = max(0.2, 1.0 - abs(motion - 16.0) / 38.0)
    warm_norm = max(0.0, min(1.0, (warmth + 30.0) / 70.0))

    # For luxury & calm themes, penalize giant talking-head vlog closeups (prefer B-roll & wide lifestyle!)
    talking_head_penalty = 0.0
    if has_face and face_area_ratio > 0.14 and vibe in ("luxury_money", "calm_environment"):
        talking_head_penalty = 18.0
    elif has_face and face_area_ratio > 0.08 and vibe == "calm_environment":
        talking_head_penalty = 12.0

    if vibe == "luxury_money":
        score = (
            26.0 * sharp_norm
            + 24.0 * contrast_norm
            + 20.0 * sat_norm
            + 20.0 * motion_norm
            + 10.0 * exp_norm
            - talking_head_penalty
        )
    elif vibe == "calm_environment":
        calm_motion = 0.15 if motion < 1.0 else max(0.25, 1.0 - abs(motion - 8.0) / 28.0)
        score = (
            24.0 * sharp_norm
            + 26.0 * sat_norm
            + 22.0 * exp_norm
            + 18.0 * calm_motion
            + 10.0 * contrast_norm
            - talking_head_penalty
        )
    elif vibe == "happy_vibes":
        bright_bonus = max(0.0, min(1.0, (brightness - 55.0) / 110.0))
        score = (
            20.0 * sharp_norm
            + 24.0 * sat_norm
            + 18.0 * warm_norm
            + 14.0 * bright_bonus
            + 14.0 * motion_norm
            + (10.0 if has_face else 2.0)
        )
    elif vibe == "hustle_grind":
        moody_bonus = max(0.0, 1.0 - abs(brightness - 88.0) / 95.0)
        score = (
            24.0 * sharp_norm
            + 26.0 * contrast_norm
            + 18.0 * moody_bonus
            + 22.0 * motion_norm
            + (10.0 if has_face and face_area_ratio < 0.18 else 5.0)
        )
    else:
        score = (
            26.0 * sharp_norm
            + 22.0 * contrast_norm
            + 20.0 * sat_norm
            + 20.0 * motion_norm
            + 12.0 * exp_norm
            - (talking_head_penalty * 0.5)
        )

    return round(max(1.0, min(99.0, score)), 2)


def _is_visually_similar(a: np.ndarray, b: np.ndarray, threshold: float = 11.5) -> bool:
    """Returns True if two 16x16 grayscale thumbnails represent the same static shot/room."""
    return float(cv2.absdiff(a, b).mean()) < threshold


def extract_candidate_shots(
    sources: Sequence[SourceVideoInput],
    vibe: str,
    pacing: str,
    max_candidates: int = 96,
) -> List[CandidateShot]:
    """
    Scans EVERY source video IN PARALLEL across its usable timeline (skipping
    YouTube intros and subscribe end-screens) using single-seek sampling,
    perceptual visual deduplication, and deferred YuNet face centering on only
    kept frames for 5x faster scanning.
    """
    if not sources:
        return []

    min_shot, max_shot = PACING_SHOT_DURATION.get(pacing, (1.6, 2.3))
    nominal_shot = round((min_shot + max_shot) * 0.5, 2)

    # Smart per-video probe budget (rich enough for 168 unique scenes across 10 clips!)
    per_video_budget = max(18, int(math.ceil(max_candidates * 1.35 / max(1, len(sources)))))
    per_video_budget = min(64, per_video_budget)

    def _scan_from_storyboard(src: SourceVideoInput) -> List[CandidateShot]:
        """
        Ultra-fast zero-download YouTube scanner (~1-2s for a 42-minute video!):
        Fetches evenly spaced YouTube storyboard sprite JPEGs (~43 KB each),
        slices individual 320x180 keyframes with exact timestamps, filters out
        intros/end-screens & duplicate frames, and refines face focus centers.
        """
        sb = src.storyboard
        if not sb or not isinstance(sb.get("fragments"), list) or not sb["fragments"]:
            return []

        fragments = sb["fragments"]
        rows = max(1, int(sb.get("rows") or 3))
        cols = max(1, int(sb.get("columns") or 3))
        cells_per_frag = rows * cols
        duration = float(src.duration_seconds or 0.0)
        if duration <= 1.0:
            duration = sum(float(fr.get("duration") or 0.0) for fr in fragments)
        if duration <= 1.0:
            return []

        # Compute time range of every fragment
        frag_windows: List[Tuple[int, str, float, float]] = []
        cursor_t = 0.0
        for f_idx, fr in enumerate(fragments):
            f_dur = float(fr.get("duration") or 0.0)
            if f_dur <= 0.0:
                f_dur = duration / float(max(1, len(fragments)))
            f_url = str(fr.get("url") or "").strip()
            if f_url:
                frag_windows.append((f_idx, f_url, cursor_t, min(duration, cursor_t + f_dur)))
            cursor_t += f_dur

        if not frag_windows:
            return []

        if duration >= 60.0:
            start_margin = min(15.0, max(4.0, duration * 0.03))
            end_margin = min(45.0, max(22.0, duration * 0.06))
        elif duration >= 25.0:
            start_margin = 1.5
            end_margin = min(6.0, duration * 0.12)
        else:
            start_margin = 0.3
            end_margin = 0.3

        usable_end = max(start_margin + 1.0, duration - end_margin)
        usable_frags = [
            fw for fw in frag_windows if fw[3] > start_margin and fw[2] < usable_end
        ]
        if not usable_frags:
            usable_frags = frag_windows

        # Pick up to 12 evenly spaced sprite sheets (~500 KB total -> 100+ crisp frames!)
        max_sheets = min(len(usable_frags), max(5, int(math.ceil(per_video_budget / float(max(1, cells_per_frag)))) + 2))
        max_sheets = min(max_sheets, 12)
        if len(usable_frags) > max_sheets:
            indices = [int(round(x)) for x in np.linspace(0, len(usable_frags) - 1, num=max_sheets)]
            chosen_frags = [usable_frags[i] for i in dict.fromkeys(indices)]
        else:
            chosen_frags = usable_frags

        # Determine true per-cell step from full-sized fragments so partial final
        # sprite sheets (which pad unused trailing cells with solid black!) never get scanned.
        full_frag_durs = sorted(
            [fw[3] - fw[2] for fw in frag_windows[:-1] if (fw[3] - fw[2]) > 0.5]
        )
        if full_frag_durs:
            nominal_cell_step = full_frag_durs[len(full_frag_durs) // 2] / float(cells_per_frag)
        else:
            nominal_cell_step = max(0.5, duration / float(max(1, len(frag_windows) * cells_per_frag)))

        def _fetch_sprite(fw: Tuple[int, str, float, float]) -> Tuple[Tuple[int, str, float, float], Optional[np.ndarray]]:
            try:
                with httpx.Client(timeout=12.0, follow_redirects=True) as client:
                    r = client.get(fw[1], headers={"User-Agent": src.user_agent})
                if r.status_code != 200 or not r.content:
                    return (fw, None)
                arr = np.frombuffer(r.content, dtype=np.uint8)
                img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                return (fw, img)
            except Exception as exc:
                logger.warning("Storyboard fetch failed for %s: %s", src.filename, exc)
                return (fw, None)

        with ThreadPoolExecutor(max_workers=min(6, len(chosen_frags))) as sb_pool:
            fetched = list(sb_pool.map(_fetch_sprite, chosen_frags))

        shot_len = min(nominal_shot, max(0.8, duration * 0.85))
        video_candidates: List[CandidateShot] = []

        for (f_idx, _f_url, f_start, f_end), sprite in fetched:
            if sprite is None or sprite.size == 0:
                continue
            sh, sw = sprite.shape[:2]
            cell_h = sh // rows
            cell_w = sw // cols
            if cell_h < 30 or cell_w < 40:
                continue
            f_span = max(0.5, f_end - f_start)
            valid_cells = min(cells_per_frag, max(1, int(round(f_span / max(0.1, nominal_cell_step)))))
            cell_step = f_span / float(valid_cells)

            for cell_i in range(valid_cells):
                mid = f_start + (cell_i + 0.5) * cell_step
                if mid < start_margin or mid > usable_end:
                    continue
                r_idx = cell_i // cols
                c_idx = cell_i % cols
                cell_bgr = sprite[r_idx * cell_h : (r_idx + 1) * cell_h, c_idx * cell_w : (c_idx + 1) * cell_w]
                if cell_bgr.size == 0:
                    continue

                metrics, tiny_gray = _compute_frame_metrics(cell_bgr, None)
                fx, fy, has_face, face_ratio = _detect_focus_point(cell_bgr, yunet=None)
                score = _score_candidate_for_vibe(metrics, has_face, face_ratio, vibe)
                if score <= 5.0:
                    continue

                st = max(0.0, min(duration - shot_len, mid - shot_len * 0.5))
                ed = min(duration, st + shot_len)
                thumb = cv2.resize(cell_bgr, (240, 144), interpolation=cv2.INTER_AREA)
                video_candidates.append(
                    CandidateShot(
                        shot_id="",
                        source_index=src.source_index,
                        source_path=src.path,
                        source_filename=src.filename,
                        start_time=round(st, 3),
                        end_time=round(ed, 3),
                        mid_time=round(mid, 3),
                        width=src.width or 1280,
                        height=src.height or 720,
                        fps=src.fps or 30.0,
                        focus_x=fx,
                        focus_y=fy,
                        sharpness=metrics["sharpness"],
                        brightness=metrics["brightness"],
                        saturation=metrics["saturation"],
                        contrast=metrics["contrast"],
                        motion=metrics["motion"],
                        warmth=metrics["warmth"],
                        has_face=has_face,
                        face_area_ratio=face_ratio,
                        cv_vibe_score=score,
                        thumb_bgr=thumb,
                        tiny_gray=tiny_gray,
                    )
                )

        if not video_candidates:
            return []

        video_candidates.sort(key=lambda c: c.cv_vibe_score, reverse=True)
        deduped: List[CandidateShot] = []
        min_gap = max(6.0, shot_len * 3.2) if duration >= 120.0 else max(2.2, shot_len * 1.4)
        for cand in video_candidates:
            if any(abs(cand.mid_time - kept.mid_time) < min_gap for kept in deduped):
                continue
            if any(_is_visually_similar(cand.tiny_gray, kept.tiny_gray, threshold=11.5) for kept in deduped):
                continue
            deduped.append(cand)
            if len(deduped) >= per_video_budget:
                break

        yunet = _load_yunet_detector()
        if yunet is not None:
            for cand in deduped:
                fx, fy, has_face, face_ratio = _detect_focus_point(cand.thumb_bgr, yunet)
                if has_face:
                    cand.focus_x = fx
                    cand.focus_y = fy
                    cand.has_face = True
                    cand.face_area_ratio = face_ratio

        deduped.sort(key=lambda c: c.mid_time)
        logger.info(
            "Storyboard scanner extracted %d distinct scenes from %s (%.0fs) with ZERO video download",
            len(deduped),
            src.filename,
            duration,
        )
        return deduped

    def _scan_single_source(src: SourceVideoInput) -> List[CandidateShot]:
        if src.storyboard:
            sb_shots = _scan_from_storyboard(src)
            if sb_shots:
                return sb_shots
        if not src.path or not src.path.exists():
            return []
        cap = cv2.VideoCapture(str(src.path))
        if not cap.isOpened():
            logger.warning("Viral montage: unable to open source video %s", src.path)
            return []

        try:
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
            if fps <= 1.0 or fps > 120.0:
                fps = 30.0
            frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
            width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
            height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
            duration = frame_count / fps if frame_count > 0 else float(src.duration_seconds or 0.0)
            if duration <= 0.6 or width <= 0 or height <= 0:
                return []

            src.duration_seconds = duration
            src.width = width
            src.height = height
            src.fps = fps

            shot_len = min(nominal_shot, max(0.8, duration * 0.85))
            usable_span = max(0.0, duration - shot_len)

            if usable_span <= 0.5:
                sample_starts = [0.0]
            else:
                if duration >= 60.0:
                    start_margin = min(15.0, max(4.0, duration * 0.03))
                    end_margin = min(45.0, max(22.0, duration * 0.06))
                elif duration >= 25.0:
                    start_margin = 1.5
                    end_margin = min(6.0, duration * 0.12)
                else:
                    start_margin = min(0.3, usable_span * 0.04)
                    end_margin = min(0.3, usable_span * 0.04)

                span_start = min(start_margin, usable_span * 0.25)
                span_end = max(span_start + 0.5, usable_span - end_margin)
                effective_span = max(0.5, span_end - span_start)

                max_non_overlap = max(2, int(effective_span / max(1.8, shot_len * 1.15)))
                n_samples = max(2, min(per_video_budget, max_non_overlap))
                sample_starts = [
                    float(t) for t in np.linspace(span_start, span_end, num=n_samples)
                ]

            video_candidates: List[CandidateShot] = []
            for st in sample_starts:
                ed = min(duration, st + shot_len)
                mid = st + (ed - st) * 0.5

                # SINGLE H.264 seek (2x faster than double-seeking) + lightweight grab for motion delta
                cap.set(cv2.CAP_PROP_POS_MSEC, mid * 1000.0)
                ok_mid, mid_frame = cap.read()
                if not ok_mid or mid_frame is None:
                    continue

                next_frame = None
                for _ in range(4):
                    if not cap.grab():
                        break
                ok_next, nf = cap.retrieve()
                if ok_next and nf is not None:
                    next_frame = nf

                metrics, tiny_gray = _compute_frame_metrics(mid_frame, next_frame)
                # Fast Sobel saliency focus during initial scan (YuNet runs only on kept frames!)
                fx, fy, has_face, face_ratio = _detect_focus_point(mid_frame, yunet=None)
                score = _score_candidate_for_vibe(metrics, has_face, face_ratio, vibe)
                if score <= 5.0:
                    continue

                thumb = cv2.resize(mid_frame, (240, 144), interpolation=cv2.INTER_AREA)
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
                        face_area_ratio=face_ratio,
                        cv_vibe_score=score,
                        thumb_bgr=thumb,
                        tiny_gray=tiny_gray,
                    )
                )

            # Deduplicate temporally AND visually
            video_candidates.sort(key=lambda c: c.cv_vibe_score, reverse=True)
            deduped: List[CandidateShot] = []
            min_gap = max(2.2, shot_len * 1.4)
            if duration >= 120.0:
                min_gap = max(4.5, shot_len * 2.4)

            for cand in video_candidates:
                if any(abs(cand.mid_time - kept.mid_time) < min_gap for kept in deduped):
                    continue
                if any(_is_visually_similar(cand.tiny_gray, kept.tiny_gray, threshold=9.0) for kept in deduped):
                    continue
                deduped.append(cand)

            if len(deduped) < 4 and len(video_candidates) > len(deduped):
                for cand in video_candidates:
                    if cand in deduped:
                        continue
                    if any(abs(cand.mid_time - kept.mid_time) < max(1.6, shot_len * 1.05) for kept in deduped):
                        continue
                    deduped.append(cand)
                    if len(deduped) >= 8:
                        break

            # Run YuNet face focus refinement ONLY on the kept deduplicated thumbnails (ultra fast!)
            yunet = _load_yunet_detector()
            if yunet is not None:
                for cand in deduped:
                    fx, fy, has_face, face_ratio = _detect_focus_point(cand.thumb_bgr, yunet)
                    if has_face:
                        cand.focus_x = fx
                        cand.focus_y = fy
                        cand.has_face = True
                        cand.face_area_ratio = face_ratio

            deduped.sort(key=lambda c: c.mid_time)
            return deduped
        finally:
            cap.release()

    if len(sources) == 1:
        per_video_raw = [_scan_single_source(sources[0])]
    else:
        with ThreadPoolExecutor(max_workers=min(4, len(sources))) as pool:
            per_video_raw = list(pool.map(_scan_single_source, sources))

    # Round-robin pick across ALL videos so every video contributes evenly to the pool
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

    # Assign clean sequential IDs S01..S99 or S001..S144
    pad = 3 if len(selected) >= 100 else 2
    for idx, cand in enumerate(selected, start=1):
        cand.shot_id = f"S{idx:0{pad}d}"

    logger.info(
        "Viral montage analyzer extracted %d distinct candidate shots across %d video(s) for vibe=%s",
        len(selected),
        len(sources),
        vibe,
    )
    return selected


def build_contact_sheets(
    candidates: Sequence[CandidateShot],
    work_dir: Path,
    tiles_per_sheet: int = 36,
    cols: int = 6,
) -> List[Path]:
    """
    Renders 1..N crisp contact-sheet JPEGs (up to 36 tiles per sheet at 280x168)
    so Gemini Vision can visually inspect 90-108+ candidate scenes cleanly.
    """
    if not candidates:
        raise ValueError("Cannot build contact sheet from empty candidate list.")

    tile_w, tile_h = 240, 144
    sheet_paths: List[Path] = []
    total_sheets = int(math.ceil(len(candidates) / float(tiles_per_sheet)))

    for sheet_idx in range(total_sheets):
        chunk = candidates[sheet_idx * tiles_per_sheet : (sheet_idx + 1) * tiles_per_sheet]
        rows = int(math.ceil(len(chunk) / float(cols)))
        sheet = np.zeros((rows * tile_h, cols * tile_w, 3), dtype=np.uint8)

        for idx, cand in enumerate(chunk):
            r = idx // cols
            c = idx % cols
            y0, x0 = r * tile_h, c * tile_w
            tile = cand.thumb_bgr.copy()
            if tile.shape[0] != tile_h or tile.shape[1] != tile_w:
                tile = cv2.resize(tile, (tile_w, tile_h), interpolation=cv2.INTER_AREA)

            mins = int(cand.mid_time // 60)
            secs = int(cand.mid_time % 60)
            label = f"{cand.shot_id} V{cand.source_index + 1} {mins}:{secs:02d}"
            cv2.rectangle(tile, (4, 4), (170, 26), (10, 10, 14), -1)
            cv2.rectangle(tile, (4, 4), (170, 26), (255, 255, 255), 1)
            cv2.putText(
                tile,
                label,
                (8, 20),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.48,
                (255, 255, 255),
                1,
                cv2.LINE_AA,
            )
            sheet[y0 : y0 + tile_h, x0 : x0 + tile_w] = tile

        out_path = work_dir / f"viral_montage_sheet_{sheet_idx + 1}.jpg"
        cv2.imwrite(str(out_path), sheet, [int(cv2.IMWRITE_JPEG_QUALITY), 78])
        sheet_paths.append(out_path)

    return sheet_paths


def build_contact_sheet(
    candidates: Sequence[CandidateShot],
    output_path: Path,
    cols: int = 6,
) -> Path:
    """Backward-compatible single contact sheet helper."""
    sheets = build_contact_sheets(candidates, output_path.parent, tiles_per_sheet=len(candidates), cols=cols)
    if sheets and sheets[0] != output_path:
        sheets[0].replace(output_path)
    return output_path


def _parse_json_from_text(raw: str) -> Optional[Dict[str, Any]]:
    text = raw.strip()
    if not text:
        return None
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
    sheet_paths: Sequence[Path],
    candidates: Sequence[CandidateShot],
    vibe: str,
    custom_prompt: str,
    num_clips: int,
    target_duration: float,
    pacing: str,
    custom_quotes: Sequence[str],
    settings: Settings,
    avoid_quotes: Sequence[str] = (),
) -> Optional[Dict[str, Any]]:
    """
    Calls Gemini Vision REST API with ALL candidate contact sheets so Gemini
    visually inspects every moment, filters strictly for the user's target theme,
    scores all on-theme shots, and builds N completely non-overlapping montages.
    """
    api_key = settings.gemini_api_key.strip()
    if not api_key:
        logger.warning(
            "GEMINI_API_KEY is not set on worker — skipping Gemini Vision and using OpenCV fallback."
        )
        return None

    min_shot, max_shot = PACING_SHOT_DURATION.get(pacing, (1.6, 2.3))
    avg_shot = (min_shot + max_shot) * 0.5
    shots_per_clip = max(5, min(14, int(round(target_duration / avg_shot))))

    vibe_desc = VIBE_VISION_DESCRIPTIONS.get(vibe, VIBE_VISION_DESCRIPTIONS["aesthetic_mix"])
    video_names = sorted({(c.source_index + 1, c.source_filename) for c in candidates})
    video_list_str = "\n".join(f"- V{i}: {name}" for i, name in video_names)

    user_quotes_note = ""
    if custom_quotes:
        quoted = "; ".join(f'Clip {i + 1}: "{q}"' for i, q in enumerate(custom_quotes))
        user_quotes_note = (
            f"\nUSER CUSTOM OVERLAY QUOTES (use verbatim for corresponding clips): {quoted}"
        )

    custom_focus_note = (
        f"\nUSER EXTRA VISUAL FOCUS: {custom_prompt}" if custom_prompt.strip() else ""
    )

    avoid_list = [q.strip() for q in avoid_quotes if q and q.strip()][:40]
    avoid_quotes_note = (
        "\nPREVIOUSLY USED QUOTES (STRICTLY DO NOT REUSE OR PARAPHRASE ANY OF THESE):\n"
        + "\n".join(f"- {q}" for q in avoid_list)
        if avoid_list
        else ""
    )

    first_id = candidates[0].shot_id
    last_id = candidates[-1].shot_id

    prompt = f"""You are an elite viral short-form video editor inspecting {len(candidates)} candidate frames (labeled {first_id}..{last_id}) across {len(sheet_paths)} contact sheet image(s) extracted from these source videos:
{video_list_str}

TARGET THEME / VIBE: {vibe}
VISUAL CRITERIA: {vibe_desc}{custom_focus_note}{user_quotes_note}{avoid_quotes_note}

CRITICAL RULES (MUST FOLLOW 100%):
1. LOOK AT EVERY TILE IMAGE CAREFULLY. Identify ALL tiles that genuinely match the theme "{vibe}".
   - Give each matching tile a `theme_score` from 1 to 10 (10 = iconic textbook match like a supercar/yacht/watch/cash for luxury_money, or breathtaking sunset/ocean/forest for calm_environment; 1-4 = off-theme talking head / plain room / YouTube end-screen / text slide -> EXCLUDE these!).
   - Write an accurate 2-5 word visual `label` describing what is ACTUALLY visible in that tile (e.g. "Red Ferrari exterior", "Gold Rolex close-up", "St Barths yacht view").
2. Build EXACTLY {num_clips} completely UNIQUE montage plans of ~{int(target_duration)}s ({shots_per_clip} shots each).
3. ZERO DUPLICATES INSIDE A CLIP: NEVER use the same `shot_id` more than once inside a single montage!
4. ZERO RECYCLED CLIPS ACROSS THE BATCH: Give each of the {num_clips} montages a DIFFERENT set of `shot_id`s from the other montages whenever enough matching shots exist! Mix shots from different videos (V1, V2, V3...) inside every montage.
5. Write a BRAND-NEW, 100% ORIGINAL punchy viral overlay quote (5 to 14 words) for EACH montage matching the theme. Every clip MUST have a distinct fresh quote that has NEVER been used in past clips!

Return STRICT JSON ONLY:
{{
  "matching_shots": [
    {{"shot_id": "{first_id}", "theme_score": 9, "label": "Short real visual description"}}
  ],
  "montages": [
    {{
      "overlay_quote": "Short punchy viral hook line",
      "score": 95,
      "reason": "1 sentence describing the exact theme-matched visuals captured across the videos",
      "shots": [
        {{"shot_id": "{first_id}", "duration": {avg_shot:.2f}, "label": "Short real visual description"}}
      ]
    }}
  ]
}}"""

    parts: List[Dict[str, Any]] = [{"text": prompt}]
    for sp in sheet_paths:
        img_b64 = base64.b64encode(sp.read_bytes()).decode("ascii")
        parts.append(
            {
                "inline_data": {
                    "mime_type": "image/jpeg",
                    "data": img_b64,
                }
            }
        )

    models_to_try: List[str] = []
    for m in (
        settings.gemini_model,
        settings.gemini_fallback_model,
        "gemini-3.5-flash-lite",
        "gemini-3.6-flash",
        "gemini-3.8-flash",
        "gemini-3.1-flash-lite",
        "gemini-flash-lite-latest",
        "gemini-flash-latest",
    ):
        clean = (m or "").strip()
        if clean and clean not in models_to_try:
            models_to_try.append(clean)

    payload = {
        "contents": [{"parts": parts}],
        "generationConfig": {
            "responseMimeType": "application/json",
        },
    }

    for round_idx in range(2):
        saw_transient = False
        for model_name in models_to_try:
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/"
                f"{model_name}:generateContent?key={api_key}"
            )
            try:
                with httpx.Client(timeout=45.0) as client:
                    res = client.post(url, json=payload)
                if res.status_code != 200:
                    if res.status_code in (429, 503):
                        saw_transient = True
                    logger.warning(
                        "Gemini Vision planner (%s) returned HTTP %d: %s",
                        model_name,
                        res.status_code,
                        res.text[:260],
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
                if parsed and (
                    (isinstance(parsed.get("montages"), list) and parsed["montages"])
                    or (isinstance(parsed.get("matching_shots"), list) and parsed["matching_shots"])
                ):
                    logger.info(
                        "Gemini Vision (%s) succeeded: %d theme-matched shots, %d planned montage(s).",
                        model_name,
                        len(parsed.get("matching_shots") or []),
                        len(parsed.get("montages") or []),
                    )
                    return parsed
            except Exception as exc:
                logger.warning("Gemini Vision planner (%s) failed: %s", model_name, exc)
        if not saw_transient or round_idx == 1:
            break
        time.sleep(3.5)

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
        desired = max(0.90, min(4.5, round(shot.duration * scale, 3)))
        # Keep shots safely away from YouTube outro/black fade-out end-screens
        safe_end = max(desired, src_dur - (12.0 if src_dur >= 60.0 else 0.5))
        mid = (shot.start_time + shot.end_time) * 0.5
        st = max(0.0, mid - desired * 0.5)
        # IMPORTANT: compare `st + desired > safe_end` directly (NEVER `ed - st < desired`,
        # which misfires on IEEE-754 float64 rounding errors for large timestamps and
        # would teleport interior shots onto the end-of-video black screen!).
        if st + desired > safe_end:
            st = max(0.0, safe_end - desired)
        ed = min(safe_end, st + desired)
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
    avoid_quotes: Sequence[str] = (),
) -> List[MontagePlan]:
    """
    Produces `num_clips` completely distinct ~`target_duration`-second MontagePlan
    objects with:
      - Multi-sheet Gemini Vision theme scoring & visual labels
      - STRICT zero duplicate shots inside any single clip
      - STRICT batch-wide diversity (unused theme-matched shots prioritized so
        5 or 10 clips don't recycle the same sequence!)
    """
    if not candidates:
        raise RuntimeError("No usable video frames were found across the source videos.")

    cand_map: Dict[str, CandidateShot] = {c.shot_id.upper(): c for c in candidates}
    sources_by_idx: Dict[int, SourceVideoInput] = {s.source_index: s for s in sources}
    min_shot, max_shot = PACING_SHOT_DURATION.get(pacing, (1.6, 2.3))
    avg_shot = (min_shot + max_shot) * 0.5
    desired_shot_count = max(5, min(14, int(round(target_duration / avg_shot))))

    ai_result: Optional[Dict[str, Any]] = None
    try:
        sheet_paths = build_contact_sheets(candidates, work_dir, tiles_per_sheet=36, cols=6)
        ai_result = _call_gemini_vision_planner(
            sheet_paths=sheet_paths,
            candidates=candidates,
            vibe=vibe,
            custom_prompt=custom_prompt,
            num_clips=num_clips,
            target_duration=target_duration,
            pacing=pacing,
            custom_quotes=custom_quotes,
            settings=settings,
            avoid_quotes=avoid_quotes,
        )
    except Exception as exc:
        logger.warning("Contact sheet / Gemini Vision planning failed, using CV fallback: %s", exc)

    # Extract Gemini's per-shot theme scores & real visual descriptions
    ai_theme_scores: Dict[str, float] = {}
    ai_labels: Dict[str, str] = {}
    ai_montages: List[Dict[str, Any]] = []

    if isinstance(ai_result, dict):
        for item in ai_result.get("matching_shots") or []:
            if not isinstance(item, dict):
                continue
            sid = str(item.get("shot_id") or "").strip().upper()
            if sid in cand_map:
                t_score = float(item.get("theme_score") or 7.0)
                ai_theme_scores[sid] = max(0.0, min(10.0, t_score))
                lbl = str(item.get("label") or "").strip()[:60]
                if lbl:
                    ai_labels[sid] = lbl

        raw_m = ai_result.get("montages")
        if isinstance(raw_m, list):
            ai_montages = [m for m in raw_m if isinstance(m, dict)]
            for m in ai_montages:
                for s_item in m.get("shots") or []:
                    if not isinstance(s_item, dict):
                        continue
                    sid = str(s_item.get("shot_id") or "").strip().upper()
                    if sid in cand_map:
                        ai_theme_scores.setdefault(sid, 8.0)
                        lbl = str(s_item.get("label") or "").strip()[:60]
                        if lbl and sid not in ai_labels:
                            ai_labels[sid] = lbl

    # Build master ranked pool: Gemini theme-matched shots FIRST (highest theme_score),
    # then CV-scored fallback shots only if needed to meet requested unique count.
    if ai_theme_scores:
        strong_ai_ids = [sid for sid, sc in ai_theme_scores.items() if sc >= 5.5]
        strong_ai_cands = sorted(
            [cand_map[sid] for sid in strong_ai_ids],
            key=lambda c: (ai_theme_scores.get(c.shot_id.upper(), 0.0), c.cv_vibe_score),
            reverse=True,
        )
        other_cands = sorted(
            [c for c in candidates if c.shot_id.upper() not in set(strong_ai_ids)],
            key=lambda c: (ai_theme_scores.get(c.shot_id.upper(), 0.0), c.cv_vibe_score),
            reverse=True,
        )
        master_pool = strong_ai_cands + other_cands
    else:
        master_pool = sorted(candidates, key=lambda c: c.cv_vibe_score, reverse=True)

    # Track batch-wide shot usage so every clip gets fresh, unique shots!
    global_shot_usage: Dict[str, int] = {c.shot_id.upper(): 0 for c in candidates}
    used_quote_keys: Set[str] = {
        _normalize_quote_key(q) for q in avoid_quotes if _normalize_quote_key(q)
    }
    # Pre-check how many clips still need fresh non-repeating quotes
    extra_ai_quotes: List[str] = []
    if settings.gemini_api_key.strip():
        missing_q_count = 0
        temp_seen = set(used_quote_keys)
        for ci in range(num_clips):
            cq = custom_quotes[ci].strip() if ci < len(custom_quotes) and custom_quotes[ci].strip() else ""
            if cq:
                continue
            ae = ai_montages[ci] if ci < len(ai_montages) else None
            aq = str(ae.get("overlay_quote") or "").strip() if ae else ""
            ak = _normalize_quote_key(aq)
            if aq and ak and ak not in temp_seen:
                temp_seen.add(ak)
            else:
                missing_q_count += 1
        if missing_q_count > 0:
            extra_ai_quotes = _generate_fresh_viral_quotes_via_gemini(
                vibe=vibe,
                custom_prompt=custom_prompt,
                count=missing_q_count + 3,
                avoid_quotes=list(avoid_quotes) + [str(m.get("overlay_quote") or "") for m in ai_montages],
                shot_labels=list(ai_labels.values()),
                settings=settings,
            )

    fallback_quote_pool = _build_fresh_fallback_quote_pool(
        vibe=vibe,
        avoid_keys=used_quote_keys,
        needed=num_clips + 6,
    )
    extra_ai_cursor = 0
    fallback_cursor = 0
    plans: List[MontagePlan] = []

    def _too_close_in_clip(
        cand: CandidateShot,
        chosen: Sequence[PlannedShot],
        min_time_sep: float = 8.0,
    ) -> bool:
        for existing in chosen:
            if existing.source_index == cand.source_index:
                existing_mid = (existing.start_time + existing.end_time) * 0.5
                src_obj = sources_by_idx.get(cand.source_index)
                sep = min_time_sep if (src_obj and src_obj.duration_seconds >= 60.0) else 3.5
                if abs(existing_mid - cand.mid_time) < sep:
                    return True
                existing_cand = cand_map.get(existing.shot_id.upper())
                if existing_cand is not None and _is_visually_similar(
                    cand.tiny_gray, existing_cand.tiny_gray, threshold=9.5
                ):
                    return True
        return False

    def _pick_next_best_candidate(
        used_in_clip: Set[str],
        chosen: Sequence[PlannedShot],
        last_source_idx: Optional[int],
    ) -> Optional[CandidateShot]:
        """
        Selects the best candidate prioritizing:
          1. NOT already in this clip (`used_in_clip`) and temporally separated
          2. Lowest `global_shot_usage` across previous clips (strongly prefers 0 = brand new!)
          3. Different source video from immediately preceding shot (dynamic multi-video cuts!)
          4. Highest Gemini theme_score (then CV score)
        """
        best_cand: Optional[CandidateShot] = None
        best_rank: Optional[Tuple[int, int, int, float, float]] = None

        for cand in master_pool:
            sid = cand.shot_id.upper()
            if sid in used_in_clip:
                continue
            if _too_close_in_clip(cand, chosen, min_time_sep=8.0):
                continue

            use_cnt = global_shot_usage.get(sid, 0)
            same_src_penalty = 1 if (last_source_idx is not None and cand.source_index == last_source_idx) else 0
            # Group AI-verified shots (tier 0) strictly ahead of unverified fallback shots (tier 1)
            ai_sc = ai_theme_scores.get(sid, -1.0)
            theme_tier = 0 if (not ai_theme_scores or ai_sc >= 5.5) else 1
            rank = (use_cnt, theme_tier, same_src_penalty, -ai_sc, -cand.cv_vibe_score)
            if best_rank is None or rank < best_rank:
                best_rank = rank
                best_cand = cand

        # Relax temporal separation only for ultra-short source videos where pool is tiny
        if best_cand is None:
            for cand in master_pool:
                sid = cand.shot_id.upper()
                if sid in used_in_clip:
                    continue
                use_cnt = global_shot_usage.get(sid, 0)
                same_src_penalty = 1 if (last_source_idx is not None and cand.source_index == last_source_idx) else 0
                rank = (use_cnt, 0, same_src_penalty, -ai_theme_scores.get(sid, 0.0), -cand.cv_vibe_score)
                if best_rank is None or rank < best_rank:
                    best_rank = rank
                    best_cand = cand

        return best_cand

    for clip_idx in range(num_clips):
        ai_entry = ai_montages[clip_idx] if clip_idx < len(ai_montages) else None
        chosen_shots: List[PlannedShot] = []
        used_in_clip: Set[str] = set()

        # Check how many globally unused strong shots remain before honoring AI's exact IDs
        unused_remaining = sum(
            1
            for c in master_pool
            if global_shot_usage.get(c.shot_id.upper(), 0) == 0
            and (not ai_theme_scores or ai_theme_scores.get(c.shot_id.upper(), 0.0) >= 5.5)
        )

        if ai_entry and isinstance(ai_entry.get("shots"), list):
            for raw_item in ai_entry["shots"]:
                if len(chosen_shots) >= desired_shot_count:
                    break
                if not isinstance(raw_item, dict):
                    continue
                sid = str(raw_item.get("shot_id") or "").strip().upper()
                cand = cand_map.get(sid)
                if not cand:
                    continue
                # Hard rule 1: NEVER allow duplicate shot_id, overlapping window, or visually identical shot inside the same clip
                if sid in used_in_clip or _too_close_in_clip(cand, chosen_shots, min_time_sep=8.0):
                    continue
                # Hard rule 2: If AI reused a shot from an earlier clip while unused theme-matched
                # shots still exist, swap it cleanly for a fresh unused theme-matched shot!
                if global_shot_usage.get(sid, 0) > 0 and unused_remaining > 0:
                    last_src = chosen_shots[-1].source_index if chosen_shots else None
                    replacement = _pick_next_best_candidate(used_in_clip, chosen_shots, last_src)
                    if replacement and global_shot_usage.get(replacement.shot_id.upper(), 0) == 0:
                        cand = replacement
                        sid = cand.shot_id.upper()
                        unused_remaining = max(0, unused_remaining - 1)

                dur = float(raw_item.get("duration") or avg_shot)
                dur = max(min_shot * 0.85, min(max_shot * 1.2, dur))
                lbl = (
                    ai_labels.get(sid)
                    or str(raw_item.get("label") or "").strip()[:60]
                    or f"{vibe.replace('_', ' ').title()} scene"
                )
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
                        label=lbl,
                    )
                )
                used_in_clip.add(sid)
                global_shot_usage[sid] = global_shot_usage.get(sid, 0) + 1

        # Top up cleanly to desired_shot_count with guaranteed unique, unused shots
        while len(chosen_shots) < desired_shot_count:
            last_src = chosen_shots[-1].source_index if chosen_shots else None
            cand = _pick_next_best_candidate(used_in_clip, chosen_shots, last_src)
            if cand is None:
                # Only happens if user gave e.g. 1 tiny 6-second video for a 20s edit
                break
            sid = cand.shot_id.upper()
            rhythm_dur = (
                min_shot + (max_shot - min_shot) * (0.28 if len(chosen_shots) % 2 == 0 else 0.72)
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
                    label=ai_labels.get(sid) or f"{vibe.replace('_', ' ').title()} scene",
                )
            )
            used_in_clip.add(sid)
            global_shot_usage[sid] = global_shot_usage.get(sid, 0) + 1

        # Ultra-short source edge case: if total unique candidates < 3 (e.g. a single 4s video),
        # keep at least 1 valid shot without crashing
        if not chosen_shots:
            first_c = master_pool[0]
            chosen_shots.append(
                PlannedShot(
                    shot_id=first_c.shot_id,
                    source_index=first_c.source_index,
                    source_path=first_c.source_path,
                    source_filename=first_c.source_filename,
                    start_time=first_c.start_time,
                    end_time=first_c.end_time,
                    duration=min(target_duration, max(1.0, first_c.end_time - first_c.start_time)),
                    width=first_c.width,
                    height=first_c.height,
                    focus_x=first_c.focus_x,
                    focus_y=first_c.focus_y,
                    label=ai_labels.get(first_c.shot_id.upper()) or "Highlight",
                )
            )

        normalized_shots = _normalize_shot_durations(chosen_shots, target_duration, sources_by_idx)
        total_dur = round(sum(s.duration for s in normalized_shots), 3)

        custom_q = (
            custom_quotes[clip_idx].strip()
            if clip_idx < len(custom_quotes) and custom_quotes[clip_idx].strip()
            else ""
        )
        overlay_quote = ""
        if custom_q:
            overlay_quote = custom_q
        else:
            # 1. Use Gemini Vision's quote ONLY if it has never been used in past clips or this batch
            ai_q = str(ai_entry.get("overlay_quote") or "").strip() if ai_entry else ""
            ai_k = _normalize_quote_key(ai_q)
            if ai_q and ai_k and ai_k not in used_quote_keys:
                overlay_quote = ai_q
            # 2. Otherwise pull from fresh text-only Gemini quotes (never repeating past clips!)
            if not overlay_quote:
                while extra_ai_cursor < len(extra_ai_quotes):
                    cand_q = extra_ai_quotes[extra_ai_cursor]
                    extra_ai_cursor += 1
                    cand_k = _normalize_quote_key(cand_q)
                    if cand_q and cand_k and cand_k not in used_quote_keys:
                        overlay_quote = cand_q
                        break
            # 3. Otherwise pull from freshly shuffled non-repeating fallback / compositional pool
            if not overlay_quote:
                while fallback_cursor < len(fallback_quote_pool):
                    cand_q = fallback_quote_pool[fallback_cursor]
                    fallback_cursor += 1
                    cand_k = _normalize_quote_key(cand_q)
                    if cand_q and cand_k and cand_k not in used_quote_keys:
                        overlay_quote = cand_q
                        break
            if not overlay_quote:
                overlay_quote = fallback_quote_pool[clip_idx % len(fallback_quote_pool)]

        norm_chosen = _normalize_quote_key(overlay_quote)
        if norm_chosen:
            used_quote_keys.add(norm_chosen)

        distinct_sources = len({s.source_index for s in normalized_shots})
        ai_reason = str(ai_entry.get("reason") or "").strip() if ai_entry else ""
        reason = ai_reason or (
            f"Stitched {len(normalized_shots)} unique {vibe.replace('_', ' ')} shots "
            f"across {distinct_sources} video(s) into a {total_dur:.0f}s viral edit."
        )

        raw_score = float(ai_entry.get("score") or 0.0) if ai_entry else 0.0
        if raw_score < 60.0 or raw_score > 99.0:
            raw_score = max(84.0, min(97.0, 95.0 - clip_idx * 1.1))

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
