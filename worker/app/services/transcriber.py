from __future__ import annotations

import logging
import re
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx

from app.config import Settings
from app.services.ffmpeg_renderer import extract_audio_for_whisper, resolve_ffmpeg_binary

logger = logging.getLogger(__name__)

GROQ_TRANSCRIPTION_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
# Keep chunks <= 8 minutes (480s) so every single request stays safely below
# Groq free-tier's 1,800 seconds-of-audio-per-hour (ASPH) limit AND 25 MB upload limit.
CHUNK_SEGMENT_SECONDS = 480.0
# Cap total audio transcribed via Groq free-tier in one job to 25 minutes (1,500s < 1,800s ASPH)
MAX_GROQ_JOB_AUDIO_SECONDS = 1500.0

TWITCH_PUBLIC_GQL_ENDPOINT = "https://gql.twitch.tv/gql"
TWITCH_PUBLIC_WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko"
TWITCH_HYPE_KEYWORDS = (
    "clip",
    "lol",
    "lmao",
    "omg",
    "wtf",
    "insane",
    "crazy",
    "clutch",
    "kekw",
    "lul",
    "no way",
    "holy",
    "dub",
    "win",
    "gg",
    "bro",
    "w ",
    "www",
    "pog",
    "goat",
)


class GroqAudioQuotaError(RuntimeError):
    """Raised when Groq Whisper rejects audio due to 413 ASPH or 429 rate-limit quota."""


def _candidate_groq_models(settings: Settings) -> List[str]:
    models: List[str] = []
    for m in (
        settings.groq_whisper_model,
        "whisper-large-v3-turbo",
        "whisper-large-v3",
    ):
        clean = (m or "").strip()
        if clean and clean not in models:
            models.append(clean)
    return models


def _transcribe_single_audio_file(
    audio_path: Path,
    settings: Settings,
    language: Optional[str] = None,
    time_offset: float = 0.0,
) -> List[Dict[str, Any]]:
    size_mb = audio_path.stat().st_size / (1024 * 1024)
    headers = {"Authorization": f"Bearer {settings.groq_api_key.strip()}"}

    last_quota_err: Optional[str] = None
    last_err: Optional[str] = None
    resp: Optional[httpx.Response] = None

    for model_name in _candidate_groq_models(settings):
        logger.info(
            "Sending %.2f MB audio to Groq Whisper (%s, offset=%.1fs)...",
            size_mb,
            model_name,
            time_offset,
        )
        form_data: Dict[str, Any] = {
            "model": model_name,
            "response_format": "verbose_json",
            "timestamp_granularities[]": ["word", "segment"],
        }
        if language and len(language.strip()) == 2:
            form_data["language"] = language.strip().lower()

        with audio_path.open("rb") as f:
            files = {"file": (audio_path.name, f, "audio/mpeg")}
            with httpx.Client(timeout=180.0) as client:
                r = client.post(
                    GROQ_TRANSCRIPTION_URL,
                    headers=headers,
                    data=form_data,
                    files=files,
                )

        if r.status_code == 200:
            resp = r
            break

        err_snippet = r.text[:300]
        if r.status_code in (413, 429):
            last_quota_err = f"Groq Whisper ({model_name}) HTTP {r.status_code}: {err_snippet}"
            logger.warning("%s — rotating to next Whisper model.", last_quota_err)
            continue

        last_err = f"Groq Whisper API failed (HTTP {r.status_code}): {err_snippet}"
        logger.warning("%s", last_err)

    if resp is None:
        if last_quota_err:
            raise GroqAudioQuotaError(
                "AI speech transcription hit Groq's hourly audio limit. "
                "Please wait a few minutes and retry, or try a shorter clip window."
            )
        raise RuntimeError(last_err or "Groq Whisper API failed.")

    payload = resp.json()
    raw_segments = payload.get("segments") or []
    raw_words = payload.get("words") or []

    normalized: List[Dict[str, Any]] = []
    for seg in raw_segments:
        raw_s = float(seg.get("start", 0.0))
        raw_e = float(seg.get("end", raw_s))
        s_start = round(raw_s + time_offset, 3)
        s_end = round(raw_e + time_offset, 3)
        text = str(seg.get("text", "")).strip()
        if not text:
            continue

        seg_words = [
            {
                "word": str(w.get("word", "")).strip(),
                "start": round(float(w.get("start", raw_s)) + time_offset, 3),
                "end": round(float(w.get("end", raw_e)) + time_offset, 3),
            }
            for w in raw_words
            if str(w.get("word", "")).strip()
            and float(w.get("start", -1)) >= raw_s - 0.15
            and float(w.get("end", 1e9)) <= raw_e + 0.15
        ]

        entry: Dict[str, Any] = {
            "text": text,
            "start": s_start,
            "end": max(s_end, s_start + 0.1),
        }
        if seg_words:
            entry["words"] = seg_words
        normalized.append(entry)

    if not normalized and raw_words:
        full_text = " ".join(str(w.get("word", "")).strip() for w in raw_words).strip()
        normalized.append(
            {
                "text": full_text,
                "start": round(float(raw_words[0].get("start", 0.0)) + time_offset, 3),
                "end": round(float(raw_words[-1].get("end", 1.0)) + time_offset, 3),
                "words": [
                    {
                        "word": str(w.get("word", "")).strip(),
                        "start": round(float(w.get("start", 0.0)) + time_offset, 3),
                        "end": round(float(w.get("end", 0.1)) + time_offset, 3),
                    }
                    for w in raw_words
                    if str(w.get("word", "")).strip()
                ],
            }
        )

    return normalized


