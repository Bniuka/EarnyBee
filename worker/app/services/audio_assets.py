from __future__ import annotations

import logging
import random
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence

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

# Category -> relative folder paths inside `<repo>/Music/` (and `worker/assets/audio/music/`)
CATEGORY_MUSIC_FOLDERS: Dict[str, Sequence[str]] = {
    "emotional": ("emotional",),
    "exciting": ("exciting",),
    "surprising": ("exciting", "normal"),
    "funny": ("funny",),
    "emotional_life_lesson": (
        "Life lessons/emotional life lesson",
        "Life lessons/emotinal life lesson",
        "emotional_life_lesson",
        "emotional",
    ),
    "hard_life_lesson": (
        "Life lessons/hard life lesson",
        "hard_life_lesson",
        "exciting",
    ),
    "moral_lesson": (
        "Life lessons/hard life lesson",
        "Life lessons/emotional life lesson",
        "Life lessons/emotinal life lesson",
    ),
    "story": ("emotional", "normal"),
    "insight": ("Life lessons/hard life lesson", "normal"),
    "normal": ("normal",),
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


def get_repo_music_root() -> Path:
    """Returns `<repo>/Music` where curated multi-track category folders live."""
    return Path(__file__).resolve().parents[3] / "Music"


def _find_custom_asset(folder: Path, stem: str) -> Optional[Path]:
    for ext in SUPPORTED_AUDIO_EXTS:
        candidate = folder / f"{stem}{ext}"
        if candidate.exists() and candidate.stat().st_size > 0:
            return candidate
    return None


def _collect_tracks_in_dir(folder: Path) -> List[Path]:
    if not folder.exists() or not folder.is_dir():
        return []
    return [
        p
        for p in sorted(folder.iterdir())
        if p.is_file()
        and p.suffix.lower() in SUPPORTED_AUDIO_EXTS
        and p.stat().st_size > 0
    ]


def _pick_category_music_track(cat: str, music_roots: Sequence[Path]) -> Optional[Path]:
    """
    Looks up curated tracks for `cat` across:
      1. Category subfolders (e.g. `Music/Life lessons/hard life lesson/*.mp3`) -> picks a random track
      2. Single-file category override (e.g. `worker/assets/audio/music/{cat}.mp3`)
      3. Fallback `normal/` folder or `default.mp3`
    """
    folder_candidates = CATEGORY_MUSIC_FOLDERS.get(cat, ("normal",))

    # 1. Multi-track category folder (random track per clip for fresh variety)
    for rel_folder in folder_candidates:
        for root in music_roots:
            tracks = _collect_tracks_in_dir(root / rel_folder)
            if tracks:
                return random.choice(tracks)

    # 2. Single named file override (`{cat}.mp3`)
    for root in music_roots:
        single = _find_custom_asset(root, cat)
        if single:
            return single

    # 3. Fallback to `normal/` folder or `default.mp3`
    for root in music_roots:
        normal_tracks = _collect_tracks_in_dir(root / "normal")
        if normal_tracks:
            return random.choice(normal_tracks)
        default_track = _find_custom_asset(root, "default")
        if default_track:
            return default_track

    return None


def resolve_clip_audio_bundle(
    category: Optional[str],
    *,
    music_enabled: bool = True,
    sfx_enabled: bool = False,
    cache_dir: Optional[Path] = None,
) -> ClipAudioBundle:
    """
    Resolves background music and hook SFX for a clip's category:
      1. Picks a random track from `<repo>/Music/{category_folder}/` (or `worker/assets/audio/music/`).
      2. Falls back to built-in 100% original procedural beds & crisp pop/whoosh SFX
         cached under `cache_dir` (or `worker/assets/audio/_generated/`).
    """
    cat = (category or "normal").strip().lower()
    if cat not in CATEGORY_AUDIO_PROFILES:
        cat = "normal"

    profile = CATEGORY_AUDIO_PROFILES[cat]
    assets_root = get_assets_root()
    repo_music_dir = get_repo_music_root()
    worker_music_dir = assets_root / "music"
    sfx_dir = assets_root / "sfx"
    gen_dir = cache_dir or (assets_root / "_generated")

    music_path: Optional[Path] = None
    if music_enabled:
        music_path = _pick_category_music_track(cat, (repo_music_dir, worker_music_dir))
        if music_path is not None:
            logger.info(
                "Selected custom music track for '%s': %s",
                cat,
                music_path.name,
            )
        else:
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
