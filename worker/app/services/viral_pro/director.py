"""
Viral Pro AI Director:
  Analyzes a clip's word-level transcript, audio energy spikes, visual shot cuts,
  category, and hook title — then directs a sleek, tasteful @deagzzzshorts-style
  ViralProEditPlan using Gemini (with a strict whole-word heuristic fallback).

Key quality guardrails:
  - 80 baked full-color emoji sprites with STRICT whole-word & topic verification
    (never shows random or mismatched emojis like meat when talking about robots!).
  - 7 sleek, diverse cinematic VFX animations (smooth_zoom_in, punch_zoom,
    rgb_split_shake, glow_pulse, cinematic_bars, desat_focus, light_leak) with
    strict non-repetition and >= 4.5s spacing (no jarring white triangles!).
  - Primary #00DFFF electric cyan neon glow captions + semantic accents.
"""

from __future__ import annotations

import json
import logging
import re
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import httpx
import numpy as np

from app.config import Settings
from app.services.viral_pro.types import (
    NEON_COLORS_RGB,
    ViralProActionTag,
    ViralProEditPlan,
    ViralProEmojiCue,
    ViralProOutro,
    ViralProPhrase,
    ViralProSfxCue,
    ViralProVfxBeat,
    ViralProWord,
)

logger = logging.getLogger(__name__)

VALID_EMOJI_KEYS = (
    # Core viral reactions & faces
    "heart_mend", "skull", "joy", "sob", "fire", "mind_blown", "question",
    "scream", "hundred", "crown", "lightning", "pray", "angry", "eyes",
    "broken_heart", "party", "siren", "muscle", "handshake", "heart",
    "clap", "cold", "raised_hands", "sunglasses", "sweat_smile", "thinking",
    "shushing", "eyeroll", "pleading", "star_struck", "clown", "salute",
    "melting", "ghost", "thumbs_up", "thumbs_down", "wave", "pointing",
    # Specific concrete topics (ONLY used when the literal topic is spoken!)
    "robot", "car", "money", "money_wings", "trophy", "medal", "gem",
    "boxing", "soccer", "basketball", "controller", "camera", "phone",
    "mic", "music", "brain", "rocket", "bomb", "bullseye", "warning",
    "stop_sign", "check", "cross", "clock", "drumstick", "pizza", "burger",
    "coffee", "dog", "cat", "goat", "snake", "earth", "plane", "house",
    "gift", "sparkles", "snowflake", "chart_up", "chart_down", "zzz", "collision",
)

# Concrete literal-object emojis that MUST match a whole word in the local transcript window
_LITERAL_TOPIC_EMOJI_RULES: Tuple[Tuple[str, str, str], ...] = (
    (r"\b(?:robot|robots|robo|android|cyborg|humanoid|ai\s+bot)\b", "robot", "cyan"),
    (r"\b(?:kfc|fried\s+chicken|chicken\s+wings?|drumstick)\b", "drumstick", "orange"),
    (r"\b(?:pizza|pepperoni)\b", "pizza", "orange"),
    (r"\b(?:burger|cheeseburger|mcdonald'?s|big\s+mac)\b", "burger", "orange"),
    (r"\b(?:coffee|espresso|latte|caffeine)\b", "coffee", "orange"),
    (r"\b(?:car|cars|lambo|ferrari|porsche|tesla|crash|crashed|driving|driver)\b", "car", "cyan"),
    (r"\b(?:money|cash|dollars?|million|billion|rich|paid|bank|salary|profit|budget)\b", "money", "green"),
    (r"\b(?:broke|expensive|wasted|spent|debt)\b", "money_wings", "red"),
    (r"\b(?:trophy|champion|championship|won|winner|first\s+place)\b", "trophy", "yellow"),
    (r"\b(?:punch|punched|kick|kicked|fight|fighting|knockout|boxer|boxing)\b", "boxing", "red"),
    (r"\b(?:football|soccer|goal|messi|ronaldo|world\s+cup)\b", "soccer", "green"),
    (r"\b(?:basketball|nba|dunk|lebron|kobe)\b", "basketball", "orange"),
    (r"\b(?:game\s+controller|gaming|gamer|fortnite|minecraft|valorant|xbox|playstation|video\s+game)\b", "controller", "cyan"),
    (r"\b(?:camera|photo|picture|selfie|filming)\b", "camera", "cyan"),
    (r"\b(?:phone|iphone|texted|facetime|dm|dms)\b", "phone", "cyan"),
    (r"\b(?:song|music|album|rapper|singing|concert|melody|guitar|piano)\b", "music", "pink"),
    (r"\b(?:brain|genius|iq|psychology|overthinking|smartest)\b", "brain", "pink"),
    (r"\b(?:rocket|spaceship|skyrocket|nasa|astronaut)\b", "rocket", "cyan"),
    (r"\b(?:dog|dogs|puppy)\b", "dog", "yellow"),
    (r"\b(?:cat|cats|kitty|kitten)\b", "cat", "yellow"),
    (r"\b(?:goat|greatest\s+of\s+all\s+time)\b", "goat", "yellow"),
    (r"\b(?:gift|present|christmas|birthday|surprise)\b", "gift", "pink"),
    (r"\b(?:airplane|plane|flight|airport|flying|japan|korea|china|dubai|paris)\b", "plane", "cyan"),
    (r"\b(?:sleeping|asleep|exhausted|bedtime|nap)\b", "zzz", "cyan"),
    (r"\b(?:deadline|alarm\s+clock|running\s+late|24\s+hours|countdown|timer)\b", "clock", "yellow"),
    (r"\b(?:police|arrested|jail|illegal|emergency|siren)\b", "siren", "red"),
    (r"\b(?:gym|workout|muscles?|lifting|pushups?|bodybuilder|biceps?)\b", "muscle", "orange"),
    (r"\b(?:king|queen|royal|crown)\b", "crown", "yellow"),
    (r"\b(?:freezing|icy|snowing|blizzard|ice\s+bath)\b", "cold", "cyan"),
    (r"\b(?:clown|clowning|embarrassing|bozo)\b", "clown", "red"),
    (r"\b(?:hug|hugged|kind|kindest|changed\s+my\s+life|saved\s+my\s+life|thank\s+you\s+so\s+much)\b", "heart_mend", "pink"),
    (r"\b(?:heartbroken|breakup|broke\s+my\s+heart)\b", "broken_heart", "red"),
    (r"\b(?:secret|quiet|shh|don'?t\s+tell)\b", "shushing", "cyan"),
    (r"\b(?:fire|insane|unreal|legendary|goated)\b", "fire", "orange"),
    (r"\b(?:dead|dying|skull|no\s+way|ain'?t\s+no\s+way|bro\s+what)\b", "skull", "red"),
    (r"\b(?:shocked|what\s+the\s+f|wtf|mind\s+blown|unbelievable)\b", "mind_blown", "cyan"),
    (r"\b(?:laughing|hilarious|lmao|funny|joke|joking)\b", "joy", "yellow"),
)

