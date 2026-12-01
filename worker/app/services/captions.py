from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


# Category -> (Short uppercase badge label, ASS accent BGR color)
CATEGORY_BANNER_BADGES: Dict[str, Tuple[str, str]] = {
    "exciting": ("BIG REVEAL", "&H0000EAFF"),       # Vibrant yellow
    "moral_lesson": ("LIFE LESSON", "&H0055D4FF"),  # Warm gold
    "emotional": ("MUST HEAR", "&H008080FF"),       # Soft coral/rose
    "surprising": ("PLOT TWIST", "&H00FFF200"),     # Electric cyan
    "story": ("STORYTIME", "&H00FFB464"),           # Sky blue
    "funny": ("WAIT FOR IT", "&H004CFF00"),         # Lime green
    "insight": ("PRO TIP", "&H00FFF200"),           # Electric cyan
}


@dataclass
class TimedWord:
    text: str
    start: float  # clip-relative seconds
    end: float    # clip-relative seconds


@dataclass(frozen=True)
class CaptionStylePreset:
    font_name: str
    font_size: int
    base_color: str       # ASS &HAABBGGRR&
    highlight_color: str  # Active spoken word color (&HAABBGGRR&)
    outline_color: str
    back_color: str
    outline: int
    shadow: int
    margin_v: int
    uppercase: bool = True


CAPTION_PRESETS: Dict[str, CaptionStylePreset] = {
    "default": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size=74,
        base_color="&H00FFFFFF",       # Pure white
        highlight_color="&H0000EAFF",  # Vibrant TikTok yellow (BGR: 00 EA FF)
        outline_color="&H00000000",    # Crisp black outline
        back_color="&H80000000",       # Subtle drop shadow
        outline=6,
        shadow=3,
        margin_v=360,                  # Above TikTok/Shorts/Reels bottom UI bar
        uppercase=True,
    ),
    "bold_yellow": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size=78,
        base_color="&H00FFFFFF",
        highlight_color="&H0000EAFF",
        outline_color="&H00000000",
        back_color="&H88000000",
        outline=7,
        shadow=4,
        margin_v=360,
        uppercase=True,
    ),
    "neon_cyan": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size=74,
        base_color="&H00FFFFFF",
        highlight_color="&H00FFF200",  # Bright cyan (BGR: FF F2 00)
        outline_color="&H00120800",
        back_color="&H80000000",
        outline=6,
        shadow=3,
        margin_v=360,
        uppercase=True,
    ),
    "electric_green": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size=74,
        base_color="&H00FFFFFF",
        highlight_color="&H004CFF00",  # Vivid lime green
        outline_color="&H00000000",
        back_color="&H80000000",
        outline=6,
        shadow=3,
        margin_v=360,
        uppercase=True,
    ),
    "minimal_white": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size=66,
        base_color="&H00DCDCDC",
        highlight_color="&H00FFFFFF",
        outline_color="&H00000000",
        back_color="&H64000000",
        outline=4,
        shadow=2,
        margin_v=340,
        uppercase=False,
    ),
}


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
    max_words_per_line: int = 4,
    max_chars_per_line: int = 24,
    max_pause_gap: float = 0.75,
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


def generate_animated_ass_subtitles(
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    output_path: Path,
    caption_style: str = "default",
    play_res_x: int = 1080,
    play_res_y: int = 1920,
    hook_title: Optional[str] = None,
    category: Optional[str] = None,
    hook_banner_enabled: bool = True,
) -> Path:
    """
    Generates an ASS subtitle file with:
      1. Optional animated Top Hook Title Pop-Up Banner + Category Badge (0.05s - 3.2s)
      2. True word-by-word active-word highlight + pop animation in the 9:16 safe zone
    """
    preset = CAPTION_PRESETS.get(caption_style or "default", CAPTION_PRESETS["default"])
    words = extract_clip_words(segments, clip_start, clip_end)
    groups = _group_words_into_lines(words)
    clip_dur = max(0.5, clip_end - clip_start)

    cat_key = (category or "insight").strip().lower()
    badge_label, badge_color = CATEGORY_BANNER_BADGES.get(
        cat_key, CATEGORY_BANNER_BADGES["insight"]
    )

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {play_res_x}
PlayResY: {play_res_y}
ScaledBorderAndShadow: yes
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{preset.font_name},{preset.font_size},{preset.base_color},{preset.highlight_color},{preset.outline_color},{preset.back_color},-1,0,0,0,100,100,0,0,1,{preset.outline},{preset.shadow},2,60,60,{preset.margin_v},1
Style: CategoryBadge,{preset.font_name},34,&H00000000,&H00000000,{badge_color},&H00000000,-1,0,0,0,100,100,3,0,3,12,0,8,80,80,155,1
Style: HookBanner,{preset.font_name},52,&H00FFFFFF,{badge_color},&H32000000,&H32000000,-1,0,0,0,100,100,0,0,3,18,0,8,70,70,225,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    dialogue_lines: List[str] = []

    # 1. Animated Top Hook Title Pop-Up Banner (first ~3.2s to stop the scroll)
    if hook_banner_enabled and hook_title and hook_title.strip():
        banner_start = 0.05
        banner_end = min(3.2, max(1.6, clip_dur - 0.3))
        clean_title = _escape_ass_text(hook_title.strip().upper())
        pop_anim = r"\fad(100,260)\fscx86\fscy86\t(0,130,\fscx105\fscy105)\t(130,210,\fscx100\fscy100)"

        dialogue_lines.append(
            f"Dialogue: 1,{_format_ass_time(banner_start)},{_format_ass_time(banner_end)},CategoryBadge,,0,0,0,,{{{pop_anim}}}  {badge_label}  "
        )
        dialogue_lines.append(
            f"Dialogue: 1,{_format_ass_time(banner_start)},{_format_ass_time(banner_end)},HookBanner,,0,0,0,,{{{pop_anim}}} {clean_title} "
        )

    # 2. Word-by-word animated captions
    for group in groups:
        for active_idx, active_word in enumerate(group):
            ev_start = active_word.start
            # Hold active highlight seamlessly until next word in group starts
            if active_idx + 1 < len(group):
                ev_end = max(ev_start + 0.06, group[active_idx + 1].start)
            else:
                ev_end = max(ev_start + 0.12, active_word.end)

            rendered_tokens: List[str] = []
            for idx, token in enumerate(group):
                raw_txt = token.text.upper() if preset.uppercase else token.text
                safe_txt = _escape_ass_text(raw_txt)
                if idx == active_idx:
                    # Highlighted active word with crisp pop animation (114% -> 100% over 90ms)
                    rendered_tokens.append(
                        f"{{\\1c{preset.highlight_color}&\\fscx114\\fscy114\\t(0,90,\\fscx100\\fscy100)}}"
                        f"{safe_txt}"
                        f"{{\\1c{preset.base_color}&\\fscx100\\fscy100}}"
                    )
                else:
                    rendered_tokens.append(safe_txt)

            line_text = " ".join(rendered_tokens)
            dialogue_lines.append(
                f"Dialogue: 0,{_format_ass_time(ev_start)},{_format_ass_time(ev_end)},Default,,0,0,0,,{line_text}"
            )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(header + "\n".join(dialogue_lines) + "\n", encoding="utf-8")
    return output_path
