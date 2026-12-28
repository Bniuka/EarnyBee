"""
Viral Pro AI Director:
  Analyzes a clip's word-level transcript, audio energy spikes, visual shot cuts,
  category, and hook title — then directs a complete frame-accurate @deagzzzshorts-style
  ViralProEditPlan using Gemini (with a rich deterministic heuristic fallback).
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
    "heart_mend",
    "skull",
    "joy",
    "sob",
    "fire",
    "mind_blown",
    "question",
    "scream",
    "hundred",
    "crown",
    "drumstick",
    "lightning",
    "pray",
    "angry",
    "eyes",
    "broken_heart",
    "party",
    "siren",
    "muscle",
    "handshake",
    "heart",
    "clap",
    "cold",
    "raised_hands",
)

VALID_VFX_KINDS = (
    "red_flash",
    "green_flash",
    "white_flash",
    "gradient_leak",
    "bw_zoom_pause",
    "speed_lines",
    "photo_snap",
    "punch_zoom",
)

VALID_COLORS = tuple(NEON_COLORS_RGB.keys())

# Semantic word lexicons for ultra-expressive neon color variety
_RED_WORDS = {
    "fuck", "f*ck", "fucking", "shit", "bitch", "hell", "damn", "crash", "hit",
    "mad", "angry", "hurt", "hurts", "pain", "kill", "dead", "die", "dying",
    "fat", "ugly", "hate", "stop", "never", "wrong", "crazy", "insane", "broken",
    "broke", "danger", "blood", "punch", "kick", "kicked", "scream", "yelling",
    "accidentally", "problem", "lame", "nah", "no", "dont", "don't", "cant", "can't",
    "shocked", "scary", "worst", "fail", "failed", "lost", "lose", "broke", "fight",
    "steal", "stolen", "snatch", "fire", "burn", "destroyed", "cooked", "cooked!",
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
    "billion", "secret", "truth", "fact", "first", "last", "one", "two", "three",
    "remember", "dream", "game", "life", "world", "time", "fast", "speed", "king",
    "goat", "banana", "chicken", "kfc", "robot", "bike", "biker", "car", "driver",
    "pikachu", "chinese", "money", "viral", "crazy", "wild", "unbelievable",
}

_PINK_WORDS = {
    "heart", "changed", "change", "feel", "feeling", "feelings", "sorry", "cry",
    "crying", "tears", "gift", "christmas", "myself", "give", "problem", "girl",
    "mom", "dad", "kid", "family", "friend", "friends", "soul", "god", "omg",
    "please", "miss", "alone", "voice", "beautiful", "cute", "sweet", "forever",
    "people", "everyone", "everybody", "uncomfortable", "for", "thank",
}

_CYAN_WORDS = {
    "okay", "alright", "check", "cool", "chill", "ice", "cold", "water", "sky",
    "future", "ai", "tech", "bot", "stream", "camera", "video", "phone", "online",
    "back", "front", "side", "home", "tour", "trainer", "night", "morning", "today",
}


def _clean_word_key(word: str) -> str:
    return re.sub(r"[^a-z0-9'\*]+", "", word.lower())


def _extract_clip_words(
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    narrator_offset: float = 0.0,
) -> List[Tuple[str, float, float]]:
    """Extracts `(text, rel_start, rel_end)` words within `[clip_start, clip_end]`."""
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
    """
    Scans the clip's mono audio in 100ms windows and returns the top `(time_sec, z_score)`
    loud energy spikes (screams, crashes, punchlines, laughs, hits).
    """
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
        win = 1600  # 100ms
        n_win = len(samples) // win
        if n_win < 6:
            return []
        frames = samples[: n_win * win].reshape(n_win, win)
        rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-9)
        mean_r = float(np.mean(rms))
        std_r = float(np.std(rms)) + 1e-6
        z = (rms - mean_r) / std_r

        # Also look for sudden positive jumps (crash/clap/impact transients)
        diff = np.maximum(0.0, np.diff(rms, prepend=rms[0]))
        diff_z = (diff - float(np.mean(diff))) / (float(np.std(diff)) + 1e-6)
        combined = 0.60 * z + 0.40 * diff_z

        candidates: List[Tuple[float, float]] = []
        for idx in range(1, n_win - 1):
            score = float(combined[idx])
            if score >= 1.35 and score >= float(combined[idx - 1]) and score >= float(combined[idx + 1]):
                candidates.append((round(idx * 0.1, 2), round(score, 2)))

        candidates.sort(key=lambda item: item[1], reverse=True)
        # Non-maximum suppression: keep peaks >= 2.2s apart
        chosen: List[Tuple[float, float]] = []
        for t_sec, sc in candidates:
            if all(abs(t_sec - prev_t) >= 2.2 for prev_t, _ in chosen):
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
    """Fast low-res HSV histogram + frame difference shot-cut detector."""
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
    # Lexical cues
    funny_hits = sum(1 for w in ("laugh", "bro", "crazy", "fat", "chicken", "kfc", "joke", "funny", "lol", "wtf") if w in lower)
    emo_hits = sum(1 for w in ("sorry", "okay", "thank", "hug", "changed my life", "kind", "kid", "gift", "love", "cry") if w in lower)
    hype_hits = sum(1 for w in ("kick", "fight", "crash", "hit", "mad", "robot", "fast", "destroy", "win", "beast", "million") if w in lower)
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

    # Neutral words stay crisp white (with occasional hollow outline accent on long words)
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
    """Groups timed words into punchy 2-4 word center-screen neon phrases."""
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
            boost = 1.12 if (txt.endswith("!") or txt.endswith("?") or col in ("red", "green")) else 1.0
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
        # Ensure at least 1 glowing accent word per phrase — starring #00DFFF electric cyan!
        if not has_colored and p_words:
            # Pick the longest content word in the phrase
            best_i = max(range(len(p_words)), key=lambda i: len(_clean_word_key(p_words[i].text)))
            palette_cycle = (
                ("cyan", "pink", "cyan", "green", "yellow")
                if mood == "emotional"
                else ("cyan", "yellow", "cyan", "red", "green")
                if mood == "funny"
                else ("cyan", "red", "cyan", "yellow", "green")
            )
            p_words[best_i].color = palette_cycle[p_idx % len(palette_cycle)]

        # Occasional stylish hollow-outline emphasis on a whole 2-3 word dramatic phrase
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
                    y_ratio=0.52,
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

    # Clamp overlaps cleanly so phrases never collide on screen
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
    """
    Calls Gemini to direct a @deagzzzshorts-style Viral Pro edit script with exact
    timestamps for *ACTION TAGS*, glowing emojis, color gradient flashes, camera beats,
    semantic neon word highlights, and the signature viral outro beat drop.
    """
    api_key = (settings.gemini_api_key or "").strip()
    if not api_key or clip_duration < 2.0:
        return None

    # Compact numbered transcript for Gemini (keeps token count tiny & response fast!)
    lines: List[str] = []
    chunk: List[str] = []
    chunk_start = 0.0
    for idx, (txt, ws, _we) in enumerate(raw_words[:260]):
        if not chunk:
            chunk_start = ws
        chunk.append(f"[{idx}]{txt}")
        if len(chunk) >= 8 or txt.endswith((".", "!", "?")):
            lines.append(f"{chunk_start:.2f}s: " + " ".join(chunk))
            chunk = []
    if chunk:
        lines.append(f"{chunk_start:.2f}s: " + " ".join(chunk))

    transcript_block = "\n".join(lines[:45]) if lines else "(minimal speech)"
    peaks_str = ", ".join(f"{t:.1f}s (z={z:.1f})" for t, z in audio_peaks[:8]) or "none"
    cuts_str = ", ".join(f"{t:.1f}s" for t in shot_cuts[:12]) or "none"

    prompt = f"""You are a viral YouTube Shorts / TikTok video editor who edits in the EXACT style of @deagzzzshorts (millions of views per Short).
