from __future__ import annotations

import logging
import subprocess
import textwrap
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from app.config import Settings
from app.services.audio_assets import ClipAudioBundle, probe_audio_duration_seconds
from app.services.ffmpeg_renderer import (
    _build_smooth_music_filter_chain,
    _escape_ffmpeg_filter_path,
    _write_watermark_ass,
    resolve_ffmpeg_binary,
)
from app.services.viral_montage.analyzer import MontagePlan, PlannedShot

logger = logging.getLogger(__name__)


@dataclass
class RenderedMontageArtifacts:
    video_path: Path
    thumbnail_path: Path
    duration_seconds: float
    file_size_bytes: int


def resolve_montage_dimensions(aspect_ratio: str, resolution: str) -> Tuple[int, int]:
    """Returns even (width, height) for 9:16 vertical or 16:9 widescreen."""
    res = (resolution or "720p").lower().strip()
    is_wide = aspect_ratio == "16:9"
    if res == "480p":
        return (854, 480) if is_wide else (480, 854)
    if res == "1080p":
        return (1920, 1080) if is_wide else (1080, 1920)
    # Default 720p
    return (1280, 720) if is_wide else (720, 1280)


def _compute_subject_crop_rect(
    src_w: int,
    src_h: int,
    out_w: int,
    out_h: int,
    focus_x: float,
    focus_y: float,
) -> Tuple[int, int, int, int]:
    """
    Computes an even-dimension crop rectangle (crop_w, crop_h, crop_x, crop_y)
    inside (src_w, src_h) matching the target aspect ratio, centered as closely
    as possible on the detected subject/face/saliency focus point.
    """
    if src_w <= 0 or src_h <= 0:
        return (out_w, out_h, 0, 0)

    target_ar = float(out_w) / float(out_h)
    src_ar = float(src_w) / float(src_h)

    if src_ar > target_ar:
        # Source is wider than target -> crop horizontally around focus_x
        crop_h = src_h - (src_h % 2)
        crop_w = int(round(crop_h * target_ar))
        crop_w = max(2, min(src_w, crop_w - (crop_w % 2)))
    else:
        # Source is taller than target -> crop vertically around focus_y
        crop_w = src_w - (src_w % 2)
        crop_h = int(round(crop_w / target_ar))
        crop_h = max(2, min(src_h, crop_h - (crop_h % 2)))

    cx = int(round(focus_x * src_w - crop_w * 0.5))
    cy = int(round(focus_y * src_h - crop_h * 0.5))
    crop_x = max(0, min(src_w - crop_w, cx))
    crop_y = max(0, min(src_h - crop_h, cy))
    return (crop_w, crop_h, crop_x, crop_y)


def _vibe_color_grade_filter(vibe: str) -> str:
    """Returns subtle cinematic FFmpeg color grade chain tailored to each viral vibe."""
    if vibe == "luxury_money":
        return (
            "eq=contrast=1.08:saturation=1.14:brightness=-0.015,"
            "colorbalance=rs=0.03:gs=0.01:bs=-0.03:rh=0.04:bh=-0.02,"
            "unsharp=5:5:0.45:5:5:0.0,"
            "vignette=angle=PI/6"
        )
    if vibe == "calm_environment":
        return (
            "eq=contrast=1.03:saturation=1.08:brightness=0.01,"
            "colorbalance=rs=0.015:gs=0.01:bs=0.02:rh=0.02:bh=0.015,"
            "vignette=angle=PI/7"
        )
    if vibe == "happy_vibes":
        return (
            "eq=contrast=1.06:saturation=1.18:brightness=0.02,"
            "colorbalance=rs=0.03:gs=0.015:bs=-0.02:rh=0.04,"
            "unsharp=5:5:0.35:5:5:0.0"
        )
    if vibe == "hustle_grind":
        return (
            "eq=contrast=1.12:saturation=0.90:brightness=-0.03,"
            "colorbalance=rs=-0.02:gs=0.0:bs=0.04:rh=0.03:bh=0.02,"
            "unsharp=5:5:0.5:5:5:0.0,"
            "vignette=angle=PI/5"
        )
    # aesthetic_mix
    return (
        "eq=contrast=1.06:saturation=1.10:brightness=-0.01,"
        "unsharp=5:5:0.4:5:5:0.0,"
        "vignette=angle=PI/6"
    )


