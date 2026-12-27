"""
Viral Pro Audio Engine:
  1. 14-sound studio-grade Viral Pro SFX pack (custom drop-in overrides supported in
     `Music/sfx/viral_pro/` & `worker/assets/audio/sfx/viral_pro/`, with crisp DSP synthesis fallback).
  2. Viral Pro mood music resolver:
       Priority 1: `Music/viral_pro/<mood>/` (and `worker/assets/audio/music/viral_pro/<mood>/`
                   and Supabase Storage `music/viral_pro/<mood>/`)
       Priority 2: Existing curated `<repo>/Music/<category>/` library (85+ tracks)
       Priority 3: Built-in rich procedural Viral Pro beats (emotional slowed indie/lo-fi,
                   hype phonk 808 bass, funny bounce groove, dramatic tension pulse)
  3. Sample-accurate NumPy SFX stem compositor (`build_viral_sfx_stem_wav`) that renders
     dozens of precision-timed SFX (including rapid typewriter key bursts for *ACTION TAGS*)
     into a single crisp stereo WAV with zero FFmpeg input bloat.
"""

from __future__ import annotations

import logging
import subprocess
import wave
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from app.services.audio_assets import (
    SUPPORTED_AUDIO_EXTS,
    _collect_tracks_in_dir,
    _download_single_supabase_track,
    _find_custom_asset,
    _list_supabase_music_folder,
    _probe_tracks_with_durations,
    _select_best_track,
    get_assets_root,
    get_repo_music_root,
    probe_audio_duration_seconds,
    resolve_clip_audio_bundle,
)
from app.services.viral_pro.types import ViralProSfxCue

logger = logging.getLogger(__name__)

SAMPLE_RATE = 44100

VIRAL_PRO_SFX_NAMES = (
    "typewriter_tick",
    "vine_boom",
    "impact_hit",
    "whoosh_fast",
    "riser_drop",
    "pop_emoji",
    "question_huh",
    "ding_sparkle",
    "camera_shutter",
    "record_scratch",
    "glimmer_swell",
    "dark_bass_drop",
    "laugh_sting",
    "flash_snap",
)

# Map Viral Pro mood -> subfolder names inside Music/viral_pro/ and fallback category
MOOD_TO_FALLBACK_CATEGORY: Dict[str, str] = {
    "emotional": "emotional",
    "hype": "exciting",
    "funny": "funny",
    "dramatic": "exciting",
}

MOOD_TO_VIRAL_SUBDIRS: Dict[str, Sequence[str]] = {
    "emotional": ("emotional", "wholesome", "sad"),
    "hype": ("hype", "phonk", "exciting", "action"),
    "funny": ("funny", "comedy", "upbeat"),
    "dramatic": ("dramatic", "hype", "emotional"),
}


def _write_stereo_wav(path: Path, samples: np.ndarray, sr: int = SAMPLE_RATE) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if samples.ndim == 1:
        stereo = np.stack([samples, samples], axis=1)
    else:
        stereo = samples
    clipped = np.clip(stereo, -0.98, 0.98)
    pcm16 = (clipped * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm16.tobytes())
    return path


def _lowpass_ma(sig: np.ndarray, width: int) -> np.ndarray:
    w = max(1, int(width))
    if w == 1:
        return sig
    kernel = np.ones(w, dtype=np.float64) / float(w)
    return np.convolve(sig, kernel, mode="same")


def _highpass_diff(sig: np.ndarray, width: int = 8) -> np.ndarray:
    return sig - _lowpass_ma(sig, width)


def _stereo_widen(mono: np.ndarray, delay_ms: float = 4.0) -> np.ndarray:
    shift = max(1, int(round((delay_ms / 1000.0) * SAMPLE_RATE)))
    right = np.roll(mono, shift)
    right[:shift] = 0.0
    return np.stack([mono, right], axis=1)


# ---------------------------------------------------------------------------
# 14-Sound Viral Pro SFX Synthesizers
# ---------------------------------------------------------------------------

def _synth_typewriter_tick() -> np.ndarray:
    """Crisp mechanical keyboard/typewriter click (~42ms)."""
    dur = 0.042
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(701)
    # Sharp high-freq plastic click transient + short wooden body knock
    noise = _highpass_diff(rng.standard_normal(n), 4)
    click = noise * np.exp(-165.0 * t) * 0.78
    body = np.sin(2.0 * np.pi * (1650.0 - 950.0 * (t / dur)) * t) * np.exp(-120.0 * t) * 0.55
    thock = np.sin(2.0 * np.pi * 420.0 * t) * np.exp(-95.0 * t) * 0.35
    mono = np.tanh((click + body + thock) * 1.35) * 0.72
    return np.stack([mono, mono], axis=1)


