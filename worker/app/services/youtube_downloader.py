from __future__ import annotations

import base64
from dataclasses import dataclass, field
import logging
import os
import shutil
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.config import Settings
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary

logger = logging.getLogger(__name__)
_SHIM_LOCK = threading.Lock()


@dataclass
class YoutubeStreamInfo:
    video_id: str
    source_url: str
    title: str
    duration_seconds: float
    width: int
    height: int
    fps: float
    video_stream_url: Optional[str] = None
    audio_stream_url: Optional[str] = None
    user_agent: str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    storyboard: Optional[Dict[str, Any]] = None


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
    with _SHIM_LOCK:
        shim_dir.mkdir(parents=True, exist_ok=True)
        shim_exe = shim_dir / expected_name

        if not shim_exe.exists() or shim_exe.stat().st_size != ffmpeg_bin.stat().st_size:
            tmp_exe = shim_dir / f".{expected_name}.{os.getpid()}.tmp"
            shutil.copy2(ffmpeg_bin, tmp_exe)
            tmp_exe.replace(shim_exe)
            logger.info("Created yt-dlp ffmpeg shim at %s", shim_exe)

        # yt-dlp's FFmpegFD.available() checks PATH directly, not only ffmpeg_location
        shim_str = str(shim_dir)
        current_path = os.environ.get("PATH", "")
        if shim_str not in current_path.split(os.pathsep):
            os.environ["PATH"] = f"{shim_str}{os.pathsep}{current_path}"

    return shim_str


def _build_format_selector(
    max_height: int,
    video_only: bool = False,
    audio_only: bool = False,
) -> str:
    if audio_only:
        return (
            "bestaudio[ext=m4a]/"
            "bestaudio[format_id*=Audio_Only]/"
            "bestaudio/"
            "best[height<=360][ext=mp4]/best[height<=360]/best"
        )
    h = max(360, int(max_height))
    if video_only:
        # Strictly prefer direct HTTPS H.264 MP4 (never slow fragmented m3u8_native or slow-decode AV1)
        # and avoid Twitch vertical portrait-* clip variants when landscape is available.
        return (
            f"bestvideo[height<={h}][ext=mp4][protocol=https][vcodec^=avc1]/"
            f"bestvideo[height<={h}][ext=mp4][protocol=https]/"
            f"bestvideo[height<={h}][protocol=https]/"
            f"best[height<={h}][ext=mp4][protocol=https][format_id!*=portrait]/"
            f"best[height<={h}][ext=mp4][protocol=https]/"
            f"bestvideo[height<={h}][ext=mp4]/"
            f"best[height<={h}][ext=mp4][format_id!*=portrait]/"
            f"best[height<={h}]/best"
        )
    return (
        f"bestvideo[height<={h}][ext=mp4][protocol=https][vcodec^=avc1]+bestaudio[ext=m4a][protocol=https]/"
        f"bestvideo[height<={h}][ext=mp4][protocol=https]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={h}]+bestaudio/"
        f"best[height<={h}][ext=mp4][format_id!*=portrait]/"
        f"best[height<={h}][ext=mp4]/best[height<={h}]/"
        f"bestvideo+bestaudio/best"
    )


