from __future__ import annotations

import logging
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.config import Settings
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


def render_vertical_clip(
    source_video: Path,
    start_time: float,
    end_time: float,
    reframe_plan: ReframePlan,
    ass_subtitle_path: Optional[Path],
    output_video_path: Path,
    output_thumbnail_path: Path,
    settings: Settings,
) -> RenderedClipArtifacts:
    """
    Cuts [start_time, end_time], reframes to 9:16 (1080x1920) with speaker focus,
    burns in animated word-by-word ASS captions, encodes H.264/AAC MP4,
    and generates a crisp JPEG thumbnail.
    """
    ffmpeg = resolve_ffmpeg_binary(settings)
    duration = max(0.5, end_time - start_time)
    output_video_path.parent.mkdir(parents=True, exist_ok=True)
    output_thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

    # Video filter chain: speaker-focused 9:16 crop -> exact 1080x1920 scale -> animated ASS burn-in
    vf_parts = [
        reframe_plan.to_ffmpeg_crop_filter(),
        f"scale={settings.output_width}:{settings.output_height}:flags=lanczos",
        "setsar=1",
    ]
    if ass_subtitle_path is not None and ass_subtitle_path.exists():
        escaped_ass = _escape_ffmpeg_filter_path(ass_subtitle_path)
        vf_parts.append(f"ass='{escaped_ass}'")

    vf_chain = ",".join(vf_parts)

    # Fast seek before -i, accurate trim after -i with -t and reset timestamps
    cmd = [
        ffmpeg,
        "-y",
        "-ss",
        f"{max(0.0, start_time):.3f}",
        "-i",
        str(source_video),
        "-t",
        f"{duration:.3f}",
        "-vf",
        vf_chain,
        "-r",
        str(settings.output_fps),
        "-c:v",
        "libx264",
        "-preset",
        settings.ffmpeg_preset,
        "-crf",
        str(settings.ffmpeg_crf),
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

    # Extract high-quality vertical thumbnail at ~15% into the clip (after hook starts)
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
