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
    animation: str = "pop"  # pop | slam | glow | bounce | fade | fire_slam | cinema_spread | karaoke_box | glitch_snap | single_word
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
    "neon_cyan": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=62,
        base_color="&H00FFFFFF",
        highlight_color="&H00FFF200",  # Electric cyan (BGR: FF F2 00)
        outline_color="&H00201000",
        back_color="&H80000000",
        outline_1080=5,
        shadow_1080=3,
        margin_v_1080=350,
        uppercase=True,
        animation="glow",
        max_words=3,
        max_chars=18,
    ),
    "electric_green": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=64,
        base_color="&H00FFFFFF",
        highlight_color="&H004CFF00",  # Vivid lime green
        outline_color="&H00000000",
        back_color="&H88000000",
        outline_1080=6,
        shadow_1080=3,
        margin_v_1080=355,
        uppercase=True,
        animation="bounce",
        max_words=3,
        max_chars=17,
    ),
    "minimal_white": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=54,
        base_color="&H00E2E2E2",
        highlight_color="&H00FFFFFF",
        outline_color="&H00000000",
        back_color="&H64000000",
        outline_1080=3,
        shadow_1080=2,
        margin_v_1080=320,
        uppercase=False,
        animation="fade",
        max_words=4,
        max_chars=22,
    ),
    "fire_punch": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=66,
        base_color="&H00FFFFFF",
        highlight_color="&H001E5BFF",  # Fiery orange-red (BGR: 1E 5B FF)
        outline_color="&H00000000",
        back_color="&H96000000",
        outline_1080=6,
        shadow_1080=4,
        margin_v_1080=360,
        uppercase=True,
        animation="fire_slam",
        max_words=3,
        max_chars=16,
    ),
    "cinematic_gold": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=56,
        base_color="&H00F2F2F2",
        highlight_color="&H0055D4FF",  # Warm cinema gold (BGR: 55 D4 FF)
        outline_color="&H000A0A0A",
        back_color="&H80000000",
        outline_1080=4,
        shadow_1080=3,
        margin_v_1080=330,
        uppercase=True,
        animation="cinema_spread",
        max_words=3,
        max_chars=18,
    ),
    "karaoke_box": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=58,
        base_color="&H00FFFFFF",
        highlight_color="&H009948EC",  # Neon magenta-pink (BGR: 99 48 EC)
        outline_color="&H5505060A",    # Dark translucent pill box
        back_color="&H5505060A",
        outline_1080=14,
        shadow_1080=0,
        margin_v_1080=345,
        border_style=3,
        uppercase=True,
        animation="karaoke_box",
        max_words=3,
        max_chars=18,
    ),
    "glitch_rgb": CaptionStylePreset(
        font_name="DejaVu Sans",
        font_size_1080=64,
        base_color="&H00FFFFFF",
        highlight_color="&H00FF3BFA",  # Electric cyber pink-magenta
        outline_color="&H00260A18",
        back_color="&H80000000",
        outline_1080=5,
        shadow_1080=4,
        margin_v_1080=355,
        uppercase=True,
        italic=True,
        animation="glitch_snap",
        max_words=3,
        max_chars=17,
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


def _wrap_hook_title(text: str, max_chars_per_line: int = 24, max_lines: int = 2) -> str:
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

    for w in words:
        if current and curr_len + 1 + len(w) > max_chars_per_line:
            lines.append(" ".join(current))
            if len(lines) >= max_lines - 1:
                # Put remaining words on the last line, truncated cleanly if huge
                rest = " ".join([w] + words[words.index(w) + 1 :])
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
    if anim == "glow":
        return (
            f"{{\\1c{hi}&\\blur3\\fscx114\\fscy114\\t(0,110,\\fscx102\\fscy102\\blur1)}}",
            f"{{\\1c{base}&\\fscx100\\fscy100\\blur0}}",
        )
    if anim == "bounce":
        return (
            f"{{\\1c{hi}&\\fscx92\\fscy122\\t(0,70,\\fscx112\\fscy96)\\t(70,140,\\fscx100\\fscy100)}}",
            f"{{\\1c{base}&\\fscx100\\fscy100}}",
        )
    if anim == "fade":
        return (
            f"{{\\1c{hi}&\\alpha&H40&\\t(0,120,\\alpha&H00&)}}",
            f"{{\\1c{base}&\\alpha&H00&}}",
        )
    if anim == "fire_slam":
        return (
            f"{{\\1c{hi}&\\fscx132\\fscy132\\frz-2\\t(0,75,\\fscx104\\fscy104\\frz1)\\t(75,130,\\fscx100\\fscy100\\frz0)}}",
            f"{{\\1c{base}&\\fscx100\\fscy100\\frz0}}",
        )
    if anim == "cinema_spread":
        return (
            f"{{\\1c{hi}&\\fsp0\\t(0,180,\\fsp3)}}",
            f"{{\\1c{base}&\\fsp0}}",
        )
    if anim == "karaoke_box":
        return (
            f"{{\\1c{hi}&\\fscx116\\fscy116\\t(0,95,\\fscx104\\fscy104)}}",
            f"{{\\1c{base}&\\fscx100\\fscy100}}",
        )
    if anim == "glitch_snap":
        return (
            f"{{\\1c{hi}&\\frz-4\\fscx120\\fscy112\\t(0,65,\\frz2\\fscx102\\fscy102)\\t(65,120,\\frz0\\fscx100\\fscy100)}}",
            f"{{\\1c{base}&\\frz0\\fscx100\\fscy100}}",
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
    if preset.animation == "fade":
        return r"{\fad(90,60)}"
    if preset.animation == "cinema_spread":
        return r"{\fad(110,70)\fscx96\fscy96\t(0,140,\fscx100\fscy100)}"
    if preset.animation == "single_word":
        return r"{\fad(35,35)}"
    return ""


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
    Generates a resolution-aware 9:16 ASS subtitle file with:
      1. Proportional scaling across 540p / 720p / 1080p + WrapStyle: 0 + safe horizontal margins
         so text NEVER overflows out of the 9:16 frame.
      2. Optional animated Top Hook Title Pop-Up Banner + Category Badge (0.05s - 3.2s).
      3. 10 viral & cinematic word-by-word animation presets.
    """
    preset = CAPTION_PRESETS.get(caption_style or "default", CAPTION_PRESETS["default"])
    words = extract_clip_words(segments, clip_start, clip_end)
    groups = _group_words_into_lines(
        words,
        max_words_per_line=preset.max_words,
        max_chars_per_line=preset.max_chars,
    )
    clip_dur = max(0.5, clip_end - clip_start)

    # Scale all typography, outlines, and margins proportionally to the actual 9:16 resolution
    scale = max(0.45, play_res_x / 1080.0)
    font_size = max(24, int(round(preset.font_size_1080 * scale)))
    outline = max(2, int(round(preset.outline_1080 * scale)))
    shadow = max(0, int(round(preset.shadow_1080 * scale)))
    margin_v = max(120, int(round(preset.margin_v_1080 * scale)))
    margin_lr = max(48, int(round(play_res_x * 0.085)))  # 8.5% safe margin each side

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

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {play_res_x}
PlayResY: {play_res_y}
ScaledBorderAndShadow: yes
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{preset.font_name},{font_size},{preset.base_color},{preset.highlight_color},{preset.outline_color},{preset.back_color},-1,{italic_flag},0,0,100,100,0,0,{preset.border_style},{outline},{shadow},2,{margin_lr},{margin_lr},{margin_v},1
Style: CategoryBadge,{preset.font_name},{badge_font},&H00000000,&H00000000,{badge_color},&H00000000,-1,0,0,0,100,100,2,0,3,{badge_outline},0,8,{hook_margin_lr},{hook_margin_lr},{badge_margin_v},1
Style: HookBanner,{preset.font_name},{hook_font},&H00FFFFFF,{badge_color},&H32000000,&H32000000,-1,0,0,0,100,100,0,0,3,{hook_outline},0,8,{hook_margin_lr},{hook_margin_lr},{hook_margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    dialogue_lines: List[str] = []

    # 1. Animated Top Hook Title Pop-Up Banner (first ~3.2s to stop the scroll)
    if hook_banner_enabled and hook_title and hook_title.strip():
        banner_start = 0.05
        banner_end = min(3.2, max(1.6, clip_dur - 0.3))
        wrapped_title = _wrap_hook_title(
            _escape_ass_text(hook_title.strip().upper()),
            max_chars_per_line=22,
            max_lines=2,
        )
        pop_anim = r"\fad(100,260)\fscx86\fscy86\t(0,130,\fscx104\fscy104)\t(130,210,\fscx100\fscy100)"

        dialogue_lines.append(
            f"Dialogue: 1,{_format_ass_time(banner_start)},{_format_ass_time(banner_end)},CategoryBadge,,0,0,0,,{{{pop_anim}}}  {badge_label}  "
        )
        dialogue_lines.append(
            f"Dialogue: 1,{_format_ass_time(banner_start)},{_format_ass_time(banner_end)},HookBanner,,0,0,0,,{{{pop_anim}}} {wrapped_title} "
        )

    # 2. Word-by-word animated captions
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

            line_text = f"{entry_prefix}{line_scale_tag}" + " ".join(rendered_tokens)
            dialogue_lines.append(
                f"Dialogue: 0,{_format_ass_time(ev_start)},{_format_ass_time(ev_end)},Default,,0,0,0,,{line_text}"
            )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(header + "\n".join(dialogue_lines) + "\n", encoding="utf-8")
    return output_path
