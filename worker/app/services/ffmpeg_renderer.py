from __future__ import annotations

import logging
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.config import Settings
from app.services.audio_assets import ClipAudioBundle
from app.services.reframe import ReframePlan

logger = logging.getLogger(__name__)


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
) -> RenderedClipArtifacts:
    """
    Cuts [start_time, end_time], reframes to 9:16 at the requested resolution
    (preview 540x960, 720p 720x1280, or 1080p 1080x1920), optionally burns in
    animated captions + watermark, optionally mixes ducked category music/SFX,
    encodes H.264/AAC MP4, and generates a crisp JPEG thumbnail.
    """
    ffmpeg = resolve_ffmpeg_binary(settings)
    duration = max(0.5, end_time - start_time)
    target_w = output_width or settings.output_width
    target_h = output_height or settings.output_height
    preset = ffmpeg_preset or settings.ffmpeg_preset
    crf = ffmpeg_crf if ffmpeg_crf is not None else settings.ffmpeg_crf
    output_video_path.parent.mkdir(parents=True, exist_ok=True)
    output_thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

    # Video filter chain: speaker-focused 9:16 crop -> fast bilinear scale -> captions -> optional watermark
    vf_parts = [
        reframe_plan.to_ffmpeg_crop_filter(),
        f"scale={target_w}:{target_h}:flags=fast_bilinear",
        "setsar=1",
    ]
    if ass_subtitle_path is not None and ass_subtitle_path.exists():
        escaped_ass = _escape_ffmpeg_filter_path(ass_subtitle_path)
        vf_parts.append(f"ass='{escaped_ass}'")

    if watermark_text:
        wm_ass_path = output_video_path.with_suffix(".wm.ass")
        _write_watermark_ass(wm_ass_path, watermark_text, target_w, target_h, duration + 1.0)
        escaped_wm = _escape_ffmpeg_filter_path(wm_ass_path)
        vf_parts.append(f"ass='{escaped_wm}'")

    vf_chain = ",".join(vf_parts)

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
        and duration >= 12.0
        and audio_bundle
        and audio_bundle.transition_sfx_path
        and audio_bundle.transition_sfx_path.exists()
    )
    has_ending_sfx = bool(
        enable_audio_fx
        and duration >= 8.0
        and audio_bundle
        and audio_bundle.ending_sfx_path
        and audio_bundle.ending_sfx_path.exists()
    )
    has_narrator = bool(
        narrator_audio_path
        and narrator_audio_path.exists()
        and narrator_audio_path.stat().st_size > 0
    )

    # Build FFmpeg inputs
    cmd = [
        ffmpeg,
        "-y",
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

    if has_music and audio_bundle and audio_bundle.music_path:
        music_idx = next_input_idx
        next_input_idx += 1
        cmd += ["-stream_loop", "-1", "-i", str(audio_bundle.music_path)]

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

    # Build filter_complex: 5-stage cinematic audio architecture
    #  Stage 1 (0-3s Hook): Optional AI Narrator voiceover (ducks original speaker) + boom + music fade-in
    #  Stage 2 (Build-up): Rhythmic category music ducked cleanly under voice
    #  Stage 3 (~38% Main Reveal): Riser + transition whoosh on reveal beat
    #  Stage 4 (Showcase): Full energetic music ducked dynamically under voice
    #  Stage 5 (Final ~2s Ending): Final cinematic impact + smooth 2.0s fade-out
    fc_parts: list[str] = [f"[0:v]{vf_chain}[vout]"]

    # Voiceover: 85-100% broadcast clarity (44.1kHz stereo, 80Hz highpass, -16 LUFS)
    voice_vol = audio_bundle.voice_volume if audio_bundle else 0.96
    voice_base = (
        "aformat=sample_rates=44100:channel_layouts=stereo,"
        "highpass=f=80,"
        "loudnorm=I=-16:TP=-1.5:LRA=11,"
        f"volume={voice_vol:.3f}"
    )

    if narrator_idx is not None:
        # Smoothly duck original speaker audio to 12% while deep male AI narrator delivers the headline,
        # then smoothly ramp back to 100% over 0.35s so the speaker enters seamlessly.
        duck_end = min(
            max(0.6, float(narrator_duration or 3.0)),
            max(0.6, duration - 0.35),
        )
        ramp_dur = 0.35
        ramp_end = min(duration, duck_end + ramp_dur)
        eff_ramp = max(0.05, ramp_end - duck_end)
        duck_expr = (
            f"if(lt(t,{duck_end:.3f}),0.12,"
            f"if(lt(t,{ramp_end:.3f}),0.12+0.88*(t-{duck_end:.3f})/{eff_ramp:.3f},1.0))"
        )
        fc_parts.append(
            f"[0:a]{voice_base},volume='{duck_expr}':eval=frame[orig_voice]"
        )

        delay_ms = max(0, int(round(max(0.0, narrator_delay_seconds) * 1000)))
        fc_parts.append(
            f"[{narrator_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            "highpass=f=65,bass=g=2.5:f=110,"
            "loudnorm=I=-15:TP=-1.5:LRA=9,"
            f"adelay={delay_ms}|{delay_ms},"
            f"atrim=0:{duration:.3f},asetpts=PTS-STARTPTS,"
            "volume=1.08[narrator_voice]"
        )
        fc_parts.append(
            "[orig_voice][narrator_voice]amix=inputs=2:duration=first:"
            "dropout_transition=0:normalize=0[speech_bus]"
        )
    else:
        fc_parts.append(f"[0:a]{voice_base}[speech_bus]")

    if music_idx is not None:
        fc_parts.append("[speech_bus]asplit=2[voice_mix][voice_sc]")
        fade_in_dur = min(
            audio_bundle.fade_in_seconds if audio_bundle else 1.5,
            max(0.4, duration * 0.12),
        )
        fade_out_dur = min(
            audio_bundle.fade_out_seconds if audio_bundle else 2.0,
            max(0.6, duration * 0.18),
        )
        fade_out_start = max(fade_in_dur + 0.2, duration - fade_out_dur)
        music_vol = audio_bundle.music_volume if audio_bundle else 0.15

        fc_parts.append(
            f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"atrim=0:{duration:.3f},asetpts=PTS-STARTPTS,"
            f"volume={music_vol:.3f},"
            f"afade=t=in:st=0:d={fade_in_dur:.2f},"
            f"afade=t=out:st={fade_out_start:.3f}:d={fade_out_dur:.2f}[music_bed]"
        )
        # Sidechain-duck background music smoothly whenever narrator or speaker talks
        fc_parts.append(
            "[music_bed][voice_sc]sidechaincompress=threshold=0.025:ratio=3.5:attack=25:release=350[music_ducked]"
        )
    else:
        fc_parts.append("[speech_bus]anull[voice_mix]")

    mix_labels = ["[voice_mix]"]
    if music_idx is not None:
        mix_labels.append("[music_ducked]")

    # Stage 1: Opening Hook Boom (t = 40ms, softened slightly if narrator opens immediately)
    if hook_sfx_idx is not None:
        base_hook_vol = audio_bundle.hook_sfx_volume if audio_bundle else 0.48
        hook_vol = base_hook_vol * 0.70 if narrator_idx is not None else base_hook_vol
        fc_parts.append(
            f"[{hook_sfx_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"adelay=40|40,volume={hook_vol:.3f}[sfx_hook]"
        )
        mix_labels.append("[sfx_hook]")

    # Stage 3: Main Reveal Riser + Whoosh (~36% into clip, e.g. ~7.2s on 20s / ~14.4s on 40s)
    if transition_sfx_idx is not None:
        trans_vol = audio_bundle.transition_sfx_volume if audio_bundle else 0.32
        reveal_ms = int(round(max(3.5, duration * 0.36) * 1000))
        fc_parts.append(
            f"[{transition_sfx_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"adelay={reveal_ms}|{reveal_ms},volume={trans_vol:.3f}[sfx_reveal]"
        )
        mix_labels.append("[sfx_reveal]")

    # Stage 5: Ending Cinematic Impact (~1.6s before clip ends, paired with fade-out)
    if ending_sfx_idx is not None:
        end_vol = audio_bundle.ending_sfx_volume if audio_bundle else 0.44
        end_ms = int(round(max(2.0, duration - 1.6) * 1000))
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

    cmd += [
        "-t",
        f"{duration:.3f}",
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
        preset,
        "-crf",
        str(crf),
        "-maxrate",
        max_bitrate,
        "-bufsize",
        buf_size,
        "-threads",
        "0",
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
        str(output_video_path),
    ]

    _run_ffmpeg(cmd, "render_vertical_clip")

    # Extract high-quality vertical thumbnail at ~15% into the clip (capturing Hook Banner + speaker!)
    thumb_offset = min(max(0.5, duration * 0.15), max(0.5, duration - 0.5))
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
        duration_seconds=round(duration, 3),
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
