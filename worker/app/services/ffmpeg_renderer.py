from __future__ import annotations

import logging
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.config import Settings
from app.services.audio_assets import ClipAudioBundle, probe_audio_duration_seconds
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
    Builds the FFmpeg filter graph producing `[music_bed]`:
      - If the track covers the clip duration: single uninterrupted play with
        smooth opening fade-in and silky cosine (`qsin`) ending fade-out.
      - If the track is shorter than the clip and must repeat: joins trimmed
        cycles where every repeat boundary smoothly fades DOWN (`<= 0.70s`)
        and smoothly fades UP (`<= 0.70s`) — total transition `<= 1.40s` (< 1.5s),
        never abrupt and with zero whoosh sound — followed by a smooth ending fade-out.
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
                f"atrim=0:{duration:.3f},asetpts=PTS-STARTPTS,"
                f"volume={music_vol:.3f},"
                f"afade=t=in:st=0:d={eff_fade_in:.3f}:curve=qsin,"
                f"afade=t=out:st={fade_out_start:.3f}:d={eff_fade_out:.3f}:curve=qsin[music_bed]"
            ],
        )

    # Trim a tiny 80ms safety margin off the end of compressed MP3s so `afade=t=out`
    # always hits exact zero amplitude before EOF/padding.
    safe_cycle_dur = max(1.0, track_duration - 0.08) if track_duration > 2.0 else track_duration

    # Plan segment durations for the full clip
    seg_durs: list[float] = []
    remaining = duration
    while remaining > 0.001:
        if remaining <= safe_cycle_dur:
            # Skip starting a tiny <1.8s restart right before the clip ends;
            # let the previous cycle finish with its smooth ending fade-out instead.
            if seg_durs and remaining < 1.8:
                break
            seg_durs.append(remaining)
            break
        seg_durs.append(safe_cycle_dur)
        remaining -= safe_cycle_dur

    if not seg_durs:
        seg_durs = [min(duration, safe_cycle_dur)]

    n_segs = len(seg_durs)

    if n_segs == 1:
        seg_d = seg_durs[0]
        s_in = min(eff_fade_in, seg_d * 0.30)
        s_out = min(eff_fade_out, max(0.35, seg_d - s_in - 0.05))
        s_out_start = max(0.0, seg_d - s_out)
        pad_tail = (
            f",apad=whole_dur={duration:.3f},atrim=0:{duration:.3f},asetpts=PTS-STARTPTS"
            if seg_d < duration - 0.02
            else ""
        )
        return (
            False,
            [
                f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
                f"atrim=0:{seg_d:.3f},asetpts=PTS-STARTPTS,"
                f"volume={music_vol:.3f},"
                f"afade=t=in:st=0:d={s_in:.3f}:curve=qsin,"
                f"afade=t=out:st={s_out_start:.3f}:d={s_out:.3f}:curve=qsin"
                f"{pad_tail}[music_bed]"
            ],
        )

    # Multi-segment smooth loop: fade-down (0.70s) + fade-up (0.70s) = 1.40s (< 1.5s) at every repeat seam
    parts: list[str] = []
    split_labels = "".join(f"[ms{i}]" for i in range(n_segs))
    parts.append(
        f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
        f"volume={music_vol:.3f},asplit={n_segs}{split_labels}"
    )

    faded_labels: list[str] = []
    for i, seg_d in enumerate(seg_durs):
        is_first = i == 0
        is_last = i == n_segs - 1
        s_in = eff_fade_in if is_first else half_loop_fade
        s_out = eff_fade_out if is_last else half_loop_fade

        max_fades = max(0.20, seg_d - 0.05)
        if s_in + s_out > max_fades:
            scale_ratio = max_fades / max(0.01, s_in + s_out)
            s_in = max(0.10, s_in * scale_ratio)
            s_out = max(0.10, s_out * scale_ratio)
        s_out_start = max(0.0, seg_d - s_out)

        out_lbl = f"[mf{i}]"
        faded_labels.append(out_lbl)
        parts.append(
            f"[ms{i}]atrim=0:{seg_d:.3f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d={s_in:.3f}:curve=qsin,"
            f"afade=t=out:st={s_out_start:.3f}:d={s_out:.3f}:curve=qsin{out_lbl}"
        )

    parts.append(
        f"{''.join(faded_labels)}concat=n={n_segs}:v=0:a=1,"
        f"apad=whole_dur={duration:.3f},atrim=0:{duration:.3f},asetpts=PTS-STARTPTS[music_bed]"
    )
    return (False, parts)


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
    has_merged_watermark = False
    if ass_subtitle_path is not None and ass_subtitle_path.exists():
        escaped_ass = _escape_ffmpeg_filter_path(ass_subtitle_path)
        vf_parts.append(f"ass='{escaped_ass}'")
        if watermark_text:
            try:
                head_text = ass_subtitle_path.read_text(encoding="utf-8", errors="ignore")[:2500]
                if "Style: Watermark," in head_text:
                    has_merged_watermark = True
            except OSError:
                pass

    if watermark_text and not has_merged_watermark:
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

    music_filter_parts: list[str] = []
    if has_music and audio_bundle and audio_bundle.music_path:
        music_idx = next_input_idx
        next_input_idx += 1
        track_dur = audio_bundle.music_duration_seconds
        if not track_dur or track_dur <= 0.0:
            track_dur = probe_audio_duration_seconds(audio_bundle.music_path)
        use_stream_loop, music_filter_parts = _build_smooth_music_filter_chain(
            music_idx=music_idx,
            duration=duration,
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

    # Build filter_complex: 5-stage cinematic audio architecture
    #  Stage 1 (0-3s Hook): Optional AI Narrator voiceover (ducks original speaker) + boom + music fade-in
    #  Stage 2 (Build-up): Rhythmic category music ducked cleanly under voice
    #  Stage 3 (~38% Main Reveal): Riser + transition whoosh on reveal beat
    #  Stage 4 (Showcase): Full energetic music ducked dynamically under voice
    #  Stage 5 (Final ~2s Ending): Final cinematic impact + smooth 2.0s fade-out
    fc_parts: list[str] = [f"[0:v]{vf_chain}[vout]"]

    # Voiceover: broadcast clarity at native 44.1kHz (dynaudnorm avoids loudnorm's slow 192kHz upsampling)
    voice_vol = audio_bundle.voice_volume if audio_bundle else 0.96
    voice_base = (
        "aformat=sample_rates=44100:channel_layouts=stereo,"
        "highpass=f=80,"
        "dynaudnorm=f=150:g=15:p=0.90:m=6.0:s=8.0,"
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
            "dynaudnorm=f=120:g=11:p=0.92:m=6.0:s=8.0,"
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
        fc_parts.extend(music_filter_parts)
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
        str(max(1, int(ffmpeg_threads)) if ffmpeg_threads and ffmpeg_threads > 0 else 0),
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