def _synth_vine_boom() -> np.ndarray:
    """Signature viral deep 808 vine-boom slam (~1.05s)."""
    dur = 1.05
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    # Heavy 112 Hz -> 31 Hz sub pitch drop with warm overdrive harmonics
    freq = 31.0 + 82.0 * np.exp(-13.5 * t)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    attack = np.minimum(1.0, t / 0.005)
    decay = np.exp(-3.1 * t)
    sub = (0.90 * np.sin(phase) + 0.34 * np.sin(2.0 * phase) + 0.14 * np.sin(3.0 * phase)) * attack * decay
    # Punchy initial beater transient
    rng = np.random.default_rng(702)
    punch = _lowpass_ma(rng.standard_normal(n), 10) * np.exp(-48.0 * t) * 0.45
    mono = np.tanh((sub + punch) * 1.55) * 0.90
    return _stereo_widen(mono, 3.0)


def _synth_impact_hit() -> np.ndarray:
    """Hard physical crash / kick / smack impact (~0.62s)."""
    dur = 0.62
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(703)
    # Broadband slam crack
    crack = _lowpass_ma(rng.standard_normal(n), 4) * np.exp(-32.0 * t) * 0.85
    # Chesty mid-low punch (170 Hz -> 42 Hz)
    freq = 42.0 + 135.0 * np.exp(-22.0 * t)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    thump = np.sin(phase) * np.exp(-6.5 * t) * np.minimum(1.0, t / 0.003) * 0.92
    # Subtle metallic crash tail
    metal = (
        np.sin(2.0 * np.pi * 680.0 * t) * 0.14
        + np.sin(2.0 * np.pi * 1140.0 * t) * 0.10
    ) * np.exp(-14.0 * t)
    mono = np.tanh((crack + thump + metal) * 1.45) * 0.90
    return _stereo_widen(mono, 2.5)


def _synth_whoosh_fast() -> np.ndarray:
    """Fast whip-pan stereo air swoosh (~0.28s)."""
    dur = 0.28
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    rng = np.random.default_rng(704)
    noise = rng.standard_normal(n)
    silky = _lowpass_ma(noise, 12) - _lowpass_ma(noise, 55)
    env = (np.sin(np.pi * u) ** 1.45)
    sub = np.sin(2.0 * np.pi * (110.0 + 290.0 * u) * t) * 0.22 * env
    # Left-to-right stereo whip pan
    left = (silky * 1.4 + sub) * env * (1.0 - 0.55 * u)
    right = (silky * 1.4 + sub) * env * (0.45 + 0.55 * u)
    stereo = np.stack([left, right], axis=1)
    return np.tanh(stereo * 1.25) * 0.82


def _synth_riser_drop() -> np.ndarray:
    """Tension build riser (~0.82s) that crests sharply at 88%."""
    dur = 0.82
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    rng = np.random.default_rng(705)
    air = _lowpass_ma(rng.standard_normal(n), 14)
    env = np.where(u < 0.88, (u / 0.88) ** 2.3, np.maximum(0.0, 1.0 - (u - 0.88) / 0.12) ** 1.3)
    sweep_f = 140.0 + 540.0 * (u ** 2.1)
    sweep = np.sin(2.0 * np.pi * np.cumsum(sweep_f) / SAMPLE_RATE) * 0.34
    mono = (0.70 * air + sweep) * env * 0.84
    return _stereo_widen(mono, 5.0)


def _synth_pop_emoji() -> np.ndarray:
    """Crisp bubbly viral pop chirp (~0.14s) for floating emojis."""
    dur = 0.14
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    freq = 320.0 + 880.0 * (1.0 - np.exp(-30.0 * t))
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.minimum(1.0, t / 0.005) * np.exp(-26.0 * t)
    sig = (0.78 * np.sin(phase) + 0.20 * np.sin(2.0 * phase)) * env * 0.85
    return _stereo_widen(sig, 2.0)


