from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


# Category -> (Short uppercase badge label, ASS accent BGR color)
CATEGORY_BANNER_BADGES: Dict[str, Tuple[str, str]] = {
    "exciting": ("BIG REVEAL", "&H0000EAFF"),                # Vibrant yellow
    "emotional_life_lesson": ("LIFE & HEART", "&H00B480FF"), # Warm rose-gold
    "hard_life_lesson": ("HARD TRUTH", "&H0055D4FF"),        # Bold gold
    "moral_lesson": ("LIFE LESSON", "&H0055D4FF"),           # Warm gold (legacy)
    "emotional": ("MUST HEAR", "&H008080FF"),                # Soft coral/rose
    "surprising": ("PLOT TWIST", "&H00FFF200"),              # Electric cyan
    "story": ("STORYTIME", "&H00FFB464"),                    # Sky blue
    "funny": ("WAIT FOR IT", "&H004CFF00"),                  # Lime green
    "insight": ("PRO TIP", "&H00FFF200"),                    # Electric cyan
    "normal": ("HIGHLIGHT", "&H00FFFFFF"),                   # Clean crisp white
}


@dataclass
class TimedWord:
    text: str
    start: float  # clip-relative seconds
    end: float    # clip-relative seconds


@dataclass(frozen=True)
class CaptionStylePreset:
    font_name: str
    # Base sizes are defined for 1080x1920 and scaled proportionally for 720p / 540p
    font_size_1080: int
    base_color: str       # ASS &HAABBGGRR
    highlight_color: str  # Active spoken word color (&HAABBGGRR)
    outline_color: str
    back_color: str
    outline_1080: int
    shadow_1080: int
    margin_v_1080: int
    border_style: int = 1  # 1 = outline + shadow, 3 = opaque box
    uppercase: bool = True
    italic: bool = False
    animation: str = "pop"  # pop | slam | single_word | kinetic_editorial
    max_words: int = 3
    max_chars: int = 18


CAPTION_PRESETS: Dict[str, CaptionStylePreset] = {
    "default": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=62,
        base_color="&H00FFFFFF",       # Pure white
        highlight_color="&H0000EAFF",  # Vibrant TikTok yellow (BGR: 00 EA FF)
        outline_color="&H00000000",
        back_color="&H80000000",
        outline_1080=5,
        shadow_1080=3,
        margin_v_1080=350,
        uppercase=True,
        animation="pop",
        max_words=3,
        max_chars=18,
    ),
    "bold_yellow": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=66,
        base_color="&H00FFFFFF",
        highlight_color="&H0000EAFF",  # Viral Hormozi yellow
        outline_color="&H00000000",
        back_color="&H90000000",
        outline_1080=6,
        shadow_1080=4,
        margin_v_1080=360,
        uppercase=True,
        animation="slam",
        max_words=3,
        max_chars=16,
    ),
    "word_by_word": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=76,
        base_color="&H00FFFFFF",
        highlight_color="&H0000EAFF",  # Bold punchy yellow single-word slam
        outline_color="&H00000000",
        back_color="&H96000000",
        outline_1080=7,
        shadow_1080=4,
        margin_v_1080=410,
        uppercase=True,
        animation="single_word",
        max_words=1,
        max_chars=14,
    ),
    "kinetic_editorial": CaptionStylePreset(
        font_name="Liberation Sans",
        font_size_1080=112,
        base_color="&H00FFFFFF",       # Pure crisp white
        highlight_color="&H0038B8F5",  # Warm editorial gold (BGR: 38 B8 F5)
        outline_color="&H96000000",    # Soft translucent edge (no cartoon stroke)
        back_color="&H78000000",       # Subtle After Effects drop shadow
        outline_1080=1,
        shadow_1080=4,
        margin_v_1080=380,
        uppercase=False,
        animation="kinetic_editorial",
        max_words=5,
        max_chars=26,
    ),
    "editorial_mix": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=72,
        base_color="&H00FFFFFF",
        highlight_color="&H000CDDEB",  # Editorial yellow #EBDD0C
        outline_color="&H00000000",
        back_color="&H78000000",
        outline_1080=2,
        shadow_1080=2,
        margin_v_1080=360,
        uppercase=False,
        animation="editorial_mix",
        max_words=4,
        max_chars=24,
    ),
}

# Power-word lexicons for "kinetic_editorial" selective color accents
_KINETIC_RED_WORDS = frozenset({
    "fear", "fears", "fail", "failed", "failing", "failure", "lose", "losing", "lost",
    "pain", "stop", "never", "die", "dead", "dying", "quit", "quitting", "worst", "worse",
    "break", "broken", "kill", "killed", "wrong", "trap", "hate", "fake", "war", "hell",
    "burn", "risk", "mistake", "mistakes", "regret", "doubt", "stress", "scared", "afraid",
    "weak", "broke", "hurt", "panic", "anxiety", "anxious", "lie", "lies", "danger",
    "problem", "problems", "enemy", "struggle", "suffer", "destroy", "ruin", "ruins",
})

