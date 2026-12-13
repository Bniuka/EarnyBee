from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

# Small initial delay (seconds) applied in FFmpeg so the voiceover doesn't start
# abruptly on frame 0 and stays aligned with Narrator captions.
NARRATOR_START_DELAY_SECONDS = 0.06

# Deep authoritative male neural voices (primary + fallbacks for all non-funny categories)
_ENGLISH_DEEP_MALE_VOICES: Sequence[Tuple[str, str, str]] = (
    ("en-US-ChristopherNeural", "+6%", "-8Hz"),
    ("en-US-BrianMultilingualNeural", "+5%", "-6Hz"),
    ("en-US-AndrewMultilingualNeural", "+5%", "-6Hz"),
)

# Casual, warm, upbeat normal-guy male neural voices (used ONLY for `funny` category clips)
_ENGLISH_FUNNY_MALE_VOICES: Sequence[Tuple[str, str, str]] = (
    ("en-US-BrianNeural", "+8%", "+3Hz"),
    ("en-US-AndrewNeural", "+8%", "+3Hz"),
    ("en-US-RogerNeural", "+6%", "+2Hz"),
)

_LANGUAGE_DEEP_MALE_VOICES: dict[str, Tuple[str, str, str]] = {
    "es": ("es-ES-AlvaroNeural", "+5%", "-6Hz"),
    "fr": ("fr-FR-HenriNeural", "+5%", "-6Hz"),
    "de": ("de-DE-ConradNeural", "+5%", "-6Hz"),
    "hi": ("hi-IN-MadhurNeural", "+5%", "-6Hz"),
    "pt": ("pt-BR-AntonioNeural", "+5%", "-6Hz"),
    "ar": ("ar-SA-HamedNeural", "+4%", "-6Hz"),
    "ja": ("ja-JP-KeitaNeural", "+4%", "-5Hz"),
    "ko": ("ko-KR-InJoonNeural", "+4%", "-5Hz"),
    "it": ("it-IT-DiegoNeural", "+5%", "-6Hz"),
}

_LANGUAGE_FUNNY_MALE_VOICES: dict[str, Tuple[str, str, str]] = {
    "es": ("es-ES-AlvaroNeural", "+8%", "+3Hz"),
    "fr": ("fr-FR-HenriNeural", "+8%", "+3Hz"),
    "de": ("de-DE-ConradNeural", "+8%", "+3Hz"),
    "hi": ("hi-IN-MadhurNeural", "+8%", "+3Hz"),
    "pt": ("pt-BR-AntonioNeural", "+8%", "+3Hz"),
    "ar": ("ar-SA-HamedNeural", "+7%", "+3Hz"),
    "ja": ("ja-JP-KeitaNeural", "+7%", "+3Hz"),
    "ko": ("ko-KR-InJoonNeural", "+7%", "+3Hz"),
    "it": ("it-IT-DiegoNeural", "+8%", "+3Hz"),
}


@dataclass
class HookVoiceoverResult:
    audio_path: Path
    duration_seconds: float
    # List of (word_text, start_sec, end_sec) in clip-relative seconds (already offset by start delay)
    words: List[Tuple[str, float, float]]
    voice_name: str = ""


def _is_funny_category(category: Optional[str]) -> bool:
    return (category or "").strip().lower() == "funny"


