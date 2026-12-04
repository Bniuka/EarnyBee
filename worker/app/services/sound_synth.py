"""
100% copyright-free procedural audio synthesizer (NumPy + WAV) used as a
zero-dependency built-in fallback when custom licensed .mp3/.wav tracks
are not placed in `worker/assets/audio/music/` or `worker/assets/audio/sfx/`.
"""

from __future__ import annotations

import wave
from pathlib import Path
from typing import Sequence, Tuple

import numpy as np

SAMPLE_RATE = 44100


def _write_stereo_wav(path: Path, samples: np.ndarray, sample_rate: int = SAMPLE_RATE) -> Path:
    """Writes a float32 [-1, 1] mono or stereo array to 16-bit stereo PCM WAV."""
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
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())

    return path


def _soft_pad_chord(
    freqs: Sequence[float],
    duration: float,
    pulse_hz: float = 0.0,
    warmth: float = 0.35,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    n = int(duration * sr)
    t = np.linspace(0.0, duration, n, endpoint=False, dtype=np.float64)
    sig = np.zeros(n, dtype=np.float64)

    for idx, f in enumerate(freqs):
        # Fundamental + gentle 2nd harmonic for warm electric piano / pad feel
        sig += np.sin(2.0 * np.pi * f * t + idx * 0.4)
        sig += warmth * np.sin(2.0 * np.pi * (2.0 * f) * t + idx * 0.7)

    sig /= max(1.0, len(freqs) * (1.0 + warmth))

    # Optional subtle rhythmic pulse for energetic/suspense beds
    if pulse_hz > 0.0:
        lfo = 0.72 + 0.28 * np.sin(2.0 * np.pi * pulse_hz * t)
        sig *= lfo

    # Smooth attack/release envelope so chord transitions never click
    fade_samples = min(n // 4, int(0.35 * sr))
    if fade_samples > 0:
        ramp = np.linspace(0.0, 1.0, fade_samples)
        sig[:fade_samples] *= ramp
        sig[-fade_samples:] *= ramp[::-1]

    return sig


def synthesize_category_music_bed(category: str, output_path: Path) -> Path:
    """
    Generates a seamless 16-second loopable stereo music bed tuned to the
    emotional tone of each Clipper category (100% original / copyright-free).
    """
    cat = (category or "insight").lower()

    # Chord progressions in Hz (4 chords x 4 seconds = 16s loop)
    progressions: dict[str, Tuple[list[tuple[float, ...]], float, float]] = {
        # Warm inspiring piano/pad (Am -> F -> C -> G)
        "emotional": (
            [
                (220.0, 261.63, 329.63),
                (174.61, 220.0, 261.63),
                (261.63, 329.63, 392.0),
                (196.0, 246.94, 293.66),
            ],
            0.0,
            0.22,
        ),
        # Reflective major-7th takeaway pad (C -> Am7 -> Fmaj7 -> G)
        "moral_lesson": (
            [
                (261.63, 329.63, 392.0),
                (220.0, 261.63, 329.63, 392.0),
                (174.61, 220.0, 261.63, 329.63),
                (196.0, 246.94, 392.0),
            ],
            0.5,
            0.25,
        ),
        # Energetic rhythmic pulse (Em -> C -> G -> D)
        "exciting": (
            [
                (164.81, 246.94, 329.63),
                (130.81, 261.63, 329.63),
                (196.0, 246.94, 392.0),
                (146.83, 220.0, 293.66),
            ],
            2.0,
            0.40,
        ),
        # Suspense / contrarian tension bed (Dm -> Bb -> A -> Dm)
        "surprising": (
            [
                (146.83, 220.0, 261.63),
                (116.54, 174.61, 233.08),
                (110.0, 164.81, 220.0),
                (146.83, 220.0, 293.66),
            ],
            1.5,
            0.32,
        ),
        # Storytelling lo-fi warm chords (Fmaj7 -> Em7 -> Dm7 -> Cmaj7)
        "story": (
            [
                (174.61, 220.0, 261.63, 329.63),
                (164.81, 196.0, 246.94, 293.66),
                (146.83, 174.61, 220.0, 261.63),
                (130.81, 196.0, 246.94, 329.63),
            ],
            0.75,
            0.28,
        ),
        # Playful bright comedy groove (C -> G -> Am -> F)
        "funny": (
            [
                (261.63, 329.63, 392.0),
                (196.0, 293.66, 392.0),
                (220.0, 261.63, 329.63),
                (174.61, 261.63, 349.23),
            ],
            2.5,
            0.35,
        ),
        # Clean modern tech/insight bed (Cmaj9 -> G6 -> Am9 -> Fmaj7)
        "insight": (
            [
                (261.63, 329.63, 392.0, 293.66),
                (196.0, 246.94, 329.63),
                (220.0, 261.63, 329.63, 246.94),
                (174.61, 220.0, 261.63, 329.63),
            ],
            1.0,
            0.26,
        ),
        # Warm heart-centered emotional life lesson bed (Am9 -> Fmaj7 -> Cmaj7 -> G6)
        "emotional_life_lesson": (
            [
                (220.0, 261.63, 329.63, 246.94),
                (174.61, 220.0, 261.63, 329.63),
                (261.63, 329.63, 392.0, 246.94),
                (196.0, 246.94, 293.66, 329.63),
            ],
            0.65,
            0.34,
        ),
        # Focused driven hard life lesson bed (Em -> C -> G -> D)
        "hard_life_lesson": (
            [
                (164.81, 196.0, 246.94),
                (130.81, 196.0, 261.63),
                (196.0, 246.94, 293.66),
                (146.83, 220.0, 293.66),
            ],
            1.6,
            0.32,
        ),
        # Subtle neutral lo-fi background bed for normal highlights
        "normal": (
            [
                (261.63, 329.63, 392.0),
                (220.0, 261.63, 329.63),
                (174.61, 220.0, 261.63),
                (196.0, 246.94, 293.66),
            ],
            0.5,
            0.22,
        ),
    }

    chords, pulse_hz, warmth = progressions.get(cat, progressions["insight"])
    parts = [
        _soft_pad_chord(chord, duration=4.0, pulse_hz=pulse_hz, warmth=warmth)
        for chord in chords
    ]
    mono = np.concatenate(parts)

    # Gentle stereo width via slight phase/delay offset on right channel
    shift = int(0.012 * SAMPLE_RATE)
    left = mono * 0.45
    right = np.roll(mono, shift) * 0.45
    stereo = np.stack([left, right], axis=1)

    return _write_stereo_wav(output_path, stereo)


def synthesize_hook_pop_sfx(output_path: Path) -> Path:
    """Crisp TikTok/Reels-style UI pop sound (~180ms) for Hook Title pop-in."""
    dur = 0.18
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False, dtype=np.float64)

    # Rising pitch chirp (340 Hz -> 920 Hz) with crisp exponential decay
    freq = 340.0 + (920.0 - 340.0) * (1.0 - np.exp(-22.0 * t))
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.exp(-24.0 * t) * np.minimum(1.0, t / 0.008)
    sig = 0.65 * np.sin(phase) * env

    return _write_stereo_wav(output_path, sig)


def synthesize_whoosh_sfx(output_path: Path) -> Path:
    """Smooth filtered air whoosh (~320ms) for dramatic/exciting hook entry."""
    dur = 0.32
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False, dtype=np.float64)

    rng = np.random.default_rng(42)
    noise = rng.standard_normal(n)
    # Simple moving-average low-pass smoothing to make it silky rather than harsh
    kernel = np.ones(18, dtype=np.float64) / 18.0
    smooth_noise = np.convolve(noise, kernel, mode="same")

    # Bell-shaped whoosh envelope + soft sub sweep
    env = np.sin(np.pi * (t / dur)) ** 1.6
    sub = 0.35 * np.sin(2.0 * np.pi * (95.0 + 180.0 * (t / dur)) * t)
    sig = (0.55 * smooth_noise + sub) * env

    return _write_stereo_wav(output_path, sig)