def extract_youtube_montage_info(
    source_url: str,
    settings: Settings,
    max_height: int = 720,
    need_audio: bool = False,
) -> YoutubeStreamInfo:
    """
    Fast metadata-only yt-dlp probe (~4-8s, zero video download!).
    Returns direct range-seekable HTTPS H.264 stream URL + YouTube storyboard
    sprite sheets (`sb0`/`sb1`) so Viral Montage can scan 42-minute videos in
    ~2 seconds and fetch ONLY the exact ~1.6s selected clips (~10 MB instead of 750 MB).
    """
    try:
        import yt_dlp
    except ImportError as exc:
        raise RuntimeError("yt-dlp is not installed in the worker environment.") from exc

    ffmpeg_loc = _ensure_ytdlp_ffmpeg_location(settings)
    ydl_opts: Dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 15,
        "retries": 1,
        "js_runtimes": {"deno": {}, "node": {}},
        "remote_components": ["ejs:github"],
        "ffmpeg_location": ffmpeg_loc,
    }
    cookiefile = _resolve_ytdlp_cookiefile(settings)
    if cookiefile:
        ydl_opts["cookiefile"] = cookiefile

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(source_url, download=False)

    if not isinstance(info, dict):
        raise RuntimeError(f"Could not inspect YouTube video: {source_url}")

    fmts = info.get("formats") or []
    h_cap = max(360, int(max_height))

    def _is_not_portrait_variant(fmt: Dict[str, Any]) -> bool:
        return "portrait" not in str(fmt.get("format_id") or "").lower()

    def _pick_video_stream() -> Optional[Dict[str, Any]]:
        # Priority 1: Direct HTTPS H.264 MP4 <= h_cap (fastest HTTP-range seek & H.264 decode!)
        p1 = [
            f for f in fmts
            if f.get("url")
            and f.get("protocol") == "https"
            and f.get("ext") == "mp4"
            and str(f.get("vcodec") or "").startswith("avc1")
            and 0 < int(f.get("height") or 0) <= h_cap
        ]
        if p1:
            p1.sort(key=lambda f: (_is_not_portrait_variant(f), int(f.get("height") or 0), -(int(f.get("fps") or 30) > 35)), reverse=True)
            return p1[0]
        # Priority 2: Any direct HTTPS video stream <= h_cap (also covers Twitch clips whose vcodec is None)
        p2 = [
            f for f in fmts
            if f.get("url")
            and f.get("protocol") == "https"
            and f.get("vcodec") != "none"
            and 0 < int(f.get("height") or 0) <= h_cap
        ]
        if p2:
            p2.sort(key=lambda f: (_is_not_portrait_variant(f), int(f.get("height") or 0)), reverse=True)
            return p2[0]
        # Priority 3: HLS (m3u8_native/m3u8) video stream <= h_cap (Twitch VODs & YouTube HLS;
        # FFmpeg -ss/-t jumps straight to the target 2s HLS segment without full download!)
        p3 = [
            f for f in fmts
            if f.get("url")
            and f.get("protocol") in ("m3u8_native", "m3u8")
            and f.get("vcodec") != "none"
            and 0 < int(f.get("height") or 0) <= h_cap
        ]
        if p3:
            p3.sort(
                key=lambda f: (
                    _is_not_portrait_variant(f),
                    str(f.get("vcodec") or "").startswith("avc1"),
                    int(f.get("height") or 0),
                ),
                reverse=True,
            )
            return p3[0]
        return None

    best_v = _pick_video_stream()
    best_a: Optional[Dict[str, Any]] = None
    if need_audio:
        a_cands = [
            f for f in fmts
            if f.get("url")
            and f.get("protocol") in ("https", "m3u8_native", "m3u8")
            and f.get("acodec") not in (None, "none")
            and f.get("vcodec") in (None, "none")
        ]
        if a_cands:
            a_cands.sort(
                key=lambda f: (
                    f.get("protocol") == "https",
                    f.get("ext") == "m4a",
                    float(f.get("abr") or 0.0),
                ),
                reverse=True,
            )
            best_a = a_cands[0]

    # Pick highest-resolution storyboard sprite sheet (usually sb0 = 320x180 or sb1 = 160x90)
    sb_cands = [
        f for f in fmts
        if f.get("ext") == "mhtml"
        and isinstance(f.get("fragments"), list)
        and len(f.get("fragments") or []) > 0
        and int(f.get("rows") or 0) > 0
        and int(f.get("columns") or 0) > 0
    ]
    storyboard: Optional[Dict[str, Any]] = None
    if sb_cands:
        best_sb = max(sb_cands, key=lambda s: int(s.get("width") or 0) * int(s.get("height") or 0))
        storyboard = {
            "width": int(best_sb.get("width") or 160),
            "height": int(best_sb.get("height") or 90),
            "rows": int(best_sb.get("rows") or 5),
            "columns": int(best_sb.get("columns") or 5),
            "fragments": [
                {
                    "url": str(fr.get("url") or ""),
                    "duration": float(fr.get("duration") or 0.0),
                }
                for fr in (best_sb.get("fragments") or [])
                if fr.get("url")
            ],
        }

    headers = (best_v.get("http_headers") if best_v else None) or info.get("http_headers") or {}
    ua = str(headers.get("User-Agent") or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")

    return YoutubeStreamInfo(
        video_id=str(info.get("id") or ""),
        source_url=source_url,
        title=str(info.get("title") or source_url),
        duration_seconds=float(info.get("duration") or 0.0),
        width=int((best_v.get("width") if best_v else None) or info.get("width") or 1280),
        height=int((best_v.get("height") if best_v else None) or info.get("height") or 720),
        fps=float((best_v.get("fps") if best_v else None) or info.get("fps") or 30.0),
        video_stream_url=str(best_v["url"]) if best_v and best_v.get("url") else None,
        audio_stream_url=str(best_a["url"]) if best_a and best_a.get("url") else None,
        user_agent=ua,
        storyboard=storyboard,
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
    audio_only: bool = False,
) -> Path:
    """
    Download a YouTube or Twitch video stream to `dest_path` (MP4, capped at `max_height`)
    using yt-dlp with 8 concurrent fragment downloads + resolved FFmpeg binary.
    When `video_only=True` (used for music-only Viral Montages), skips downloading
    and remuxing audio tracks for significantly faster fetches.
    When `audio_only=True` (used for Whisper transcription), downloads only the audio stream.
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
        "format": _build_format_selector(
            max_height, video_only=video_only, audio_only=audio_only
        ),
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
    if not audio_only:
        ydl_opts["merge_output_format"] = "mp4"
    cookiefile = _resolve_ytdlp_cookiefile(settings)
    if cookiefile:
        ydl_opts["cookiefile"] = cookiefile

    logger.info(
        "Downloading remote source (%s, 8 threads) %s -> %s",
        "audio-only" if audio_only else f"<={max_height}p",
        source_url,
        dest_path,
    )

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([source_url])
    except Exception as exc:
        raise RuntimeError(
            f"Could not download source video ({exc}). "
            "Make sure the video/VOD is public and not subscriber-only or region restricted."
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