def _synth_question_huh() -> np.ndarray:
    """Playful upward pitch-bend 'huh?' / boing (~0.26s) for `?` moments."""
    dur = 0.26
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    # Rising comical vocal-like pitch sweep (240 Hz -> 590 Hz with subtle vibrato)
    freq = 240.0 + 350.0 * (u ** 1.35) + 18.0 * np.sin(2.0 * np.pi * 24.0 * t)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.minimum(1.0, t / 0.012) * np.exp(-6.2 * t)
    sig = (0.70 * np.sin(phase) + 0.30 * np.sin(2.0 * phase) + 0.12 * np.sin(3.0 * phase)) * env
    return _stereo_widen(np.tanh(sig * 1.1) * 0.78, 3.0)


def _synth_ding_sparkle() -> np.ndarray:
    """Bright crystalline chime/bell (~0.52s) for wholesome & YES! flashes."""
    dur = 0.52
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    attack = np.minimum(1.0, t / 0.004)
    # Harmonic bell triad (C6, G6, E7)
    s1 = np.sin(2.0 * np.pi * 1046.5 * t) * np.exp(-7.5 * t)
    s2 = np.sin(2.0 * np.pi * 1568.0 * t) * np.exp(-9.0 * t) * 0.55
    s3 = np.sin(2.0 * np.pi * 2637.0 * t) * np.exp(-12.0 * t) * 0.28
    mono = (s1 + s2 + s3) * attack * 0.58
    return _stereo_widen(mono, 6.0)


def _synth_camera_shutter() -> np.ndarray:
    """Authentic 2-stage mechanical SLR camera shutter click-clack (~0.20s)."""
    dur = 0.20
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(709)
    noise = _highpass_diff(rng.standard_normal(n), 3)
    # Click 1 at t=0.005s, Click 2 at t=0.075s
    c1 = np.exp(-150.0 * np.abs(t - 0.008)) * (t >= 0.004)
    c2 = np.exp(-130.0 * np.abs(t - 0.078)) * (t >= 0.072) * 0.85
    body = np.sin(2.0 * np.pi * 920.0 * t) * (c1 + c2) * 0.35
    mono = np.tanh((noise * (c1 + c2) * 1.15 + body) * 1.35) * 0.80
    return np.stack([mono, mono], axis=1)


def _synth_record_scratch() -> np.ndarray:
    """Fast vinyl stop / record scratch (~0.24s) for awkward freeze moments."""
    dur = 0.24
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    # Fast downward zip followed by sharp chirp up
    freq = np.where(u < 0.55, 980.0 * np.exp(-4.5 * u), 220.0 + 780.0 * ((u - 0.55) / 0.45))
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    rng = np.random.default_rng(710)
    grit = _highpass_diff(rng.standard_normal(n), 5) * 0.35
    env = np.sin(np.pi * u) ** 0.7
    sig = (np.sign(np.sin(phase)) * 0.35 + np.sin(phase) * 0.45 + grit) * env
    return _stereo_widen(np.tanh(sig * 1.2) * 0.76, 2.0)


def _synth_glimmer_swell() -> np.ndarray:
    """Warm cinematic emotional outro shimmer chord (~1.4s)."""
    dur = 1.40
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    env = np.minimum(1.0, u / 0.14) * np.exp(-2.1 * np.maximum(0.0, u - 0.14))
    # Warm major-9 chord with lush octaves (F4, C5, E5, G5, A5)
    freqs = (349.23, 523.25, 659.25, 783.99, 880.0)
    left = np.zeros(n)
    right = np.zeros(n)
    for i, f in enumerate(freqs):
        det = 1.0 + (i - 2) * 0.0022
        left += np.sin(2.0 * np.pi * f * t) / len(freqs)
        right += np.sin(2.0 * np.pi * f * det * t + 0.35 * i) / len(freqs)
    sub = np.sin(2.0 * np.pi * 87.31 * t) * 0.32 * np.exp(-2.4 * t)
    stereo = np.stack([(left + sub) * env, (right + sub) * env], axis=1)
    return np.tanh(stereo * 1.15) * 0.80