def synthesize_cinematic_boom_sfx(output_path: Path) -> Path:
    """
    Deep movie-trailer hook boom (~1.1s):
    Warm 115 Hz -> 34 Hz sub-bass pitch drop + subtle atmospheric shimmer tail.
    Designed to grab attention in seconds 0-3 without harsh high frequencies.
    """
    dur = 1.15
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False, dtype=np.float64)

    # Exponential pitch drop for chesty cinema impact
    freq = 34.0 + 82.0 * np.exp(-9.5 * t)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    attack = np.minimum(1.0, t / 0.012)
    decay = np.exp(-3.4 * t)
    sub_boom = (0.82 * np.sin(phase) + 0.24 * np.sin(2.0 * phase)) * attack * decay

    # Subtle filtered atmospheric air tail
    rng = np.random.default_rng(101)
    noise = rng.standard_normal(n)
    kernel = np.ones(45, dtype=np.float64) / 45.0
    air = np.convolve(noise, kernel, mode="same") * 0.22 * np.exp(-2.6 * t) * attack

    mono = np.tanh((sub_boom + air) * 1.15) * 0.85
    # Slight stereo depth
    shift = int(0.004 * SAMPLE_RATE)
    stereo = np.stack([mono, np.roll(mono, shift)], axis=1)
    return _write_stereo_wav(output_path, stereo)