# Map literal-object emoji keys to their verification regex so Gemini can NEVER hallucinate
# e.g. a meat emoji when the clip is about a robot!
_LITERAL_VERIFY_REGEX: Dict[str, str] = {
    "drumstick": r"\b(?:kfc|chicken|drumstick|wing|wings|meat|eat|eating|food|hungry|dinner|lunch)\b",
    "pizza": r"\b(?:pizza|slice|pepperoni|food)\b",
    "burger": r"\b(?:burger|cheeseburger|mcdonald|fries|fast\s+food)\b",
    "coffee": r"\b(?:coffee|espresso|latte|caffeine|tea|drink)\b",
    "robot": r"\b(?:robot|robots|robo|bot|ai|android|machine|cyborg)\b",
    "car": r"\b(?:car|cars|drive|driving|driver|crash|vehicle|truck|lambo|tesla|bike)\b",
    "dog": r"\b(?:dog|dogs|puppy|bark)\b",
    "cat": r"\b(?:cat|cats|kitten|kitty|meow)\b",
    "soccer": r"\b(?:soccer|football|goal|messi|ronaldo|pitch)\b",
    "basketball": r"\b(?:basketball|nba|dunk|hoop|court)\b",
    "controller": r"\b(?:game|gaming|gamer|stream|xbox|playstation|controller)\b",
    "plane": r"\b(?:plane|flight|fly|flying|airport|travel|tour|trip|country)\b",
    "gift": r"\b(?:gift|present|christmas|birthday|box)\b",
    "zzz": r"\b(?:sleep|sleeping|asleep|bed|tired|nap|night)\b",
    "boxing": r"\b(?:punch|kick|fight|hit|slap|box|knockout|spar)\b",
}

# 7 sleek, diverse, modern CapCut/AE-grade cinematic VFX beats (NO jarring white triangles!)
VALID_VFX_KINDS = (
    "smooth_zoom_in",
    "punch_zoom",
    "rgb_split_shake",
    "glow_pulse",
    "cinematic_bars",
    "desat_focus",
    "light_leak",
)

# Backwards-compat mapping if Gemini outputs legacy names
_LEGACY_VFX_MAP = {
    "red_flash": "rgb_split_shake",
    "green_flash": "glow_pulse",
    "white_flash": "glow_pulse",
    "gradient_leak": "light_leak",
    "bw_zoom_pause": "desat_focus",
    "speed_lines": "rgb_split_shake",
    "photo_snap": "glow_pulse",
}

_RED_WORDS = {
    "fuck", "f*ck", "fucking", "shit", "bitch", "hell", "damn", "crash", "hit",
    "mad", "angry", "hurt", "hurts", "pain", "kill", "dead", "die", "dying",
    "fat", "ugly", "hate", "stop", "never", "wrong", "crazy", "insane", "broken",
    "broke", "danger", "blood", "punch", "kick", "kicked", "scream", "yelling",
    "accidentally", "problem", "lame", "nah", "no", "dont", "don't", "cant", "can't",
    "shocked", "scary", "worst", "fail", "failed", "lost", "lose", "fight",
    "steal", "stolen", "snatch", "burn", "destroyed", "cooked",
}

_GREEN_WORDS = {
    "yes", "yeah", "okay", "ok", "good", "great", "love", "loved", "kind", "kindest",
    "nice", "thank", "thanks", "happy", "win", "won", "best", "healthy", "free",
    "pay", "paid", "hug", "smile", "safe", "fixed", "helped", "help", "saved",
    "identical", "respect", "awesome", "amazing", "blessed", "forever", "real",
    "agree", "correct", "right", "clean", "go", "ready", "green", "money", "rich",
    "success", "proud", "alive", "glad", "welcome", "sweet", "wholesome",
}

_YELLOW_WORDS = {
    "what", "why", "how", "wait", "who", "where", "when", "bro", "chat", "yo",
    "hey", "watch", "look", "listen", "actually", "literally", "seriously", "million",
    "billion", "secret", "truth", "fact", "first", "last", "remember", "dream",
    "game", "life", "world", "time", "fast", "speed", "king", "goat", "robot",
    "car", "driver", "viral", "wild", "unbelievable",
}

_PINK_WORDS = {
    "heart", "changed", "change", "feel", "feeling", "feelings", "sorry", "cry",
    "crying", "tears", "gift", "christmas", "myself", "give", "girl", "mom",
    "dad", "kid", "family", "friend", "friends", "soul", "god", "omg", "please",
    "miss", "alone", "voice", "beautiful", "cute", "people", "everyone", "everybody",
}

_CYAN_WORDS = {
    "alright", "check", "cool", "chill", "ice", "cold", "future", "ai", "tech",
    "bot", "stream", "camera", "video", "phone", "online", "tour", "trainer",
    "korea", "japan", "china", "backflip", "frontflip", "flip",
}


def _clean_word_key(word: str) -> str:
    return re.sub(r"[^a-z0-9'\*]+", "", word.lower())


def _extract_clip_words(
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    narrator_offset: float = 0.0,
) -> List[Tuple[str, float, float]]:
    clip_dur = max(0.5, clip_end - clip_start)
    out: List[Tuple[str, float, float]] = []

    for seg in segments:
        seg_s = float(seg.get("start", 0.0))
        seg_e = float(seg.get("end", seg_s))
        if seg_e <= clip_start or seg_s >= clip_end:
            continue

        raw_words = seg.get("words")
        if isinstance(raw_words, list) and raw_words:
            for w in raw_words:
                txt = str(w.get("word") or w.get("text") or "").strip()
                if not txt:
                    continue
                ws = float(w.get("start", seg_s))
                we = float(w.get("end", ws + 0.25))
                if we <= clip_start or ws >= clip_end:
                    continue
                rs = max(0.0, ws - clip_start) + narrator_offset
                re_ = min(clip_dur, max(ws + 0.08, we) - clip_start) + narrator_offset
                out.append((txt, round(rs, 3), round(max(rs + 0.08, re_), 3)))
        else:
            txt = str(seg.get("text") or "").strip()
            tokens = [tok for tok in txt.split() if tok.strip()]
            if not tokens:
                continue
            ov_s = max(clip_start, seg_s)
            ov_e = min(clip_end, max(seg_s + 0.25, seg_e))
            span = max(0.25, ov_e - ov_s)
            step = span / len(tokens)
            for idx, tok in enumerate(tokens):
                rs = (ov_s - clip_start) + idx * step + narrator_offset
                re_ = rs + max(0.09, step * 0.96)
                out.append((tok, round(rs, 3), round(re_, 3)))

    out.sort(key=lambda item: (item[1], item[2]))
    return out


