from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from app.config import Settings
from app.services.ffmpeg_renderer import extract_audio_for_whisper

logger = logging.getLogger(__name__)

GROQ_TRANSCRIPTION_URL = "https://api.groq.com/openai/v1/audio/transcriptions"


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
    Returns normalized transcript segments compatible with `public.transcripts.segments`:
      [{ text, start, end, words: [{ word, start, end }] }]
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

    # Groq audio upload limit is 25MB; warn clearly if file exceeds limit
    size_mb = audio_path.stat().st_size / (1024 * 1024)
    if size_mb > 24.5:
        raise RuntimeError(
            f"Extracted audio ({size_mb:.1f} MB) exceeds Groq's 25 MB single-request limit. "
            "Chunked audio transcription is needed for videos over ~65 minutes."
        )

    logger.info(
        "Sending %.2f MB audio to Groq Whisper (%s)...",
        size_mb,
        settings.groq_whisper_model,
    )

    headers = {"Authorization": f"Bearer {settings.groq_api_key.strip()}"}
    form_data: List[tuple[str, str]] = [
        ("model", settings.groq_whisper_model),
        ("response_format", "verbose_json"),
        ("timestamp_granularities[]", "word"),
        ("timestamp_granularities[]", "segment"),
    ]
    if language and len(language.strip()) == 2:
        form_data.append(("language", language.strip().lower()))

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

    # Map words into their enclosing segments so both sentence & word timestamps are preserved
    normalized: List[Dict[str, Any]] = []
    for seg in raw_segments:
        s_start = round(float(seg.get("start", 0.0)), 3)
        s_end = round(float(seg.get("end", s_start)), 3)
        text = str(seg.get("text", "")).strip()
        if not text:
            continue

        seg_words = [
            {
                "word": str(w.get("word", "")).strip(),
                "start": round(float(w.get("start", s_start)), 3),
                "end": round(float(w.get("end", s_end)), 3),
            }
            for w in raw_words
            if str(w.get("word", "")).strip()
            and float(w.get("start", -1)) >= s_start - 0.15
            and float(w.get("end", 1e9)) <= s_end + 0.15
        ]

        entry: Dict[str, Any] = {
            "text": text,
            "start": s_start,
            "end": max(s_end, s_start + 0.1),
        }
        if seg_words:
            entry["words"] = seg_words
        normalized.append(entry)

    # Fallback if verbose_json returned words without segments
    if not normalized and raw_words:
        full_text = " ".join(str(w.get("word", "")).strip() for w in raw_words).strip()
        normalized.append(
            {
                "text": full_text,
                "start": round(float(raw_words[0].get("start", 0.0)), 3),
                "end": round(float(raw_words[-1].get("end", 1.0)), 3),
                "words": [
                    {
                        "word": str(w.get("word", "")).strip(),
                        "start": round(float(w.get("start", 0.0)), 3),
                        "end": round(float(w.get("end", 0.1)), 3),
                    }
                    for w in raw_words
                    if str(w.get("word", "")).strip()
                ],
            }
        )

    return normalized