def _synth_dark_bass_drop() -> np.ndarray:
    """Heavy phonk/skull distorted 808 bass drop (~1.35s) for dark outros."""
    dur = 1.35
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    freq = 36.7 + 78.0 * np.exp(-15.0 * t)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.minimum(1.0, t / 0.004) * np.exp(-2.2 * t)
    # Gritty saturated 808 + dark minor fifth brass stab
    bass = np.tanh((np.sin(phase) * 1.8 + 0.55 * np.sin(2.0 * phase)) * 1.4)
    brass = (
        np.sin(2.0 * np.pi * 146.83 * t) * 0.25
        + np.sin(2.0 * np.pi * 220.0 * t) * 0.20
        + np.sin(2.0 * np.pi * 174.61 * t) * 0.18
    ) * np.exp(-3.4 * t)
    mono = np.tanh((bass * 0.82 + brass) * env * 1.35) * 0.90
    return _stereo_widen(mono, 4.0)


def _synth_laugh_sting() -> np.ndarray:
    """Playful comedy pop-rimshot sting (~0.34s) for funny punchline outros."""
    dur = 0.34
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(713)
    # Snappy rimshot at t=0.01s + bouncy bass pluck at t=0.09s
    rim = _highpass_diff(rng.standard_normal(n), 4) * np.exp(-120.0 * np.abs(t - 0.012)) * (t >= 0.008)
    t2 = np.maximum(0.0, t - 0.085)
    pluck_mask = (t >= 0.085).astype(np.float64)
    pluck_f = 196.0 + 180.0 * np.exp(-24.0 * t2)
    pluck = np.sin(2.0 * np.pi * np.cumsum(pluck_f) / SAMPLE_RATE) * np.exp(-12.0 * t2) * pluck_mask
    mono = np.tanh((rim * 0.9 + pluck * 0.85) * 1.25) * 0.82
    return _stereo_widen(mono, 3.0)


def _synth_flash_snap() -> np.ndarray:
    """Crisp high-energy optical flash snap (~0.18s)."""
    dur = 0.18
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(714)
    air = _highpass_diff(rng.standard_normal(n), 5) * np.exp(-28.0 * t) * 0.72
    ping = np.sin(2.0 * np.pi * 1880.0 * t) * np.exp(-38.0 * t) * 0.32
    sub = np.sin(2.0 * np.pi * 120.0 * t) * np.exp(-25.0 * t) * 0.35
    mono = np.tanh((air + ping + sub) * 1.25) * 0.78
    return _stereo_widen(mono, 2.0)


_SFX_SYNTH_MAP = {
    "typewriter_tick": _synth_typewriter_tick,
    "vine_boom": _synth_vine_boom,
    "impact_hit": _synth_impact_hit,
    "whoosh_fast": _synth_whoosh_fast,
    "riser_drop": _synth_riser_drop,
    "pop_emoji": _synth_pop_emoji,
    "question_huh": _synth_question_huh,
    "ding_sparkle": _synth_ding_sparkle,
    "camera_shutter": _synth_camera_shutter,
    "record_scratch": _synth_record_scratch,
    "glimmer_swell": _synth_glimmer_swell,
    "dark_bass_drop": _synth_dark_bass_drop,
    "laugh_sting": _synth_laugh_sting,
    "flash_snap": _synth_flash_snap,
}

# In-memory cache of loaded stereo float32 SFX waveforms (44.1kHz)
_SFX_WAVE_CACHE: Dict[str, np.ndarray] = {}


def _load_audio_as_stereo_float(path: Path, ffmpeg_bin: Optional[str] = None) -> np.ndarray:
    """Loads a WAV (pure Python) or MP3/M4A/OGG (via FFmpeg) as float64 stereo @ 44.1kHz."""
    if path.suffix.lower() == ".wav":
        try:
            with wave.open(str(path), "rb") as wf:
                n_ch = wf.getnchannels()
                sr = wf.getframerate()
                sw = wf.getsampwidth()
                raw = wf.readframes(wf.getnframes())
            if sw == 2 and sr == SAMPLE_RATE:
                arr = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
                if n_ch == 1:
                    return np.stack([arr, arr], axis=1)
                return arr.reshape(-1, n_ch)[:, :2]
        except Exception:
            pass

    if ffmpeg_bin:
        try:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    str(path),
                    "-f",
                    "s16le",
                    "-acodec",
                    "pcm_s16le",
                    "-ac",
                    "2",
                    "-ar",
                    str(SAMPLE_RATE),
                    "pipe:1",
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
                timeout=12,
            )
            if proc.returncode == 0 and proc.stdout:
                arr = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float64) / 32768.0
                return arr.reshape(-1, 2)
        except Exception as exc:
            logger.warning("Failed decoding custom SFX %s: %s", path.name, exc)

    return np.zeros((1, 2), dtype=np.float64)