def detect_audio_energy_spikes(
    video_path: Path,
    ffmpeg_bin: str,
    max_peaks: int = 8,
) -> List[Tuple[float, float]]:
    try:
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(video_path),
                "-vn",
                "-f",
                "s16le",
                "-acodec",
                "pcm_s16le",
                "-ac",
                "1",
                "-ar",
                "16000",
                "pipe:1",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            timeout=15,
        )
        if proc.returncode != 0 or not proc.stdout:
            return []
        samples = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0
        win = 1600
        n_win = len(samples) // win
        if n_win < 6:
            return []
        frames = samples[: n_win * win].reshape(n_win, win)
        rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-9)
        mean_r = float(np.mean(rms))
        std_r = float(np.std(rms)) + 1e-6
        z = (rms - mean_r) / std_r

        diff = np.maximum(0.0, np.diff(rms, prepend=rms[0]))
        diff_z = (diff - float(np.mean(diff))) / (float(np.std(diff)) + 1e-6)
        combined = 0.60 * z + 0.40 * diff_z

        candidates: List[Tuple[float, float]] = []
        for idx in range(1, n_win - 1):
            score = float(combined[idx])
            if score >= 1.55 and score >= float(combined[idx - 1]) and score >= float(combined[idx + 1]):
                candidates.append((round(idx * 0.1, 2), round(score, 2)))

        candidates.sort(key=lambda item: item[1], reverse=True)
        chosen: List[Tuple[float, float]] = []
        for t_sec, sc in candidates:
            if all(abs(t_sec - prev_t) >= 3.0 for prev_t, _ in chosen):
                chosen.append((t_sec, sc))
                if len(chosen) >= max_peaks:
                    break
        chosen.sort(key=lambda item: item[0])
        return chosen
    except Exception as exc:
        logger.debug("Viral Pro audio spike scan skipped: %s", exc)
        return []


def detect_visual_shot_cuts(
    video_path: Path,
    sample_fps: float = 4.0,
) -> List[float]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    cuts: List[float] = []
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if fps <= 1.0 or fps > 120.0:
            fps = 30.0
        step = max(1, int(round(fps / max(1.0, sample_fps))))
        prev_hist = None
        prev_small = None
        f_idx = 0
        last_cut_t = -2.0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if f_idx % step == 0:
                small = cv2.resize(frame, (96, 160), interpolation=cv2.INTER_AREA)
                hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
                hist = cv2.calcHist([hsv], [0, 1], None, [16, 16], [0, 180, 0, 256])
                cv2.normalize(hist, hist, 0, 1, cv2.NORM_MINMAX)
                t_sec = f_idx / fps
                if prev_hist is not None and prev_small is not None and t_sec - last_cut_t >= 1.2:
                    corr = float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CORREL))
                    mad = float(np.mean(np.abs(small.astype(np.float32) - prev_small.astype(np.float32))))
                    if corr < 0.58 or mad > 44.0:
                        cuts.append(round(t_sec, 2))
                        last_cut_t = t_sec
                prev_hist = hist
                prev_small = small
            f_idx += 1
    finally:
        cap.release()
    return cuts


def _infer_mood(category: Optional[str], text_blob: str) -> str:
    cat = (category or "").strip().lower()
    lower = text_blob.lower()
    if cat in ("funny", "happy"):
        return "funny"
    if cat in ("emotional", "emotional_life_lesson"):
        return "emotional"
    if cat in ("exciting", "surprising", "hard_life_lesson"):
        return "hype"
    funny_hits = len(re.findall(r"\b(?:laugh|funny|joke|lol|lmao|hilarious|clown)\b", lower))
    emo_hits = len(re.findall(r"\b(?:sorry|thank|hug|changed my life|kind|gift|love|cry|crying)\b", lower))
    hype_hits = len(re.findall(r"\b(?:kick|fight|crash|mad|robot|fast|destroy|win|flip|frontflip|backflip)\b", lower))
    if funny_hits >= max(emo_hits, hype_hits) and funny_hits > 0:
        return "funny"
    if emo_hits >= max(funny_hits, hype_hits) and emo_hits > 0:
        return "emotional"
    if hype_hits > 0:
        return "hype"
    return "dramatic"


def _pick_word_color(word_text: str, mood: str, phrase_idx: int, word_idx: int) -> Tuple[str, str]:
    """Determines `(neon_color, style)` with #00DFFF electric cyan as signature primary neon accent."""
    raw = word_text.strip()
    key = _clean_word_key(raw)
    if raw.endswith("?"):
        return ("cyan" if phrase_idx % 2 == 0 else "yellow", "filled")
    if raw.endswith("!"):
        return ("cyan" if phrase_idx % 3 == 0 else ("green" if key in _GREEN_WORDS else "red"), "italic_punch")
    if key in _RED_WORDS:
        return ("red" if word_idx % 2 == 0 else "orange", "filled")
    if key in _GREEN_WORDS:
        return ("green", "filled")
    if key in _PINK_WORDS:
        return ("pink", "filled")
    if key in _CYAN_WORDS:
        return ("cyan", "filled")
    if key in _YELLOW_WORDS:
        return ("cyan" if phrase_idx % 2 == 0 else "yellow", "filled")

    if len(key) >= 6 and phrase_idx % 5 == 2 and word_idx >= 1:
        return ("cyan", "hollow")
    return ("white", "filled")


def _group_words_into_phrases(
    raw_words: Sequence[Tuple[str, float, float]],
    shot_cuts: Sequence[float],
    mood: str,
    outro_start: float,
    word_color_overrides: Optional[Dict[int, Tuple[str, str]]] = None,
) -> List[ViralProPhrase]:
    if not raw_words:
        return []

    cut_list = sorted(shot_cuts)
    phrases: List[ViralProPhrase] = []
    buf: List[Tuple[int, str, float, float]] = []

    def _flush() -> None:
        if not buf:
            return
        p_idx = len(phrases)
        p_words: List[ViralProWord] = []
        has_colored = False
        for w_pos, (g_idx, txt, ws, we) in enumerate(buf):
            if word_color_overrides and g_idx in word_color_overrides:
                col, st = word_color_overrides[g_idx]
            else:
                col, st = _pick_word_color(txt, mood, p_idx, w_pos)
            if col != "white":
                has_colored = True
            boost = 1.10 if (txt.endswith("!") or txt.endswith("?") or col in ("cyan", "red", "green")) else 1.0
            p_words.append(
                ViralProWord(
                    text=txt.upper(),
                    start=ws,
                    end=we,
                    color=col if col in NEON_COLORS_RGB else "white",
                    style=st if st in ("filled", "hollow", "italic_punch") else "filled",
                    scale_boost=boost,
                )
            )
        if not has_colored and p_words:
            best_i = max(range(len(p_words)), key=lambda i: len(_clean_word_key(p_words[i].text)))
            palette_cycle = (
                ("cyan", "pink", "cyan", "green", "yellow")
                if mood == "emotional"
                else ("cyan", "yellow", "cyan", "red", "green")
                if mood == "funny"
                else ("cyan", "red", "cyan", "yellow", "green")
            )
            p_words[best_i].color = palette_cycle[p_idx % len(palette_cycle)]

        if p_idx % 7 == 4 and len(p_words) <= 3 and all(w.style == "filled" for w in p_words):
            p_words[-1].style = "hollow"

        p_start = p_words[0].start
        p_end = min(outro_start - 0.06, max(p_words[-1].end + 0.14, p_start + 0.35))
        if p_end > p_start + 0.08:
            is_italic = any(w.style == "italic_punch" for w in p_words) or (p_idx % 4 == 1)
            phrases.append(
                ViralProPhrase(
                    words=p_words,
                    start=round(p_start, 3),
                    end=round(p_end, 3),
                    italic=is_italic,
                    y_ratio=0.56,  # Clean lower-center placement (never covers eyes/mouth!)
                )
            )
        buf.clear()

    for g_idx, (txt, ws, we) in enumerate(raw_words):
        if ws >= outro_start - 0.15:
            break
        if buf:
            prev_end = buf[-1][3]
            gap = ws - prev_end
            crossed_cut = any(prev_end < c <= ws for c in cut_list)
            prev_punct = buf[-1][1].rstrip().endswith((".", "!", "?"))
            char_len = sum(len(x[1]) + 1 for x in buf) + len(txt)
            if len(buf) >= 4 or char_len > 20 or gap > 0.30 or crossed_cut or prev_punct:
                _flush()
        buf.append((g_idx, txt, ws, we))
    _flush()

    for i in range(len(phrases) - 1):
        if phrases[i].end > phrases[i + 1].start - 0.02:
            phrases[i].end = max(phrases[i].start + 0.08, round(phrases[i + 1].start - 0.02, 3))

    return phrases


