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
from app.services.viral_pro.director import (
    VALID_EMOJI_KEYS,
    VALID_VFX_KINDS,
    _detect_moment_matched_vfx_beats,
    _emoji_matches_context,
    _snap_vfx_to_exact_moment,
)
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


def test_all_80_emoji_sprites_baked_and_valid() -> None:
    assert len(VALID_EMOJI_KEYS) >= 80
    for key in VALID_EMOJI_KEYS:
        p = EMOJI_DIR / f"{key}.png"
        assert p.exists(), f"Missing baked emoji sprite: {p}"
        assert p.stat().st_size > 3000, f"Suspiciously small / tofu emoji sprite: {key}"
        img = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
        assert img is not None and img.shape == (256, 256, 4), f"Invalid emoji RGBA: {key}"
        assert int(img[:, :, 3].max()) > 200, f"Empty alpha in emoji: {key}"


def test_robot_transcript_uses_robot_emoji_never_meat_and_no_speed_lines(tmp_path: Path) -> None:
    """Regression guard for user bug report: robot clip must show robot (never drumstick/meat),
    neutral clips must not force random emojis, and speed_lines white triangles must never appear."""
    settings = Settings(gemini_api_key="")
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    base_video = _make_sample_video(tmp_path / "robot.mp4", ffmpeg_bin, duration=14.0)

    # Contains "great" & "beat" (which previously substring-matched "eat" -> drumstick!) + "robot"
    segments = [
        {
            "start": 0.2,
            "end": 3.4,
            "text": "This new robot is so great it can beat everyone!",
            "words": [
                {"word": "This", "start": 0.2, "end": 0.5},
                {"word": "new", "start": 0.55, "end": 0.8},
                {"word": "robot", "start": 0.85, "end": 1.3},
                {"word": "is", "start": 1.35, "end": 1.55},
                {"word": "so", "start": 1.6, "end": 1.8},
                {"word": "great", "start": 1.85, "end": 2.25},
                {"word": "it", "start": 2.3, "end": 2.5},
                {"word": "can", "start": 2.55, "end": 2.8},
                {"word": "beat", "start": 2.85, "end": 3.1},
                {"word": "everyone!", "start": 3.15, "end": 3.4},
            ],
        },
        {
            "start": 6.5,
            "end": 9.8,
            "text": "Wait how did that robot jump over the car?",
            "words": [
                {"word": "Wait", "start": 6.5, "end": 6.8},
                {"word": "how", "start": 6.85, "end": 7.1},
                {"word": "did", "start": 7.15, "end": 7.4},
                {"word": "that", "start": 7.45, "end": 7.7},
                {"word": "robot", "start": 7.75, "end": 8.2},
                {"word": "jump", "start": 8.25, "end": 8.6},
                {"word": "over", "start": 8.65, "end": 9.0},
                {"word": "the", "start": 9.05, "end": 9.3},
                {"word": "car?", "start": 9.35, "end": 9.8},
            ],
        },
    ]

    plan = direct_viral_pro_edit(
        settings=settings,
        base_video_path=base_video,
        ffmpeg_bin=ffmpeg_bin,
        segments=segments,
        clip_start=0.0,
        clip_end=14.0,
        clip_duration=14.0,
        category="tech",
        hook_title="This robot is unreal",
    )

    emoji_keys = [e.emoji_key for e in plan.emojis]
    assert "robot" in emoji_keys, f"Expected robot emoji, got: {emoji_keys}"
    assert "drumstick" not in emoji_keys, f"Must NEVER show drumstick/meat on robot clip: {emoji_keys}"

    # Verify strict context verifier blocks Gemini hallucinations too
    robot_words = [("This", 0.0, 0.3), ("robot", 0.4, 0.8), ("is", 0.9, 1.1), ("great", 1.2, 1.6), ("beat", 1.7, 2.0)]
    kfc_words = [("fried", 0.0, 0.4), ("chicken", 0.5, 0.9), ("drumsticks", 1.0, 1.5)]
    assert not _emoji_matches_context("drumstick", 1.0, robot_words, "This robot is great and can beat humans")
    assert _emoji_matches_context("robot", 1.0, robot_words, "This robot is great and can beat humans")
    assert _emoji_matches_context("drumstick", 1.0, kfc_words, "I just ordered fried chicken drumsticks from KFC")

    # Verify zero speed_lines and zero consecutive duplicate VFX beats
    vfx_kinds = [b.kind for b in plan.vfx_beats]
    assert "speed_lines" not in vfx_kinds
    assert all(k in VALID_VFX_KINDS for k in vfx_kinds), f"Unexpected VFX kinds: {vfx_kinds}"
    for prev_k, cur_k in zip(vfx_kinds, vfx_kinds[1:]):
        assert prev_k != cur_k, f"Consecutive duplicate VFX kind: {vfx_kinds}"

    # Neutral clip with no literal topic or strong reaction must NOT invent random emojis
    neutral_segments = [
        {
            "start": 0.4,
            "end": 3.0,
            "text": "Today we walked down the hallway and opened the door",
            "words": [
                {"word": "Today", "start": 0.4, "end": 0.8},
                {"word": "we", "start": 0.85, "end": 1.0},
                {"word": "walked", "start": 1.05, "end": 1.4},
                {"word": "down", "start": 1.45, "end": 1.7},
                {"word": "the", "start": 1.75, "end": 1.9},
                {"word": "hallway", "start": 1.95, "end": 2.35},
                {"word": "and", "start": 2.4, "end": 2.55},
                {"word": "opened", "start": 2.6, "end": 2.85},
                {"word": "door", "start": 2.88, "end": 3.0},
            ],
        }
    ]
    neutral_plan = direct_viral_pro_edit(
        settings=settings,
        base_video_path=base_video,
        ffmpeg_bin=ffmpeg_bin,
        segments=neutral_segments,
        clip_start=0.0,
        clip_end=10.0,
        clip_duration=10.0,
        category="general",
        hook_title="Walking down the hall",
    )
    assert len(neutral_plan.emojis) == 0, f"Neutral clip should not force random emojis: {neutral_plan.emojis}"


