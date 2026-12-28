from __future__ import annotations

import logging
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Sequence

from app.config import Settings
from app.services.audio_assets import ClipAudioBundle, probe_audio_duration_seconds
from app.services.reframe import ReframePlan

logger = logging.getLogger(__name__)


@dataclass
class EditorialMixRenderConfig:
    segments: Sequence[Dict[str, Any]]
    clip_start: float
    clip_end: float
    caption_overrides: Optional[Dict[str, Any]] = None
    banner_end_time: float = 0.0
    banner_bottom_y: int = 0


@dataclass
class ViralProRenderConfig:
    segments: Sequence[Dict[str, Any]]
    clip_start: float
    clip_end: float
    category: Optional[str] = None
    hook_title: Optional[str] = None
    music_enabled: bool = True
    music_volume_percent: Optional[int] = None
    used_music_counts: Optional[Dict[str, int]] = None


@dataclass
class RenderedClipArtifacts:
    video_path: Path
    thumbnail_path: Path
    duration_seconds: float
    file_size_bytes: int


def resolve_ffmpeg_binary(settings: Settings) -> str:
    """
    Resolves FFmpeg executable in priority order:
      1. Explicit FFMPEG_PATH env override
      2. System `ffmpeg` on PATH (standard in Docker/Linux)
      3. Bundled binary from `imageio-ffmpeg` (for effortless local Windows/macOS dev)
    """
    if settings.ffmpeg_path:
        return settings.ffmpeg_path

    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg

    try:
        import imageio_ffmpeg

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled:
            return bundled
    except Exception as exc:
        logger.warning("Could not resolve imageio-ffmpeg binary: %s", exc)

    raise RuntimeError(
        "FFmpeg executable not found. Install ffmpeg on PATH, set FFMPEG_PATH, or install imageio-ffmpeg."
    )


def _escape_ffmpeg_filter_path(path: Path) -> str:
    """
    Escapes a filesystem path for FFmpeg's `ass=` filter on both POSIX and Windows.
    Example Windows path: C:\\tmp\\sub.ass -> C\\:/tmp/sub.ass
    """
    posix = path.resolve().as_posix()
    # Escape colon (Windows drive letter) and single quotes
    escaped = posix.replace("\\", "\\\\").replace(":", r"\:").replace("'", r"\'")
    return escaped


def extract_audio_for_whisper(
    source_video: Path,
    output_audio_path: Path,
    settings: Settings,
    start_time: Optional[float] = None,
    end_time: Optional[float] = None,
) -> Path:
    """Extracts mono 16kHz MP3 audio (small & fast for Groq/Whisper API)."""
    ffmpeg = resolve_ffmpeg_binary(settings)
    cmd = [ffmpeg, "-y"]

    if start_time is not None:
        cmd += ["-ss", f"{max(0.0, start_time):.3f}"]
    cmd += ["-i", str(source_video)]
    if start_time is not None and end_time is not None:
        dur = max(0.5, end_time - start_time)
        cmd += ["-t", f"{dur:.3f}"]

    cmd += [
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "48k",
        str(output_audio_path),
    ]

    _run_ffmpeg(cmd, "extract_audio")
    return output_audio_path