def _parse_json_from_text(text: str) -> Optional[Dict[str, Any]]:
    raw = (text or "").strip()
    if not raw:
        return None
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except Exception:
        match = re.search(r"\{[\s\S]*\}", raw)
        if match:
            try:
                obj = json.loads(match.group(0))
                return obj if isinstance(obj, dict) else None
            except Exception:
                return None
    return None


def _local_transcript_window(
    raw_words: Sequence[Tuple[str, float, float]], t: float, radius: float = 3.0
) -> str:
    return " ".join(txt for txt, ws, we in raw_words if (ws <= t + radius and we >= t - radius)).lower()


def _emoji_matches_context(
    emoji_key: str,
    t: float,
    raw_words: Sequence[Tuple[str, float, float]],
    full_text: str,
) -> bool:
    """Verifies concrete object emojis actually match the spoken scene (stops meat-on-robot bugs!)."""
    rx = _LITERAL_VERIFY_REGEX.get(emoji_key)
    if not rx:
        return True
    local = _local_transcript_window(raw_words, t, radius=3.5)
    if re.search(rx, local, re.IGNORECASE):
        return True
    # Allow clip-wide match only for main clip subject like robot/car/money
    if emoji_key in ("robot", "car", "money", "trophy", "boxing", "controller"):
        return bool(re.search(rx, full_text, re.IGNORECASE))
    return False


def _call_gemini_viral_director(
    *,
    raw_words: Sequence[Tuple[str, float, float]],
    clip_duration: float,
    category: Optional[str],
    hook_title: Optional[str],
    audio_peaks: Sequence[Tuple[float, float]],
    shot_cuts: Sequence[float],
    settings: Settings,
) -> Optional[Dict[str, Any]]:
    api_key = (settings.gemini_api_key or "").strip()
    if not api_key or clip_duration < 2.0:
        return None

    lines: List[str] = []
    chunk: List[str] = []
    for idx, (txt, ws, _we) in enumerate(raw_words[:260]):
        chunk.append(f"[{idx}@{ws:.2f}s]{txt}")
        if len(chunk) >= 6 or txt.endswith((".", "!", "?")):
            lines.append(" ".join(chunk))
            chunk = []
    if chunk:
        lines.append(" ".join(chunk))

    transcript_block = "\n".join(lines[:55]) if lines else "(minimal speech)"
    peaks_str = ", ".join(f"{t:.2f}s (z={z:.1f})" for t, z in audio_peaks[:6]) or "none"
    cuts_str = ", ".join(f"{t:.2f}s" for t in shot_cuts[:10]) or "none"

    prompt = f"""You are a top-tier viral YouTube Shorts / TikTok editor (like @deagzzzshorts).
Direct a TASTEFUL, SLEEK, HIGH-RETENTION edit script for this {clip_duration:.1f}s vertical clip.
Restraint and EXACT timing matter MORE than spamming effects — every emoji, tag, and visual animation MUST land on the exact spoken word, audio peak, or shot cut where it belongs.

CLIP METADATA:
- Category: {category or 'general'}
- Hook title: {hook_title or 'Viral Moment'}
- Strong audio impact/laugh/scream peaks: {peaks_str}
- Exact visual shot cuts: {cuts_str}

WORD-LEVEL TIMED TRANSCRIPT ([word_index@exact_seconds]word):
{transcript_block}

AVAILABLE EMOJI KEYS (choose ONLY from this exact list, ONLY when clearly relevant!):
{", ".join(VALID_EMOJI_KEYS)}

AVAILABLE NEON COLORS: white, cyan (#00DFFF primary hero accent), red, orange, yellow, green, pink, purple
AVAILABLE SLEEK VFX BEATS (match EACH kind ONLY to its exact moment type; NEVER repeat back-to-back!):
- smooth_zoom_in -> ONLY on a key hook/statement or emotional build-up phrase start (provide exact word_index)
- punch_zoom -> ONLY on an exact shot cut or sharp punchline word (provide exact word_index or exact shot cut time)
- rgb_split_shake -> ONLY on a strong audio impact peak, crash, shock, or roast word (provide exact peak time or shock word_index)
- glow_pulse -> ONLY on a win, reveal, wholesome twist, or agreement word (provide exact word_index)
- cinematic_bars -> ONLY on a dramatic storytelling/quote/emotional phrase start (provide exact word_index)
- desat_focus -> ONLY on a sudden "wait / hold on / plot twist / serious" turn word (provide exact word_index)
- light_leak -> ONLY on an exact visual shot cut or smooth scene transition (provide exact shot cut time or phrase start word_index)

Return STRICT JSON ONLY:
{{
  "mood": "emotional" | "hype" | "funny" | "dramatic",
  "word_highlights": [
    {{"index": 3, "color": "cyan", "style": "filled" | "hollow" | "italic_punch"}}
  ],
  "action_tags": [
    {{"text": "*SHOCKED*", "time": 4.20, "word_index": 12, "duration": 1.35, "color": "cyan"}}
  ],
  "emojis": [
    {{"emoji_key": "robot", "time": 8.50, "word_index": 24, "duration": 1.25, "x_ratio": 0.62, "y_ratio": 0.27, "animation": "pop_float" | "above_head", "glow_color": "cyan"}}
  ],
  "vfx_beats": [
    {{"kind": "smooth_zoom_in", "time": 3.00, "word_index": 8, "duration": 1.25, "intensity": 0.9, "color": "cyan"}}
  ],
  "outro": {{
    "tag": "*W MOMENT*",
    "emoji_key": "heart_mend",
    "color": "cyan",
    "style": "wholesome_glow" | "skull_dark" | "comedy_ring"
  }}
}}

STRICT QUALITY RULES:
1. EMOJIS: Place 0 to 2 mid-clip emojis MAX (spaced >= 6s apart). ONLY place an emoji when it literally matches the exact spoken word (give its `word_index`)! NEVER place random or mismatched emojis!
2. VFX BEATS: Place 2 to 5 DIVERSE, TASTEFUL VFX beats spaced >= 4.2s apart. EVERY VFX beat MUST be anchored to an exact `word_index`, exact audio peak timestamp, or exact shot cut timestamp — NEVER place an animation on dead air or random filler! NEVER use the same `kind` twice in a row.
3. ACTION TAGS: Place 1 to 2 ultra-specific *ACTION TAGS* (wrapped in asterisks) ONLY on real reactions/twists — never generic filler. Never overlap the final 2.6s outro.
4. WORD HIGHLIGHTS: Highlight 12 to 32 punchy words — favor `cyan` (#00DFFF) as the signature primary neon highlight alongside semantic red/green/yellow/pink pops.
5. OUTRO: Craft a sharp 2-4 word outro `tag` in asterisks paired with a clip-accurate `emoji_key` (e.g., `robot` for a robot clip, `heart_mend` for wholesome, `joy` for comedy, `skull` for savage roast)."""

    models_to_try: List[str] = []
    for m in (
        settings.gemini_model,
        settings.gemini_fallback_model,
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "gemini-flash-lite-latest",
    ):
        clean = (m or "").strip()
        if clean and clean not in models_to_try:
            models_to_try.append(clean)

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.45,
        },
    }

    for model_name in models_to_try:
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{model_name}:generateContent?key={api_key}"
        )
        try:
            with httpx.Client(timeout=16.0) as client:
                res = client.post(url, json=payload)
            if res.status_code in (429, 503):
                time.sleep(0.5)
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
            if parsed and isinstance(parsed, dict):
                logger.info("Viral Pro AI Director succeeded with model=%s", model_name)
                return parsed
        except Exception as exc:
            logger.warning("Viral Pro AI Director (%s) failed: %s", model_name, exc)

    return None


