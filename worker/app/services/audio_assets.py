from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional

from app.services.sound_synth import (
    synthesize_category_music_bed,
    synthesize_hook_pop_sfx,
    synthesize_whoosh_sfx,
)

logger = logging.getLogger(__name__)

# Category -> music volume bed (relative to normalized voice) and preferred SFX cue
CATEGORY_AUDIO_PROFILES: Dict[str, Dict[str, object]] = {
    "exciting": {"music_volume": 0.13, "sfx": "whoosh"},
    "surprising": {"music_volume": 0.12, "sfx": "whoosh"},
    "emotional": {"music_volume": 0.11, "sfx": "pop"},
    "emotional_life_lesson": {"music_volume": 0.11, "sfx": "pop"},
    "hard_life_lesson": {"music_volume": 0.11, "sfx": "whoosh"},
    "moral_lesson": {"music_volume": 0.11, "sfx": "pop"},
    "story": {"music_volume": 0.10, "sfx": "pop"},
    "funny": {"music_volume": 0.12, "sfx": "pop"},
    "insight": {"music_volume": 0.10, "sfx": "pop"},
    "normal": {"music_volume": 0.09, "sfx": "pop"},
}

SUPPORTED_AUDIO_EXTS = (".mp3", ".wav", ".m4a", ".aac", ".ogg")


@dataclass
class ClipAudioBundle:
    music_path: Optional[Path]
    music_volume: float
    hook_sfx_path: Optional[Path]
    hook_sfx_volume: float = 0.35


def get_assets_root() -> Path:
    return Path(__file__).resolve().parents[2] / "assets" / "audio"


def _find_custom_asset(folder: Path, stem: str) -> Optional[Path]:
    for ext in SUPPORTED_AUDIO_EXTS:
        candidate = folder / f"{stem}{ext}"
        if candidate.exists() and candidate.stat().st_size > 0:
            return candidate
    return None


def resolve_clip_audio_bundle(
    category: Optional[str],
    *,
    music_enabled: bool = True,
    sfx_enabled: bool = False,
    cache_dir: Optional[Path] = None,
) -> ClipAudioBundle:
    """
    Resolves copyright-safe background music and hook SFX for a clip's category:
      1. Checks `worker/assets/audio/music/{category}.(mp3|wav|...)` first so you can
         drop in custom royalty-free / licensed tracks anytime without code changes.
      2. Falls back to built-in 100% original procedural beds & crisp pop/whoosh SFX
         cached under `cache_dir` (or `worker/assets/audio/_generated/`).
    """
    cat = (category or "insight").strip().lower()
    if cat not in CATEGORY_AUDIO_PROFILES:
        cat = "insight"

    profile = CATEGORY_AUDIO_PROFILES[cat]
    assets_root = get_assets_root()
    music_dir = assets_root / "music"
    sfx_dir = assets_root / "sfx"
    gen_dir = cache_dir or (assets_root / "_generated")

    music_path: Optional[Path] = None
    if music_enabled:
        music_path = _find_custom_asset(music_dir, cat) or _find_custom_asset(
            music_dir, "default"
        )
        if music_path is None:
            fallback_wav = gen_dir / "music" / f"{cat}.wav"
            if not fallback_wav.exists():
                logger.info("Synthesizing built-in copyright-free music bed for '%s'", cat)
                synthesize_category_music_bed(cat, fallback_wav)
            music_path = fallback_wav

    hook_sfx_path: Optional[Path] = None
    if sfx_enabled:
        sfx_kind = str(profile["sfx"])
        hook_sfx_path = _find_custom_asset(sfx_dir, f"hook_{sfx_kind}") or _find_custom_asset(
            sfx_dir, "hook_pop"
        )
        if hook_sfx_path is None:
            fallback_sfx = gen_dir / "sfx" / f"hook_{sfx_kind}.wav"
            if not fallback_sfx.exists():
                if sfx_kind == "whoosh":
                    synthesize_whoosh_sfx(fallback_sfx)
                else:
                    synthesize_hook_pop_sfx(fallback_sfx)
            hook_sfx_path = fallback_sfx

    return ClipAudioBundle(
        music_path=music_path,
        music_volume=float(profile["music_volume"]),
        hook_sfx_path=hook_sfx_path,
        hook_sfx_volume=0.35,
    )
