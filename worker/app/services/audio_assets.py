from __future__ import annotations

import logging
import random
import re
import shutil
import struct
import subprocess
import threading
import time
import wave
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import httpx

from app.config import get_settings
from app.services.sound_synth import (
    synthesize_category_music_bed,
    synthesize_cinematic_boom_sfx,
    synthesize_ending_impact_sfx,
    synthesize_hook_pop_sfx,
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
        "music_volume": 0.25,
        "hook_impact_volume": 0.54,
        "transition_sfx_volume": 0.36,
        "ending_impact_volume": 0.48,
        "sfx": "boom",
    },
    "surprising": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.52,
        "transition_sfx_volume": 0.35,
        "ending_impact_volume": 0.46,
        "sfx": "boom",
    },
    "hard_life_lesson": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.50,
        "transition_sfx_volume": 0.34,
        "ending_impact_volume": 0.46,
        "sfx": "boom",
    },
    "hard_life_lesson_only": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.50,
        "transition_sfx_volume": 0.34,
        "ending_impact_volume": 0.46,
        "sfx": "boom",
    },
    "happy": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.42,
        "transition_sfx_volume": 0.32,
        "ending_impact_volume": 0.40,
        "sfx": "pop",
    },
    "emotional_life_lesson": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.44,
        "transition_sfx_volume": 0.28,
        "ending_impact_volume": 0.42,
        "sfx": "boom",
    },
    "emotional": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.44,
        "transition_sfx_volume": 0.28,
        "ending_impact_volume": 0.42,
        "sfx": "boom",
    },
    "moral_lesson": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.46,
        "transition_sfx_volume": 0.30,
        "ending_impact_volume": 0.44,
        "sfx": "boom",
    },
    "story": {
        "music_volume": 0.22,
        "hook_impact_volume": 0.42,
        "transition_sfx_volume": 0.28,
        "ending_impact_volume": 0.40,
        "sfx": "boom",
    },
    "funny": {
        "music_volume": 0.25,
        "hook_impact_volume": 0.42,
        "transition_sfx_volume": 0.34,
        "ending_impact_volume": 0.40,
        "sfx": "pop",
    },
    "insight": {
        "music_volume": 0.22,
        "hook_impact_volume": 0.45,
        "transition_sfx_volume": 0.32,
        "ending_impact_volume": 0.42,
        "sfx": "boom",
    },
    "normal": {
        "music_volume": 0.22,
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
    "hard_life_lesson_only": (
        "Life lessons/hard life lesson",
        "hard_life_lesson",
    ),
    "happy": (
        "happy",
        "Happy",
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

# Category -> ordered folder prefixes inside Supabase Storage bucket `music`
SUPABASE_MUSIC_PREFIXES: Dict[str, Sequence[str]] = {
    "emotional": ("emotional",),
    "exciting": ("exciting",),
    "surprising": ("exciting", "normal"),
    "funny": ("funny",),
    "emotional_life_lesson": ("emotional_life_lesson", "emotional"),
    "hard_life_lesson": ("hard_life_lesson", "exciting"),
    "hard_life_lesson_only": ("hard_life_lesson",),
    "happy": ("happy",),
    "moral_lesson": ("hard_life_lesson", "emotional_life_lesson"),
    "story": ("emotional", "normal"),
    "insight": ("hard_life_lesson", "normal"),
    "normal": ("normal",),
}

_REMOTE_LIST_CACHE: Dict[str, Tuple[float, List[str]]] = {}
_REMOTE_LIST_TTL_SECONDS = 600.0

_AUDIO_DURATION_CACHE: Dict[Tuple[str, int, int], float] = {}
_AUDIO_DURATION_LOCK = threading.Lock()
_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")


def _resolve_ffmpeg_bin() -> Optional[str]:
    settings = get_settings()
    if settings.ffmpeg_path:
        return settings.ffmpeg_path
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


# MPEG sample rates (Hz) indexed by version_id (3=MPEG1, 2=MPEG2, 0=MPEG2.5)
_MP3_SAMPLE_RATES = {
    3: (44100, 48000, 32000),
    2: (22050, 24000, 16000),
    0: (11025, 12000, 8000),
}
# MPEG Layer III bitrates (kbps)
_MP3_BITRATES_V1_L3 = (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0)
_MP3_BITRATES_V2_L3 = (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)


def _fast_mp3_duration_seconds(audio_path: Path, file_size: int) -> float:
    """
    Pure-Python sub-millisecond MP3 duration reader (ID3v2 + Xing/Info/VBRI + CBR).
    Returns 0.0 if the header cannot be confidently parsed (caller falls back to FFmpeg).
    """
    try:
        with audio_path.open("rb") as f:
            head = f.read(10)
            offset = 0
            if len(head) == 10 and head[:3] == b"ID3":
                tag_size = (
                    ((head[6] & 0x7F) << 21)
                    | ((head[7] & 0x7F) << 14)
                    | ((head[8] & 0x7F) << 7)
                    | (head[9] & 0x7F)
                )
                footer = 10 if (head[5] & 0x10) else 0
                offset = 10 + tag_size + footer
            f.seek(offset)
            buf = f.read(65536)
    except OSError:
        return 0.0

    n = len(buf)
    pos = 0
    while pos + 4 <= n:
        if buf[pos] == 0xFF and (buf[pos + 1] & 0xE0) == 0xE0:
            b1 = buf[pos + 1]
            b2 = buf[pos + 2]
            b3 = buf[pos + 3]
            version_id = (b1 >> 3) & 0x03
            layer_id = (b1 >> 1) & 0x03
            bitrate_idx = (b2 >> 4) & 0x0F
            sr_idx = (b2 >> 2) & 0x03
            padding = (b2 >> 1) & 0x01
            channel_mode = (b3 >> 6) & 0x03

            if (
                version_id in _MP3_SAMPLE_RATES
                and layer_id == 1  # Layer III (MP3)
                and 1 <= bitrate_idx <= 14
                and sr_idx <= 2
            ):
                sr = _MP3_SAMPLE_RATES[version_id][sr_idx]
                bitrates = _MP3_BITRATES_V1_L3 if version_id == 3 else _MP3_BITRATES_V2_L3
                kbps = bitrates[bitrate_idx]
                samples_per_frame = 1152 if version_id == 3 else 576
                frame_len = int((samples_per_frame * kbps * 125) // sr) + padding

                # Verify either a Xing/Info/VBRI header or a matching second frame sync
                side_info = (17 if channel_mode == 3 else 32) if version_id == 3 else (9 if channel_mode == 3 else 17)
                xing_pos = pos + 4 + side_info
                if xing_pos + 12 <= n and buf[xing_pos : xing_pos + 4] in (b"Xing", b"Info"):
                    flags = struct.unpack(">I", buf[xing_pos + 4 : xing_pos + 8])[0]
                    if flags & 0x01:
                        total_frames = struct.unpack(">I", buf[xing_pos + 8 : xing_pos + 12])[0]
                        if total_frames > 0:
                            return (total_frames * samples_per_frame) / float(sr)

                vbri_pos = pos + 36
                if vbri_pos + 18 <= n and buf[vbri_pos : vbri_pos + 4] == b"VBRI":
                    total_frames = struct.unpack(">I", buf[vbri_pos + 14 : vbri_pos + 18])[0]
                    if total_frames > 0:
                        return (total_frames * samples_per_frame) / float(sr)

                # Confirm next frame sync for CBR MP3
                next_pos = pos + frame_len
                if frame_len >= 24 and next_pos + 2 <= n and buf[next_pos] == 0xFF and (buf[next_pos + 1] & 0xE0) == 0xE0:
                    audio_bytes = max(0, file_size - (offset + pos))
                    if audio_bytes > 128:
                        return (audio_bytes * 8.0) / (kbps * 1000.0)
        pos += 1
    return 0.0


def probe_audio_duration_seconds(audio_path: Path) -> float:
    """
    Returns exact audio duration in seconds (cached in memory by path + size + mtime).
    Uses instant pure-Python parsers for `.wav` and `.mp3` (<1ms, zero subprocesses)
    and falls back to FFmpeg metadata probing only for other/unusual formats.
    """
    try:
        st = audio_path.stat()
    except OSError:
        return 0.0

    cache_key = (str(audio_path.resolve()), st.st_size, st.st_mtime_ns)
    with _AUDIO_DURATION_LOCK:
        cached = _AUDIO_DURATION_CACHE.get(cache_key)
        if cached is not None:
            return cached

    duration = 0.0
    ext = audio_path.suffix.lower()
    if ext == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                fr = wf.getframerate()
                if fr > 0:
                    duration = wf.getnframes() / float(fr)
        except Exception:
            duration = 0.0
    elif ext == ".mp3":
        duration = _fast_mp3_duration_seconds(audio_path, st.st_size)

    if duration <= 0.0:
        ffmpeg_bin = _resolve_ffmpeg_bin()
        if ffmpeg_bin:
            try:
                proc = subprocess.run(
                    [ffmpeg_bin, "-hide_banner", "-i", str(audio_path)],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    check=False,
                    timeout=10,
                )
                match = _DURATION_RE.search(proc.stderr or "")
                if match:
                    hours = int(match.group(1))
                    mins = int(match.group(2))
                    secs = float(match.group(3))
                    duration = hours * 3600.0 + mins * 60.0 + secs
            except Exception as exc:
                logger.debug("Could not probe audio duration for %s: %s", audio_path.name, exc)

    if duration > 0.0:
        with _AUDIO_DURATION_LOCK:
            _AUDIO_DURATION_CACHE[cache_key] = duration
    return duration


def _probe_tracks_with_durations(paths: Sequence[Path]) -> List[Tuple[Path, float]]:
    """Probes audio durations for a list of tracks concurrently (instant once cached)."""
    if not paths:
        return []

    uncached: List[Path] = []
    cached_map: Dict[Path, float] = {}
    with _AUDIO_DURATION_LOCK:
        for p in paths:
            try:
                st = p.stat()
                key = (str(p.resolve()), st.st_size, st.st_mtime_ns)
                if key in _AUDIO_DURATION_CACHE:
                    cached_map[p] = _AUDIO_DURATION_CACHE[key]
                else:
                    uncached.append(p)
            except OSError:
                cached_map[p] = 0.0

    if uncached:
        workers = min(6, len(uncached))
        if workers <= 1:
            for p in uncached:
                cached_map[p] = probe_audio_duration_seconds(p)
        else:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                for p, dur in zip(uncached, pool.map(probe_audio_duration_seconds, uncached)):
                    cached_map[p] = dur

    return [(p, cached_map.get(p, 0.0)) for p in paths]


def _duration_fit_score(track_dur: float, clip_dur: Optional[float]) -> Tuple[int, float]:
    """
    Ranks how well a track's duration fits `clip_dur` to minimize awkward looping:
      - Tier 0 (`track_dur >= clip_dur * 0.85`): near-exact match / single continuous play.
        Ranks closest match first (e.g., for a 44s clip: 44s -> 48s -> 50s -> 40s -> 60s -> 214s).
      - Tier 1 (`track_dur >= max(19.0, clip_dur / 2.25)`): repeats at most ~2x (>= ~20s for 40-44s clips).
        Ranks longest / closest to clip duration first.
      - Tier 2 (shorter tracks): ranks longest first so short 7-10s tracks are avoided whenever longer ones exist.
    """
    if track_dur <= 0.5:
        return (3, 9999.0)

    target = float(clip_dur) if clip_dur and clip_dur > 0.5 else 40.0
    single_play_floor = target * 0.85
    two_loop_floor = min(single_play_floor, max(19.0, target / 2.25))

    if track_dur >= single_play_floor:
        # Prefer tracks closest to the clip duration, with a slight edge for >= target (zero repeats)
        loop_penalty = 0.0 if track_dur >= target else 3.0
        return (0, abs(track_dur - target) + loop_penalty)

    if track_dur >= two_loop_floor:
        return (1, max(0.0, target - track_dur))

    return (2, max(0.0, target - track_dur))


def _canonical_track_key(path: Path) -> str:
    """
    Stable track identity independent of temp/cache directory paths so the same
    song is never reused across clips in a batch even when cache dirs differ.
    """
    return f"{path.parent.name}/{path.name}".strip().lower()


def _canonical_remote_key(remote_path: str) -> str:
    parts = [p for p in remote_path.replace("\\", "/").split("/") if p]
    if len(parts) >= 2:
        return f"{parts[-2]}/{parts[-1]}".strip().lower()
    return remote_path.strip().lower()


def _select_best_track(
    candidates: Sequence[Tuple[Path, float, int]],
    clip_duration_seconds: Optional[float],
    used_music_counts: Optional[Dict[str, int]] = None,
) -> Optional[Tuple[Path, float]]:
    """
    Picks the best track from `(path, duration, folder_priority)` candidates:
      1. Strongly avoids repeating tracks already used in the same project (`use_count` first)
      2. Keeps primary category folder ahead of overflow folders
      3. Picks the closest duration match (`_duration_fit_score`) with subtle tie-break jitter
    """
    if not candidates:
        return None

    counts = used_music_counts if used_music_counts is not None else {}

    def _sort_key(item: Tuple[Path, float, int]) -> Tuple[int, int, int, float, float]:
        path, dur, folder_prio = item
        track_key = _canonical_track_key(path)
        use_count = counts.get(track_key, 0)
        tier, dist = _duration_fit_score(dur, clip_duration_seconds)
        # Round distance to 0.4s buckets so virtually identical durations vary slightly across projects
        bucketed_dist = round(dist / 0.4) * 0.4
        return (use_count, folder_prio, tier, bucketed_dist, random.random())

    best_path, best_dur, _ = min(candidates, key=_sort_key)
    if used_music_counts is not None:
        key = _canonical_track_key(best_path)
        used_music_counts[key] = used_music_counts.get(key, 0) + 1
    return best_path, best_dur


def _list_supabase_music_folder(prefix: str) -> List[str]:
    """Lists audio filenames in Supabase Storage `music/{prefix}` with a 10-min cache."""
    now = time.monotonic()
    cached = _REMOTE_LIST_CACHE.get(prefix)
    if cached and (now - cached[0]) < _REMOTE_LIST_TTL_SECONDS:
        return cached[1]

    settings = get_settings()
    if not settings.is_supabase_configured:
        return []

    url = f"{settings.supabase_url.rstrip('/')}/storage/v1/object/list/music"
    headers = {
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
        "apikey": settings.supabase_service_role_key,
        "Content-Type": "application/json",
    }
    try:
        with httpx.Client(http2=False, timeout=15.0) as client:
            resp = client.post(
                url,
                headers=headers,
                json={"prefix": prefix, "limit": 200, "offset": 0},
            )
        if resp.status_code != 200:
            return []
        items = resp.json() if isinstance(resp.json(), list) else []
        names = [
            f"{prefix}/{item['name']}"
            for item in items
            if isinstance(item, dict)
            and item.get("name")
            and Path(str(item["name"])).suffix.lower() in SUPPORTED_AUDIO_EXTS
        ]
        _REMOTE_LIST_CACHE[prefix] = (now, names)
        return names
    except Exception as exc:
        logger.warning("Could not list Supabase music/%s: %s", prefix, exc)
        return []


def _download_single_supabase_track(remote_path: str, cache_root: Path) -> Optional[Path]:
    local_dest = cache_root / "supabase_music" / remote_path
    if local_dest.exists() and local_dest.stat().st_size > 0:
        return local_dest

    settings = get_settings()
    if not settings.is_supabase_configured:
        return None

    local_dest.parent.mkdir(parents=True, exist_ok=True)
    url = f"{settings.supabase_url.rstrip('/')}/storage/v1/object/authenticated/music/{remote_path}"
    headers = {
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
        "apikey": settings.supabase_service_role_key,
    }
    try:
        with httpx.Client(http2=False, timeout=45.0) as client:
            resp = client.get(url, headers=headers)
        if resp.status_code == 200 and len(resp.content) > 0:
            local_dest.write_bytes(resp.content)
            return local_dest
        logger.warning(
            "Failed downloading Supabase music/%s (HTTP %s)",
            remote_path,
            resp.status_code,
        )
    except Exception as exc:
        logger.warning("Failed downloading Supabase music/%s: %s", remote_path, exc)
    return None


def _download_supabase_music_track(
    cat: str,
    cache_root: Path,
    *,
    clip_duration_seconds: Optional[float] = None,
    used_music_counts: Optional[Dict[str, int]] = None,
) -> Optional[Tuple[Path, float]]:
    """
    Selects a duration-matched, non-repeating curated track for `cat` from Supabase
    Storage bucket `music` and caches MP3s locally so cloud workers only download once.
    """
    settings = get_settings()
    if not settings.is_supabase_configured:
        return None

    primary_prefixes = list(SUPABASE_MUSIC_PREFIXES.get(cat, ("normal",)))
    if cat == "happy":
        fallback_prefixes = ["funny", "normal"]
    else:
        fallback_prefixes = ["normal"] if "normal" not in primary_prefixes else []

    counts = used_music_counts if used_music_counts is not None else {}
    downloaded_candidates: List[Tuple[Path, float, int]] = []

    def _collect_from_prefixes(
        prefixes_to_scan: Sequence[str], prio_offset: int
    ) -> None:
        for idx, prefix in enumerate(prefixes_to_scan):
            remote_tracks = _list_supabase_music_folder(prefix)
            if not remote_tracks:
                continue

            # Check already-cached tracks first; also fetch up to 4 uncached unused tracks so
            # duration matching works even on a cold cache without downloading the whole bucket at once.
            cached_paths: List[Path] = []
            uncached_remotes: List[str] = []
            for rt in remote_tracks:
                dest = cache_root / "supabase_music" / rt
                if dest.exists() and dest.stat().st_size > 0:
                    cached_paths.append(dest)
                else:
                    uncached_remotes.append(rt)

            # Prioritize unused uncached tracks when warming the cache (fetched in parallel)
            unused_uncached = [
                rt for rt in uncached_remotes if counts.get(_canonical_remote_key(rt), 0) == 0
            ]
            random.shuffle(unused_uncached)
            unused_cached = [
                p for p in cached_paths if counts.get(_canonical_track_key(p), 0) == 0
            ]
            fetch_quota = 6 if len(unused_cached) < 3 else 0
            to_fetch = unused_uncached[:fetch_quota]
            if len(to_fetch) == 1:
                dl = _download_single_supabase_track(to_fetch[0], cache_root)
                if dl is not None:
                    cached_paths.append(dl)
            elif len(to_fetch) > 1:
                with ThreadPoolExecutor(max_workers=min(4, len(to_fetch))) as pool:
                    for dl in pool.map(
                        lambda rt: _download_single_supabase_track(rt, cache_root),
                        to_fetch,
                    ):
                        if dl is not None:
                            cached_paths.append(dl)

            for p, dur in _probe_tracks_with_durations(cached_paths):
                downloaded_candidates.append((p, dur, prio_offset + idx))

            # Stop expanding to secondary prefixes once we have unused tracks in primary prefix
            if any(counts.get(_canonical_track_key(p), 0) == 0 for p, _, _ in downloaded_candidates):
                break

    _collect_from_prefixes(primary_prefixes, 0)
    # Only fall back to `normal/` if the category's own prefixes had no tracks at all
    if not downloaded_candidates and fallback_prefixes:
        _collect_from_prefixes(fallback_prefixes, len(primary_prefixes))

    return _select_best_track(
        downloaded_candidates,
        clip_duration_seconds=clip_duration_seconds,
        used_music_counts=used_music_counts,
    )


@dataclass
class ClipAudioBundle:
    music_path: Optional[Path]
    music_volume: float
    music_duration_seconds: Optional[float] = None
    voice_volume: float = 0.96
    fade_in_seconds: float = 1.4
    fade_out_seconds: float = 2.2
    loop_fade_seconds: float = 0.70  # 0.70s fade-down + 0.70s fade-up = 1.40s (< 1.5s)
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


def _pick_category_music_track(
    cat: str,
    music_roots: Sequence[Path],
    *,
    clip_duration_seconds: Optional[float] = None,
    used_music_counts: Optional[Dict[str, int]] = None,
) -> Optional[Tuple[Path, float]]:
    """
    Looks up curated tracks for `cat` and selects the best duration-matched track
    while avoiding track repetition across clips in the same project:
      1. Category subfolders (primary folder first, secondary folders as overflow)
      2. Single-file category override (`worker/assets/audio/music/{cat}.mp3`)
      3. Fallback `normal/` folder or `default.mp3`
    """
    folder_candidates = CATEGORY_MUSIC_FOLDERS.get(cat, ("normal",))
    seen_paths: set[str] = set()
    collected: List[Tuple[Path, int]] = []

    # 1. Multi-track category folders (preserve folder priority order;
    #    use the first root that provides tracks for a folder so `<repo>/Music/`
    #    overrides bundled `worker/assets/audio/music/` without duplicating tracks)
    for folder_prio, rel_folder in enumerate(folder_candidates):
        for root in music_roots:
            dir_tracks = _collect_tracks_in_dir(root / rel_folder)
            if not dir_tracks:
                continue
            for p in dir_tracks:
                key = str(p.resolve())
                if key not in seen_paths:
                    seen_paths.add(key)
                    collected.append((p, folder_prio))
            break

    # 2. Single named file override (`{cat}.mp3`)
    if not collected:
        for root in music_roots:
            single = _find_custom_asset(root, cat)
            if single:
                key = str(single.resolve())
                if key not in seen_paths:
                    seen_paths.add(key)
                    collected.append((single, 0))

    # 3. Fallback to `funny/` (for happy when empty) or `normal/` / `default.mp3`
    if not collected and cat == "happy":
        for root in music_roots:
            for p in _collect_tracks_in_dir(root / "funny"):
                key = str(p.resolve())
                if key not in seen_paths:
                    seen_paths.add(key)
                    collected.append((p, 1))
            if collected:
                break

    if not collected:
        for root in music_roots:
            for p in _collect_tracks_in_dir(root / "normal"):
                key = str(p.resolve())
                if key not in seen_paths:
                    seen_paths.add(key)
                    collected.append((p, 1))
            default_track = _find_custom_asset(root, "default")
            if default_track:
                key = str(default_track.resolve())
                if key not in seen_paths:
                    seen_paths.add(key)
                    collected.append((default_track, 2))

    if not collected:
        return None

    probed = _probe_tracks_with_durations([p for p, _ in collected])
    prio_lookup = {p: prio for p, prio in collected}
    scored_candidates = [(p, dur, prio_lookup[p]) for p, dur in probed]

    return _select_best_track(
        scored_candidates,
        clip_duration_seconds=clip_duration_seconds,
        used_music_counts=used_music_counts,
    )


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
    clip_duration_seconds: Optional[float] = None,
    music_enabled: bool = True,
    music_volume_percent: Optional[int] = None,
    sfx_enabled: bool = False,
    used_music_counts: Optional[Dict[str, int]] = None,
    cache_dir: Optional[Path] = None,
) -> ClipAudioBundle:
    """
    Resolves duration-matched background music for a clip's category:
      - Picks a curated track from `<repo>/Music/{category_folder}/` (or Supabase Storage)
        whose duration best matches `clip_duration_seconds` (preferring ~matching or >=20s
        tracks so repeats are minimized) while avoiding track reuse across the project.
      - Uses smooth <1.5s fade-down / fade-up loop transitions instead of mid-clip whoosh SFX.
      - Scales background music volume directly from the user's 0-100% slider.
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

    if music_volume_percent is not None:
        clamped_pct = max(0, min(100, int(round(float(music_volume_percent)))))
        resolved_music_volume = round(clamped_pct / 100.0, 3)
    else:
        resolved_music_volume = float(profile["music_volume"])

    effective_music_enabled = bool(music_enabled and resolved_music_volume > 0.0)

    music_path: Optional[Path] = None
    music_duration: Optional[float] = None
    if effective_music_enabled:
        picked_local = _pick_category_music_track(
            cat,
            (repo_music_dir, worker_music_dir),
            clip_duration_seconds=clip_duration_seconds,
            used_music_counts=used_music_counts,
        )
        if picked_local is not None:
            music_path, music_duration = picked_local
            logger.info(
                "Selected local music for '%s' (clip=%.1fs): %s (track=%.1fs)",
                cat,
                float(clip_duration_seconds or 0.0),
                music_path.name,
                music_duration,
            )
        else:
            picked_cloud = _download_supabase_music_track(
                cat,
                gen_dir,
                clip_duration_seconds=clip_duration_seconds,
                used_music_counts=used_music_counts,
            )
            if picked_cloud is not None:
                music_path, music_duration = picked_cloud
                logger.info(
                    "Selected cloud music for '%s' (clip=%.1fs): %s (track=%.1fs)",
                    cat,
                    float(clip_duration_seconds or 0.0),
                    music_path.name,
                    music_duration,
                )
            else:
                fallback_wav = gen_dir / "music" / f"{cat}.wav"
                if not fallback_wav.exists():
                    logger.info("Synthesizing built-in copyright-free music bed for '%s'", cat)
                    synthesize_category_music_bed(cat, fallback_wav)
                music_path = fallback_wav
                music_duration = probe_audio_duration_seconds(fallback_wav)

    hook_sfx_path: Optional[Path] = None
    # Mid-clip transition whoosh is intentionally disabled so music loops glide via
    # smooth <1.5s fade-down / fade-up transitions instead of a whoosh sound.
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

        ending_sfx_path = _resolve_sfx_asset(
            "ending_impact", sfx_roots, gen_dir, synthesize_ending_impact_sfx
        )

    return ClipAudioBundle(
        music_path=music_path,
        music_volume=resolved_music_volume,
        music_duration_seconds=music_duration,
        voice_volume=0.96,
        fade_in_seconds=1.4,
        fade_out_seconds=2.2,
        loop_fade_seconds=0.70,
        hook_sfx_path=hook_sfx_path,
        hook_sfx_volume=float(profile["hook_impact_volume"]),
        transition_sfx_path=transition_sfx_path,
        transition_sfx_volume=float(profile["transition_sfx_volume"]),
        ending_sfx_path=ending_sfx_path,
        ending_sfx_volume=float(profile["ending_impact_volume"]),
    )