def _ensure_asterisk_tag(text: str, fallback: str = "*VIRAL MOMENT*") -> str:
    clean = re.sub(r"\s+", " ", (text or "").strip()).upper()
    clean = clean.strip("*").strip()
    if not clean:
        return fallback
    if len(clean) > 26:
        clean = clean[:26].rsplit(" ", 1)[0].strip() or clean[:26]
    return f"*{clean}*"


def _default_outro_for_mood(mood: str, text_blob: str) -> Tuple[str, str, str, str]:
    lower = text_blob.lower()
    if re.search(r"\b(?:robot|robots|robo|android)\b", lower):
        return ("*BRO WILL REMEMBER*", "robot", "cyan", "skull_dark")
    if mood == "emotional":
        return ("*W MOMENT*", "heart_mend", "green", "wholesome_glow")
    if mood == "funny":
        return ("*BROKE CHARACTER*", "joy", "yellow", "comedy_ring")
    if mood == "hype":
        return ("*INSANE MOMENT*", "fire", "cyan", "skull_dark")
    if re.search(r"\b(?:kind|help|save|love|kid|changed\s+my\s+life)\b", lower):
        return ("*RESPECT*", "heart_mend", "green", "wholesome_glow")
    return ("*REAL TALK*", "hundred", "cyan", "skull_dark")


