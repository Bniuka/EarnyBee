from __future__ import annotations

import base64
import logging
import os
import shutil
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

from app.config import Settings
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary

logger = logging.getLogger(__name__)


def _resolve_ytdlp_cookiefile(settings: Settings) -> Optional[str]:
    """
    Resolves a Netscape-format cookies.txt file for yt-dlp authentication:
      1. `YTDLP_COOKIES_FILE` if pointing to an existing non-empty file.
      2. `YTDLP_COOKIES_B64` (base64-encoded cookies.txt, convenient for Railway/Render),
         decoded once into `<temp_dir>/_ytdlp_cookies.txt`.
    """
    if settings.ytdlp_cookies_file:
        p = Path(settings.ytdlp_cookies_file).expanduser()
        if p.is_file() and p.stat().st_size > 0:
            return str(p)
        logger.warning("YTDLP_COOKIES_FILE is set but missing/empty: %s", p)

    raw_b64 = (settings.ytdlp_cookies_b64 or "").strip()
    if raw_b64:
        try:
            decoded = base64.b64decode("".join(raw_b64.split()))
        except Exception as exc:
            logger.warning("Failed to base64-decode YTDLP_COOKIES_B64: %s", exc)
            return None
        if not decoded:
            return None
        cookie_path = settings.resolve_temp_dir() / "_ytdlp_cookies.txt"
        if not cookie_path.exists() or cookie_path.read_bytes() != decoded:
            cookie_path.write_bytes(decoded)
            try:
                os.chmod(cookie_path, 0o600)
            except OSError:
                pass
            logger.info("Wrote decoded yt-dlp cookies file to %s", cookie_path)
        return str(cookie_path)

    return None


def _ensure_ytdlp_ffmpeg_location(settings: Settings) -> str:
    """
    yt-dlp requires the binary inside `ffmpeg_location` to literally be named
    `ffmpeg.exe` (Windows) or `ffmpeg` (POSIX). `imageio-ffmpeg` ships a
    versioned filename like `ffmpeg-win-x86_64-v9.0.2.exe`, which causes
    yt-dlp to abort `download_ranges` with "ffmpeg is not installed".
    This creates a tiny cached `ffmpeg.exe` copy once inside `.worker_tmp/_bin`.
    """
    ffmpeg_bin = Path(resolve_ffmpeg_binary(settings))
    expected_name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
    if ffmpeg_bin.name.lower() == expected_name:
        return str(ffmpeg_bin.parent)

    shim_dir = settings.resolve_temp_dir() / "_bin"
    shim_dir.mkdir(parents=True, exist_ok=True)
    shim_exe = shim_dir / expected_name

    if not shim_exe.exists() or shim_exe.stat().st_size != ffmpeg_bin.stat().st_size:
        shutil.copy2(ffmpeg_bin, shim_exe)
        logger.info("Created yt-dlp ffmpeg shim at %s", shim_exe)

    # yt-dlp's FFmpegFD.available() checks PATH directly, not only ffmpeg_location
    shim_str = str(shim_dir)
    current_path = os.environ.get("PATH", "")
    if shim_str not in current_path.split(os.pathsep):
        os.environ["PATH"] = f"{shim_str}{os.pathsep}{current_path}"

    return shim_str


def _build_format_selector(max_height: int, video_only: bool = False) -> str:
    h = max(360, int(max_height))
    if video_only:
        return (
            f"bestvideo[height<={h}][ext=mp4]/"
            f"bestvideo[height<={h}]/"
            f"best[height<={h}][ext=mp4]/best[height<={h}]/best"
        )
    return (
        f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={h}]+bestaudio/"
        f"best[height<={h}][ext=mp4]/best[height<={h}]/"
        f"bestvideo+bestaudio/best"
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
    video_only: bool = False,
) -> Path:
    """
    Download a YouTube video stream to `dest_path` (MP4, capped at `max_height`)
    using yt-dlp with 8 concurrent fragment downloads + resolved FFmpeg binary.
    When `video_only=True` (used for music-only Viral Montages), skips downloading
    and remuxing audio tracks for significantly faster fetches.
    """
    try:
        import yt_dlp
    except ImportError as exc:
        raise RuntimeError(
            "yt-dlp is not installed in the worker environment. "
            "Run `pip install yt-dlp` inside worker/.venv."
        ) from exc

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg_loc = _ensure_ytdlp_ffmpeg_location(settings)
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
        "format": _build_format_selector(max_height, video_only=video_only),
        "merge_output_format": "mp4",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": False,
        "socket_timeout": 25,
        "retries": 2,
        "concurrent_fragment_downloads": 8,
        "http_chunk_size": 10 * 1024 * 1024,
        "js_runtimes": {"deno": {}, "node": {}},
        "remote_components": ["ejs:github"],
        "ffmpeg_location": ffmpeg_loc,
        "progress_hooks": [_hook],
    }
    cookiefile = _resolve_ytdlp_cookiefile(settings)
    if cookiefile:
        ydl_opts["cookiefile"] = cookiefile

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
    ffmpeg_loc = _ensure_ytdlp_ffmpeg_location(settings)
    outtmpl = str(dest_path.with_suffix("")) + ".%(ext)s"

    seg_start = max(0.0, float(start_time) - pad_seconds)
    seg_end = max(seg_start + 1.0, float(end_time) + pad_seconds)

    ydl_opts: Dict[str, Any] = {
        "format": _build_format_selector(max_height),
        "merge_output_format": "mp4",
        "outtmpl": outtmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": False,
        "socket_timeout": 30,
        "retries": 3,
        "concurrent_fragment_downloads": 8,
        "js_runtimes": {"deno": {}, "node": {}},
        "remote_components": ["ejs:github"],
        "ffmpeg_location": ffmpeg_loc,
        "download_ranges": download_range_func(None, [(seg_start, seg_end)]),
        # Stream-copy range download avoids FFmpeg re-encode errors over live HTTPS streams
        "force_keyframes_at_cuts": False,
    }
    cookiefile = _resolve_ytdlp_cookiefile(settings)
    if cookiefile:
        ydl_opts["cookiefile"] = cookiefile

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