def test_vfx_beats_anchor_to_exact_moments_never_dead_air() -> None:
    """Every sleek VFX beat must anchor to an exact spoken beat word, audio peak, or shot cut."""
    raw_words = [
        ("It", 0.50, 0.70),
        ("crashed!", 1.85, 2.30),
        ("Wait", 6.20, 6.55),
        ("what?", 6.60, 7.00),
        ("He", 10.90, 11.10),
        ("saved", 11.20, 11.65),
        ("everyone", 11.70, 12.20),
    ]
    beats = _detect_moment_matched_vfx_beats(
        mood="hype",
        outro_start=14.0,
        raw_words=raw_words,
        phrases=[],
        audio_peaks=[(1.85, 2.8)],
        shot_cuts=[11.20],
        emojis=[],
    )
    by_start = {b.start: b.kind for b in beats}
    assert by_start.get(1.85) == "rgb_split_shake", f"Expected rgb_split_shake at exact impact 1.85s, got {beats}"
    assert by_start.get(6.20) == "desat_focus", f"Expected desat_focus at exact 'Wait' 6.20s, got {beats}"
    assert 11.20 in by_start, f"Expected exact beat at 11.20s shot cut/win, got {beats}"

    # Verify Gemini timestamp snapping locks to exact anchors
    assert _snap_vfx_to_exact_moment("rgb_split_shake", 2.05, raw_words, [], [(1.85, 2.8)], []) == 1.85
    assert _snap_vfx_to_exact_moment("punch_zoom", 11.38, raw_words, [], [], [11.20]) == 11.20
    assert _snap_vfx_to_exact_moment("desat_focus", 6.32, raw_words, [], [], []) == 6.20

    # Dead air with zero words, zero peaks, zero cuts -> ZERO fake animations!
    empty_beats = _detect_moment_matched_vfx_beats(
        mood="hype",
        outro_start=12.0,
        raw_words=[],
        phrases=[],
        audio_peaks=[],
        shot_cuts=[],
        emojis=[],
    )
    assert empty_beats == [], f"Dead air must never get fake filler animations: {empty_beats}"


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
    assert len(plan.action_tags) <= 2
    assert len(plan.emojis) >= 1
    assert len(plan.vfx_beats) >= 1
    assert all(b.kind in VALID_VFX_KINDS for b in plan.vfx_beats)
    assert "speed_lines" not in [b.kind for b in plan.vfx_beats]
    assert len(plan.sfx_cues) >= 3
    assert plan.outro is not None

    cap = cv2.VideoCapture(str(output_video))
    assert cap.isOpened()
    out_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    out_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    assert (out_w, out_h) == (480, 854)
    assert frames >= 210