def _synthesize_sfx_cues_from_plan(plan: ViralProEditPlan) -> List[ViralProSfxCue]:
    """Precision-timed subtle SFX synced cleanly to tags, matched emojis, sleek VFX & outro."""
    cues: List[ViralProSfxCue] = []
    last_heavy_t = -2.0

    if plan.duration >= 3.0:
        cues.append(ViralProSfxCue("whoosh_fast", 0.08, volume=0.38))

    for tag in plan.action_tags:
        if tag.typewriter:
            n_chars = max(3, len(tag.text))
            for ci in range(0, n_chars, 2):
                ct = tag.start + ci * tag.char_interval
                if ct < tag.end - 0.05:
                    cues.append(
                        ViralProSfxCue(
                            "typewriter_tick",
                            round(ct, 3),
                            volume=0.34 if ci > 0 else 0.42,
                            pan=-0.10 if (ci // 2) % 2 == 0 else 0.10,
                        )
                    )
        else:
            cues.append(ViralProSfxCue("pop_emoji", round(tag.start, 3), volume=0.45))

    for beat in sorted(plan.vfx_beats, key=lambda b: b.start):
        t = round(beat.start, 3)
        if beat.kind == "rgb_split_shake":
            if t - last_heavy_t >= 2.0:
                cues.append(ViralProSfxCue("vine_boom", t, volume=0.58))
                last_heavy_t = t
        elif beat.kind == "glow_pulse":
            cues.append(ViralProSfxCue("ding_sparkle", t, volume=0.44))
        elif beat.kind == "desat_focus":
            cues.append(ViralProSfxCue("record_scratch", t, volume=0.42))
        elif beat.kind in ("punch_zoom", "light_leak"):
            cues.append(ViralProSfxCue("whoosh_fast", t, volume=0.38))
        elif beat.kind == "smooth_zoom_in":
            cues.append(ViralProSfxCue("flash_snap", t, volume=0.28))

    for em in plan.emojis:
        sfx = "question_huh" if em.emoji_key == "question" else "pop_emoji"
        cues.append(ViralProSfxCue(sfx, round(em.start, 3), volume=0.44))

    if plan.outro is not None:
        os_t = plan.outro.start_time
        if os_t >= 1.2:
            cues.append(ViralProSfxCue("riser_drop", round(max(0.1, os_t - 0.72), 3), volume=0.42))
        cues.append(ViralProSfxCue("flash_snap", round(os_t, 3), volume=0.44))
        if plan.outro.style == "wholesome_glow":
            cues.append(ViralProSfxCue("glimmer_swell", round(os_t + 0.03, 3), volume=0.58))
        elif plan.outro.style == "comedy_ring":
            cues.append(ViralProSfxCue("laugh_sting", round(os_t + 0.02, 3), volume=0.58))
        else:
            cues.append(ViralProSfxCue("dark_bass_drop", round(os_t + 0.02, 3), volume=0.64))

    cues.sort(key=lambda c: c.time)
    return cues


_TWIST_DESAT_REGEX = re.compile(
    r"\b(?:wait|hold\s+on|stop|listen|actually|truth|secret|realized|plot\s+twist|twist|never|dead|no\s+way|wtf|seriously)\b",
    re.IGNORECASE,
)
_STORY_CINEMA_REGEX = re.compile(
    r"\b(?:remember|life|story|moment|changed|forever|felt|dream|world|years?\s+ago|promise|saved|heart|family)\b",
    re.IGNORECASE,
)


def _snap_time_to_word_index(
    raw_item: Dict[str, Any],
    raw_words: Sequence[Tuple[str, float, float]],
    narrator_offset: float,
) -> float:
    """Prefers exact `word_index` start timestamp when provided by Gemini, else `time + narrator_offset`."""
    wi = raw_item.get("word_index")
    if wi is not None:
        try:
            idx = int(wi)
            if 0 <= idx < len(raw_words):
                return float(raw_words[idx][1])
        except (TypeError, ValueError):
            pass
    return float(raw_item.get("time", -1.0)) + narrator_offset


def _snap_vfx_to_exact_moment(
    kind: str,
    t: float,
    raw_words: Sequence[Tuple[str, float, float]],
    phrases: Sequence[ViralProPhrase],
    audio_peaks: Sequence[Tuple[float, float]],
    shot_cuts: Sequence[float],
) -> float:
    """Snaps a VFX beat to the exact millisecond of its nearest real anchor (audio spike, shot cut, or word start)."""
    # 1. Impact / chromatic shake -> snap to exact audio peak if within 0.45s
    if kind == "rgb_split_shake" and audio_peaks:
        best_pk = min(audio_peaks, key=lambda p: abs(p[0] - t))
        if abs(best_pk[0] - t) <= 0.45:
            return float(best_pk[0])

    # 2. Cut-driven effects -> snap to exact visual shot cut if within 0.40s
    if kind in ("punch_zoom", "light_leak") and shot_cuts:
        best_cut = min(shot_cuts, key=lambda ct: abs(ct - t))
        if abs(best_cut - t) <= 0.40:
            return float(best_cut)

    # 3. Phrase-level cinematic moves -> snap to exact phrase start if within 0.45s
    if kind in ("smooth_zoom_in", "cinematic_bars") and phrases:
        best_ph = min(phrases, key=lambda p: abs(p.start - t))
        if abs(best_ph.start - t) <= 0.45:
            return float(best_ph.start)

    # 4. Otherwise snap to the exact spoken word start within 0.35s so animation fires right on the word!
    if raw_words:
        best_w = min(raw_words, key=lambda w: abs(w[1] - t))
        if abs(best_w[1] - t) <= 0.35:
            return float(best_w[1])

    return t


def _detect_moment_matched_vfx_beats(
    *,
    mood: str,
    outro_start: float,
    raw_words: Sequence[Tuple[str, float, float]],
    phrases: Sequence[ViralProPhrase],
    audio_peaks: Sequence[Tuple[float, float]],
    shot_cuts: Sequence[float],
    emojis: Sequence[ViralProEmojiCue],
) -> List[ViralProVfxBeat]:
    """
    Places sleek CapCut/AE-style VFX beats ONLY on exact real moments (audio peaks, shot cuts,
    impact/shock words, twist/wait turns, win/reveal beats, storytelling phrases, or emoji pops).
    NEVER places arbitrary percentage-based filler animations on dead air!
    """
    # Candidate tuple: (priority_score, start_time, kind, color, duration, intensity)
    candidates: List[Tuple[float, float, str, str, float, float]] = []

    def _valid_t(ts: float, margin_end: float = 0.8) -> bool:
        return 0.45 <= ts <= (outro_start - margin_end)

    # A. Exact Audio Energy Spikes -> rgb_split_shake (high z-score impact) or punch_zoom
    for pk_t, pk_z in audio_peaks:
        if not _valid_t(pk_t, 0.7):
            continue
        if pk_z >= 2.2:
            candidates.append((10.0 + pk_z, pk_t, "rgb_split_shake", "red" if mood == "hype" else "cyan", 0.30, 0.92))
        else:
            candidates.append((8.2 + pk_z, pk_t, "punch_zoom", "cyan", 0.38, 0.85))

    # B. Exact Visual Shot Cuts -> punch_zoom (hype/funny) or light_leak (emotional/dramatic)
    for idx_c, ct in enumerate(shot_cuts):
        if not _valid_t(ct, 0.8):
            continue
        if mood in ("emotional", "dramatic") or idx_c % 2 == 1:
            col = "pink" if mood == "emotional" else "cyan"
            candidates.append((7.8, ct, "light_leak", col, 0.58, 0.82))
        else:
            candidates.append((8.0, ct, "punch_zoom", "cyan", 0.36, 0.85))

    # C. Exact Spoken Word Moments (shock/roast -> rgb_split_shake, twist/wait -> desat_focus, win/reveal -> glow_pulse)
    for txt, ws, _we in raw_words:
        if not _valid_t(ws, 0.8):
            continue
        bare = re.sub(r"[^a-zA-Z0-9'*]", "", txt).lower()
        if bare in _RED_WORDS or (txt.endswith("!") and len(bare) >= 4):
            candidates.append((8.6, ws, "rgb_split_shake", "red", 0.28, 0.86))
        elif _TWIST_DESAT_REGEX.search(bare) or txt.endswith("?"):
            candidates.append((8.3, ws, "desat_focus", "cyan", 0.82, 0.85))
        elif bare in _GREEN_WORDS:
            candidates.append((7.9, ws, "glow_pulse", "green" if mood == "emotional" else "cyan", 0.50, 0.84))

    # D. Exact Phrase-Start Moments (story/emotional quote -> cinematic_bars, key cyan hook -> smooth_zoom_in)
    for p_idx, p in enumerate(phrases):
        if not _valid_t(p.start, 1.3):
            continue
        joined = " ".join(w.text for w in p.words)
        if _STORY_CINEMA_REGEX.search(joined) or (mood in ("emotional", "dramatic") and len(p.words) >= 5):
            candidates.append((7.6, p.start, "cinematic_bars", "pink" if mood == "emotional" else "cyan", 1.55, 0.90))
        elif p_idx == 0 or any(w.color == "cyan" for w in p.words):
            candidates.append((7.2, p.start, "smooth_zoom_in", "cyan", 1.25, 0.85))

    # E. Exact Emoji Pop Moments -> subtle glow_pulse right on the emoji pop
    for em in emojis:
        if _valid_t(em.start, 0.7):
            candidates.append((7.5, em.start, "glow_pulse", em.glow_color, 0.48, 0.80))

    # Select highest-priority exact moments while keeping clean spacing and diverse kinds
    candidates.sort(key=lambda c: (-c[0], c[1]))
    min_gap = min(4.2, max(2.2, outro_start * 0.22))
    chosen: List[ViralProVfxBeat] = []
    for _prio, ts, kind, col, dur, inten in candidates:
        if len(chosen) >= 5:
            break
        if any(abs(ts - ex.start) < min_gap for ex in chosen):
            continue
        chosen.append(
            ViralProVfxBeat(
                kind=kind,
                start=round(ts, 3),
                duration=round(dur, 3),
                intensity=inten,
                color=col,
            )
        )
    chosen.sort(key=lambda b: b.start)
    return chosen


def _dedupe_and_space_vfx(beats: List[ViralProVfxBeat], min_gap: float = 4.2, max_beats: int = 5) -> List[ViralProVfxBeat]:
    """Guarantees clean spacing and ZERO consecutive duplicate VFX kinds."""
    beats.sort(key=lambda b: b.start)
    cleaned: List[ViralProVfxBeat] = []
    for b in beats:
        if cleaned and (b.start - cleaned[-1].start) < min_gap:
            continue
        if cleaned and cleaned[-1].kind == b.kind:
            # Swap to a complementary non-repeating animation
            alts = [k for k in VALID_VFX_KINDS if k != b.kind]
            b = ViralProVfxBeat(
                kind=alts[len(cleaned) % len(alts)],
                start=b.start,
                duration=b.duration,
                intensity=b.intensity,
                color=b.color,
            )
        cleaned.append(b)
        if len(cleaned) >= max_beats:
            break
    return cleaned


def direct_viral_pro_edit(
    *,
    base_video_path: Path,
    ffmpeg_bin: str,
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    clip_duration: float,
    category: Optional[str],
    hook_title: Optional[str],
    settings: Settings,
    narrator_offset: float = 0.0,
) -> ViralProEditPlan:
    raw_words = _extract_clip_words(segments, clip_start, clip_end, narrator_offset=narrator_offset)
    audio_peaks = detect_audio_energy_spikes(base_video_path, ffmpeg_bin)
    shot_cuts = detect_visual_shot_cuts(base_video_path)

    text_blob = " ".join(w[0] for w in raw_words) + " " + (hook_title or "")
    mood = _infer_mood(category, text_blob)

    outro_dur = min(2.40, max(1.35, clip_duration * 0.13)) if clip_duration >= 5.0 else 0.0
    outro_start = max(1.0, clip_duration - outro_dur) if outro_dur > 0.0 else clip_duration

    ai_script = _call_gemini_viral_director(
        raw_words=raw_words,
        clip_duration=clip_duration,
        category=category,
        hook_title=hook_title,
        audio_peaks=audio_peaks,
        shot_cuts=shot_cuts,
        settings=settings,
    )
    source = "gemini" if ai_script else "heuristic"

    word_overrides: Dict[int, Tuple[str, str]] = {}
    if ai_script:
        ai_mood = str(ai_script.get("mood") or "").strip().lower()
        if ai_mood in ("emotional", "hype", "funny", "dramatic"):
            mood = ai_mood
        for wh in ai_script.get("word_highlights") or []:
            if not isinstance(wh, dict):
                continue
            try:
                idx = int(wh.get("index", -1))
            except (TypeError, ValueError):
                continue
            col = str(wh.get("color") or "white").strip().lower()
            st = str(wh.get("style") or "filled").strip().lower()
            if idx >= 0 and col in NEON_COLORS_RGB:
                if st not in ("filled", "hollow", "italic_punch"):
                    st = "filled"
                word_overrides[idx] = (col, st)

    phrases = _group_words_into_phrases(
        raw_words=raw_words,
        shot_cuts=shot_cuts,
        mood=mood,
        outro_start=outro_start,
        word_color_overrides=word_overrides or None,
    )

    action_tags: List[ViralProActionTag] = []
    emojis: List[ViralProEmojiCue] = []
    vfx_beats: List[ViralProVfxBeat] = []
    outro: Optional[ViralProOutro] = None

    if ai_script:
        for raw_tag in (ai_script.get("action_tags") or [])[:2]:
            if not isinstance(raw_tag, dict):
                continue
            t = _snap_time_to_word_index(raw_tag, raw_words, narrator_offset)
            dur = max(0.85, min(1.85, float(raw_tag.get("duration", 1.30))))
            col = str(raw_tag.get("color") or "cyan").strip().lower()
            if col not in NEON_COLORS_RGB:
                col = "cyan"
            if 0.5 <= t <= outro_start - 1.0 and all(abs(t - ex.start) >= 5.0 for ex in action_tags):
                txt = _ensure_asterisk_tag(str(raw_tag.get("text") or ""))
                y_r = 0.36 if any(p.start <= t <= p.end for p in phrases) else 0.48
                action_tags.append(
                    ViralProActionTag(
                        text=txt,
                        start=round(t, 3),
                        end=round(min(outro_start - 0.15, t + dur), 3),
                        color=col,
                        y_ratio=y_r,
                        typewriter=True,
                    )
                )

        # Strictly verify AI-directed emojis against transcript context & anchor to exact word_index!
        for raw_em in (ai_script.get("emojis") or [])[:4]:
            if len(emojis) >= 2:
                break
            if not isinstance(raw_em, dict):
                continue
            ek = str(raw_em.get("emoji_key") or "").strip().lower()
            if ek not in VALID_EMOJI_KEYS:
                continue
            t = _snap_time_to_word_index(raw_em, raw_words, narrator_offset)
            dur = max(0.80, min(1.60, float(raw_em.get("duration", 1.20))))
            if not (0.45 <= t <= outro_start - 1.0):
                continue
            if any(abs(t - ex.start) < 6.0 for ex in emojis):
                continue
            if not _emoji_matches_context(ek, t, raw_words, text_blob):
                logger.info("Skipping mismatched AI emoji '%s' at %.1fs", ek, t)
                continue
            xr = max(0.24, min(0.76, float(raw_em.get("x_ratio", 0.58))))
            yr = max(0.20, min(0.36, float(raw_em.get("y_ratio", 0.28))))
            anim = str(raw_em.get("animation") or "pop_float").strip().lower()
            if anim not in ("pop_float", "above_head", "burst_ring"):
                anim = "pop_float"
            gcol = str(raw_em.get("glow_color") or "cyan").strip().lower()
            if gcol not in NEON_COLORS_RGB:
                gcol = "cyan"
            emojis.append(
                ViralProEmojiCue(
                    emoji_key=ek,
                    start=round(t, 3),
                    end=round(min(outro_start - 0.15, t + dur), 3),
                    x_ratio=xr,
                    y_ratio=yr,
                    size_ratio=0.17,
                    animation=anim,
                    glow_color=gcol,
                )
            )

        for raw_vb in (ai_script.get("vfx_beats") or [])[:8]:
            if not isinstance(raw_vb, dict):
                continue
            kind = str(raw_vb.get("kind") or "").strip().lower()
            kind = _LEGACY_VFX_MAP.get(kind, kind)
            if kind not in VALID_VFX_KINDS:
                continue
            raw_t = _snap_time_to_word_index(raw_vb, raw_words, narrator_offset)
            t = _snap_vfx_to_exact_moment(
                kind, raw_t, raw_words, phrases, audio_peaks, shot_cuts
            )
            default_dur = 1.25 if kind in ("smooth_zoom_in", "cinematic_bars") else (0.75 if kind == "desat_focus" else 0.42)
            dur = max(0.24, min(1.80, float(raw_vb.get("duration", default_dur))))
            inten = max(0.40, min(1.05, float(raw_vb.get("intensity", 0.85))))
            col = str(raw_vb.get("color") or "cyan").strip().lower()
            if col not in NEON_COLORS_RGB:
                col = "cyan"
            if 0.35 <= t <= outro_start - 0.6:
                vfx_beats.append(
                    ViralProVfxBeat(
                        kind=kind,
                        start=round(t, 3),
                        duration=round(dur, 3),
                        intensity=inten,
                        color=col,
                    )
                )

        raw_outro = ai_script.get("outro")
        if outro_dur > 0.0 and isinstance(raw_outro, dict):
            def_tag, def_em, def_col, def_st = _default_outro_for_mood(mood, text_blob)
            o_tag = _ensure_asterisk_tag(str(raw_outro.get("tag") or def_tag), fallback=def_tag)
            o_em = str(raw_outro.get("emoji_key") or def_em).strip().lower()
            if o_em not in VALID_EMOJI_KEYS or not _emoji_matches_context(o_em, outro_start, raw_words, text_blob):
                o_em = def_em
            o_col = str(raw_outro.get("color") or def_col).strip().lower()
            if o_col not in NEON_COLORS_RGB:
                o_col = def_col
            o_st = str(raw_outro.get("style") or def_st).strip().lower()
            if o_st not in ("wholesome_glow", "skull_dark", "comedy_ring"):
                o_st = def_st
            outro = ViralProOutro(
                start_time=round(outro_start, 3),
                end_time=round(clip_duration, 3),
                tag=o_tag,
                emoji_key=o_em,
                color=o_col,
                style=o_st,
            )

    # -----------------------------------------------------------------------
    # Strict Whole-Word Heuristic Enrichment (NO random/mismatched spam!)
    # -----------------------------------------------------------------------
    if outro_dur > 0.0 and outro is None:
        def_tag, def_em, def_col, def_st = _default_outro_for_mood(mood, text_blob)
        outro = ViralProOutro(
            start_time=round(outro_start, 3),
            end_time=round(clip_duration, 3),
            tag=def_tag,
            emoji_key=def_em,
            color=def_col,
            style=def_st,
        )

    # Only add heuristic emojis when an EXACT whole-word topic/question genuinely matches!
    # NEVER force random emojis if nothing matches!
    if not emojis and outro_start > 4.5:
        used_keys: set[str] = set()
        for p in phrases:
            if len(emojis) >= 2:
                break
            if p.end < 0.45 or p.start > outro_start - 1.2:
                continue
            joined = " ".join(w.text for w in p.words)
            matched_em: Optional[Tuple[str, str, str, float]] = None
            for rx, ek, gcol in _LITERAL_TOPIC_EMOJI_RULES:
                m = re.search(rx, joined, re.IGNORECASE)
                if ek not in used_keys and m is not None:
                    # Anchor emoji right on the exact matched word's start time!
                    cue_t = p.start
                    for w in p.words:
                        if re.search(rx, w.text, re.IGNORECASE):
                            cue_t = w.start
                            break
                    cue_t = max(0.35, cue_t)
                    matched_em = (ek, gcol, "pop_float", cue_t)
                    break
            if matched_em is None and "?" in joined and "question" not in used_keys and len(p.words) >= 2:
                matched_em = ("question", "cyan", "above_head", max(0.45, p.start))
            if matched_em is not None:
                ek, gcol, anim, cue_t = matched_em
                if cue_t > outro_start - 1.0:
                    continue
                if any(abs(cue_t - ex.start) < 5.5 for ex in emojis):
                    continue
                used_keys.add(ek)
                emojis.append(
                    ViralProEmojiCue(
                        emoji_key=ek,
                        start=round(cue_t, 3),
                        end=round(min(outro_start - 0.2, cue_t + 1.25), 3),
                        x_ratio=0.60 if len(emojis) % 2 == 0 else 0.38,
                        y_ratio=0.27,
                        size_ratio=0.17,
                        animation=anim,
                        glow_color=gcol,
                    )
                )

    # At most 1 tasteful heuristic action tag ONLY if Gemini didn't provide any and clip has a real energy peak
    if not action_tags and outro_start > 6.0 and audio_peaks:
        best_peak_t = max(
            (pt for pt in audio_peaks if 1.2 <= pt[0] <= outro_start - 1.8),
            key=lambda x: x[1],
            default=None,
        )
        if best_peak_t is not None:
            at = best_peak_t[0]
            default_tag = (
                ("*HEARTWARMING*", "green")
                if mood == "emotional"
                else ("*NO WAY*", "cyan")
                if mood == "funny"
                else ("*WAIT FOR IT*", "cyan")
            )
            y_r = 0.36 if any(p.start <= at <= p.end for p in phrases) else 0.48
            action_tags.append(
                ViralProActionTag(
                    text=default_tag[0],
                    start=round(at, 3),
                    end=round(min(outro_start - 0.25, at + 1.30), 3),
                    color=default_tag[1],
                    y_ratio=y_r,
                    typewriter=True,
                )
            )

    # Moment-matched sleek VFX beats ONLY on exact audio spikes, shot cuts, or spoken beat words!
    # NEVER places arbitrary percentage-based filler animations on dead air!
    min_vfx_gap = min(4.2, max(2.2, outro_start * 0.22))
    if len(vfx_beats) < 2 and outro_start > 4.5:
        moment_beats = _detect_moment_matched_vfx_beats(
            mood=mood,
            outro_start=outro_start,
            raw_words=raw_words,
            phrases=phrases,
            audio_peaks=audio_peaks,
            shot_cuts=shot_cuts,
            emojis=emojis,
        )
        for mb in moment_beats:
            if all(abs(mb.start - ex.start) >= min_vfx_gap for ex in vfx_beats):
                vfx_beats.append(mb)

    vfx_beats = _dedupe_and_space_vfx(vfx_beats, min_gap=min_vfx_gap, max_beats=5)
    action_tags.sort(key=lambda a: a.start)
    emojis.sort(key=lambda e: e.start)

    plan = ViralProEditPlan(
        mood=mood,
        duration=round(clip_duration, 3),
        phrases=phrases,
        action_tags=action_tags,
        emojis=emojis,
        vfx_beats=vfx_beats,
        shot_cuts=shot_cuts,
        outro=outro,
        source=source,
    )
    plan.sfx_cues = _synthesize_sfx_cues_from_plan(plan)

    logger.info(
        "Viral Pro Director (%s): mood=%s phrases=%d tags=%d emojis=%s vfx=%s outro=%s",
        plan.source,
        plan.mood,
        len(plan.phrases),
        len(plan.action_tags),
        [e.emoji_key for e in plan.emojis],
        [v.kind for v in plan.vfx_beats],
        plan.outro.tag if plan.outro else "none",
    )
    return plan