def _write_watermark_ass(
    output_path: Path,
    text: str,
    play_res_x: int,
    play_res_y: int,
    duration: float,
) -> Path:
    """
    Creates a lightweight ASS overlay for free/preview watermarks.
    Uses libass (`ass=`) so it works on every FFmpeg build without requiring drawtext/freetype.
    """
    hours = int(duration // 3600)
    minutes = int((duration % 3600) // 60)
    seconds = duration % 60
    end_ts = f"{hours}:{minutes:02d}:{seconds:05.2f}"
    font_size = max(24, int(play_res_x * 0.045))
    safe_text = text.replace("{", "").replace("}", "")
    ass_content = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {play_res_x}
PlayResY: {play_res_y}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Watermark,Arial,{font_size},&H80FFFFFF,&H80FFFFFF,&H90000000,&H00000000,1,0,0,0,100,100,2,0,1,2,0,9,24,28,36,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 9,0:00:00.00,{end_ts},Watermark,,0,0,0,,{safe_text}
"""
    output_path.write_text(ass_content, encoding="utf-8")
    return output_path


def _build_smooth_music_filter_chain(
    *,
    music_idx: int,
    duration: float,
    music_vol: float,
    track_duration: Optional[float],
    fade_in_dur: float,
    fade_out_dur: float,
    loop_fade_dur: float,
) -> tuple[bool, list[str]]:
    """
    Builds a single linear FFmpeg filter chain producing `[music_bed]`:
      - If the track covers the clip duration: single uninterrupted play with
        smooth opening fade-in and silky cosine (`qsin`) ending fade-out.
      - If the track is shorter than the clip and must repeat: uses `aloop`
        with a pre-faded cycle (`0.70s` fade-up + `0.70s` fade-down = `1.40s`,
        strictly under 1.5s) so every repeat boundary smoothly dips down and
        rises back up with ZERO `asplit`/`concat` EOF bugs and ZERO whoosh sound,
        followed by a smooth ending fade-out.
    Returns `(use_stream_loop, filter_parts)`.
    """
    eff_fade_in = min(fade_in_dur, max(0.35, duration * 0.12))
    eff_fade_out = min(fade_out_dur, max(0.60, duration * 0.18))
    # Cap each side of the repeat fade so fade-down + fade-up stays strictly under 1.5s (1.40s)
    half_loop_fade = max(0.25, min(0.70, float(loop_fade_dur)))

    # Fallback if track duration could not be probed
    if not track_duration or track_duration <= 1.2:
        fade_out_start = max(eff_fade_in + 0.2, duration - eff_fade_out)
        return (
            True,
            [
                f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
                f"asetpts=PTS-STARTPTS,"
                f"atrim=0:{duration:.3f},asetpts=PTS-STARTPTS,"
                f"volume={music_vol:.3f},"
                f"afade=t=in:st=0:d={eff_fade_in:.3f}:curve=qsin,"
                f"afade=t=out:st={fade_out_start:.3f}:d={eff_fade_out:.3f}:curve=qsin[music_bed]"
            ],
        )

    # Trim a 150ms safety margin off the end of compressed MP3s (which can carry
    # LAME start delays like 0.025s + trailing padding) so `afade=t=out` always
    # reaches exact zero inside real audio samples.
    safe_cycle_dur = max(1.0, track_duration - 0.15) if track_duration > 2.5 else track_duration

    # Case 1: Track covers the full clip (or within 1.8s of the end -> no tiny restart needed)
    if safe_cycle_dur >= duration - 1.8:
        play_dur = min(duration, safe_cycle_dur)
        s_in = min(eff_fade_in, play_dur * 0.30)
        s_out = min(eff_fade_out, max(0.35, play_dur - s_in - 0.05))
        s_out_start = max(0.0, play_dur - s_out)
        pad_tail = (
            f",apad=whole_dur={duration:.3f},atrim=0:{duration:.3f},asetpts=PTS-STARTPTS"
            if play_dur < duration - 0.02
            else ""
        )
        return (
            False,
            [
                f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
                f"asetpts=PTS-STARTPTS,"
                f"atrim=0:{play_dur:.3f},asetpts=PTS-STARTPTS,"
                f"volume={music_vol:.3f},"
                f"afade=t=in:st=0:d={s_in:.3f}:curve=qsin,"
                f"afade=t=out:st={s_out_start:.3f}:d={s_out:.3f}:curve=qsin"
                f"{pad_tail}[music_bed]"
            ],
        )

    # Case 2: Track is shorter than clip -> seamless `aloop` with 0.70s fade-down + 0.70s fade-up (1.40s < 1.5s)
    cycle_fade = min(half_loop_fade, max(0.20, safe_cycle_dur * 0.25))
    cycle_samples = max(44100, int(round(safe_cycle_dur * 44100)))
    exact_cycle_dur = cycle_samples / 44100.0
    cycle_out_start = max(0.0, exact_cycle_dur - cycle_fade)

    # Avoid starting a tiny <1.8s restart right before the clip ends
    full_cycles = int(duration // exact_cycle_dur)
    tail_rem = duration - (full_cycles * exact_cycle_dur)
    if full_cycles >= 1 and 0.0 < tail_rem < 1.8:
        play_dur = full_cycles * exact_cycle_dur
    else:
        play_dur = duration

    end_fade = min(eff_fade_out, max(0.45, play_dur * 0.20))
    end_fade_start = max(0.0, play_dur - end_fade)
    pad_tail = (
        f",apad=whole_dur={duration:.3f},atrim=0:{duration:.3f},asetpts=PTS-STARTPTS"
        if play_dur < duration - 0.02
        else ""
    )

    return (
        False,
        [
            f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"asetpts=PTS-STARTPTS,"
            f"apad=whole_dur={exact_cycle_dur:.6f},atrim=0:{exact_cycle_dur:.6f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d={cycle_fade:.3f}:curve=qsin,"
            f"afade=t=out:st={cycle_out_start:.3f}:d={cycle_fade:.3f}:curve=qsin,"
            f"aloop=loop=-1:size={cycle_samples},"
            f"atrim=0:{play_dur:.3f},asetpts=PTS-STARTPTS,"
            f"volume={music_vol:.3f},"
            f"afade=t=out:st={end_fade_start:.3f}:d={end_fade:.3f}:curve=qsin"
            f"{pad_tail}[music_bed]"
        ],
    )


NARRATOR_INTRO_SPEED = 0.60  # 0.60x slow-motion Black & White pre-roll during AI narrator intro


def render_vertical_clip(
    source_video: Path,
    start_time: float,
    end_time: float,
    reframe_plan: ReframePlan,
    ass_subtitle_path: Optional[Path],
    output_video_path: Path,
    output_thumbnail_path: Path,
    settings: Settings,
    audio_bundle: Optional[ClipAudioBundle] = None,
    output_width: Optional[int] = None,
    output_height: Optional[int] = None,
    ffmpeg_preset: Optional[str] = None,
    ffmpeg_crf: Optional[int] = None,
    watermark_text: Optional[str] = None,
    enable_audio_fx: bool = True,
    narrator_audio_path: Optional[Path] = None,
    narrator_duration: Optional[float] = None,
    narrator_delay_seconds: float = 0.06,
    ffmpeg_threads: Optional[int] = None,
    editorial_mix_config: Optional[EditorialMixRenderConfig] = None,
    viral_pro_config: Optional[ViralProRenderConfig] = None,
    progress_callback: Optional[Callable[[float], None]] = None,
) -> RenderedClipArtifacts:
    """
    Cuts [start_time, end_time], reframes to 9:16 at the requested resolution
    (480p / 720p / 1080p), optionally prepends a 0.60x slow-motion Black & White
    pre-roll intro while the AI Narrator reads the headline (original speaker audio
    100% muted, background music still ON) that snaps instantaneously to full-color
    1.0x speed at `start_time` so the main clip is 100% unharmed, burns captions,
    mixes background music, encodes H.264/AAC MP4, and extracts a JPEG thumbnail.
    """
    ffmpeg = resolve_ffmpeg_binary(settings)
    main_dur = max(0.5, end_time - start_time)
    target_w = output_width or settings.output_width
    target_h = output_height or settings.output_height
    preset = ffmpeg_preset or settings.ffmpeg_preset
    crf = ffmpeg_crf if ffmpeg_crf is not None else settings.ffmpeg_crf
    output_video_path.parent.mkdir(parents=True, exist_ok=True)
    output_thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

    has_narrator = bool(
        narrator_audio_path
        and narrator_audio_path.exists()
        and narrator_audio_path.stat().st_size > 0
    )

    intro_dur = 0.0
    intro_src_start = 0.0
    intro_src_dur = 0.0
    if has_narrator and narrator_audio_path:
        probed_vo = probe_audio_duration_seconds(narrator_audio_path)
        min_vo_dur = (probed_vo + max(0.0, narrator_delay_seconds) + 0.08) if probed_vo > 0.2 else 0.0
        intro_dur = max(0.6, float(narrator_duration or 0.0), min_vo_dur)
        intro_src_dur = intro_dur * NARRATOR_INTRO_SPEED
        # Pull pre-roll footage strictly BEFORE `start_time` so the main clip is unharmed.
        # Only if the clip starts right near 0:00 (not enough pre-roll) do we borrow from 0.0.
        if start_time >= intro_src_dur:
            intro_src_start = start_time - intro_src_dur
        else:
            intro_src_start = 0.0

    total_dur = main_dur + intro_dur

    # Subtitle & watermark filter parts (applied AFTER intro+main concat so Narrator captions stay vivid color)
    overlay_vf_parts: list[str] = []
    has_merged_watermark = False
    if ass_subtitle_path is not None and ass_subtitle_path.exists():
        escaped_ass = _escape_ffmpeg_filter_path(ass_subtitle_path)
        overlay_vf_parts.append(f"ass='{escaped_ass}'")
        if watermark_text:
            try:
                head_text = ass_subtitle_path.read_text(encoding="utf-8", errors="ignore")[:2500]
                if "Style: Watermark," in head_text:
                    has_merged_watermark = True
            except OSError:
                pass

    if watermark_text and not has_merged_watermark:
        wm_ass_path = output_video_path.with_suffix(".wm.ass")
        _write_watermark_ass(wm_ass_path, watermark_text, target_w, target_h, total_dur + 1.0)
        escaped_wm = _escape_ffmpeg_filter_path(wm_ass_path)
        overlay_vf_parts.append(f"ass='{escaped_wm}'")

    has_music = bool(
        enable_audio_fx
        and audio_bundle
        and audio_bundle.music_path
        and audio_bundle.music_path.exists()
    )
    has_hook_sfx = bool(
        enable_audio_fx
        and audio_bundle
        and audio_bundle.hook_sfx_path
        and audio_bundle.hook_sfx_path.exists()
    )
    has_transition_sfx = bool(
        enable_audio_fx
        and total_dur >= 12.0
        and audio_bundle
        and audio_bundle.transition_sfx_path
        and audio_bundle.transition_sfx_path.exists()
    )
    has_ending_sfx = bool(
        enable_audio_fx
        and total_dur >= 8.0
        and audio_bundle
        and audio_bundle.ending_sfx_path
        and audio_bundle.ending_sfx_path.exists()
    )

    # Build FFmpeg inputs
    cmd = [ffmpeg, "-y"]
    intro_in_idx: Optional[int] = None
    if has_narrator and intro_dur > 0.0:
        # Input 0: Pre-roll source footage for 0.60x slow-mo Black & White intro (video only)
        intro_in_idx = 0
        main_in_idx = 1
        cmd += [
            "-ss",
            f"{max(0.0, intro_src_start):.3f}",
            "-t",
            f"{intro_src_dur + 0.45:.3f}",
            "-i",
            str(source_video),
            "-ss",
            f"{max(0.0, start_time):.3f}",
            "-t",
            f"{main_dur + 0.25:.3f}",
            "-i",
            str(source_video),
        ]
        next_input_idx = 2
    else:
        main_in_idx = 0
        cmd += [
            "-ss",
            f"{max(0.0, start_time):.3f}",
            "-i",
            str(source_video),
        ]
        next_input_idx = 1

    music_idx: Optional[int] = None
    hook_sfx_idx: Optional[int] = None
    transition_sfx_idx: Optional[int] = None
    ending_sfx_idx: Optional[int] = None
    narrator_idx: Optional[int] = None

    music_filter_parts: list[str] = []
    if has_music and audio_bundle and audio_bundle.music_path:
        music_idx = next_input_idx
        next_input_idx += 1
        track_dur = audio_bundle.music_duration_seconds
        if not track_dur or track_dur <= 0.0:
            track_dur = probe_audio_duration_seconds(audio_bundle.music_path)
        use_stream_loop, music_filter_parts = _build_smooth_music_filter_chain(
            music_idx=music_idx,
            duration=total_dur,
            music_vol=audio_bundle.music_volume,
            track_duration=track_dur,
            fade_in_dur=audio_bundle.fade_in_seconds,
            fade_out_dur=audio_bundle.fade_out_seconds,
            loop_fade_dur=audio_bundle.loop_fade_seconds,
        )
        if use_stream_loop:
            cmd += ["-stream_loop", "-1", "-i", str(audio_bundle.music_path)]
        else:
            cmd += ["-i", str(audio_bundle.music_path)]

    if has_hook_sfx and audio_bundle and audio_bundle.hook_sfx_path:
        hook_sfx_idx = next_input_idx
        next_input_idx += 1
        cmd += ["-i", str(audio_bundle.hook_sfx_path)]

    if has_transition_sfx and audio_bundle and audio_bundle.transition_sfx_path:
        transition_sfx_idx = next_input_idx
        next_input_idx += 1
        cmd += ["-i", str(audio_bundle.transition_sfx_path)]

    if has_ending_sfx and audio_bundle and audio_bundle.ending_sfx_path:
        ending_sfx_idx = next_input_idx
        next_input_idx += 1
        cmd += ["-i", str(audio_bundle.ending_sfx_path)]

    if has_narrator and narrator_audio_path:
        narrator_idx = next_input_idx
        next_input_idx += 1
        cmd += ["-i", str(narrator_audio_path)]

    # Build filter_complex: Video + Audio
    fc_parts: list[str] = []
    # When Editorial Mix or Viral Pro is active, hold aux ASS overlays (HookBanner/Narrator/Watermark)
    # until Pass 2 so pixel-level VFX, color gradients, and difference blending run on raw pixels.
    use_viral_pro = viral_pro_config is not None
    use_editorial_mix = (editorial_mix_config is not None) and (not use_viral_pro)
    use_two_pass = use_viral_pro or use_editorial_mix
    overlay_suffix = (
        ("," + ",".join(overlay_vf_parts))
        if (overlay_vf_parts and not use_two_pass)
        else ""
    )
    # Run Viral Pro's base HDR contrast & saturation directly in Pass 1 pure-YUV FFmpeg (~0.2ms/frame)
    # so Pass 2 Python/OpenCV skips per-frame LUT + 3x3 matrix multiplication (~2x faster on cloud CPU!)
    viral_pass1_grade = ",eq=contrast=1.09:saturation=1.18:brightness=-0.01" if use_viral_pro else ""

    if intro_in_idx is not None and intro_dur > 0.0:
        slow_pts_factor = 1.0 / NARRATOR_INTRO_SPEED  # 1.6667x PTS = 0.60x slow motion
        intro_post = (
            f"setpts=(PTS-STARTPTS)*{slow_pts_factor:.6f},"
            f"hue=s=0,eq=contrast=1.08:brightness=-0.02,"
            f"fps={settings.output_fps},format=yuv420p,"
            f"tpad=stop_mode=clone:stop_duration=0.5,"
            f"trim=0:{intro_dur:.3f},setpts=PTS-STARTPTS"
        )
        fc_parts.extend(
            reframe_plan.build_ffmpeg_video_filter(
                input_label=f"{intro_in_idx}:v",
                output_label="intro_v",
                target_w=target_w,
                target_h=target_h,
                post_vf=intro_post,
                static_only=True,
                tag_prefix="rfi",
            )
        )
        main_post = (
            f"fps={settings.output_fps},format=yuv420p,"
            f"trim=0:{main_dur:.3f},setpts=PTS-STARTPTS{viral_pass1_grade}"
        )
        fc_parts.extend(
            reframe_plan.build_ffmpeg_video_filter(
                input_label=f"{main_in_idx}:v",
                output_label="main_v",
                target_w=target_w,
                target_h=target_h,
                post_vf=main_post,
                static_only=False,
                tag_prefix="rfm",
            )
        )
        fc_parts.append(
            f"[intro_v][main_v]concat=n=2:v=1:a=0,format=yuv420p{overlay_suffix}[vout]"
        )
    else:
        pass1_post_vf = (overlay_suffix + viral_pass1_grade).lstrip(",")
        fc_parts.extend(
            reframe_plan.build_ffmpeg_video_filter(
                input_label=f"{main_in_idx}:v",
                output_label="vout",
                target_w=target_w,
                target_h=target_h,
                post_vf=pass1_post_vf,
                static_only=False,
                tag_prefix="rfm",
            )
        )

    # Voiceover: broadcast clarity at native 44.1kHz (dynaudnorm avoids loudnorm's slow 192kHz upsampling)
    voice_vol = audio_bundle.voice_volume if audio_bundle else 0.96
    voice_base = (
        "aformat=sample_rates=44100:channel_layouts=stereo,"
        "highpass=f=80,"
        "dynaudnorm=f=150:g=15:p=0.90:m=6.0:s=8.0,"
        f"volume={voice_vol:.3f}"
    )

    if narrator_idx is not None and intro_dur > 0.0:
        # [0, intro_dur]: ONLY AI Narrator voiceover (original speaker audio is 100% MUTED!)
        # [intro_dur, total_dur]: Untouched original speaker voice starting at their very first word!
        delay_ms = max(0, int(round(max(0.0, narrator_delay_seconds) * 1000)))
        fc_parts.append(
            f"[{narrator_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            "highpass=f=65,bass=g=2.5:f=110,"
            "dynaudnorm=f=120:g=11:p=0.92:m=6.0:s=8.0,"
            f"adelay={delay_ms}|{delay_ms},"
            f"apad=whole_dur={intro_dur:.3f},atrim=0:{intro_dur:.3f},asetpts=PTS-STARTPTS,"
            "volume=1.08[narrator_voice]"
        )
        fc_parts.append(
            f"[{main_in_idx}:a]{voice_base},"
            f"apad=whole_dur={main_dur:.3f},atrim=0:{main_dur:.3f},asetpts=PTS-STARTPTS[main_voice]"
        )
        fc_parts.append(
            "[narrator_voice][main_voice]concat=n=2:v=0:a=1[speech_bus]"
        )
    else:
        fc_parts.append(f"[{main_in_idx}:a]{voice_base}[speech_bus]")

    fc_parts.append("[speech_bus]anull[voice_mix]")
    if music_idx is not None:
        # Background music runs continuously from 0.0s (during B&W slow-mo voiceover AND full main clip)
        # at the user's exact 1:1 chosen volume level.
        fc_parts.extend(music_filter_parts)

    mix_labels = ["[voice_mix]"]
    if music_idx is not None:
        mix_labels.append("[music_bed]")

    # Stage 1: Opening Hook Boom (t = 40ms, softened slightly if narrator opens immediately)
    if hook_sfx_idx is not None:
        base_hook_vol = audio_bundle.hook_sfx_volume if audio_bundle else 0.48
        hook_vol = base_hook_vol * 0.70 if narrator_idx is not None else base_hook_vol
        fc_parts.append(
            f"[{hook_sfx_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"adelay=40|40,volume={hook_vol:.3f}[sfx_hook]"
        )
        mix_labels.append("[sfx_hook]")

    # Stage 3: Main Reveal Riser + Whoosh (~36% into clip)
    if transition_sfx_idx is not None:
        trans_vol = audio_bundle.transition_sfx_volume if audio_bundle else 0.32
        reveal_ms = int(round(max(3.5, total_dur * 0.36) * 1000))
        fc_parts.append(
            f"[{transition_sfx_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"adelay={reveal_ms}|{reveal_ms},volume={trans_vol:.3f}[sfx_reveal]"
        )
        mix_labels.append("[sfx_reveal]")

    # Stage 5: Ending Cinematic Impact (~1.6s before clip ends, paired with fade-out)
    if ending_sfx_idx is not None:
        end_vol = audio_bundle.ending_sfx_volume if audio_bundle else 0.44
        end_ms = int(round(max(2.0, total_dur - 1.6) * 1000))
        fc_parts.append(
            f"[{ending_sfx_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"adelay={end_ms}|{end_ms},volume={end_vol:.3f}[sfx_end]"
        )
        mix_labels.append("[sfx_end]")

    if len(mix_labels) > 1:
        fc_parts.append(
            f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:"
            "dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]"
        )
    else:
        fc_parts.append("[voice_mix]alimiter=limit=0.95[aout]")

    max_bitrate = "4500k" if target_w >= 1080 else ("1400k" if target_w <= 480 else "2500k")
    buf_size = "9000k" if target_w >= 1080 else ("2800k" if target_w <= 480 else "5000k")
    resolved_threads = max(1, int(ffmpeg_threads)) if ffmpeg_threads and ffmpeg_threads > 0 else 0

    pass1_output = (
        output_video_path.with_name(f"{output_video_path.stem}.vpbase.mp4")
        if use_viral_pro
        else (
            output_video_path.with_name(f"{output_video_path.stem}.edbase.mp4")
            if use_editorial_mix
            else output_video_path
        )
    )
    pass1_preset = "ultrafast" if use_two_pass else preset
    pass1_crf = 19 if use_two_pass else crf

    cmd += [
        "-t",
        f"{total_dur:.3f}",
        "-filter_complex",
        ";".join(fc_parts),
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-r",
        str(settings.output_fps),
        "-c:v",
        "libx264",
        "-preset",
        pass1_preset,
        "-crf",
        str(pass1_crf),
        "-maxrate",
        max_bitrate if not use_two_pass else "12000k",
        "-bufsize",
        buf_size if not use_two_pass else "24000k",
        "-threads",
        str(resolved_threads),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        str(pass1_output),
    ]

    _run_ffmpeg(cmd, "render_vertical_clip_base" if use_two_pass else "render_vertical_clip")

    if progress_callback is not None:
        try:
            progress_callback(0.32 if use_two_pass else 0.92)
        except Exception:
            pass

    if use_viral_pro and viral_pro_config is not None:
        from app.services.viral_pro.pipeline import render_viral_pro_over_video

        vp_pass2_preset = (
            "ultrafast"
            if (target_w <= 720 and (os.cpu_count() or 2) <= 4)
            else preset
        )

        def _vp_progress(frac: float) -> None:
            if progress_callback is not None:
                progress_callback(min(0.98, 0.32 + 0.66 * max(0.0, min(1.0, frac))))

        try:
            render_viral_pro_over_video(
                base_video_path=pass1_output,
                output_video_path=output_video_path,
                ffmpeg_bin=ffmpeg,
                settings=settings,
                segments=viral_pro_config.segments,
                clip_start=viral_pro_config.clip_start,
                clip_end=viral_pro_config.clip_end,
                category=viral_pro_config.category,
                hook_title=viral_pro_config.hook_title,
                narrator_offset=intro_dur,
                music_enabled=viral_pro_config.music_enabled,
                music_volume_percent=viral_pro_config.music_volume_percent,
                used_music_counts=viral_pro_config.used_music_counts,
                extra_video_vf=",".join(overlay_vf_parts) if overlay_vf_parts else None,
                ffmpeg_preset=vp_pass2_preset,
                ffmpeg_crf=crf,
                max_bitrate=max_bitrate,
                buf_size=buf_size,
                ffmpeg_threads=resolved_threads,
                base_already_graded=True,
                progress_callback=_vp_progress,
            )
        finally:
            try:
                pass1_output.unlink(missing_ok=True)
            except OSError:
                pass
    elif use_editorial_mix and editorial_mix_config is not None:
        from app.services.editorial_mix.pipeline import render_editorial_mix_over_video

        try:
            render_editorial_mix_over_video(
                base_video_path=pass1_output,
                output_video_path=output_video_path,
                ffmpeg_bin=ffmpeg,
                segments=editorial_mix_config.segments,
                clip_start=editorial_mix_config.clip_start,
                clip_end=editorial_mix_config.clip_end,
                caption_overrides=editorial_mix_config.caption_overrides,
                narrator_offset=intro_dur,
                banner_end_time=editorial_mix_config.banner_end_time,
                banner_bottom_y=editorial_mix_config.banner_bottom_y,
                extra_video_vf=",".join(overlay_vf_parts) if overlay_vf_parts else None,
                copy_base_audio=True,
                audio_codec="copy",
                ffmpeg_preset=preset,
                ffmpeg_crf=crf,
                max_bitrate=max_bitrate,
                buf_size=buf_size,
                ffmpeg_threads=resolved_threads,
            )
        finally:
            try:
                pass1_output.unlink(missing_ok=True)
            except OSError:
                pass

    # Extract crisp full-color vertical thumbnail (past the B&W intro if narrator is enabled)
    thumb_offset = (
        min(max(intro_dur + 0.5, total_dur * 0.18), max(0.5, total_dur - 0.5))
        if intro_dur > 0.0
        else min(max(0.5, total_dur * 0.15), max(0.5, total_dur - 0.5))
    )
    thumb_cmd = [
        ffmpeg,
        "-y",
        "-ss",
        f"{thumb_offset:.2f}",
        "-i",
        str(output_video_path),
        "-vframes",
        "1",
        "-q:v",
        "3",
        str(output_thumbnail_path),
    ]
    _run_ffmpeg(thumb_cmd, "extract_thumbnail")

    return RenderedClipArtifacts(
        video_path=output_video_path,
        thumbnail_path=output_thumbnail_path,
        duration_seconds=round(total_dur, 3),
        file_size_bytes=output_video_path.stat().st_size,
    )


def _run_ffmpeg(cmd: list[str], label: str) -> None:
    logger.debug("Running FFmpeg (%s): %s", label, " ".join(cmd))
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        stderr_tail = "\n".join(proc.stderr.splitlines()[-15:])
        raise RuntimeError(
            f"FFmpeg {label} failed (exit {proc.returncode}):\n{stderr_tail}"
        )
