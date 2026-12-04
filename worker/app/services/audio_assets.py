from __future__ import annotations

import logging
import random
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence

from app.services.sound_synth import (
    synthesize_category_music_bed,
    synthesize_cinematic_boom_sfx,
    synthesize_ending_impact_sfx,
    synthesize_hook_pop_sfx,
    synthesize_riser_whoosh_sfx,
    synthesize_whoosh_sfx,
)

logger = logging.getLogger(__name__)

# Category -> tuned audio mix profile following cinematic broadcast ranges:
#   - Voiceover: 85-100% (normalized -16 LUFS)
#   - Background music: 10-20% (sidechain-ducked when speaker talks)
#   - Sound effects (risers / whooshes): 25-50%
#   - Cinematic impacts (hook boom / ending hit): 40-70%
CATEGORY_AUDIO_PROFILES: Dict[str, Dict[str, object]] = {
    "exciting": {
        "music_volume": 0.36,
        "hook_impact_volume": 0.54,
        "transition_sfx_volume": 0.36,
        "ending_impact_volume": 0.48,
        "sfx": "boom",
    },
    "surprising": {
        "music_volume": 0.34,
        "hook_impact_volume": 0.52,
        "transition_sfx_volume": 0.35,
        "ending_impact_volume": 0.46,
        "sfx": "boom",
    },
    "hard_life_lesson": {
        "music_volume": 0.32,
        "hook_impact_volume": 0.50,
        "transition_sfx_volume": 0.34,
        "ending_impact_volume": 0.46,
        "sfx": "boom",
    },
    "emotional_life_lesson": {
        "music_volume": 0.30,
        "hook_impact_volume": 0.44,
        "transition_sfx_volume": 0.28,
        "ending_impact_volume": 0.42,
        "sfx": "boom",
    },
    "emotional": {
        "music_volume": 0.30,
        "hook_impact_volume": 0.44,
        "transition_sfx_volume": 0.28,
        "ending_impact_volume": 0.42,
        "sfx": "boom",
    },
    "moral_lesson": {
        "music_volume": 0.30,
        "hook_impact_volume": 0.46,
        "transition_sfx_volume": 0.30,
        "ending_impact_volume": 0.44,
        "sfx": "boom",
    },
    "story": {
        "music_volume": 0.28,
        "hook_impact_volume": 0.42,
        "transition_sfx_volume": 0.28,
        "ending_impact_volume": 0.40,
        "sfx": "boom",
    },
    "funny": {
        "music_volume": 0.32,
        "hook_impact_volume": 0.42,
        "transition_sfx_volume": 0.34,
        "ending_impact_volume": 0.40,
        "sfx": "pop",
    },
    "insight": {
        "music_volume": 0.28,
        "hook_impact_volume": 0.45,
        "transition_sfx_volume": 0.32,
        "ending_impact_volume": 0.42,
        "sfx": "boom",
    },
    "normal": {
        "music_volume": 0.24,
        "hook_impact_volume": 0.40,
        "transition_sfx_volume": 0.26,
        "ending_impact_volume": 0.38,
        "sfx": "boom",
    },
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
    voice_volume: float = 0.96
    fade_in_seconds: float = 1.5
    fade_out_seconds: float = 2.0
    hook_sfx_path: Optional[Path] = None
    hook_sfx_volume: float = 0.48
    transition_sfx_path: Optional[Path] = None
    transition_sfx_volume: float = 0.32
    ending_sfx_path: Optional[Path] = None
    ending_sfx_volume: float = 0.44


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


def _resolve_sfx_asset(
    stem: str,
    sfx_roots: Sequence[Path],
    gen_dir: Path,
    synth_fn,
) -> Path:
    for root in sfx_roots:
        found = _find_custom_asset(root, stem)
        if found:
            return found
    fallback = gen_dir / "sfx" / f"{stem}.wav"
    if not fallback.exists():
        synth_fn(fallback)
    return fallback


def resolve_clip_audio_bundle(
    category: Optional[str],
    *,
    music_enabled: bool = True,
    sfx_enabled: bool = True,
    cache_dir: Optional[Path] = None,
) -> ClipAudioBundle:
    """
    Resolves full 5-stage cinematic audio bundle for a clip's category:
      - Curated background music from `<repo>/Music/{category_folder}/` (10-20% bed)
      - Stage 1 Hook Impact (`hook_boom` or `hook_pop`, 40-70%)
      - Stage 3 Reveal Riser + Transition Whoosh (`transition_whoosh`, 25-50%)
      - Stage 5 Ending Cinematic Impact (`ending_impact`, 40-70%)
    """
    cat = (category or "normal").strip().lower()
    if cat not in CATEGORY_AUDIO_PROFILES:
        cat = "normal"

    profile = CATEGORY_AUDIO_PROFILES[cat]
    assets_root = get_assets_root()
    repo_music_dir = get_repo_music_root()
    worker_music_dir = assets_root / "music"
    sfx_roots = (repo_music_dir / "sfx", assets_root / "sfx")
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
    transition_sfx_path: Optional[Path] = None
    ending_sfx_path: Optional[Path] = None

    if sfx_enabled:
        sfx_kind = str(profile["sfx"])
        if sfx_kind == "pop":
            hook_sfx_path = _resolve_sfx_asset(
                "hook_pop", sfx_roots, gen_dir, synthesize_hook_pop_sfx
            )
        elif sfx_kind == "whoosh":
            hook_sfx_path = _resolve_sfx_asset(
                "hook_whoosh", sfx_roots, gen_dir, synthesize_whoosh_sfx
            )
        else:
            hook_sfx_path = _resolve_sfx_asset(
                "hook_boom", sfx_roots, gen_dir, synthesize_cinematic_boom_sfx
            )

        transition_sfx_path = _resolve_sfx_asset(
            "transition_whoosh", sfx_roots, gen_dir, synthesize_riser_whoosh_sfx
        )
        ending_sfx_path = _resolve_sfx_asset(
            "ending_impact", sfx_roots, gen_dir, synthesize_ending_impact_sfx
        )

    return ClipAudioBundle(
        music_path=music_path,
        music_volume=float(profile["music_volume"]),
        voice_volume=0.96,
        fade_in_seconds=1.5,
        fade_out_seconds=2.0,
        hook_sfx_path=hook_sfx_path,
        hook_sfx_volume=float(profile["hook_impact_volume"]),
        transition_sfx_path=transition_sfx_path,
        transition_sfx_volume=float(profile["transition_sfx_volume"]),
        ending_sfx_path=ending_sfx_path,
        ending_sfx_volume=float(profile["ending_impact_volume"]),
    )