def ensure_viral_pro_sfx_pack(
    cache_dir: Optional[Path] = None,
    ffmpeg_bin: Optional[str] = None,
) -> Dict[str, Path]:
    """
    Ensures all 14 Viral Pro SFX exist on disk (preferring custom drop-in overrides
    in `<repo>/Music/sfx/viral_pro/` or `worker/assets/audio/sfx/viral_pro/`).
    """
    assets_root = get_assets_root()
    repo_music_dir = get_repo_music_root()
    sfx_override_roots = (
        repo_music_dir / "sfx" / "viral_pro",
        repo_music_dir / "viral_pro" / "sfx",
        assets_root / "sfx" / "viral_pro",
    )
    gen_sfx_dir = (cache_dir or (assets_root / "_generated")) / "viral_pro_sfx"
    gen_sfx_dir.mkdir(parents=True, exist_ok=True)

    resolved: Dict[str, Path] = {}
    for name in VIRAL_PRO_SFX_NAMES:
        custom_path: Optional[Path] = None
        for root in sfx_override_roots:
            found = _find_custom_asset(root, name)
            if found:
                custom_path = found
                break
        if custom_path is not None:
            resolved[name] = custom_path
        else:
            wav_path = gen_sfx_dir / f"{name}.wav"
            if not wav_path.exists():
                samples = _SFX_SYNTH_MAP[name]()
                _write_stereo_wav(wav_path, samples)
            resolved[name] = wav_path
    return resolved


def _get_sfx_wave(name: str, sfx_paths: Dict[str, Path], ffmpeg_bin: Optional[str]) -> np.ndarray:
    clean = name if name in _SFX_SYNTH_MAP else "pop_emoji"
    cached = _SFX_WAVE_CACHE.get(clean)
    if cached is not None:
        return cached
    p = sfx_paths.get(clean)
    if p and p.exists():
        wave_arr = _load_audio_as_stereo_float(p, ffmpeg_bin=ffmpeg_bin)
        if wave_arr.shape[0] > 16:
            _SFX_WAVE_CACHE[clean] = wave_arr
            return wave_arr
    wave_arr = _SFX_SYNTH_MAP[clean]()
    _SFX_WAVE_CACHE[clean] = wave_arr
    return wave_arr


