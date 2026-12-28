from __future__ import annotations

import subprocess
from pathlib import Path

import cv2
import numpy as np

from app.config import Settings
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary
from app.services.viral_pro import (
    VIRAL_PRO_SFX_NAMES,
    ViralProRenderer,
    ViralProSfxCue,
    build_viral_sfx_stem_wav,
    direct_viral_pro_edit,
    ensure_viral_pro_sfx_pack,
    render_viral_pro_over_video,
    resolve_viral_pro_music_track,
    synthesize_viral_pro_beat,
)
from app.services.viral_pro.director import VALID_EMOJI_KEYS
from app.services.viral_pro.renderer import EMOJI_DIR, _alpha_blit
from app.services.viral_pro.types import NEON_COLORS_RGB


def test_alpha_blit_preserves_vivid_neon_colors_without_black_overflow() -> None:
    """Regression guard: uint32 blitting must never overflow neon text/emojis to black [0,0,0]."""
    for color_name, expected_rgb in (("cyan", (0, 223, 255)), ("red", (255, 42, 42)), ("green", (58, 255, 46))):
        assert NEON_COLORS_RGB[color_name] == expected_rgb
        dst = np.full((64, 64, 3), 25, dtype=np.uint8)
        src = np.zeros((32, 32, 4), dtype=np.uint8)
        src[:, :] = [expected_rgb[0], expected_rgb[1], expected_rgb[2], 255]
        _alpha_blit(dst, src, 32, 32, scale=1.0, opacity=1.0, screen_glow_boost=0.22)
        px = dst[32, 32]
        assert int(px.max()) >= 220, f"{color_name} blitted too dark / black: {px}"
        if color_name == "cyan":
            assert int(px[2]) >= 245 and int(px[1]) >= 220 and int(px[0]) <= 20, f"Bad #00DFFF cyan pixel: {px}"


def _make_sample_video(path: Path, ffmpeg_bin: str, duration: float = 8.0, w: int = 480, h: int = 854) -> Path:
    """Generates a deterministic 9:16 video with synthetic speech-like tone + loud spikes."""
    cmd = [
        ffmpeg_bin,
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"testsrc2=size={w}x{h}:rate=30:duration={duration}",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=240:duration={duration}",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        str(path),
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert res.returncode == 0, res.stderr.decode(errors="ignore")
    return path


def test_all_24_emoji_sprites_baked_and_valid() -> None:
    for key in VALID_EMOJI_KEYS:
        p = EMOJI_DIR / f"{key}.png"
        assert p.exists(), f"Missing baked emoji sprite: {p}"
        img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
        assert img is not None and img.shape == (256, 256, 4), f"Invalid emoji RGBA: {key}"
        assert int(img[:, :, 3].max()) > 200, f"Empty alpha in emoji: {key}"


def test_sfx_pack_and_stem_synthesis(tmp_path: Path) -> None:
    pack = ensure_viral_pro_sfx_pack(cache_dir=tmp_path)
    assert set(pack.keys()) == set(VIRAL_PRO_SFX_NAMES)
    for name, wav_path in pack.items():
        assert wav_path.exists() and wav_path.stat().st_size > 1000, f"Bad SFX: {name}"

    stem = build_viral_sfx_stem_wav(
        sfx_cues=[
            ViralProSfxCue("vine_boom", 0.5, 0.8),
            ViralProSfxCue("typewriter_tick", 1.0, 0.5),
            ViralProSfxCue("pop_emoji", 1.5, 0.6),
            ViralProSfxCue("camera_shutter", 2.0, 0.7),
            ViralProSfxCue("glimmer_swell", 2.8, 0.7),
        ],
        total_duration=4.5,
        output_wav_path=tmp_path / "stem.wav",
        cache_dir=tmp_path,
    )
    assert stem is not None and stem.exists() and stem.stat().st_size > 100_000


def test_viral_pro_beats_and_custom_dropin_priority(tmp_path: Path) -> None:
    for mood in ("emotional", "hype", "funny", "dramatic"):
        out = synthesize_viral_pro_beat(mood, tmp_path / f"{mood}.wav")
        assert out.exists() and out.stat().st_size > 500_000

    track, dur, vol = resolve_viral_pro_music_track(
        mood="emotional",
        category="emotional",
        clip_duration_seconds=30.0,
        music_enabled=True,
        music_volume_percent=30,
        cache_dir=tmp_path,
    )
    assert track is not None and track.exists()
    assert dur is not None and dur > 1.0
    assert abs(vol - 0.30) < 0.01


def test_viral_pro_end_to_end_pipeline_and_visual_frames(tmp_path: Path) -> None:
    settings = Settings(gemini_api_key="")  # Test fast deterministic heuristic director path
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    base_video = _make_sample_video(tmp_path / "base.mp4", ffmpeg_bin, duration=8.0)

    segments = [
        {
            "start": 0.2,
            "end": 2.4,
            "text": "Wait what the heck just crashed?",
            "words": [
                {"word": "Wait", "start": 0.2, "end": 0.5},
                {"word": "what", "start": 0.55, "end": 0.8},
                {"word": "the", "start": 0.82, "end": 1.0},
                {"word": "heck", "start": 1.05, "end": 1.4},
                {"word": "just", "start": 1.45, "end": 1.8},
                {"word": "crashed?", "start": 1.85, "end": 2.35},
            ],
        },
        {
            "start": 2.6,
            "end": 5.6,
            "text": "It is okay bro no problem I got you!",
            "words": [
                {"word": "It's", "start": 2.6, "end": 2.9},
                {"word": "okay", "start": 2.95, "end": 3.3},
                {"word": "bro", "start": 3.35, "end": 3.7},
                {"word": "no", "start": 3.75, "end": 4.0},
                {"word": "problem", "start": 4.05, "end": 4.55},
                {"word": "I", "start": 4.6, "end": 4.8},
                {"word": "got", "start": 4.85, "end": 5.15},
                {"word": "you!", "start": 5.2, "end": 5.6},
            ],
        },
    ]

    output_video = tmp_path / "viral_pro_out.mp4"
    plan = render_viral_pro_over_video(
        base_video_path=base_video,
        output_video_path=output_video,
        ffmpeg_bin=ffmpeg_bin,
        settings=settings,
        segments=segments,
        clip_start=0.0,
        clip_end=8.0,
        category="emotional",
        hook_title="He really saved the day",
        music_enabled=True,
        music_volume_percent=28,
        ffmpeg_preset="ultrafast",
        ffmpeg_crf=26,
    )

    assert output_video.exists() and output_video.stat().st_size > 20_000
    assert len(plan.phrases) >= 2
    assert len(plan.action_tags) >= 2
    assert len(plan.emojis) >= 2
    assert len(plan.vfx_beats) >= 3
    assert len(plan.sfx_cues) >= 6
    assert plan.outro is not None

    cap = cv2.VideoCapture(str(output_video))
    assert cap.isOpened()
    out_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    out_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    assert (out_w, out_h) == (480, 854)
    assert frames >= 210