def _prepare_narrator_script(headline: str) -> str:
    """
    Cleans a viral headline so the neural narrator reads it naturally and punchily
    (removes emojis, hashtags, quotes, stray markdown).
    """
    text = (headline or "").strip()
    if not text:
        return ""
    # Strip emojis & non-BMP symbols that TTS engines sometimes read awkwardly
    text = re.sub(r"[\U00010000-\U0010FFFF]", "", text)
    text = re.sub(r"[#*_`~|]+", " ", text)
    text = text.strip(" \"'“”‘’")
    # Pronounce common shorthand naturally (e.g. "9-5" -> "9 to 5")
    text = re.sub(r"\b(\d+)\s*-\s*(\d+)\b", r"\1 to \2", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > 180:
        text = text[:177].rsplit(" ", 1)[0].rstrip(" ,;:-") + "."
    if text and text[-1] not in ".!?":
        text += "."
    return text


def _pick_voice_candidates(
    language: Optional[str],
    category: Optional[str] = None,
) -> List[Tuple[str, str, str]]:
    lang = (language or "en").strip().lower().split("-")[0]
    candidates: List[Tuple[str, str, str]] = []
    if _is_funny_category(category):
        if lang in _LANGUAGE_FUNNY_MALE_VOICES:
            candidates.append(_LANGUAGE_FUNNY_MALE_VOICES[lang])
            candidates.append(("en-US-BrianMultilingualNeural", "+8%", "+3Hz"))
        else:
            candidates.extend(_ENGLISH_FUNNY_MALE_VOICES)
        return candidates

    if lang in _LANGUAGE_DEEP_MALE_VOICES:
        candidates.append(_LANGUAGE_DEEP_MALE_VOICES[lang])
        candidates.append(("en-US-BrianMultilingualNeural", "+5%", "-6Hz"))
    else:
        candidates.extend(_ENGLISH_DEEP_MALE_VOICES)
    return candidates


async def _synthesize_edge_tts_async(
    script: str,
    output_path: Path,
    voice: str,
    rate: str,
    pitch: str,
) -> HookVoiceoverResult:
    import edge_tts

    output_path.parent.mkdir(parents=True, exist_ok=True)
    comm = edge_tts.Communicate(
        script,
        voice=voice,
        rate=rate,
        pitch=pitch,
        boundary="WordBoundary",
    )

    raw_words: List[Tuple[str, float, float]] = []
    audio_bytes = bytearray()

    async for chunk in comm.stream():
        ctype = chunk.get("type")
        if ctype == "audio":
            data = chunk.get("data")
            if data:
                audio_bytes.extend(data)
        elif ctype == "WordBoundary":
            w_text = str(chunk.get("text") or "").strip()
            offset_ticks = float(chunk.get("offset") or 0.0)
            dur_ticks = float(chunk.get("duration") or 0.0)
            if w_text:
                w_start = (offset_ticks / 1e7) + NARRATOR_START_DELAY_SECONDS
                w_end = w_start + max(0.08, dur_ticks / 1e7)
                raw_words.append((w_text, w_start, w_end))

    if not audio_bytes:
        raise RuntimeError(f"edge-tts returned empty audio for voice {voice}")

    output_path.write_bytes(bytes(audio_bytes))

    if raw_words:
        duration_sec = max(0.5, raw_words[-1][2] + 0.12)
    else:
        # Estimate duration if WordBoundary events weren't emitted (~2.6 words/sec)
        tokens = script.split()
        est_dur = max(1.2, len(tokens) / 2.6)
        step = est_dur / max(1, len(tokens))
        raw_words = [
            (
                tok,
                NARRATOR_START_DELAY_SECONDS + idx * step,
                NARRATOR_START_DELAY_SECONDS + (idx + 1) * step,
            )
            for idx, tok in enumerate(tokens)
        ]
        duration_sec = est_dur + NARRATOR_START_DELAY_SECONDS + 0.12

    return HookVoiceoverResult(
        audio_path=output_path,
        duration_seconds=duration_sec,
        words=raw_words,
        voice_name=voice,
    )


def synthesize_hook_voiceover(
    headline_text: str,
    output_path: Path,
    *,
    language: Optional[str] = "en",
    category: Optional[str] = None,
) -> Optional[HookVoiceoverResult]:
    """
    Synthesizes an AI narrator intro voiceover for `headline_text` using
    Microsoft Edge Neural TTS (`edge-tts`) with exact word-level timestamps.

    - For `funny` clips: uses a casual, warm, upbeat normal-guy male voice.
    - For all other categories: uses a deep authoritative male narrator voice.

    Fails gracefully (returns None) if TTS is unavailable so rendering never aborts.
    """
    script = _prepare_narrator_script(headline_text)
    if not script:
        return None

    try:
        import edge_tts  # noqa: F401
    except ImportError:
        logger.warning("edge-tts is not installed; skipping AI hook voiceover.")
        return None

    voice_style = "upbeat funny male" if _is_funny_category(category) else "deep male"

    for voice, rate, pitch in _pick_voice_candidates(language, category):
        try:
            result = asyncio.run(
                _synthesize_edge_tts_async(script, output_path, voice, rate, pitch)
            )
            logger.info(
                "Synthesized %s hook voiceover (%s, %.2fs, %d words): %s",
                voice_style,
                voice,
                result.duration_seconds,
                len(result.words),
                script,
            )
            return result
        except Exception as exc:
            logger.warning(
                "Hook voiceover synthesis failed with voice %s: %s",
                voice,
                exc,
            )

    logger.warning("All AI hook voiceover voices failed; continuing without voiceover.")
    return None