_KINETIC_GOLD_WORDS = frozenset({
    "scenario", "scenarios", "mind", "dream", "dreams", "money", "power", "truth",
    "secret", "secrets", "freedom", "success", "future", "million", "billion", "vision",
    "empire", "victory", "courage", "energy", "wealth", "legend", "change", "focus",
    "win", "winning", "great", "best", "real", "life", "gold", "create", "overcome",
    "disappear", "master", "peak", "purpose", "strength", "control", "action", "choice",
})

_KINETIC_STOPWORDS = frozenset({
    "a", "an", "the", "to", "of", "in", "on", "at", "by", "for", "from", "with", "into",
    "and", "or", "but", "so", "as", "if", "is", "are", "was", "were", "be", "been", "being",
    "have", "has", "had", "do", "does", "did", "will", "would", "can", "could", "should",
    "that", "this", "these", "those", "it", "its", "you", "your", "yours", "i", "me", "my",
    "we", "us", "our", "they", "them", "their", "he", "him", "his", "she", "her", "all",
    "how", "what", "when", "where", "who", "why", "than", "then", "just", "very", "too",
    "up", "out", "off", "over", "about", "there", "here", "one", "some", "any",
})

_KINETIC_RED_COLOR = "&H002626E8"   # Editorial crimson red (BGR: 26 26 E8 -> #E82626)
_KINETIC_GOLD_COLOR = "&H0038B8F5"  # Warm editorial gold (BGR: 38 B8 F5 -> #F5B838)

ALLOWED_CAPTION_POSITIONS = ("bottom", "middle", "top")


def extract_fallback_music_volume(caption_style: Optional[str]) -> Optional[int]:
    """Extracts optional `#v<0-100>` fallback music volume token if DB column isn't migrated yet."""
    raw = str(caption_style or "").strip()
    m = re.search(r"#v(\d{1,3})\b", raw)
    if not m:
        return None
    return max(0, min(100, int(m.group(1))))


def extract_fallback_smart_tracking(caption_style: Optional[str]) -> Optional[bool]:
    """Extracts optional `#st0`/`#st1` fallback smart-tracking token if DB column isn't migrated yet."""
    raw = str(caption_style or "").strip()
    if "#st0" in raw:
        return False
    if "#st1" in raw:
        return True
    return None


def extract_fallback_layout_mode(caption_style: Optional[str]) -> Optional[str]:
    """Extracts optional `#lm_<mode>` fallback AI reframe layout token if DB column isn't migrated yet."""
    raw = str(caption_style or "").strip()
    m = re.search(r"#lm_(auto|fill|split|three_person|gameplay|screenshare)\b", raw, re.IGNORECASE)
    if not m:
        return None
    return m.group(1).lower()


def resolve_caption_style_and_position(
    caption_style: Optional[str] = "default",
    caption_position: Optional[str] = None,
) -> Tuple[str, str]:
    """
    Normalizes `(caption_style, caption_position)` where `caption_position` is one of
    `'bottom'` (bottom-center), `'middle'` (middle-center), or `'top'` (top-center).
    Also supports fallback `<style>@<position>#v<vol>` tokens if DB columns haven't migrated yet.
    """
    raw_style = str(caption_style or "default").strip()
    if "#" in raw_style:
        raw_style = raw_style.split("#", 1)[0].strip()
    embedded_pos: Optional[str] = None
    if "@" in raw_style:
        style_part, pos_part = raw_style.split("@", 1)
        raw_style = style_part.strip() or "default"
        candidate = pos_part.strip().lower()
        if candidate in ALLOWED_CAPTION_POSITIONS:
            embedded_pos = candidate

    resolved_style = raw_style if raw_style in CAPTION_PRESETS else "default"

    explicit_pos = str(caption_position or "").strip().lower()
    if explicit_pos in ALLOWED_CAPTION_POSITIONS:
        resolved_pos = explicit_pos
    elif embedded_pos in ALLOWED_CAPTION_POSITIONS:
        resolved_pos = embedded_pos
    else:
        resolved_pos = "bottom"

    return resolved_style, resolved_pos