def _probe_audio_duration(audio_path: Path, settings: Settings) -> float:
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    cmd = [ffmpeg_bin, "-i", str(audio_path)]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", res.stderr or "")
    if not m:
        return 0.0
    return int(m.group(1)) * 3600.0 + int(m.group(2)) * 60.0 + float(m.group(3))


def transcribe_with_groq_whisper(
    source_video: Path,
    work_dir: Path,
    settings: Settings,
    language: Optional[str] = None,
    start_time: Optional[float] = None,
    end_time: Optional[float] = None,
    audio_stem: Optional[str] = None,
    base_time_offset: float = 0.0,
) -> List[Dict[str, Any]]:
    """
    Transcribes a video (or a specific clip slice [start_time, end_time]) via
    Groq's Whisper API with BOTH segment-level and word-level timestamps
    (`timestamp_granularities[] = segment, word`).
    Automatically splits audio longer than 8 minutes (480s) or >18 MB into
    8-minute MP3 chunks, rotates Whisper models on 413/429 ASPH limits, and
    returns segments already collected if quota is reached mid-stream.
    """
    if not settings.groq_api_key.strip():
        raise RuntimeError(
            "GROQ_API_KEY is not configured. Add it to worker/.env to enable Whisper/Groq transcription."
        )

    stem = audio_stem or source_video.stem
    audio_path = work_dir / f"{stem}_whisper.mp3"
    extract_audio_for_whisper(
        source_video,
        audio_path,
        settings,
        start_time=start_time,
        end_time=end_time,
    )

    size_mb = audio_path.stat().st_size / (1024 * 1024)
    audio_dur = _probe_audio_duration(audio_path, settings)

    # Single request ONLY when both file size AND duration are safely below Groq ASPH limits
    if size_mb <= 18.0 and (audio_dur <= 0.0 or audio_dur <= CHUNK_SEGMENT_SECONDS + 30.0):
        return _transcribe_single_audio_file(
            audio_path,
            settings=settings,
            language=language,
            time_offset=base_time_offset,
        )

    # Split into 8-minute (480s) MP3 chunks (~2.5 MB each, safely below 1,800s ASPH)
    logger.info(
        "Audio is %.1f MB / %.0fs; splitting into %.0fs chunks for Groq Whisper.",
        size_mb,
        audio_dur,
        CHUNK_SEGMENT_SECONDS,
    )
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    chunk_dir = work_dir / f"{stem}_whisper_chunks"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    chunk_pattern = str(chunk_dir / "chunk_%03d.mp3")
    cmd = [
        ffmpeg_bin,
        "-y",
        "-i",
        str(audio_path),
        "-f",
        "segment",
        "-segment_time",
        str(int(CHUNK_SEGMENT_SECONDS)),
        "-c",
        "copy",
        chunk_pattern,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Failed to split long audio for Whisper: {res.stderr[-300:]}")

    chunk_files = sorted(chunk_dir.glob("chunk_*.mp3"))
    if not chunk_files:
        raise RuntimeError("Audio chunking produced no chunk files for Groq Whisper.")

    # If the local file has > 3 chunks (>24 min), select evenly spread chunks up to 3 chunks (24 min)
    # so we never blow Groq's 1,800s/hr ASPH cap while still covering beginning, middle, and end.
    max_chunks = max(1, int(MAX_GROQ_JOB_AUDIO_SECONDS // CHUNK_SEGMENT_SECONDS))
    if len(chunk_files) > max_chunks:
        step = (len(chunk_files) - 1) / max(1, max_chunks - 1)
        picked_indices = sorted({int(round(i * step)) for i in range(max_chunks)})
        selected_chunks = [(idx, chunk_files[idx]) for idx in picked_indices]
    else:
        selected_chunks = list(enumerate(chunk_files))

    merged: List[Dict[str, Any]] = []
    for chunk_idx, chunk_path in selected_chunks:
        if chunk_path.stat().st_size <= 0:
            continue
        offset = base_time_offset + chunk_idx * CHUNK_SEGMENT_SECONDS
        try:
            merged.extend(
                _transcribe_single_audio_file(
                    chunk_path,
                    settings=settings,
                    language=language,
                    time_offset=offset,
                )
            )
        except GroqAudioQuotaError:
            if len(merged) >= 10:
                logger.warning(
                    "Groq Whisper hit hourly quota on chunk %d; returning %d already-transcribed segments.",
                    chunk_idx,
                    len(merged),
                )
                break
            raise

    return merged


def select_highlight_windows(
    duration_seconds: float,
    probes: List[Tuple[float, float]],
    window_count: int = 5,
    window_seconds: float = 270.0,
) -> List[Tuple[float, float]]:
    """
    Selects up to `window_count` non-overlapping `(start_sec, end_sec)` highlight windows
    from `(offset_sec, score)` probes, filling any remaining slots evenly across the video.
    """
    dur = max(1.0, float(duration_seconds))
    win_len = min(dur, max(60.0, float(window_seconds)))
    count = max(1, int(window_count))

    if dur <= win_len:
        return [(0.0, dur)]

    chosen: List[Tuple[float, float]] = []
    for offset_sec, score in sorted(probes, key=lambda x: x[1], reverse=True):
        if len(chosen) >= count:
            break
        if score <= 0:
            continue
        start_s = max(0.0, offset_sec - win_len / 2.0)
        end_s = min(dur, start_s + win_len)
        start_s = max(0.0, end_s - win_len)
        if not any(start_s < e and end_s > s for s, e in chosen):
            chosen.append((round(start_s, 1), round(end_s, 1)))

    if len(chosen) < count:
        stride = dur / (count + 1)
        for i in range(1, count + 1):
            if len(chosen) >= count:
                break
            center = stride * i
            start_s = max(0.0, center - win_len / 2.0)
            end_s = min(dur, start_s + win_len)
            start_s = max(0.0, end_s - win_len)
            if not any(start_s < e and end_s > s for s, e in chosen):
                chosen.append((round(start_s, 1), round(end_s, 1)))

    chosen.sort(key=lambda w: w[0])
    return chosen


def detect_twitch_hype_windows(
    vod_id: str,
    duration_seconds: float,
    window_count: int = 5,
    window_seconds: float = 270.0,
) -> List[Tuple[float, float]]:
    """
    Free (~1s) batched Twitch GQL chat-replay probe across 24 points of a VOD
    to pinpoint the top hype windows for fast windowed Groq Whisper transcription.
    """
    probe_count = 24
    query = (
        "query($id: ID!, $offset: Int) { "
        "video(id: $id) { comments(contentOffsetSeconds: $offset) { "
        "edges { node { contentOffsetSeconds message { fragments { text } } } } } } }"
    )
    batch = [
        {
            "query": query,
            "variables": {
                "id": str(vod_id),
                "offset": max(30, int(duration_seconds * (i + 0.5) / probe_count)),
            },
        }
        for i in range(probe_count)
    ]

    probes: List[Tuple[float, float]] = []
    try:
        with httpx.Client(timeout=12.0) as client:
            res = client.post(
                TWITCH_PUBLIC_GQL_ENDPOINT,
                headers={
                    "Client-ID": TWITCH_PUBLIC_WEB_CLIENT_ID,
                    "Content-Type": "application/json",
                },
                json=batch,
            )
        if res.status_code == 200:
            items = res.json()
            if isinstance(items, list):
                for item in items:
                    edges = (
                        ((item.get("data") or {}).get("video") or {}).get("comments") or {}
                    ).get("edges") or []
                    if len(edges) < 2:
                        continue
                    t0 = float(edges[0]["node"]["contentOffsetSeconds"])
                    t1 = float(edges[-1]["node"]["contentOffsetSeconds"])
                    span = max(1.0, t1 - t0)
                    rate = len(edges) / span
                    hype_hits = 0
                    for edge in edges:
                        frags = (edge["node"].get("message") or {}).get("fragments") or []
                        txt = " ".join(str(f.get("text") or "") for f in frags).lower()
                        if any(kw in txt for kw in TWITCH_HYPE_KEYWORDS):
                            hype_hits += 1
                    score = rate * (1.0 + hype_hits / max(1, len(edges)))
                    probes.append(((t0 + t1) / 2.0, score))
    except Exception as exc:
        logger.warning("Twitch GQL hype scan failed (%s); using evenly spaced windows.", exc)

    return select_highlight_windows(
        duration_seconds=duration_seconds,
        probes=probes,
        window_count=window_count,
        window_seconds=window_seconds,
    )


def transcribe_long_remote_windows(
    source_url: str,
    source_type: str,
    video_id: Optional[str],
    duration_seconds: float,
    work_dir: Path,
    settings: Settings,
    language: Optional[str] = None,
    progress_callback: Optional[Callable[[int], None]] = None,
) -> List[Dict[str, Any]]:
    """
    Fast, quota-safe transcription for long remote Twitch/YouTube VODs (>25 min):
      1. Picks 5 top 4.5-minute highlight windows (~22.5 min total = 1,350s < 1,800s Groq ASPH)
         using Twitch chat hype spikes (or evenly spaced windows for YouTube/quiet streams).
      2. Range-downloads ONLY those 5 short windows via yt-dlp (`download_youtube_clip_segment`)
         instead of downloading a multi-gigabyte 10-hour VOD.
      3. Transcribes each window via Groq Whisper and shifts timestamps to absolute VOD time.
    """
    from app.services.youtube_downloader import download_youtube_clip_segment

    vod_id_clean = (video_id or "").strip()
    if not vod_id_clean and source_type == "twitch":
        m = re.search(r"twitch\.tv/videos/(\d+)", source_url)
        if m:
            vod_id_clean = m.group(1)

    if source_type == "twitch" and vod_id_clean and vod_id_clean.isdigit():
        windows = detect_twitch_hype_windows(
            vod_id=vod_id_clean,
            duration_seconds=duration_seconds,
            window_count=5,
            window_seconds=270.0,
        )
    else:
        windows = select_highlight_windows(
            duration_seconds=duration_seconds,
            probes=[],
            window_count=5,
            window_seconds=270.0,
        )

    logger.info(
        "Long %s VOD (%.0fs): transcribing %d highlight windows: %s",
        source_type,
        duration_seconds,
        len(windows),
        [(int(s), int(e)) for s, e in windows],
    )

    merged: List[Dict[str, Any]] = []
    for idx, (win_start, win_end) in enumerate(windows):
        seg_dest = work_dir / f"tx_win_{idx:02d}.mp4"
        try:
            seg_path, seg_offset = download_youtube_clip_segment(
                source_url=source_url,
                dest_path=seg_dest,
                settings=settings,
                start_time=win_start,
                end_time=win_end,
                max_height=360,
                pad_seconds=0.5,
            )
            win_segments = transcribe_with_groq_whisper(
                source_video=seg_path,
                work_dir=work_dir,
                settings=settings,
                language=language,
                audio_stem=f"tx_win_{idx:02d}",
                base_time_offset=seg_offset,
            )
            merged.extend(win_segments)
        except GroqAudioQuotaError:
            if len(merged) >= 10:
                logger.warning(
                    "Groq quota hit on highlight window %d/%d; continuing with %d segments.",
                    idx + 1,
                    len(windows),
                    len(merged),
                )
                break
            raise
        except Exception as exc:
            logger.warning(
                "Highlight window %d/%d [%.0fs-%.0fs] failed (%s); continuing.",
                idx + 1,
                len(windows),
                win_start,
                win_end,
                exc,
            )

        if progress_callback:
            pct = 15 + int(((idx + 1) / max(1, len(windows))) * 14)
            progress_callback(min(29, pct))

    if not merged:
        raise RuntimeError(
            "Could not transcribe any highlight windows from this long video. "
            "Please check that the video is public and has spoken audio."
        )

    merged.sort(key=lambda s: (float(s.get("start", 0.0)), float(s.get("end", 0.0))))
    return merged