def synthesize_riser_whoosh_sfx(output_path: Path) -> Path:
    """
    Cinematic build-up riser + transition whoosh (~1.05s) for the main reveal beat.
    Soft rising breath that peaks smoothly at 82% and releases cleanly.
    """
    dur = 1.05
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False, dtype=np.float64)
    u = t / dur

    rng = np.random.default_rng(202)
    noise = rng.standard_normal(n)
    kernel = np.ones(26, dtype=np.float64) / 26.0
    silky_air = np.convolve(noise, kernel, mode="same")

    # Swell up to u=0.82, then clean fast whoosh release
    rise_env = np.where(
        u < 0.82,
        (u / 0.82) ** 2.2,
        np.maximum(0.0, 1.0 - ((u - 0.82) / 0.18)) ** 1.4,
    )
    # Gentle rising harmonic sweep (120 Hz -> 420 Hz)
    sweep_freq = 120.0 + 300.0 * (u ** 2.0)
    sweep_phase = 2.0 * np.pi * np.cumsum(sweep_freq) / SAMPLE_RATE
    tone = 0.28 * np.sin(sweep_phase)

    mono = (0.72 * silky_air + tone) * rise_env * 0.82
    shift = int(0.006 * SAMPLE_RATE)
    stereo = np.stack([mono, np.roll(mono, shift)], axis=1)
    return _write_stereo_wav(output_path, stereo)


def synthesize_ending_impact_sfx(output_path: Path) -> Path:
    """
    Clean cinematic ending hit (~0.95s) paired with the closing fade-out.
    Slightly tighter & smoother than the opening hook boom.
    """
    dur = 0.95
    n = int(dur * SAMPLE_RATE)
    t = np.linspace(0.0, dur, n, endpoint=False, dtype=np.float64)

    freq = 40.0 + 68.0 * np.exp(-11.0 * t)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    attack = np.minimum(1.0, t / 0.015)
    decay = np.exp(-4.2 * t)
    hit = (0.76 * np.sin(phase) + 0.20 * np.sin(2.0 * phase)) * attack * decay

    rng = np.random.default_rng(303)
    noise = rng.standard_normal(n)
    kernel = np.ones(52, dtype=np.float64) / 52.0
    tail = np.convolve(noise, kernel, mode="same") * 0.18 * np.exp(-3.5 * t) * attack

    mono = np.tanh((hit + tail) * 1.05) * 0.78
    shift = int(0.005 * SAMPLE_RATE)
    stereo = np.stack([mono, np.roll(mono, shift)], axis=1)
    return _write_stereo_wav(output_path, stereo)
