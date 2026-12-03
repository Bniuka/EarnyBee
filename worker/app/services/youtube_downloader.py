from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict

from app.config import Settings
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary

logger = logging.getLogger(__name__)


def download_youtube_video(
    source_url: str,
    dest_path: Path,
    settings: Settings,
) -> Path:
    """
    Download a YouTube video stream to `dest_path` (MP4, capped at 1080p)
    using yt-dlp + the resolved FFmpeg binary so video+audio merge cleanly.
    """
    try:
        import yt_dlp
    except ImportError as exc:
        raise RuntimeError(
            "yt-dlp is not installed in the worker environment. "
            "Run `pip install yt-dlp` inside worker/.venv."
        ) from exc

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    outtmpl = str(dest_path.with_suffix("")) + ".%(ext)s"

    ydl_opts: Dict[str, Any] = {
        "format": (
            "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/"
            "best[height<=1080][ext=mp4]/best[height<=1080]/best"
        ),
        "merge_output_format": "mp4",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 30,
        "retries": 3,
        "ffmpeg_location": ffmpeg_bin,
    }

    logger.info("Downloading YouTube source %s -> %s", source_url, dest_path)

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([source_url])
    except Exception as exc:
        raise RuntimeError(
            f"Could not download YouTube video ({exc}). "
            "Make sure the video is public and not age/region restricted."
        ) from exc

    if dest_path.exists() and dest_path.stat().st_size > 0:
        return dest_path

    # Fallback if yt-dlp chose a different container extension
    stem = dest_path.stem
    for candidate in sorted(dest_path.parent.glob(f"{stem}.*")):
        if candidate.is_file() and candidate.stat().st_size > 0:
            if candidate != dest_path:
                candidate.replace(dest_path)
            return dest_path

    raise RuntimeError("YouTube download completed but no output video file was produced.")