def _format_ass_time(seconds: float) -> str:
    s = max(0.0, seconds)
    hours = int(s // 3600)
    minutes = int((s % 3600) // 60)
    secs = int(s % 60)
    centis = int(round((s - int(s)) * 100))
    if centis >= 100:
        secs += 1
        centis = 0
    if secs >= 60:
        minutes += 1
        secs = 0
    if minutes >= 60:
        hours += 1
        minutes = 0
    return f"{hours}:{minutes:02d}:{secs:02d}.{centis:02d}"


def _escape_ass_text(text: str) -> str:
    return (
        text.replace("\\", r"\\")
        .replace("{", r"\{")
        .replace("}", r"\}")
        .replace("\n", " ")
        .strip()
    )


def _wrap_hook_title(text: str, max_chars_per_line: int = 24, max_lines: int = 3) -> str:
    """
    Wraps a Hook Banner title into at most `max_lines` balanced lines using ASS `\\N`
    so long titles never clip off the edges of a 9:16 frame.
    """
    words = text.split()
    if not words:
        return ""
    lines: List[str] = []
    current: List[str] = []
    curr_len = 0

    for idx, w in enumerate(words):
        if current and curr_len + 1 + len(w) > max_chars_per_line:
            lines.append(" ".join(current))
            if len(lines) >= max_lines - 1:
                # Put remaining words on the last line, truncated cleanly if huge
                rest = " ".join(words[idx:])
                if len(rest) > max_chars_per_line + 4:
                    rest = rest[: max_chars_per_line + 1].rstrip() + "..."
                lines.append(rest)
                return r"\N".join(lines)
            current = [w]
            curr_len = len(w)
        else:
            current.append(w)
            curr_len += len(w) + (1 if len(current) > 1 else 0)

    if current:
        lines.append(" ".join(current))
    return r"\N".join(lines[:max_lines])


def extract_clip_words(
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
) -> List[TimedWord]:
    """
    Extracts clip-relative word timings from transcript segments.
    - Uses exact word-level timestamps (`seg["words"]`) when available (Whisper/Groq).
    - Falls back to character-weighted word interpolation from sentence segments (Apify).
    """
    clip_dur = max(0.1, clip_end - clip_start)
    words: List[TimedWord] = []

    for seg in segments:
        seg_start = float(seg.get("start", 0.0))
        seg_end = float(seg.get("end", seg_start))
        if seg_end <= clip_start or seg_start >= clip_end:
            continue

        raw_words = seg.get("words")
        if isinstance(raw_words, list) and len(raw_words) > 0:
            for w in raw_words:
                w_text = str(w.get("word") or w.get("text") or "").strip()
                if not w_text:
                    continue
                ws = float(w.get("start", seg_start))
                we = float(w.get("end", ws + 0.2))
                if we <= clip_start or ws >= clip_end:
                    continue
                rel_s = max(0.0, ws - clip_start)
                rel_e = min(clip_dur, max(rel_s + 0.08, we - clip_start))
                words.append(TimedWord(text=w_text, start=rel_s, end=rel_e))
            continue

        # Sentence-level fallback -> proportional word timing
        seg_text = re.sub(r"\s+", " ", str(seg.get("text", ""))).strip()
        tokens = [tok for tok in seg_text.split(" ") if tok]
        if not tokens:
            continue

        eff_start = max(clip_start, seg_start)
        eff_end = min(clip_end, max(eff_start + 0.2, seg_end))
        span = eff_end - eff_start

        # Weight each word slightly by length (+2 base so short words remain readable)
        weights = [len(tok) + 2 for tok in tokens]
        total_weight = float(sum(weights))
        cursor = eff_start - clip_start

        for tok, wt in zip(tokens, weights):
            w_dur = span * (wt / total_weight)
            rel_s = max(0.0, cursor)
            rel_e = min(clip_dur, max(rel_s + 0.08, cursor + w_dur))
            words.append(TimedWord(text=tok, start=rel_s, end=rel_e))
            cursor += w_dur

    # Sort & enforce monotonically increasing non-overlapping word slices
    words.sort(key=lambda w: w.start)
    for i in range(len(words) - 1):
        if words[i].end > words[i + 1].start:
            words[i].end = max(words[i].start + 0.05, words[i + 1].start)

    return words


def _group_words_into_lines(
    words: Sequence[TimedWord],
    max_words_per_line: int = 3,
    max_chars_per_line: int = 18,
    max_pause_gap: float = 0.7,
) -> List[List[TimedWord]]:
    groups: List[List[TimedWord]] = []
    current: List[TimedWord] = []
    current_chars = 0

    for w in words:
        word_len = len(w.text)
        starts_new_group = False

        if current:
            gap = w.start - current[-1].end
            ends_sentence = current[-1].text.endswith((".", "!", "?"))
            if (
                len(current) >= max_words_per_line
                or (current_chars + word_len + 1) > max_chars_per_line
                or gap > max_pause_gap
                or ends_sentence
            ):
                starts_new_group = True

        if starts_new_group:
            groups.append(current)
            current = [w]
            current_chars = word_len
        else:
            current.append(w)
            current_chars += word_len + (1 if len(current) > 1 else 0)

    if current:
        groups.append(current)

    return groups


def _active_word_tag(preset: CaptionStylePreset) -> Tuple[str, str]:
    """
    Returns (opening_ass_override, reset_ass_override) for the active spoken word
    based on the preset's signature cinematic/viral animation.
    """
    hi = preset.highlight_color
    base = preset.base_color
    anim = preset.animation

    if anim == "slam":
        return (
            f"{{\\1c{hi}&\\fscx124\\fscy124\\t(0,85,\\fscx100\\fscy100)}}",
            f"{{\\1c{base}&\\fscx100\\fscy100}}",
        )
    if anim == "single_word":
        return (
            f"{{\\1c{hi}&\\fscx130\\fscy130\\t(0,90,\\fscx100\\fscy100)}}",
            f"{{\\1c{base}&\\fscx100\\fscy100}}",
        )
    # Default "pop"
    return (
        f"{{\\1c{hi}&\\fscx116\\fscy116\\t(0,90,\\fscx100\\fscy100)}}",
        f"{{\\1c{base}&\\fscx100\\fscy100}}",
    )


def _line_entry_prefix(preset: CaptionStylePreset, is_first_word_of_group: bool) -> str:
    """Optional per-line cinematic entrance override on the first word of a phrase."""
    if not is_first_word_of_group:
        return ""
    if preset.animation == "single_word":
        return r"{\fad(35,35)}"
    return ""


def _clean_kinetic_token(text: str) -> str:
    return re.sub(r"[^a-zA-Z0-9'-]+", "", text).strip("'-").lower()


def _group_kinetic_phrases(words: Sequence[TimedWord]) -> List[List[TimedWord]]:
    """
    Groups timed words into rhythmic editorial lockups (1-5 words):
      - Dramatic sentence-ending words or long pauses stand cleanly on their own.
      - Red/gold power words anchor stacked 2-line / 3-line kinetic lockups.
    """
    groups: List[List[TimedWord]] = []
    current: List[TimedWord] = []
    current_chars = 0

    for w in words:
        word_len = len(w.text)
        starts_new = False

        if current:
            gap = w.start - current[-1].end
            prev_ended_sentence = current[-1].text.endswith((".", "!", "?"))
            prev_ended_clause = current[-1].text.endswith((",", ";", ":"))
            clean_curr = _clean_kinetic_token(w.text)
            is_power_word = (
                clean_curr in _KINETIC_RED_WORDS or clean_curr in _KINETIC_GOLD_WORDS
            )
            if (
                prev_ended_sentence
                or gap > 0.42
                or len(current) >= 5
                or (current_chars + word_len + 1) > 26
                or (prev_ended_clause and len(current) >= 2)
                or (is_power_word and len(current) >= 3)
            ):
                starts_new = True

        if starts_new:
            groups.append(current)
            current = [w]
            current_chars = word_len
        else:
            current.append(w)
            current_chars += word_len + (1 if len(current) > 1 else 0)

    if current:
        groups.append(current)
    return groups


def _pick_kinetic_hero_index(group: Sequence[TimedWord]) -> int:
    best_idx = len(group) - 1
    best_score = -1
    for idx, w in enumerate(group):
        clean = _clean_kinetic_token(w.text)
        if clean in _KINETIC_RED_WORDS:
            score = 120 + len(clean)
        elif clean in _KINETIC_GOLD_WORDS:
            score = 90 + len(clean)
        elif clean and clean not in _KINETIC_STOPWORDS:
            score = 30 + min(len(clean), 14)
        else:
            score = len(clean)
        # Prefer later word on ties so the visual punch lands on the rhythm beat
        if score >= best_score:
            best_score = score
            best_idx = idx
    return best_idx


def _fit_kinetic_font_size(
    text: str,
    base_fs: int,
    max_width_px: float,
    char_width_ratio: float,
    min_fs: int,
) -> int:
    est_width = max(1, len(text)) * base_fs * char_width_ratio
    if est_width <= max_width_px:
        return base_fs
    fitted = int(max_width_px / (max(1, len(text)) * char_width_ratio))
    return max(min_fs, min(base_fs, fitted))


def _build_kinetic_editorial_events(
    words: Sequence[TimedWord],
    play_res_x: int,
    play_res_y: int,
    scale: float,
    caption_position: str = "bottom",
    banner_end_time: float = 0.0,
    banner_bottom_y: int = 0,
) -> List[str]:
    """
    Builds multi-layer After Effects-style kinetic typography lockups:
      - Tight-tracked Helvetica/Liberation Sans mixed-case typography
      - Extreme weight/scale contrast (regular small lines stacked tightly against giant bold hero words)
      - Progressive row reveals synced to speech with Gaussian blur-to-sharp & ease-out glide
      - Selective editorial Crimson Red (tension) and Warm Gold (emphasis) hero accents
      - Supports centered vertical placement: 'top', 'middle', or 'bottom'
    """
    groups = _group_kinetic_phrases(words)
    if not groups:
        return []

    events: List[str] = []
    cx = play_res_x // 2
    if caption_position == "top":
        base_center_y = int(round(play_res_y * 0.22))
    elif caption_position == "middle":
        base_center_y = int(round(play_res_y * 0.50))
    else:
        base_center_y = int(round(play_res_y * 0.72))
    max_w = play_res_x * 0.84

    hero_solo_fs = max(40, int(round(140 * scale)))
    hero_stack_fs = max(38, int(round(124 * scale)))
    sub_base_fs = max(22, int(round(54 * scale)))
    row_gap = max(2, int(round(3 * scale)))

    hero_fsp = round(-5.0 * scale, 1)
    sub_fsp = round(-1.6 * scale, 1)

    last_accent: Optional[str] = None

    for g_idx, group in enumerate(groups):
        hero_idx = _pick_kinetic_hero_index(group)

        # Build rows: list of (role: "hero" | "sub", words_slice, position_rel_to_hero: -1 | 0 | 1)
        rows: List[Tuple[str, List[TimedWord], int]] = []
        if len(group) == 1:
            rows.append(("hero", list(group), 0))
        elif len(group) == 2:
            combined_txt = " ".join(w.text for w in group)
            cleans = [_clean_kinetic_token(w.text) for w in group]
            has_power = any(
                c in _KINETIC_RED_WORDS or c in _KINETIC_GOLD_WORDS for c in cleans
            )
            short_connector = any(c in _KINETIC_STOPWORDS and len(c) <= 4 for c in cleans)
            if not has_power and short_connector and len(combined_txt) <= 11:
                # Punchy 2-word bold lockup like "deal with"
                rows.append(("hero", list(group), 0))
            else:
                if hero_idx == 1:
                    rows.append(("sub", [group[0]], -1))
                    rows.append(("hero", [group[1]], 0))
                else:
                    rows.append(("hero", [group[0]], 0))
                    rows.append(("sub", [group[1]], 1))
        else:
            before = list(group[:hero_idx])
            hero_word = [group[hero_idx]]
            after = list(group[hero_idx + 1 :])
            if before:
                rows.append(("sub", before, -1))
            rows.append(("hero", hero_word, 0))
            if after:
                rows.append(("sub", after, 1))

        # Compute per-row text, fitted font size, and visual cap height for tight vertical stacking
        row_specs: List[Tuple[str, List[TimedWord], int, str, int, float]] = []
        for role, r_words, rel_pos in rows:
            raw_txt = " ".join(w.text for w in r_words)
            safe_txt = _escape_ass_text(raw_txt)
            if role == "hero":
                base_fs = hero_solo_fs if len(rows) == 1 and len(r_words) == 1 else hero_stack_fs
                fs = _fit_kinetic_font_size(
                    raw_txt, base_fs, max_w, char_width_ratio=0.54, min_fs=max(26, int(52 * scale))
                )
                vis_h = fs * 0.78
            else:
                fs = _fit_kinetic_font_size(
                    raw_txt, sub_base_fs, max_w, char_width_ratio=0.49, min_fs=max(18, int(30 * scale))
                )
                vis_h = fs * 0.90
            row_specs.append((role, r_words, rel_pos, safe_txt, fs, vis_h))

        total_h = sum(spec[5] for spec in row_specs) + row_gap * max(0, len(row_specs) - 1)
        phrase_center_y = base_center_y
        if (
            caption_position == "top"
            and banner_end_time > 0.0
            and banner_bottom_y > 0
            and group[0].start < banner_end_time + 0.05
        ):
            min_safe_center = int(round(banner_bottom_y + (total_h / 2.0) + 28 * scale))
            phrase_center_y = max(phrase_center_y, min_safe_center)
        min_top_y = max(48, int(round(90 * scale)))
        cursor_y = max(float(min_top_y), phrase_center_y - (total_h / 2.0))

        # Phrase end clamped before the next phrase starts so stacks never visually collide
        last_row_start = row_specs[-1][1][0].start
        phrase_end = max(group[-1].end + 0.08, last_row_start + 0.20)
        if g_idx + 1 < len(groups):
            next_start = groups[g_idx + 1][0].start
            if next_start > last_row_start + 0.12:
                phrase_end = min(phrase_end, next_start - 0.02)
            else:
                phrase_end = max(last_row_start + 0.10, next_start - 0.01)

        # Determine accent color for this phrase's hero row
        hero_accent: Optional[str] = None
        hero_color_tag = ""
        for role, r_words, *_ in row_specs:
            if role != "hero":
                continue
            r_cleans = [_clean_kinetic_token(w.text) for w in r_words]
            if any(c in _KINETIC_RED_WORDS for c in r_cleans):
                hero_accent = "red"
                hero_color_tag = f"\\1c{_KINETIC_RED_COLOR}&"
            elif any(c in _KINETIC_GOLD_WORDS for c in r_cleans) and last_accent != "gold":
                hero_accent = "gold"
                hero_color_tag = f"\\1c{_KINETIC_GOLD_COLOR}&"
            break
        last_accent = hero_accent

        for role, r_words, rel_pos, safe_txt, fs, vis_h in row_specs:
            row_y = int(round(cursor_y + vis_h / 2.0))
            cursor_y += vis_h + row_gap

            row_start = min(r_words[0].start, max(0.0, phrase_end - 0.08))
            ev_dur_ms = max(100, int(round((phrase_end - row_start) * 1000)))
            move_ms = min(165, max(55, int(ev_dur_ms * 0.55)))
            blur_ms = min(150, max(50, int(ev_dur_ms * 0.50)))
            fade_out_ms = min(115, max(30, int(ev_dur_ms * 0.22)))

            if role == "hero":
                y_from = row_y + max(8, int(round(22 * scale)))
                tag = (
                    f"\\an5\\move({cx},{y_from},{cx},{row_y},0,{move_ms})"
                    f"\\fs{fs}\\fsp{hero_fsp}{hero_color_tag}"
                    f"\\fscx108\\fscy108\\blur4\\alpha&HFF&"
                    f"\\t(0,{blur_ms},0.35,\\fscx100\\fscy100\\blur0\\alpha&H00&)"
                    f"\\fad(0,{fade_out_ms})"
                )
                style_name = "KineticHero"
            else:
                # Top sub-row glides gently down toward the hero; bottom sub-row glides up into place
                dy = -max(5, int(round(12 * scale))) if rel_pos < 0 else max(6, int(round(14 * scale)))
                y_from = row_y + dy
                tag = (
                    f"\\an5\\move({cx},{y_from},{cx},{row_y},0,{move_ms})"
                    f"\\fs{fs}\\fsp{sub_fsp}"
                    f"\\blur3\\alpha&HFF&"
                    f"\\t(0,{blur_ms},0.4,\\blur0\\alpha&H00&)"
                    f"\\fad(0,{fade_out_ms})"
                )
                style_name = "KineticSub"

            events.append(
                f"Dialogue: 0,{_format_ass_time(row_start)},{_format_ass_time(phrase_end)},{style_name},,0,0,0,,{{{tag}}}{safe_txt}"
            )

    return events


def _build_narrator_caption_events(
    narrator_words: Sequence[Tuple[str, float, float]],
    narrator_end: float,
    play_res_x: int,
    play_res_y: int,
    scale: float,
    caption_position: str = "bottom",
    has_top_banner: bool = False,
    banner_bottom_y: int = 0,
) -> List[str]:
    """
    Builds viral short-form AI Narrator intro captions:
      - Bright yellow/gold `Narrator:` speaker tag stacked cleanly above
      - Crisp bold white 1-2 word pop phrases synced word-for-word to the AI voiceover.
      - Horizontally centered at the user's chosen vertical zone (`top`, `middle`, or `bottom`).
    """
    timed: List[TimedWord] = []
    for raw_text, w_start, w_end in narrator_words:
        txt = str(raw_text or "").strip()
        if not txt:
            continue
        s = max(0.0, float(w_start))
        if s >= narrator_end:
            continue
        e = min(narrator_end, max(s + 0.08, float(w_end)))
        timed.append(TimedWord(text=txt, start=s, end=e))

    if not timed:
        return []

    groups = _group_words_into_lines(
        timed,
        max_words_per_line=2,
        max_chars_per_line=14,
        max_pause_gap=0.45,
    )

    cx = play_res_x // 2
    row_offset = max(42, int(round(102 * scale)))
    if caption_position == "top":
        if has_top_banner and banner_bottom_y > 0:
            label_y = max(int(round(play_res_y * 0.255)), banner_bottom_y + int(round(36 * scale)))
        else:
            label_y = int(round(play_res_y * 0.165))
        text_y = label_y + row_offset
    elif caption_position == "middle":
        label_y = int(round(play_res_y * 0.472))
        text_y = int(round(play_res_y * 0.525))
    else:
        label_y = int(round(play_res_y * 0.715))
        text_y = int(round(play_res_y * 0.768))
    base_fs = max(28, int(round(68 * scale)))
    small_fs = max(24, int(round(56 * scale)))

    label_start = max(0.0, timed[0].start - 0.04)
    label_end = min(narrator_end, max(timed[-1].end + 0.12, label_start + 0.5))

    events: List[str] = [
        f"Dialogue: 2,{_format_ass_time(label_start)},{_format_ass_time(label_end)},NarratorLabel,,0,0,0,,"
        f"{{\\an5\\pos({cx},{label_y})\\fad(80,140)}}Narrator:"
    ]

    for g_idx, group in enumerate(groups):
        ev_start = group[0].start
        if g_idx + 1 < len(groups):
            ev_end = max(ev_start + 0.10, groups[g_idx + 1][0].start)
        else:
            ev_end = min(narrator_end, max(ev_start + 0.16, group[-1].end + 0.10))

        phrase = " ".join(w.text for w in group)
        safe_phrase = _escape_ass_text(phrase)
        fs_tag = f"\\fs{small_fs}" if len(phrase) >= 13 else f"\\fs{base_fs}"
        anim_tag = f"\\an5\\pos({cx},{text_y}){fs_tag}\\fscx114\\fscy114\\t(0,80,\\fscx100\\fscy100)"
        events.append(
            f"Dialogue: 2,{_format_ass_time(ev_start)},{_format_ass_time(ev_end)},NarratorText,,0,0,0,,{{{anim_tag}}}{safe_phrase}"
        )

    return events


def generate_animated_ass_subtitles(
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    output_path: Path,
    caption_style: str = "default",
    caption_position: Optional[str] = None,
    play_res_x: int = 1080,
    play_res_y: int = 1920,
    hook_title: Optional[str] = None,
    category: Optional[str] = None,
    hook_banner_enabled: bool = True,
    narrator_words: Optional[Sequence[Tuple[str, float, float]]] = None,
    narrator_end_time: Optional[float] = None,
    watermark_text: Optional[str] = None,
) -> Path:
    """
    Generates a resolution-aware 9:16 ASS subtitle file with:
      1. Proportional scaling across 480p / 720p / 1080p + WrapStyle: 0 + safe horizontal margins
         so text NEVER overflows out of the 9:16 frame.
      2. Optional animated Top Hook Title Pop-Up Banner + Category Badge (0.05s - 3.2s).
      3. Optional deep-male AI Narrator intro captions (`Narrator:` + synced phrases) while
         preventing overlap with the original speaker's captions during the narrator window.
      4. Curated viral & kinetic word-by-word animation presets positioned at Top Center (`top`),
         Middle Center (`middle`), or Bottom Center (`bottom`).
    """
    resolved_style, resolved_position = resolve_caption_style_and_position(
        caption_style, caption_position
    )
    preset = CAPTION_PRESETS.get(resolved_style, CAPTION_PRESETS["default"])
    clip_dur = max(0.5, clip_end - clip_start)

    has_narrator = bool(narrator_words)
    effective_narrator_end = 0.0
    if has_narrator and narrator_words:
        inferred_end = max(float(w[2]) for w in narrator_words) + 0.14
        raw_end = float(narrator_end_time) if narrator_end_time is not None else inferred_end
        effective_narrator_end = max(0.5, raw_end)

    total_dur = clip_dur + effective_narrator_end

    words = extract_clip_words(segments, clip_start, clip_end)
    if has_narrator and effective_narrator_end > 0.0:
        # Pre-roll mode: AI narrator plays during [0, effective_narrator_end] on 0.60x B&W
        # footage BEFORE the main clip starts, so we preserve 100% of the speaker's words
        # and shift them cleanly forward by +effective_narrator_end.
        words = [
            TimedWord(
                text=w.text,
                start=w.start + effective_narrator_end,
                end=w.end + effective_narrator_end,
            )
            for w in words
        ]

    groups = _group_words_into_lines(
        words,
        max_words_per_line=preset.max_words,
        max_chars_per_line=preset.max_chars,
    )

    # Scale all typography, outlines, and margins proportionally to the actual 9:16 resolution
    scale = max(0.45, play_res_x / 1080.0)
    font_size = max(24, int(round(preset.font_size_1080 * scale)))
    outline = (
        max(0, int(round(preset.outline_1080 * scale)))
        if preset.animation == "kinetic_editorial"
        else max(2, int(round(preset.outline_1080 * scale)))
    )
    shadow = max(0, int(round(preset.shadow_1080 * scale)))
    margin_v = max(120, int(round(preset.margin_v_1080 * scale)))
    margin_lr = max(48, int(round(play_res_x * 0.085)))  # 8.5% safe margin each side

    if resolved_position == "top":
        default_alignment = 8  # Top-Center
        default_margin_v = max(95, int(round(260 * scale)))
    elif resolved_position == "middle":
        default_alignment = 5  # Middle-Center
        default_margin_v = 0
    else:
        default_alignment = 2  # Bottom-Center
        default_margin_v = margin_v

    kinetic_hero_fs = max(34, int(round(112 * scale)))
    kinetic_sub_fs = max(20, int(round(48 * scale)))
    kinetic_outline = round(max(0.5, 0.8 * scale), 1)
    kinetic_shadow = max(2, int(round(4 * scale)))

    narrator_label_fs = max(18, int(round(38 * scale)))
    narrator_label_outline = max(2, int(round(4 * scale)))
    narrator_text_fs = max(28, int(round(68 * scale)))
    narrator_text_outline = max(3, int(round(6 * scale)))
    narrator_shadow = max(2, int(round(3 * scale)))

    badge_font = max(16, int(round(30 * scale)))
    badge_outline = max(4, int(round(10 * scale)))
    badge_margin_v = max(65, int(round(140 * scale)))

    hook_font = max(20, int(round(42 * scale)))
    hook_outline = max(6, int(round(14 * scale)))
    hook_margin_v = max(105, int(round(205 * scale)))
    hook_margin_lr = max(56, int(round(play_res_x * 0.095)))

    italic_flag = -1 if preset.italic else 0

    cat_key = (category or "insight").strip().lower()
    badge_label, badge_color = CATEGORY_BANNER_BADGES.get(
        cat_key, CATEGORY_BANNER_BADGES["insight"]
    )

    wm_font = max(24, int(play_res_x * 0.045))
    wm_style_line = (
        f"\nStyle: Watermark,DejaVu Sans,{wm_font},&H80FFFFFF,&H80FFFFFF,&H90000000,&H00000000,1,0,0,0,100,100,2,0,1,2,0,9,24,28,36,1"
        if watermark_text
        else ""
    )

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {play_res_x}
PlayResY: {play_res_y}
ScaledBorderAndShadow: yes
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{preset.font_name},{font_size},{preset.base_color},{preset.highlight_color},{preset.outline_color},{preset.back_color},-1,{italic_flag},0,0,100,100,0,0,{preset.border_style},{outline},{shadow},{default_alignment},{margin_lr},{margin_lr},{default_margin_v},1
Style: KineticHero,{preset.font_name},{kinetic_hero_fs},&H00FFFFFF,&H0038B8F5,&H96000000,&H78000000,-1,0,0,0,100,100,0,0,1,{kinetic_outline},{kinetic_shadow},5,{margin_lr},{margin_lr},0,1
Style: KineticSub,{preset.font_name},{kinetic_sub_fs},&H00F4F4F4,&H00FFFFFF,&H96000000,&H78000000,0,0,0,0,100,100,0,0,1,{kinetic_outline},{kinetic_shadow},5,{margin_lr},{margin_lr},0,1
Style: NarratorLabel,DejaVu Sans,{narrator_label_fs},&H0000D7FF,&H0000D7FF,&H00000000,&H90000000,-1,0,0,0,100,100,0,0,1,{narrator_label_outline},{narrator_shadow},5,{margin_lr},{margin_lr},0,1
Style: NarratorText,DejaVu Sans,{narrator_text_fs},&H00FFFFFF,&H0000EAFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,{narrator_text_outline},{narrator_shadow},5,{margin_lr},{margin_lr},0,1
Style: CategoryBadge,{preset.font_name},{badge_font},&H00000000,&H00000000,{badge_color},&H00000000,-1,0,0,0,100,100,2,0,3,{badge_outline},0,8,{hook_margin_lr},{hook_margin_lr},{badge_margin_v},1
Style: HookBanner,{preset.font_name},{hook_font},&H00FFFFFF,{badge_color},&H32000000,&H32000000,-1,0,0,0,100,100,0,0,3,{hook_outline},0,8,{hook_margin_lr},{hook_margin_lr},{hook_margin_v},1{wm_style_line}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    dialogue_lines: List[str] = []
    if watermark_text:
        safe_wm = watermark_text.replace("{", "").replace("}", "").strip()
        if safe_wm:
            dialogue_lines.append(
                f"Dialogue: 9,0:00:00.00,{_format_ass_time(total_dur + 1.0)},Watermark,,0,0,0,,{safe_wm}"
            )
    active_banner_end = 0.0
    active_banner_bottom_y = 0

    # 1. Animated Top Hook Title Pop-Up Banner (first ~3.2s, or synced to end on the voiceover snap)
    if hook_banner_enabled and hook_title and hook_title.strip():
        banner_start = 0.05
        target_banner_end = effective_narrator_end if has_narrator else 3.2
        banner_end = min(target_banner_end, max(1.6, total_dur - 0.3))
        wrapped_title = _wrap_hook_title(
            _escape_ass_text(hook_title.strip().upper()),
            max_chars_per_line=26,
            max_lines=3,
        )
        banner_line_count = wrapped_title.count(r"\N") + 1
        active_banner_end = banner_end
        active_banner_bottom_y = hook_margin_v + int(
            round((banner_line_count * 56 + 24) * scale)
        )
        pop_anim = r"\fad(100,260)\fscx86\fscy86\t(0,130,\fscx104\fscy104)\t(130,210,\fscx100\fscy100)"

        dialogue_lines.append(
            f"Dialogue: 1,{_format_ass_time(banner_start)},{_format_ass_time(banner_end)},CategoryBadge,,0,0,0,,{{{pop_anim}}}  {badge_label}  "
        )
        dialogue_lines.append(
            f"Dialogue: 1,{_format_ass_time(banner_start)},{_format_ass_time(banner_end)},HookBanner,,0,0,0,,{{{pop_anim}}} {wrapped_title} "
        )

    # 2. Optional AI Narrator intro captions (yellow "Narrator:" label + bold white synced phrases)
    if has_narrator and narrator_words:
        dialogue_lines.extend(
            _build_narrator_caption_events(
                narrator_words=narrator_words,
                narrator_end=effective_narrator_end,
                play_res_x=play_res_x,
                play_res_y=play_res_y,
                scale=scale,
                caption_position=resolved_position,
                has_top_banner=active_banner_end > 0.0,
                banner_bottom_y=active_banner_bottom_y,
            )
        )

    # 3. Animated captions (centered at top, middle, or bottom)
    if preset.animation == "editorial_mix":
        # Main speech captions are rendered by the deterministic EditorialMixRenderer
        # (true pixel-level difference blend + behind-person RVM matting).
        # Keep only aux overlays (HookBanner, Narrator intro captions, Watermark) in ASS.
        pass
    elif preset.animation == "kinetic_editorial":
        dialogue_lines.extend(
            _build_kinetic_editorial_events(
                words=words,
                play_res_x=play_res_x,
                play_res_y=play_res_y,
                scale=scale,
                caption_position=resolved_position,
                banner_end_time=active_banner_end,
                banner_bottom_y=active_banner_bottom_y,
            )
        )
    else:
        open_tag, reset_tag = _active_word_tag(preset)

        for group in groups:
            for active_idx, active_word in enumerate(group):
                ev_start = active_word.start
                if active_idx + 1 < len(group):
                    ev_end = max(ev_start + 0.06, group[active_idx + 1].start)
                else:
                    ev_end = max(ev_start + 0.12, active_word.end)

                # Extra safety: dynamically shrink font slightly if a single very long word appears
                longest_word = max((len(t.text) for t in group), default=1)
                line_scale_tag = ""
                if longest_word >= 13:
                    line_scale_tag = f"{{\\fs{max(20, int(font_size * 0.82))}}}"

                entry_prefix = _line_entry_prefix(preset, active_idx == 0)

                rendered_tokens: List[str] = []
                for idx, token in enumerate(group):
                    raw_txt = token.text.upper() if preset.uppercase else token.text
                    safe_txt = _escape_ass_text(raw_txt)
                    if idx == active_idx:
                        rendered_tokens.append(f"{open_tag}{safe_txt}{reset_tag}")
                    else:
                        rendered_tokens.append(safe_txt)

                ev_margin_v = 0
                if (
                    resolved_position == "top"
                    and active_banner_end > 0.0
                    and active_banner_bottom_y > 0
                    and ev_start < active_banner_end + 0.05
                ):
                    ev_margin_v = max(
                        default_margin_v,
                        active_banner_bottom_y + int(round(18 * scale)),
                    )

                line_text = f"{entry_prefix}{line_scale_tag}" + " ".join(rendered_tokens)
                dialogue_lines.append(
                    f"Dialogue: 0,{_format_ass_time(ev_start)},{_format_ass_time(ev_end)},Default,,0,0,{ev_margin_v},,{line_text}"
                )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(header + "\n".join(dialogue_lines) + "\n", encoding="utf-8")
    return output_path