def _format_ass_ts(seconds: float) -> str:
    t = max(0.0, float(seconds))
    hours = int(t // 3600)
    minutes = int((t % 3600) // 60)
    secs = t % 60.0
    return f"{hours}:{minutes:02d}:{secs:05.2f}"


def _escape_ass_text(text: str) -> str:
    return text.replace("\\", "").replace("{", "(").replace("}", ")")


def _wrap_viral_quote(quote: str, max_chars: int) -> str:
    """Preserves explicit line breaks and wraps long sentences cleanly for centered display."""
    raw_lines = [line.strip() for line in quote.replace("\\n", "\n").splitlines() if line.strip()]
    wrapped_blocks: List[str] = []
    for line in raw_lines:
        chunks = textwrap.wrap(line, width=max_chars, break_long_words=False)
        wrapped_blocks.append(r"\N".join(_escape_ass_text(c) for c in chunks))
    # Double line-break between intentional multi-line quotes like "Man to man.\nLet them party..."
    return r"\N\N".join(wrapped_blocks) if len(wrapped_blocks) > 1 else (wrapped_blocks[0] if wrapped_blocks else "")


def generate_montage_overlay_ass(
    *,
    output_path: Path,
    quote: str,
    text_style: str,
    play_res_x: int,
    play_res_y: int,
    total_duration: float,
    shot_boundaries: Sequence[Tuple[float, float]],
) -> Optional[Path]:
    """
    Generates an ASS subtitle overlay styled after the @viral reference videos:
      - classic_viral: crisp centered bold white text + clean black outline (video01/video02 style)
      - editorial_bold: tall condensed centered quote with cinematic shadow (video03 style)
      - kinetic_flash: dynamic beat-cut phrase pops synced to montage cuts (video04 style)
      - none: returns None
    """
    clean_quote = quote.strip()
    if text_style == "none" or not clean_quote:
        return None

    is_wide = play_res_x > play_res_y
    base_dim = min(play_res_x, play_res_y)
    margin_lr = max(40, int(play_res_x * (0.09 if is_wide else 0.08)))
    end_ts = _format_ass_ts(max(0.5, total_duration - 0.05))

    events: List[str] = []

    if text_style == "editorial_bold":
        font_name = "Anton"
        font_size = max(28, int(base_dim * (0.068 if is_wide else 0.072)))
        outline = max(1.8, round(font_size * 0.055, 2))
        shadow = max(2.0, round(font_size * 0.075, 2))
        max_chars = 36 if is_wide else 24
        formatted = _wrap_viral_quote(clean_quote, max_chars=max_chars)
        style_line = (
            f"Style: ViralQuote,{font_name},{font_size},&H00FFFFFF,&H00FFFFFF,"
            f"&H40000000,&H90000000,0,0,0,0,100,100,0.8,0,1,{outline},{shadow},5,"
            f"{margin_lr},{margin_lr},40,1"
        )
        events.append(
            f"Dialogue: 2,0:00:00.12,{end_ts},ViralQuote,,0,0,0,,{{\\fad(260,350)}}{formatted}"
        )

    elif text_style == "kinetic_flash":
        font_name = "Plus Jakarta Sans"
        font_size = max(34, int(base_dim * (0.088 if is_wide else 0.092)))
        outline = max(2.2, round(font_size * 0.065, 2))
        shadow = max(2.0, round(font_size * 0.06, 2))
        style_line = (
            f"Style: ViralQuote,{font_name},{font_size},&H00FFFFFF,&H00FFFFFF,"
            f"&H20000000,&H80000000,1,0,0,0,100,100,0.5,0,1,{outline},{shadow},5,"
            f"{margin_lr},{margin_lr},40,1"
        )
        # Split quote into punchy 1-3 word bursts synced to montage cut boundaries
        words = [w for w in clean_quote.replace("\n", " ").split() if w]
        boundaries = list(shot_boundaries) if shot_boundaries else [(0.0, total_duration)]
        n_slots = len(boundaries)
        if words and n_slots > 0:
            chunks: List[str] = []
            words_per_slot = max(1, int(round(len(words) / float(min(n_slots, len(words))))))
            cursor = 0
            while cursor < len(words):
                chunks.append(" ".join(words[cursor : cursor + words_per_slot]))
                cursor += words_per_slot
            # Map chunks across slots (showing the final impactful quote hold on the last shots)
            for idx, (s_start, s_end) in enumerate(boundaries):
                if idx < len(chunks):
                    txt = _escape_ass_text(chunks[idx])
                elif idx == len(boundaries) - 1:
                    txt = _wrap_viral_quote(clean_quote, max_chars=30 if is_wide else 20)
                else:
                    txt = _escape_ass_text(chunks[idx % len(chunks)])
                pop = r"{\fscx118\fscy118\t(0,115,\fscx100\fscy100)\fad(55,70)}"
                events.append(
                    f"Dialogue: 2,{_format_ass_ts(s_start)},{_format_ass_ts(s_end)},ViralQuote,,0,0,0,,{pop}{txt}"
                )

    else:
        # classic_viral (exact video01.mp4 / video02.mp4 clean bold centered look!)
        font_name = "Plus Jakarta Sans"
        font_size = max(28, int(base_dim * (0.064 if is_wide else 0.068)))
        outline = max(2.6, round(font_size * 0.088, 2))
        shadow = max(1.8, round(font_size * 0.055, 2))
        max_chars = 34 if is_wide else 24
        formatted = _wrap_viral_quote(clean_quote, max_chars=max_chars)
        style_line = (
            f"Style: ViralQuote,{font_name},{font_size},&H00FFFFFF,&H00FFFFFF,"
            f"&H00000000,&H80000000,1,0,0,0,100,100,0.4,0,1,{outline},{shadow},5,"
            f"{margin_lr},{margin_lr},40,1"
        )
        events.append(
            f"Dialogue: 2,0:00:00.10,{end_ts},ViralQuote,,0,0,0,,{{\\fad(220,300)}}{formatted}"
        )

    ass_content = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {play_res_x}
PlayResY: {play_res_y}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
{style_line}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
{chr(10).join(events)}
"""
    output_path.write_text(ass_content, encoding="utf-8")
    return output_path


def _run_ffmpeg_cmd(cmd: List[str], label: str) -> None:
    logger.debug("Running FFmpeg (%s): %s", label, " ".join(cmd[:14]))
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip()[-1500:]
        raise RuntimeError(f"FFmpeg {label} failed (exit {proc.returncode}): {tail}")


def _resolve_fonts_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "assets" / "fonts" / "editorial-mix"


def _video_has_audio_stream(ffmpeg_bin: str, video_path: Path) -> bool:
    """Fast check whether a source video file contains an audio stream."""
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-i", str(video_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
            timeout=8,
        )
        return "Audio:" in (proc.stderr or "")
    except Exception:
        return False


def render_viral_montage_clip(
    *,
    plan: MontagePlan,
    aspect_ratio: str,
    resolution: str,
    pacing: str,
    text_style: str,
    output_video_path: Path,
    output_thumbnail_path: Path,
    work_dir: Path,
    settings: Settings,
    audio_bundle: Optional[ClipAudioBundle] = None,
    music_volume_percent: int = 85,
    keep_original_audio: bool = False,
    watermark_text: Optional[str] = None,
) -> RenderedMontageArtifacts:
    """
    Renders a single ~20s viral montage MP4 by cropping, color-grading, and
    stitching every planned shot across the uploaded videos, overlaying crisp
    viral typography, and mixing a smooth vibe-matched music soundtrack.
    """
    if not plan.shots:
        raise ValueError("Cannot render viral montage with zero shots.")

    ffmpeg = resolve_ffmpeg_binary(settings)
    out_w, out_h = resolve_montage_dimensions(aspect_ratio, resolution)
    fps = 30
    grade_filter = _vibe_color_grade_filter(plan.vibe)
    use_xfade = pacing == "calm" and len(plan.shots) >= 2
    xfade_dur = 0.32 if use_xfade else 0.0

    # Build FFmpeg inputs: one fast-seek input per shot
    cmd: List[str] = [ffmpeg, "-y"]
    filter_parts: List[str] = []
    shot_boundaries: List[Tuple[float, float]] = []
    timeline_cursor = 0.0

    effective_shot_durs: List[float] = []
    for idx, shot in enumerate(plan.shots):
        # For xfade crossfades, pull an extra xfade_dur from non-final shots so timeline stays crisp
        extra = xfade_dur if (use_xfade and idx < len(plan.shots) - 1) else 0.0
        extract_dur = max(0.65, round(shot.duration + extra, 3))
        effective_shot_durs.append(extract_dur)

        cmd += [
            "-ss",
            f"{max(0.0, shot.start_time):.3f}",
            "-t",
            f"{extract_dur:.3f}",
            "-i",
            str(shot.source_path),
        ]

        crop_w, crop_h, crop_x, crop_y = _compute_subject_crop_rect(
            shot.width, shot.height, out_w, out_h, shot.focus_x, shot.focus_y
        )
        filter_parts.append(
            f"[{idx}:v]"
            f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y},"
            f"scale={out_w}:{out_h}:flags=lanczos,"
            f"setsar=1,fps={fps},format=yuv420p,"
            f"{grade_filter},"
            f"trim=duration={extract_dur:.3f},setpts=PTS-STARTPTS"
            f"[v{idx}]"
        )

        visible_dur = shot.duration
        shot_boundaries.append((round(timeline_cursor, 3), round(timeline_cursor + visible_dur, 3)))
        timeline_cursor += visible_dur

    # Stitch shots together (silky xfade for calm vibe, punchy hard cuts for fast/balanced)
    if len(plan.shots) == 1:
        filter_parts.append("[v0]copy[stitched]")
        total_duration = effective_shot_durs[0]
    elif use_xfade:
        prev_label = "v0"
        running_dur = effective_shot_durs[0]
        for idx in range(1, len(plan.shots)):
            offset = max(0.15, round(running_dur - xfade_dur, 3))
            next_label = "stitched" if idx == len(plan.shots) - 1 else f"xf{idx}"
            filter_parts.append(
                f"[{prev_label}][v{idx}]xfade=transition=fade:duration={xfade_dur:.3f}:offset={offset:.3f}[{next_label}]"
            )
            running_dur = offset + effective_shot_durs[idx]
            prev_label = next_label
        total_duration = round(running_dur, 3)
    else:
        concat_inputs = "".join(f"[v{i}]" for i in range(len(plan.shots)))
        filter_parts.append(f"{concat_inputs}concat=n={len(plan.shots)}:v=1:a=0[stitched]")
        total_duration = round(sum(effective_shot_durs), 3)

    # Subtle opening fade-in & closing fade-out on video
    fade_out_v = max(0.5, total_duration - 0.35)
    v_chain = f"[stitched]fade=t=in:st=0:d=0.18,fade=t=out:st={fade_out_v:.3f}:d=0.35"

    # Generate viral overlay ASS text
    ass_path = generate_montage_overlay_ass(
        output_path=work_dir / f"montage_quote_{plan.clip_index}.ass",
        quote=plan.overlay_quote,
        text_style=text_style,
        play_res_x=out_w,
        play_res_y=out_h,
        total_duration=total_duration,
        shot_boundaries=shot_boundaries,
    )
    fonts_dir = _resolve_fonts_dir()
    if ass_path and ass_path.exists():
        escaped_ass = _escape_ffmpeg_filter_path(ass_path)
        if fonts_dir.exists():
            escaped_fonts = _escape_ffmpeg_filter_path(fonts_dir)
            v_chain += f",ass='{escaped_ass}':fontsdir='{escaped_fonts}'"
        else:
            v_chain += f",ass='{escaped_ass}'"

    # Optional free-tier watermark
    if watermark_text and watermark_text.strip():
        wm_ass = _write_watermark_ass(
            work_dir / f"montage_wm_{plan.clip_index}.ass",
            watermark_text.strip(),
            out_w,
            out_h,
            total_duration,
        )
        v_chain += f",ass='{_escape_ffmpeg_filter_path(wm_ass)}'"

    v_chain += ",format=yuv420p[vout]"
    filter_parts.append(v_chain)

    # Audio chain: vibe-matched music soundtrack + optional subtle original ambient blend
    music_input_idx: Optional[int] = None
    has_music = bool(audio_bundle and audio_bundle.music_path and audio_bundle.music_path.exists())

    # Optionally build stitched original ambient audio across all shots
    ambient_ready = False
    if keep_original_audio:
        audio_presence_cache: Dict[Path, bool] = {}
        ambient_labels: List[str] = []
        any_real_audio = False
        for idx, shot in enumerate(plan.shots):
            if shot.source_path not in audio_presence_cache:
                audio_presence_cache[shot.source_path] = _video_has_audio_stream(
                    ffmpeg, shot.source_path
                )
            shot_dur = effective_shot_durs[idx]
            if audio_presence_cache[shot.source_path]:
                any_real_audio = True
                filter_parts.append(
                    f"[{idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
                    f"atrim=0:{shot_dur:.3f},asetpts=PTS-STARTPTS,"
                    f"afade=t=in:st=0:d=0.04,afade=t=out:st={max(0.05, shot_dur - 0.05):.3f}:d=0.04"
                    f"[amb{idx}]"
                )
            else:
                filter_parts.append(
                    f"anullsrc=r=44100:cl=stereo,atrim=0:{shot_dur:.3f},asetpts=PTS-STARTPTS[amb{idx}]"
                )
            ambient_labels.append(f"[amb{idx}]")

        if any_real_audio:
            ambient_gain = 0.22 if has_music else 0.90
            if len(ambient_labels) == 1:
                filter_parts.append(
                    f"[amb0]atrim=0:{total_duration:.3f},asetpts=PTS-STARTPTS,"
                    f"volume={ambient_gain:.2f}[ambient_bed]"
                )
            else:
                filter_parts.append(
                    f"{''.join(ambient_labels)}concat=n={len(ambient_labels)}:v=0:a=1,"
                    f"atrim=0:{total_duration:.3f},asetpts=PTS-STARTPTS,"
                    f"volume={ambient_gain:.2f}[ambient_bed]"
                )
            ambient_ready = True

    if has_music and audio_bundle and audio_bundle.music_path:
        track_dur = probe_audio_duration_seconds(audio_bundle.music_path)
        # Scale user music_volume_percent (0..100) into bold viral montage loudness (0.0..0.95)
        vol_ratio = max(0.0, min(1.0, float(music_volume_percent) / 100.0))
        music_vol = max(0.05, round(0.92 * vol_ratio, 3))
        music_input_idx = len(plan.shots)

        use_stream_loop, music_filters = _build_smooth_music_filter_chain(
            music_idx=music_input_idx,
            duration=total_duration,
            music_vol=music_vol,
            track_duration=track_dur if track_dur > 0 else None,
            fade_in_dur=0.45,
            fade_out_dur=1.15,
            loop_fade_dur=0.65,
        )
        if use_stream_loop:
            cmd += ["-stream_loop", "-1"]
        cmd += ["-i", str(audio_bundle.music_path)]
        filter_parts.extend(music_filters)
        if ambient_ready:
            filter_parts.append(
                "[music_bed][ambient_bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
                "loudnorm=I=-14:TP=-1.5:LRA=9,alimiter=limit=0.95[aout]"
            )
        else:
            filter_parts.append(
                "[music_bed]loudnorm=I=-14:TP=-1.5:LRA=9,alimiter=limit=0.95[aout]"
            )
    elif ambient_ready:
        filter_parts.append(
            "[ambient_bed]loudnorm=I=-14:TP=-1.5:LRA=9,alimiter=limit=0.95[aout]"
        )
    else:
        # Clean silent stereo track so MP4 always plays smoothly on Instagram/TikTok
        filter_parts.append(
            f"anullsrc=r=44100:cl=stereo,atrim=0:{total_duration:.3f},asetpts=PTS-STARTPTS[aout]"
        )

    filter_complex = ";".join(filter_parts)
    output_video_path.parent.mkdir(parents=True, exist_ok=True)
    output_thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

    cmd += [
        "-filter_complex",
        filter_complex,
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        settings.ffmpeg_preset,
        "-crf",
        str(max(18, min(25, settings.ffmpeg_crf - 1))),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-ar",
        "44100",
        "-movflags",
        "+faststart",
        "-t",
        f"{total_duration:.3f}",
        str(output_video_path),
    ]

    _run_ffmpeg_cmd(cmd, f"viral_montage_clip_{plan.clip_index}")

    # Extract crisp JPEG thumbnail from hero moment (~22% into rendered montage)
    thumb_t = min(max(0.4, total_duration * 0.22), max(0.4, total_duration - 0.4))
    thumb_cmd = [
        ffmpeg,
        "-y",
        "-ss",
        f"{thumb_t:.3f}",
        "-i",
        str(output_video_path),
        "-vframes",
        "1",
        "-q:v",
        "2",
        str(output_thumbnail_path),
    ]
    _run_ffmpeg_cmd(thumb_cmd, f"viral_montage_thumb_{plan.clip_index}")

    size_bytes = output_video_path.stat().st_size if output_video_path.exists() else 0
    return RenderedMontageArtifacts(
        video_path=output_video_path,
        thumbnail_path=output_thumbnail_path,
        duration_seconds=total_duration,
        file_size_bytes=size_bytes,
    )