Direct a frame-accurate Viral Pro edit script for this {clip_duration:.1f}-second vertical clip.

CLIP METADATA:
- Category: {category or 'general'}
- Hook title: {hook_title or 'Viral Moment'}
- Loud audio impact/laugh/scream spikes: {peaks_str}
- Camera shot cuts: {cuts_str}

TIMED TRANSCRIPT ([word_index]word):
{transcript_block}

AVAILABLE EMOJI KEYS (choose ONLY from this exact list):
{", ".join(VALID_EMOJI_KEYS)}

AVAILABLE NEON COLORS: white, red, orange, yellow, green, cyan, pink, purple
AVAILABLE VFX BEAT KINDS:
- red_flash (crimson screen flash + camera shake on shock/roast/crash/anger)
- green_flash (neon green screen tint flash on YES/win/wholesome agreement)
- white_flash (bright exposure flash before impact or reveal)
- gradient_leak (warm orange/magenta/cyan color gradient edge light-leak transition)
- bw_zoom_pause (brief B&W desaturated zoom pause for "WAIT" / dramatic shock)
- speed_lines (anime radial speed lines when yelling/hyped)
- photo_snap (brief polaroid photo freeze + white flash on wholesome/iconic moment)
- punch_zoom (snappy punch-in camera zoom + whip blur on punchlines)