def build_viral_sfx_stem_wav(
    sfx_cues: Sequence[ViralProSfxCue],
    total_duration: float,
    output_wav_path: Path,
    *,
    ffmpeg_bin: Optional[str] = None,
    cache_dir: Optional[Path] = None,
) -> Optional[Path]:
    """
    Renders ALL Viral Pro SFX cues into a single sample-accurate stereo WAV stem
    spanning `[0, total_duration]`. Returns `None` if `sfx_cues` is empty.
    """
    if not sfx_cues or total_duration <= 0.1:
        return None

    sfx_paths = ensure_viral_pro_sfx_pack(cache_dir=cache_dir, ffmpeg_bin=ffmpeg_bin)
    total_samples = max(SAMPLE_RATE // 2, int(round(total_duration * SAMPLE_RATE)))
    mix = np.zeros((total_samples, 2), dtype=np.float64)

    placed = 0
    for cue in sfx_cues:
        if cue.time < 0.0 or cue.time >= total_duration - 0.02:
            continue
        wave_arr = _get_sfx_wave(cue.sfx_name, sfx_paths, ffmpeg_bin)
        start_idx = max(0, int(round(cue.time * SAMPLE_RATE)))
        avail = total_samples - start_idx
        if avail <= 0:
            continue
        chunk_len = min(avail, wave_arr.shape[0])
        vol = max(0.0, min(1.5, float(cue.volume)))
        pan = max(-1.0, min(1.0, float(cue.pan)))
        gain_l = vol * np.sqrt(0.5 * (1.0 - pan)) * 1.414
        gain_r = vol * np.sqrt(0.5 * (1.0 + pan)) * 1.414
        mix[start_idx : start_idx + chunk_len, 0] += wave_arr[:chunk_len, 0] * gain_l
        mix[start_idx : start_idx + chunk_len, 1] += wave_arr[:chunk_len, 1] * gain_r
        placed += 1

    if placed == 0:
        return None

    # Soft studio limiting so layered impacts never harsh-clip
    mix = np.tanh(mix * 1.05) * 0.94
    return _write_stereo_wav(output_wav_path, mix)


# ---------------------------------------------------------------------------
# Built-In Studio-Grade Viral Pro Beats (Fallback when no custom track found)
# ---------------------------------------------------------------------------

def synthesize_viral_pro_beat(mood: str, output_path: Path) -> Path:
    """
    Generates a lush 16-second loopable viral Shorts instrumental beat (100% original):
      - emotional: Slowed-reverb indie electric guitar / lo-fi warm keys + gentle sub pulse
      - hype:      Memphis phonk / dark 808 bassline + punchy kick/snare/hi-hat groove
      - funny:     Bouncy plucky comedic bass + crisp rimshot & playful chord stabs
      - dramatic:  Deep suspense pulse + moody minor cinematic synth arpeggio
    """
    m = (mood or "emotional").strip().lower()
    dur = 16.0
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(909)

    left = np.zeros(n, dtype=np.float64)
    right = np.zeros(n, dtype=np.float64)

    def _add_note(
        start_s: float,
        len_s: float,
        freq: float,
        amp: float,
        pan: float = 0.0,
        warmth: float = 0.35,
        pluck: bool = False,
    ) -> None:
        i0 = int(round(start_s * SAMPLE_RATE))
        cnt = min(n - i0, int(round(len_s * SAMPLE_RATE)))
        if i0 < 0 or cnt <= 4:
            return
        lt = np.linspace(0.0, cnt / SAMPLE_RATE, cnt, endpoint=False)
        if pluck:
            env = np.minimum(1.0, lt / 0.008) * np.exp(-4.5 * lt)
        else:
            env = np.minimum(1.0, lt / 0.05) * np.exp(-1.15 * lt) * np.minimum(1.0, (len_s - lt) / 0.08)
        sig = (
            np.sin(2.0 * np.pi * freq * lt)
            + warmth * np.sin(2.0 * np.pi * 2.0 * freq * lt)
            + 0.12 * warmth * np.sin(2.0 * np.pi * 3.0 * freq * lt)
        ) * env * amp
        gl = np.sqrt(0.5 * (1.0 - pan)) * 1.414
        gr = np.sqrt(0.5 * (1.0 + pan)) * 1.414
        left[i0 : i0 + cnt] += sig * gl
        right[i0 : i0 + cnt] += sig * gr

    def _add_kick(start_s: float, amp: float = 0.55) -> None:
        i0 = int(round(start_s * SAMPLE_RATE))
        cnt = min(n - i0, int(0.28 * SAMPLE_RATE))
        if i0 < 0 or cnt <= 4:
            return
        lt = np.linspace(0.0, cnt / SAMPLE_RATE, cnt, endpoint=False)
        f = 42.0 + 108.0 * np.exp(-26.0 * lt)
        ph = 2.0 * np.pi * np.cumsum(f) / SAMPLE_RATE
        k = np.sin(ph) * np.exp(-10.5 * lt) * np.minimum(1.0, lt / 0.003) * amp
        left[i0 : i0 + cnt] += k
        right[i0 : i0 + cnt] += k

    def _add_hat(start_s: float, amp: float = 0.14, pan: float = 0.15) -> None:
        i0 = int(round(start_s * SAMPLE_RATE))
        cnt = min(n - i0, int(0.055 * SAMPLE_RATE))
        if i0 < 0 or cnt <= 4:
            return
        lt = np.linspace(0.0, cnt / SAMPLE_RATE, cnt, endpoint=False)
        h = _highpass_diff(rng.standard_normal(cnt), 3) * np.exp(-65.0 * lt) * amp
        left[i0 : i0 + cnt] += h * (1.0 - 0.3 * pan)
        right[i0 : i0 + cnt] += h * (1.0 + 0.3 * pan)

    if m == "hype":
        # 120 BPM phonk/trap groove (beat = 0.5s, 32 beats)
        beat = 0.5
        bass_roots = [65.41, 65.41, 77.78, 58.27]  # C2, C2, Eb2, Bb1
        cowbell_mel = [523.25, 622.25, 783.99, 622.25, 698.46, 622.25, 523.25, 466.16]
        for b in range(32):
            bt = b * beat
            root = bass_roots[(b // 8) % 4]
            if b % 4 in (0, 2):
                _add_kick(bt, 0.52)
                _add_note(bt, 0.45, root, 0.40, pan=0.0, warmth=0.65, pluck=True)
            if b % 4 == 3:
                _add_kick(bt + 0.25, 0.38)
            _add_hat(bt + 0.25, 0.12, pan=0.2 if b % 2 == 0 else -0.2)
            _add_hat(bt, 0.09, pan=-0.15)
            # Signature dark metallic bell hook
            note_f = cowbell_mel[b % len(cowbell_mel)]
            if b % 2 == 0 or b % 8 == 7:
                _add_note(bt, 0.32, note_f, 0.16, pan=0.25 if b % 4 == 0 else -0.25, warmth=0.55, pluck=True)
    elif m == "funny":
        # 120 BPM bouncy comedy funk groove
        beat = 0.5
        bass_seq = [130.81, 164.81, 196.00, 146.83, 130.81, 164.81, 220.00, 196.00]
        chords = [
            (261.63, 329.63, 392.00),
            (293.66, 349.23, 440.00),
            (246.94, 329.63, 392.00),
            (261.63, 329.63, 440.00),
        ]
        for b in range(32):
            bt = b * beat
            _add_note(bt, 0.30, bass_seq[b % len(bass_seq)], 0.34, pan=0.0, warmth=0.45, pluck=True)
            if b % 2 == 0:
                _add_kick(bt, 0.36)
            else:
                _add_hat(bt, 0.16, pan=0.18)
            if b % 4 in (1, 3):
                for cf in chords[(b // 8) % 4]:
                    _add_note(bt, 0.22, cf, 0.13, pan=-0.22, warmth=0.30, pluck=True)
    else:
        # Emotional / Dramatic: Lush slowed-reverb warm indie/lo-fi progression (Am9 -> Fmaj7 -> Cmaj7 -> G6)
        chords = [
            (110.00, 220.00, 261.63, 329.63, 493.88),
            (87.31, 174.61, 220.00, 261.63, 329.63),
            (130.81, 261.63, 329.63, 392.00, 493.88),
            (98.00, 196.00, 246.94, 329.63, 392.00),
        ]
        arp_notes = [
            (329.63, 493.88, 523.25, 493.88),
            (329.63, 440.00, 523.25, 440.00),
            (392.00, 493.88, 659.25, 523.25),
            (329.63, 392.00, 493.88, 392.00),
        ]
        for bar in range(4):
            bar_t = bar * 4.0
            for idx, f in enumerate(chords[bar]):
                pan = -0.35 + 0.18 * idx
                _add_note(bar_t, 3.95, f, 0.20 if idx == 0 else 0.12, pan=pan, warmth=0.25, pluck=False)
            # Gentle indie guitar/piano top melody
            for step, af in enumerate(arp_notes[bar]):
                _add_note(bar_t + step * 1.0, 1.4, af, 0.14, pan=0.25 if step % 2 == 0 else -0.25, warmth=0.22, pluck=True)
            _add_kick(bar_t, 0.26)
            _add_kick(bar_t + 2.0, 0.20)

    # Subtle lush stereo reverb shimmer via tapped feedback delay
    for delay_s, decay in ((0.18, 0.26), (0.37, 0.16)):
        shift = int(delay_s * SAMPLE_RATE)
        left = left + np.roll(right, shift) * decay
        right = right + np.roll(left, shift) * decay

    stereo = np.stack([left, right], axis=1)
    stereo = np.tanh(stereo * 1.15) * 0.72
    return _write_stereo_wav(output_path, stereo)


def resolve_viral_pro_music_track(
    *,
    mood: str,
    category: Optional[str],
    clip_duration_seconds: float,
    music_enabled: bool = True,
    music_volume_percent: Optional[int] = None,
    used_music_counts: Optional[Dict[str, int]] = None,
    cache_dir: Optional[Path] = None,
) -> Tuple[Optional[Path], Optional[float], float]:
    """
    Resolves the optimal background music track & base volume for a Viral Pro clip:
      1. Custom drop-in tracks in `Music/viral_pro/<mood>/` or `worker/assets/audio/music/viral_pro/<mood>/`
      2. Existing curated `Music/<category>/` library (via `resolve_clip_audio_bundle`)
      3. Built-in studio-synthesized Viral Pro beat (`synthesize_viral_pro_beat`)

    Returns `(music_path, track_duration_seconds, base_music_volume)`.
    """
    if music_volume_percent is not None:
        clamped_pct = max(0, min(100, int(round(float(music_volume_percent)))))
        base_vol = round(clamped_pct / 100.0, 3)
    else:
        base_vol = 0.26

    if not music_enabled or base_vol <= 0.0:
        return None, None, 0.0

    clean_mood = (mood or "emotional").strip().lower()
    if clean_mood not in MOOD_TO_VIRAL_SUBDIRS:
        clean_mood = "emotional"

    assets_root = get_assets_root()
    repo_music_dir = get_repo_music_root()
    worker_music_dir = assets_root / "music"
    gen_dir = cache_dir or (assets_root / "_generated")

    # Priority 1: Dedicated `viral_pro/<mood>/` drop-in folder
    collected: List[Tuple[Path, int]] = []
    seen: set[str] = set()
    for root in (repo_music_dir / "viral_pro", worker_music_dir / "viral_pro"):
        for sub in MOOD_TO_VIRAL_SUBDIRS[clean_mood]:
            for p in _collect_tracks_in_dir(root / sub):
                key = str(p.resolve())
                if key not in seen:
                    seen.add(key)
                    collected.append((p, 0))
        # Also allow tracks dropped directly into `Music/viral_pro/` root
        if root.exists() and root.is_dir():
            for p in sorted(root.iterdir()):
                if p.is_file() and p.suffix.lower() in SUPPORTED_AUDIO_EXTS:
                    key = str(p.resolve())
                    if key not in seen:
                        seen.add(key)
                        collected.append((p, 1))

    if collected:
        probed = _probe_tracks_with_durations([p for p, _ in collected])
        prio_map = {p: pr for p, pr in collected}
        picked = _select_best_track(
            [(p, dur, prio_map[p]) for p, dur in probed],
            clip_duration_seconds=clip_duration_seconds,
            used_music_counts=used_music_counts,
        )
        if picked is not None:
            logger.info("Viral Pro selected custom drop-in track (%s): %s", clean_mood, picked[0].name)
            return picked[0], picked[1], base_vol

    # Priority 1B: Cloud Supabase Storage `music/viral_pro/<mood>/` drop-in folder
    cloud_candidates: List[Tuple[Path, float, int]] = []
    for idx, sub in enumerate((f"viral_pro/{clean_mood}", "viral_pro")):
        remote_tracks = _list_supabase_music_folder(sub)
        if not remote_tracks:
            continue
        local_paths: List[Path] = []
        for rt in remote_tracks[:6]:
            dest = gen_dir / "supabase_music" / rt
            if dest.exists() and dest.stat().st_size > 0:
                local_paths.append(dest)
            else:
                dl = _download_single_supabase_track(rt, gen_dir)
                if dl is not None:
                    local_paths.append(dl)
        for p, dur in _probe_tracks_with_durations(local_paths):
            cloud_candidates.append((p, dur, idx))
        if cloud_candidates:
            break

    if cloud_candidates:
        picked_cloud = _select_best_track(
            cloud_candidates,
            clip_duration_seconds=clip_duration_seconds,
            used_music_counts=used_music_counts,
        )
        if picked_cloud is not None:
            logger.info("Viral Pro selected cloud drop-in track (%s): %s", clean_mood, picked_cloud[0].name)
            return picked_cloud[0], picked_cloud[1], base_vol

    # Priority 2: Curated user `Music/<category>/` library (excluding synthesized fallback)
    mapped_cat = category or MOOD_TO_FALLBACK_CATEGORY.get(clean_mood, "normal")
    bundle = resolve_clip_audio_bundle(
        category=mapped_cat,
        clip_duration_seconds=clip_duration_seconds,
        music_enabled=True,
        music_volume_percent=int(round(base_vol * 100)),
        sfx_enabled=False,
        used_music_counts=used_music_counts,
        cache_dir=cache_dir,
    )
    if (
        bundle.music_path
        and bundle.music_path.exists()
        and "_generated" not in str(bundle.music_path)
    ):
        logger.info("Viral Pro selected curated Music/ track (%s): %s", mapped_cat, bundle.music_path.name)
        return bundle.music_path, bundle.music_duration_seconds, base_vol

    # Priority 3: Built-in studio Viral Pro beat for the detected mood
    beat_path = gen_dir / "viral_pro_music" / f"viral_{clean_mood}.wav"
    if not beat_path.exists():
        logger.info("Synthesizing built-in Viral Pro %s beat -> %s", clean_mood, beat_path)
        synthesize_viral_pro_beat(clean_mood, beat_path)
    dur = probe_audio_duration_seconds(beat_path)
    return beat_path, dur, base_vol
