from __future__ import annotations

import logging
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from app.config import Settings
from app.services.ffmpeg_renderer import extract_audio_for_whisper, resolve_ffmpeg_binary

logger = logging.getLogger(__name__)

GROQ_TRANSCRIPTION_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
CHUNK_SEGMENT_SECONDS = 2400.0  # 40-minute MP3 chunks (~12-14 MB each, safely below 25 MB)


def _transcribe_single_audio_file(
    audio_path: Path,
    settings: Settings,
    language: Optional[str] = None,
    time_offset: float = 0.0,
) -> List[Dict[str, Any]]:
    size_mb = audio_path.stat().st_size / (1024 * 1024)
    logger.info(
        "Sending %.2f MB audio to Groq Whisper (%s, offset=%.1fs)...",
        size_mb,
        settings.groq_whisper_model,
        time_offset,
    )

    headers = {"Authorization": f"Bearer {settings.groq_api_key.strip()}"}
    form_data: Dict[str, Any] = {
        "model": settings.groq_whisper_model,
        "response_format": "verbose_json",
        "timestamp_granularities[]": ["word", "segment"],
    }
    if language and len(language.strip()) == 2:
        form_data["language"] = language.strip().lower()

    with audio_path.open("rb") as f:
        files = {"file": (audio_path.name, f, "audio/mpeg")}
        with httpx.Client(timeout=180.0) as client:
            resp = client.post(
                GROQ_TRANSCRIPTION_URL,
                headers=headers,
                data=form_data,
                files=files,
            )

    if resp.status_code != 200:
        raise RuntimeError(
            f"Groq Whisper API failed (HTTP {resp.status_code}): {resp.text[:300]}"
        )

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


def transcribe_with_groq_whisper(
    source_video: Path,
    work_dir: Path,
    settings: Settings,
    language: Optional[str] = None,
    start_time: Optional[float] = None,
    end_time: Optional[float] = None,
    audio_stem: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Transcribes a video (or a specific clip slice [start_time, end_time]) via
    Groq's Whisper API with BOTH segment-level and word-level timestamps
    (`timestamp_granularities[] = segment, word`).
    Automatically splits long videos (>24.5 MB MP3, e.g. multi-hour Twitch VODs)
    into 40-minute MP3 chunks and offsets timestamps back to the full timeline.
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
    if size_mb <= 24.5:
        return _transcribe_single_audio_file(
            audio_path, settings=settings, language=language, time_offset=0.0
        )

    # Long video (e.g. 2-6h Twitch VOD): split MP3 into 40-minute chunks safely under 25 MB
    logger.info(
        "Extracted audio is %.1f MB (>24.5 MB); splitting into %.0fs chunks for Groq Whisper.",
        size_mb,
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

    merged: List[Dict[str, Any]] = []
    for idx, chunk_path in enumerate(chunk_files):
        if chunk_path.stat().st_size <= 0:
            continue
        offset = idx * CHUNK_SEGMENT_SECONDS
        merged.extend(
            _transcribe_single_audio_file(
                chunk_path, settings=settings, language=language, time_offset=offset
            )
        )
    return merged
