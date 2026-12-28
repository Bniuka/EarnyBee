from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional, Tuple


# Canonical neon palette matching the @deagzzzshorts viral Shorts signature
# Primary hero neon accent: #00DFFF (0, 223, 255)
NEON_COLORS_RGB: dict[str, Tuple[int, int, int]] = {
    "white": (255, 255, 255),
    "cyan": (0, 223, 255),
    "red": (255, 42, 42),
    "orange": (255, 118, 28),
    "yellow": (255, 224, 24),
    "green": (58, 255, 46),
    "pink": (255, 58, 212),
    "purple": (186, 92, 255),
}

# Outer bloom glow colors (saturated optical halo)
NEON_GLOW_RGB: dict[str, Tuple[int, int, int]] = {
    "white": (215, 235, 255),
    "cyan": (0, 223, 255),
    "red": (255, 24, 20),
    "orange": (255, 85, 10),
    "yellow": (255, 195, 0),
    "green": (30, 255, 20),
    "pink": (255, 24, 195),
    "purple": (165, 55, 255),
}


@dataclass
class ViralProWord:
    text: str
    start: float
    end: float
    color: str = "white"  # key in NEON_COLORS_RGB
    style: str = "filled"  # "filled" | "hollow" | "italic_punch"
    scale_boost: float = 1.0


@dataclass
class ViralProPhrase:
    words: List[ViralProWord]
    start: float
    end: float
    italic: bool = False
    y_ratio: float = 0.50  # dead center by default (0.48-0.54)


@dataclass
class ViralProActionTag:
    """Typewriter narrator tag like *CRASH*, *SHOCKED*, *STANDS UP*, *GIVES HIM A HUG*."""

    text: str  # Always wrapped in *...*
    start: float
    end: float
    color: str = "red"
    y_ratio: float = 0.48
    typewriter: bool = True
    char_interval: float = 0.042  # seconds per typed character


@dataclass
class ViralProEmojiCue:
    """Floating glowing emoji sprite synced to a moment."""

    emoji_key: str  # e.g. "heart_mend", "skull", "joy", "question", "fire", "drumstick"
    start: float
    end: float
    x_ratio: float = 0.50
    y_ratio: float = 0.36
    size_ratio: float = 0.16  # relative to frame width
    animation: str = "pop_float"  # "pop_float" | "above_head" | "burst_ring"
    glow_color: str = "yellow"


@dataclass
class ViralProVfxBeat:
    """Timed visual effect beat (flash, gradient leak, zoom, shake, B&W pause, speed lines, photo snap)."""

    kind: str  # "red_flash" | "green_flash" | "white_flash" | "gradient_leak" | "bw_zoom_pause" | "speed_lines" | "photo_snap" | "punch_zoom"
    start: float
    duration: float
    intensity: float = 1.0
    color: str = "red"  # tint color for flashes / gradient leaks


@dataclass
class ViralProSfxCue:
    """Sample-accurate viral sound effect cue."""

    sfx_name: str  # key in VIRAL_PRO_SFX_NAMES
    time: float
    volume: float = 0.65
    pan: float = 0.0  # -1.0 left .. +1.0 right


@dataclass
class ViralProOutro:
    """Signature @deagzzzshorts viral outro beat drop (final ~2.2-2.6s)."""

    start_time: float
    end_time: float
    tag: str  # e.g. "*W MOMENT*", "*BRO WILL REMEMBER*", "*BROKE CHARACTER*"
    emoji_key: str  # e.g. "heart_mend", "skull", "joy", "fire", "crown"
    color: str  # neon glow color for tag
    style: str = "wholesome_glow"  # "wholesome_glow" | "skull_dark" | "comedy_ring"
    fade_out_duration: float = 0.55


@dataclass
class ViralProEditPlan:
    mood: str  # "emotional" | "hype" | "funny" | "dramatic"
    duration: float
    phrases: List[ViralProPhrase] = field(default_factory=list)
    action_tags: List[ViralProActionTag] = field(default_factory=list)
    emojis: List[ViralProEmojiCue] = field(default_factory=list)
    vfx_beats: List[ViralProVfxBeat] = field(default_factory=list)
    sfx_cues: List[ViralProSfxCue] = field(default_factory=list)
    shot_cuts: List[float] = field(default_factory=list)
    outro: Optional[ViralProOutro] = None
    source: str = "heuristic"  # "gemini" | "heuristic"