Return STRICT JSON ONLY matching this exact schema:
{{
  "mood": "emotional" | "hype" | "funny" | "dramatic",
  "word_highlights": [
    {{"index": 3, "color": "red", "style": "filled" | "hollow" | "italic_punch"}}
  ],
  "action_tags": [
    {{"text": "*SHOCKED*", "time": 4.2, "duration": 1.35, "color": "red"}}
  ],
  "emojis": [
    {{"emoji_key": "question", "time": 8.5, "duration": 1.3, "x_ratio": 0.62, "y_ratio": 0.28, "animation": "above_head" | "pop_float" | "burst_ring", "glow_color": "yellow"}}
  ],
  "vfx_beats": [
    {{"kind": "red_flash", "time": 4.1, "duration": 0.42, "intensity": 1.0, "color": "red"}}
  ],
  "outro": {{
    "tag": "*W MOMENT*",
    "emoji_key": "heart_mend",
    "color": "green",
    "style": "wholesome_glow" | "skull_dark" | "comedy_ring"
  }}
}}

RULES:
1. Place 2 to 5 punchy, funny, or dramatic *ACTION TAGS* (ALWAYS wrapped in asterisks like *SHOCKED*, *CRASH*, *NO WAY*, *CONTROLLING LAUGH*, *GIVES HIM A HUG*, *GETS MAD*, *TAKING NO CREDIT*, *REAL TALK*) right on key beats/pauses — NEVER overlap with the final 2.6 seconds (outro).
2. Place 2 to 5 contextual floating emojis timed directly to jokes, questions (`question`), shock (`mind_blown`/`scream`), roasts (`skull`/`fire`), laughs (`joy`/`sob`), food (`drumstick`), or heartwarming beats (`heart_mend`/`pray`).
3. Place 4 to 8 diverse VFX beats synced to audio spikes, punchlines, and shot cuts. Use color gradient leaks (`gradient_leak`), `red_flash`, `green_flash`, `punch_zoom`, `bw_zoom_pause`, `speed_lines`, `white_flash` tastefully so the video feels alive without blinding the viewer.
4. Highlight 12 to 35 emotionally punchy words in `word_highlights` — favor `cyan` (#00DFFF electric blue-cyan) as the signature primary neon highlight color alongside semantic accents (red for danger/shock/roasts, green for wholesome/yes/wins, yellow for questions/hooks, pink for emotional/personal, hollow for dramatic contrast).
5. Craft a killer 2-4 word outro `tag` wrapped in asterisks (e.g. `*W MOMENT*`, `*KINDEST PERSON EVER*`, `*BRO WILL REMEMBER*`, `*BROKE CHARACTER*`, `*ABSOLUTE LEGEND*`) paired with the perfect `emoji_key` and `style`."""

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
            "temperature": 0.65,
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


def _default_outro_for_mood(mood: str, hook_title: Optional[str]) -> Tuple[str, str, str, str]:
    """Returns `(tag, emoji_key, color, style)`."""
    if mood == "emotional":
        return ("*W MOMENT*", "heart_mend", "green", "wholesome_glow")
    if mood == "funny":
        return ("*BROKE CHARACTER*", "joy", "orange", "comedy_ring")
    if mood == "hype":
        return ("*BRO WILL REMEMBER*", "skull", "red", "skull_dark")
    # Dramatic / insight
    if hook_title and any(w in hook_title.lower() for w in ("kind", "help", "save", "love", "kid", "life")):
        return ("*RESPECT*", "heart_mend", "green", "wholesome_glow")
    return ("*REAL TALK*", "fire", "yellow", "skull_dark")


def _synthesize_sfx_cues_from_plan(plan: ViralProEditPlan) -> List[ViralProSfxCue]:
    """Generates precision-timed viral SFX cues synced to every action tag, emoji, VFX beat, and outro."""
    cues: List[ViralProSfxCue] = []
    last_heavy_t = -1.0

    # 1. Opening punch whoosh
    if plan.duration >= 3.0:
        cues.append(ViralProSfxCue("whoosh_fast", 0.08, volume=0.45))

    # 2. Typewriter mechanical key click bursts for every *ACTION TAG*!
    for tag in plan.action_tags:
        if tag.typewriter:
            n_chars = max(3, len(tag.text))
            # Click every 2 characters so it sounds rapid & authentic without clutter
            for ci in range(0, n_chars, 2):
                ct = tag.start + ci * tag.char_interval
                if ct < tag.end - 0.05:
                    cues.append(
                        ViralProSfxCue(
                            "typewriter_tick",
                            round(ct, 3),
                            volume=0.38 if ci > 0 else 0.48,
                            pan=-0.12 if (ci // 2) % 2 == 0 else 0.12,
                        )
                    )
        else:
            cues.append(ViralProSfxCue("pop_emoji", round(tag.start, 3), volume=0.52))

    # 3. VFX beat SFX
    for beat in sorted(plan.vfx_beats, key=lambda b: b.start):
        t = round(beat.start, 3)
        if beat.kind == "red_flash":
            if t - last_heavy_t >= 1.2:
                sfx = "impact_hit" if beat.intensity >= 1.05 else "vine_boom"
                cues.append(ViralProSfxCue(sfx, t, volume=0.68))
                last_heavy_t = t
        elif beat.kind == "green_flash":
            cues.append(ViralProSfxCue("ding_sparkle", t, volume=0.52))
        elif beat.kind == "white_flash":
            cues.append(ViralProSfxCue("flash_snap", t, volume=0.55))
        elif beat.kind == "bw_zoom_pause":
            cues.append(ViralProSfxCue("record_scratch", t, volume=0.55))
        elif beat.kind == "photo_snap":
            cues.append(ViralProSfxCue("camera_shutter", t, volume=0.66))
        elif beat.kind == "speed_lines":
            if t - last_heavy_t >= 1.2:
                cues.append(ViralProSfxCue("impact_hit", t, volume=0.62))
                last_heavy_t = t
        elif beat.kind in ("gradient_leak", "punch_zoom"):
            cues.append(ViralProSfxCue("whoosh_fast", t, volume=0.44))

    # 4. Emoji pop / question boing SFX
    for em in plan.emojis:
        sfx = "question_huh" if em.emoji_key == "question" else "pop_emoji"
        cues.append(ViralProSfxCue(sfx, round(em.start, 3), volume=0.50))

    # 5. Signature Viral Outro Riser + Beat Drop + Typewriter tag!
    if plan.outro is not None:
        os_t = plan.outro.start_time
        if os_t >= 1.2:
            cues.append(ViralProSfxCue("riser_drop", round(max(0.1, os_t - 0.72), 3), volume=0.46))
        cues.append(ViralProSfxCue("flash_snap", round(os_t, 3), volume=0.50))
        if plan.outro.style == "wholesome_glow":
            cues.append(ViralProSfxCue("glimmer_swell", round(os_t + 0.03, 3), volume=0.64))
        elif plan.outro.style == "comedy_ring":
            cues.append(ViralProSfxCue("laugh_sting", round(os_t + 0.02, 3), volume=0.66))
        else:
            cues.append(ViralProSfxCue("dark_bass_drop", round(os_t + 0.02, 3), volume=0.72))

    cues.sort(key=lambda c: c.time)
    return cues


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
    """
    Produces a complete, frame-accurate `ViralProEditPlan`:
      - Runs fast audio spike & shot cut detection
      - Invokes Gemini Viral Director (falling back cleanly to deterministic heuristics)
      - Guarantees rich neon multi-color captions, typewriter *ACTION TAGS*, glowing
        emojis, color gradient flashes, camera zooms/shakes, 14-sound SFX cues, and
        the signature @deagzzzshorts viral outro beat drop!
    """
    raw_words = _extract_clip_words(segments, clip_start, clip_end, narrator_offset=narrator_offset)
    audio_peaks = detect_audio_energy_spikes(base_video_path, ffmpeg_bin)
    shot_cuts = detect_visual_shot_cuts(base_video_path)

    text_blob = " ".join(w[0] for w in raw_words) + " " + (hook_title or "")
    mood = _infer_mood(category, text_blob)

    # Signature Viral Outro occupies the final ~2.2-2.5s (scaled down cleanly for very short clips)
    outro_dur = min(2.45, max(1.35, clip_duration * 0.14)) if clip_duration >= 5.0 else 0.0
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

    # Extract AI mood & word highlights if present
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

    # Parse AI-directed action tags, emojis, VFX beats, and outro
    if ai_script:
        for raw_tag in (ai_script.get("action_tags") or [])[:5]:
            if not isinstance(raw_tag, dict):
                continue
            t = float(raw_tag.get("time", -1.0)) + narrator_offset
            dur = max(0.8, min(2.2, float(raw_tag.get("duration", 1.35))))
            col = str(raw_tag.get("color") or "red").strip().lower()
            if col not in NEON_COLORS_RGB:
                col = "red"
            if 0.3 <= t <= outro_start - 0.9:
                txt = _ensure_asterisk_tag(str(raw_tag.get("text") or ""))
                # Place cleanly above dialogue if overlapping a phrase
                y_r = 0.38 if any(p.start <= t <= p.end for p in phrases) else 0.48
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

        for raw_em in (ai_script.get("emojis") or [])[:5]:
            if not isinstance(raw_em, dict):
                continue
            ek = str(raw_em.get("emoji_key") or "").strip().lower()
            if ek not in VALID_EMOJI_KEYS:
                continue
            t = float(raw_em.get("time", -1.0)) + narrator_offset
            dur = max(0.75, min(2.0, float(raw_em.get("duration", 1.25))))
            if 0.4 <= t <= outro_start - 0.8:
                xr = max(0.22, min(0.78, float(raw_em.get("x_ratio", 0.55))))
                yr = max(0.20, min(0.72, float(raw_em.get("y_ratio", 0.34))))
                anim = str(raw_em.get("animation") or "pop_float").strip().lower()
                if anim not in ("pop_float", "above_head", "burst_ring"):
                    anim = "pop_float"
                gcol = str(raw_em.get("glow_color") or "yellow").strip().lower()
                if gcol not in NEON_COLORS_RGB:
                    gcol = "yellow"
                emojis.append(
                    ViralProEmojiCue(
                        emoji_key=ek,
                        start=round(t, 3),
                        end=round(min(outro_start - 0.15, t + dur), 3),
                        x_ratio=xr,
                        y_ratio=yr,
                        size_ratio=0.18,
                        animation=anim,
                        glow_color=gcol,
                    )
                )

        for raw_vb in (ai_script.get("vfx_beats") or [])[:10]:
            if not isinstance(raw_vb, dict):
                continue
            kind = str(raw_vb.get("kind") or "").strip().lower()
            if kind not in VALID_VFX_KINDS:
                continue
            t = float(raw_vb.get("time", -1.0)) + narrator_offset
            dur = max(0.22, min(1.35, float(raw_vb.get("duration", 0.42))))
            inten = max(0.45, min(1.35, float(raw_vb.get("intensity", 1.0))))
            col = str(raw_vb.get("color") or ("green" if kind == "green_flash" else "red")).strip().lower()
            if col not in NEON_COLORS_RGB:
                col = "red"
            if 0.15 <= t <= outro_start - 0.35:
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
            def_tag, def_em, def_col, def_st = _default_outro_for_mood(mood, hook_title)
            o_tag = _ensure_asterisk_tag(str(raw_outro.get("tag") or def_tag), fallback=def_tag)
            o_em = str(raw_outro.get("emoji_key") or def_em).strip().lower()
            if o_em not in VALID_EMOJI_KEYS:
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
    # Heuristic Enrichment / Fallback Guarantees
    # Ensures EVERY Viral Pro clip has unmistakable @deagzzzshorts richness!
    # -----------------------------------------------------------------------
    if outro_dur > 0.0 and outro is None:
        def_tag, def_em, def_col, def_st = _default_outro_for_mood(mood, hook_title)
        outro = ViralProOutro(
            start_time=round(outro_start, 3),
            end_time=round(clip_duration, 3),
            tag=def_tag,
            emoji_key=def_em,
            color=def_col,
            style=def_st,
        )

    # Ensure at least 2-3 punchy *ACTION TAGS* if Gemini didn't produce enough
    if len(action_tags) < 2 and outro_start > 5.0:
        tag_templates = {
            "emotional": [("*WAIT FOR IT*", "cyan"), ("*HEARTWARMING*", "green"), ("*PURE KINDNESS*", "pink")],
            "funny": [("*NO WAY*", "cyan"), ("*CONTROLLING LAUGH*", "yellow"), ("*CAUGHT IN 4K*", "orange")],
            "hype": [("*LOCKED IN*", "cyan"), ("*INSANE MOMENT*", "red"), ("*UNSTOPPABLE*", "green")],
            "dramatic": [("*PLOT TWIST*", "cyan"), ("*WAIT A SECOND*", "yellow"), ("*REALIZATION*", "cyan")],
        }
        tpls = tag_templates.get(mood, tag_templates["dramatic"])
        # Anchor to top audio spikes or evenly spaced beats
        min_tag_gap = min(3.2, max(1.75, outro_start * 0.32))
        anchor_times = [t for t, _ in audio_peaks if 1.0 <= t <= outro_start - 1.6]
        if len(anchor_times) < 2:
            anchor_times = [outro_start * 0.22, outro_start * 0.62]
        for idx, at in enumerate(anchor_times[:3]):
            if all(abs(at - existing.start) >= min_tag_gap for existing in action_tags):
                txt, col = tpls[idx % len(tpls)]
                y_r = 0.38 if any(p.start <= at <= p.end for p in phrases) else 0.48
                action_tags.append(
                    ViralProActionTag(
                        text=txt,
                        start=round(at, 3),
                        end=round(min(outro_start - 0.25, at + 1.35), 3),
                        color=col,
                        y_ratio=y_r,
                        typewriter=True,
                    )
                )

    # Ensure contextual floating emojis on questions, strong exclamations, and energy beats
    if len(emojis) < 2 and outro_start > 4.5:
        for p in phrases:
            if len(emojis) >= 4:
                break
            joined = " ".join(w.text for w in p.words)
            ek: Optional[str] = None
            gcol = "yellow"
            anim = "pop_float"
            if "?" in joined:
                ek, gcol, anim = "question", "yellow", "above_head"
            elif any(k in joined.lower() for k in ("chicken", "kfc", "food", "eat")):
                ek, gcol = "drumstick", "orange"
            elif any(k in joined.lower() for k in ("crazy", "insane", "wild", "what the", "no way")):
                ek, gcol = "mind_blown", "red"
            elif any(k in joined.lower() for k in ("thank", "hug", "love", "kind", "good", "okay")):
                ek, gcol = "heart_mend", "pink"
            elif any(k in joined.lower() for k in ("laugh", "funny", "joke", "fat", "lame")):
                ek, gcol = "joy", "yellow"
            elif any(k in joined.lower() for k in ("mad", "angry", "hurt", "crash", "hit")):
                ek, gcol = "skull", "red"
            if ek and all(abs(p.start - ex.start) >= 3.5 for ex in emojis) and p.start <= outro_start - 1.2:
                emojis.append(
                    ViralProEmojiCue(
                        emoji_key=ek,
                        start=round(p.start, 3),
                        end=round(min(outro_start - 0.2, p.start + 1.25), 3),
                        x_ratio=0.62 if len(emojis) % 2 == 0 else 0.36,
                        y_ratio=0.31 if anim == "above_head" else 0.36,
                        size_ratio=0.18,
                        animation=anim,
                        glow_color=gcol,
                    )
                )
        # Guarantee at least 2 emojis even on calm transcripts
        fallback_em = (
            ("heart_mend", "pink"),
            ("raised_hands", "green"),
        ) if mood == "emotional" else (
            ("joy", "yellow"),
            ("skull", "red"),
        ) if mood == "funny" else (
            ("fire", "orange"),
            ("lightning", "cyan"),
        )
        for idx, frac in enumerate((0.30, 0.68)):
            if len(emojis) >= 2:
                break
            t_em = round(outro_start * frac, 3)
            if all(abs(t_em - ex.start) >= 2.8 for ex in emojis):
                ek, gcol = fallback_em[idx % len(fallback_em)]
                emojis.append(
                    ViralProEmojiCue(
                        emoji_key=ek,
                        start=t_em,
                        end=round(min(outro_start - 0.2, t_em + 1.25), 3),
                        x_ratio=0.62 if idx % 2 == 0 else 0.38,
                        y_ratio=0.34,
                        size_ratio=0.18,
                        animation="pop_float",
                        glow_color=gcol,
                    )
                )

    # Ensure rich VFX beats (color gradient flashes, punch zooms, B&W / speed lines / photo snap)
    if len(vfx_beats) < 4 and outro_start > 4.0:
        min_vfx_gap = min(1.8, max(1.0, outro_start * 0.20))
        peak_times = [t for t, _ in audio_peaks if 0.5 <= t <= outro_start - 0.8]
        for f in (0.12, 0.36, 0.60, 0.82):
            cand = round(outro_start * f, 2)
            if len(peak_times) < 5 and all(abs(cand - pt) >= min_vfx_gap for pt in peak_times):
                peak_times.append(cand)
        peak_times.sort()

        mood_beat_cycle = (
            [("gradient_leak", "pink"), ("photo_snap", "white"), ("green_flash", "green"), ("punch_zoom", "cyan")]
            if mood == "emotional"
            else [("red_flash", "red"), ("green_flash", "green"), ("punch_zoom", "yellow"), ("gradient_leak", "orange")]
            if mood == "funny"
            else [("red_flash", "red"), ("speed_lines", "red"), ("white_flash", "white"), ("bw_zoom_pause", "white")]
        )
        for idx, pt in enumerate(peak_times[:6]):
            if all(abs(pt - vb.start) >= min_vfx_gap for vb in vfx_beats):
                kind, col = mood_beat_cycle[idx % len(mood_beat_cycle)]
                dur = 0.72 if kind in ("bw_zoom_pause", "speed_lines") else (0.55 if kind == "gradient_leak" else 0.38)
                vfx_beats.append(
                    ViralProVfxBeat(
                        kind=kind,
                        start=round(pt, 3),
                        duration=dur,
                        intensity=1.0,
                        color=col,
                    )
                )

        # Add snappy subtle gradient leak / punch zoom on a few shot cuts
        for cut_t in shot_cuts[:4]:
            if 1.0 <= cut_t <= outro_start - 1.0 and all(abs(cut_t - vb.start) >= 1.6 for vb in vfx_beats):
                vfx_beats.append(
                    ViralProVfxBeat(
                        kind="gradient_leak" if len(vfx_beats) % 2 == 0 else "punch_zoom",
                        start=round(max(0.1, cut_t - 0.06), 3),
                        duration=0.38,
                        intensity=0.85,
                        color="orange" if mood == "funny" else ("pink" if mood == "emotional" else "cyan"),
                    )
                )

    action_tags.sort(key=lambda a: a.start)
    emojis.sort(key=lambda e: e.start)
    vfx_beats.sort(key=lambda v: v.start)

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
        "Viral Pro Director (%s): mood=%s phrases=%d action_tags=%d emojis=%d vfx=%d sfx=%d outro=%s",
        plan.source,
        plan.mood,
        len(plan.phrases),
        len(plan.action_tags),
        len(plan.emojis),
        len(plan.vfx_beats),
        len(plan.sfx_cues),
        plan.outro.tag if plan.outro else "none",
    )
    return plan
