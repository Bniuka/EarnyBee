from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

from app.config import Settings
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary

logger = logging.getLogger(__name__)


def _build_format_selector(max_height: int) -> str:
    h = max(360, int(max_height))
    return (
        f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
        f"best[height<={h}][ext=mp4]/best[height<={h}]/best"
    )


def _locate_downloaded_file(dest_path: Path) -> Path:
    if dest_path.exists() and dest_path.stat().st_size > 0:
        return dest_path

    stem = dest_path.stem
    for candidate in sorted(dest_path.parent.glob(f"{stem}.*")):
        if (
            candidate.is_file()
            and candidate.stat().st_size > 0
            and not candidate.name.endswith(".part")
        ):
            if candidate != dest_path:
                candidate.replace(dest_path)
            return dest_path

    raise RuntimeError("YouTube download completed but no output video file was produced.")


def download_youtube_video(
    source_url: str,
    dest_path: Path,
    settings: Settings,
    max_height: int = 720,
    progress_callback: Optional[Callable[[float], None]] = None,
) -> Path:
    """
    Download a YouTube video stream to `dest_path` (MP4, capped at `max_height`)
    using yt-dlp with 8 concurrent fragment downloads + resolved FFmpeg binary.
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

    last_reported = {"pct": -1.0}

    def _hook(d: Dict[str, Any]) -> None:
        if not progress_callback:
            return
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            if total > 0:
                pct = min(100.0, (downloaded / total) * 100.0)
                if pct - last_reported["pct"] >= 5.0:
                    last_reported["pct"] = pct
                    progress_callback(pct)

    ydl_opts: Dict[str, Any] = {
        "format": _build_format_selector(max_height),
        "merge_output_format": "mp4",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 30,
        "retries": 3,
        "concurrent_fragment_downloads": 8,
        "ffmpeg_location": ffmpeg_bin,
        "progress_hooks": [_hook],
    }

    logger.info(
        "Downloading full YouTube source (<=%dp, 8 threads) %s -> %s",
        max_height,
        source_url,
        dest_path,
    )

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([source_url])
    except Exception as exc:
        raise RuntimeError(
            f"Could not download YouTube video ({exc}). "
            "Make sure the video is public and not age/region restricted."
        ) from exc

    return _locate_downloaded_file(dest_path)


def download_youtube_clip_segment(
    source_url: str,
    dest_path: Path,
    settings: Settings,
    start_time: float,
    end_time: float,
    max_height: int = 720,
    pad_seconds: float = 2.0,
) -> Tuple[Path, float]:
    """
    Fast clip-only download: fetches ONLY [start_time - pad, end_time + pad]
    via yt-dlp `download_ranges` instead of downloading a full 1-hour video.

    Returns (local_mp4_path, segment_start_offset_seconds) so FFmpeg/reframe
    can index relative to the trimmed segment.
    """
    try:
        import yt_dlp
        from yt_dlp.utils import download_range_func
    except ImportError as exc:
        raise RuntimeError(
            "yt-dlp is not installed in the worker environment."
        ) from exc

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    outtmpl = str(dest_path.with_suffix("")) + ".%(ext)s"

    seg_start = max(0.0, float(start_time) - pad_seconds)
    seg_end = max(seg_start + 1.0, float(end_time) + pad_seconds)

    ydl_opts: Dict[str, Any] = {
        "format": _build_format_selector(max_height),
        "merge_output_format": "mp4",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 30,
        "retries": 3,
        "concurrent_fragment_downloads": 8,
        "ffmpeg_location": ffmpeg_bin,
        "download_ranges": download_range_func(None, [(seg_start, seg_end)]),
        # Exact cut alignment prevents 0.5-3s keyframe offset between audio and captions
        "force_keyframes_at_cuts": True,
    }

    logger.info(
        "Fast-downloading YouTube clip segment [%.1fs-%.1fs] (<=%dp) -> %s",
        seg_start,
        seg_end,
        max_height,
        dest_path.name,
    )

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        ydl.download([source_url])

    resolved = _locate_downloaded_file(dest_path)
    return resolved, seg_start
