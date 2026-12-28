from __future__ import annotations

import logging
import os
import re
import shutil
import tempfile
import threading
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2

from app.config import Settings
from app.db.supabase_client import WorkerRepository
from app.services.audio_assets import (
    probe_audio_duration_seconds,
    resolve_clip_audio_bundle,
)
from app.services.captions import (
    extract_fallback_layout_mode,
    extract_fallback_music_volume,
    extract_fallback_smart_tracking,
    generate_animated_ass_subtitles,
    resolve_caption_style_and_position,
)
from app.services.ffmpeg_renderer import (
    EditorialMixRenderConfig,
    ViralProRenderConfig,
    render_vertical_clip,
)
from app.services.reframe import compute_9x16_reframe_plan
from app.services.transcriber import (
    transcribe_long_remote_windows,
    transcribe_with_groq_whisper,
)
from app.services.voiceover import (
    NARRATOR_START_DELAY_SECONDS,
    HookVoiceoverResult,
    synthesize_hook_voiceover,
)
from app.services.youtube_downloader import (
    download_youtube_clip_segment,
    download_youtube_video,
)
from app.services.viral_montage import (
    is_viral_montage_project,
    process_viral_montage_job,
)

logger = logging.getLogger(__name__)

ALLOWED_SOURCE_TYPES = ("youtube", "twitch", "google_drive", "upload")
ALLOWED_VIDEO_EXTENSIONS = (".mp4", ".mov", ".webm", ".mkv")
MAX_NORMAL_UPLOAD_DURATION_SECONDS = 600  # 10 minutes max for direct video uploads

# Tracks which music files were already used per project so clips in the same project
# get maximum variety (thread-safe across concurrent clip renders & follow-up jobs).
_PROJECT_MUSIC_USAGE: Dict[str, Dict[str, int]] = {}
_PROJECT_MUSIC_USAGE_LOCK = threading.Lock()


def _get_project_music_usage(project_id: str) -> Dict[str, int]:
    with _PROJECT_MUSIC_USAGE_LOCK:
        if len(_PROJECT_MUSIC_USAGE) > 200 and project_id not in _PROJECT_MUSIC_USAGE:
            oldest_key = next(iter(_PROJECT_MUSIC_USAGE))
            _PROJECT_MUSIC_USAGE.pop(oldest_key, None)
        return _PROJECT_MUSIC_USAGE.setdefault(project_id, {})


def _transcript_has_word_timestamps(segments: List[Dict[str, Any]], clip_start: float, clip_end: float) -> bool:
    """Returns True if transcript segments overlapping [clip_start, clip_end] already carry word-level timestamps."""
    word_count = 0
    for seg in segments:
        s = float(seg.get("start", 0.0))
        e = float(seg.get("end", s))
        if e <= clip_start or s >= clip_end:
            continue
        raw_words = seg.get("words")
        if isinstance(raw_words, list):
            word_count += len(raw_words)
            if word_count >= 5:
                return True
    return False


@dataclass
class JobProcessSummary:
    job_id: str
    project_id: str
    final_status: str
    clips_rendered: int = 0
    clips_failed: int = 0
    minutes_used: int = 0
    detail: str = ""


def _probe_video_duration_seconds(video_path: Path) -> float:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return 0.0
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        frames = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
        if fps > 0 and frames > 0:
            return frames / fps
        return 0.0
    finally:
        cap.release()


def _resolve_dimensions(resolution: str, settings: Settings) -> Tuple[int, int]:
    if resolution == "480p":
        return (480, 854)
    if resolution == "720p":
        return (720, 1280)
    if resolution == "1080p":
        return (1080, 1920)
    return (settings.output_width, settings.output_height)


def _refund_analysis_fee_if_reserved(
    repo: WorkerRepository,
    job: Dict[str, Any],
    reason: str,
) -> None:
    """Safety net: if a transcribing job fails on the worker, refund its reserved analysis fee once."""
    reservation_id = job.get("analysis_reservation_id")
    if not reservation_id:
        return
    try:
        repo.refund_analysis_credits(
            str(reservation_id),
            str(job["id"]),
            note=f"Automatic analysis fee refund: {reason[:120]}",
        )
    except Exception as refund_exc:
        logger.exception("Failed analysis refund for job %s: %s", job.get("id"), refund_exc)


def _refund_remaining_reserved_clips(
    repo: WorkerRepository,
    job: Dict[str, Any],
    reason: str,
) -> None:
    """Safety net: if an exporting job aborts unexpectedly, refund all still-reserved clips."""
    reservation_id = job.get("export_reservation_id")
    if not reservation_id:
        return

    try:
        clips = repo.get_clips_for_job(str(job["id"]))
        for clip in clips:
            if clip.get("credit_status") == "reserved":
                amount = float(clip.get("export_credits") or 0.0)
                if amount > 0:
                    clip_id = str(clip["id"])
                    repo.refund_clip_credits(
                        str(reservation_id),
                        clip_id,
                        amount,
                        note=f"Automatic refund on job abort: {reason[:120]}",
                    )
                    repo.update_clip(clip_id, status="failed", credit_status="refunded")
    except Exception as refund_exc:
        logger.exception("Failed safety-net refund for job %s: %s", job.get("id"), refund_exc)


def process_job(
    repo: WorkerRepository,
    settings: Settings,
    job: Dict[str, Any],
) -> JobProcessSummary:
    """
    Processes a single Clipper job cleanly inside an isolated temp directory:
      - Enforces `projects.rights_confirmed == True`
      - Downloads source media from private `sources` bucket
      - Branch A (`transcribing`): Groq/Whisper word-level transcription -> 'analyzing'
      - Branch B1 (`rendering_previews`): cheap low-res watermarked previews (no premium
        effects, capped to `settings.max_previews_per_job`) -> 'awaiting_selection'
      - Branch B2 (`exporting` / legacy `rendering`): renders chosen clips at exact
        style (`normal` vs `premium`), resolution (`720p` vs `1080p`), and watermark flag.
        Atomically consumes credits per clip on success (and sets 24h free re-render
        window) or automatically refunds credits once per clip on failure.
    """
    job_id = str(job["id"])
    project_id = str(job["project_id"])
    user_id = str(job["user_id"])
    job_status = str(job["status"])

    project = repo.get_project(project_id)
    if not project:
        msg = f"Project {project_id} not found."
        if job_status == "exporting":
            _refund_remaining_reserved_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    if not project.get("rights_confirmed"):
        msg = "Content rights confirmation is required before processing video files."
        if job_status == "exporting":
            _refund_remaining_reserved_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    # Multi-Video Viral Montage mode bypasses single-video transcript clipping
    if is_viral_montage_project(repo, project):
        result = process_viral_montage_job(
            repo=repo,
            settings=settings,
            job=job,
            project=project,
            used_music_counts=_get_project_music_usage(project_id),
        )
        return JobProcessSummary(
            job_id=job_id,
            project_id=project_id,
            final_status=str(result.get("final_status") or "failed"),
            clips_rendered=int(result.get("clips_rendered") or 0),
            clips_failed=int(result.get("clips_failed") or 0),
            detail=str(result.get("detail") or ""),
        )

    source_type = str(project.get("source_type") or "")
    if source_type not in ALLOWED_SOURCE_TYPES:
        msg = f"Unsupported source_type '{source_type}'. Only YouTube, Twitch, Google Drive, and direct video uploads are allowed."
        if job_status == "exporting":
            _refund_remaining_reserved_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    storage_path = project.get("storage_path")
    source_url = project.get("source_url")
    use_youtube_download = (
        not storage_path
        and source_type in ("youtube", "twitch")
        and bool(source_url)
    )

    if not storage_path and not use_youtube_download:
        msg = (
            "No source video file is uploaded in the 'sources' bucket for this project. "
            "Upload the video file you own or have rights to before rendering."
        )
        if job_status == "exporting":
            _refund_remaining_reserved_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    ext = ".mp4" if use_youtube_download else (Path(str(storage_path)).suffix.lower() or ".mp4")
    if ext not in ALLOWED_VIDEO_EXTENSIONS:
        msg = f"Unsupported video file extension '{ext}'. Allowed formats: MP4, MOV, WebM, MKV."
        if job_status == "exporting":
            _refund_remaining_reserved_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    work_dir = Path(
        tempfile.mkdtemp(prefix=f"clipper_{job_id[:8]}_", dir=settings.resolve_temp_dir())
    )

    try:
        # Cache downloaded YouTube/Twitch source by platform ID + resolution so
        # repeat projects or re-exports from the same video download in 0 seconds
        cache_dir = settings.resolve_temp_dir() / "_source_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        job_res = str(job.get("resolution") or "480p").lower()
        default_yt_height = 1080 if "1080" in job_res else (480 if "480" in job_res else 720)
        use_audio_only_download = use_youtube_download and job_status == "transcribing"
        if source_type == "twitch":
            tw_vid = str(project.get("video_id") or "").strip()
            if not tw_vid:
                tw_match = re.search(
                    r"(?:twitch\.tv/videos/|clips\.twitch\.tv/|/clip/)([A-Za-z0-9_-]+)",
                    str(source_url or ""),
                )
                tw_vid = tw_match.group(1) if tw_match else ""
            safe_tw_id = re.sub(r"[^A-Za-z0-9_-]", "", tw_vid)[:48]
            suffix_tag = "audio" if use_audio_only_download else f"{default_yt_height}p"
            cache_key = f"tw_{safe_tw_id}_{suffix_tag}" if safe_tw_id else f"{project_id}_{suffix_tag}"
        else:
            yt_id_match = re.search(r"(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{11})", str(source_url or ""))
            suffix_tag = "audio" if use_audio_only_download else f"{default_yt_height}p"
            cache_key = f"yt_{yt_id_match.group(1)}_{suffix_tag}" if yt_id_match else f"{project_id}_{suffix_tag}"
        cached_yt_source = cache_dir / f"{cache_key}.mp4"
        local_source = cached_yt_source if use_youtube_download else (work_dir / f"source{ext}")

        known_duration = float(project.get("duration_seconds") or 0.0)
        # Smart hybrid strategy:
        #  - Long remote VODs (> 25 min) needing Whisper transcription: range-download ONLY top
        #    hype highlight windows (~22.5 min total < 1,800s Groq ASPH limit) instead of the full VOD!
        #  - Videos <= 20 min (or already cached): full yt-dlp download ONCE (1-3 MiB/s) + 0s reuse
        #  - Long videos > 20 min (preview/export): clip-only range download (~1.5 MB per clip)
        use_long_windowed_transcription = (
            use_youtube_download
            and job_status == "transcribing"
            and known_duration > 1500.0
        )
        use_youtube_clip_ranges = (
            use_youtube_download
            and job_status != "transcribing"
            and not (cached_yt_source.exists() and cached_yt_source.stat().st_size > 0)
            and known_duration > 1200.0
        )
        full_source_lock = threading.Lock()
        full_source_ready = (
            use_youtube_download
            and cached_yt_source.exists()
            and cached_yt_source.stat().st_size > 0
        )

        def _ensure_full_youtube_source(max_height: int, audio_only: bool = False) -> Path:
            nonlocal full_source_ready
            with full_source_lock:
                if full_source_ready and local_source.exists():
                    return local_source
                logger.info(
                    "Job %s (%s): downloading %s %s source (%s) %s",
                    job_id,
                    job_status,
                    "audio-only" if audio_only else "full",
                    source_type,
                    "audio" if audio_only else f"<={max_height}p",
                    source_url,
                )

                def _on_dl_progress(pct: float) -> None:
                    # Smoothly move progress 12% -> 45% during full download
                    mapped = 12 + int((pct / 100.0) * 33)
                    try:
                        repo.update_job(job_id, progress=min(45, mapped))
                    except Exception:
                        pass

                download_youtube_video(
                    str(source_url),
                    local_source,
                    settings,
                    max_height=max_height,
                    progress_callback=_on_dl_progress,
                    audio_only=audio_only,
                )
                full_source_ready = True
                return local_source

        def _resolve_clip_source(
            clip_id: str,
            start_t: float,
            end_t: float,
            max_height: int,
            pad_seconds: float = 2.0,
        ) -> Tuple[Path, float, float]:
            """
            Returns (video_path, local_start, local_end).
            For YouTube jobs, downloads ONLY [start_t - pad, end_t + pad] (~5-15s)
            instead of the entire multi-hundred-MB source video.
            """
            if not use_youtube_clip_ranges:
                return local_source, start_t, end_t

            # If we already fell back to a full download, reuse it immediately
            if full_source_ready and local_source.exists():
                return local_source, start_t, end_t

            seg_dest = work_dir / f"seg_{clip_id}.mp4"
            try:
                seg_path, seg_offset = download_youtube_clip_segment(
                    str(source_url),
                    seg_dest,
                    settings,
                    start_time=start_t,
                    end_time=end_t,
                    max_height=max_height,
                    pad_seconds=pad_seconds,
                )
                rel_start = max(0.0, start_t - seg_offset)
                rel_end = max(rel_start + 0.5, end_t - seg_offset)
                return seg_path, rel_start, rel_end
            except Exception as seg_exc:
                logger.warning(
                    "Job %s: clip-range download failed for %s (%s); falling back to full video download.",
                    job_id,
                    clip_id,
                    seg_exc,
                )
                full_path = _ensure_full_youtube_source(max_height)
                return full_path, start_t, end_t

        if not use_youtube_clip_ranges and not use_long_windowed_transcription:
            if use_youtube_download:
                _ensure_full_youtube_source(
                    default_yt_height,
                    audio_only=use_audio_only_download,
                )
            else:
                logger.info("Job %s (%s): downloading source %s", job_id, job_status, storage_path)
                repo.download_source_video(str(storage_path), local_source)

            probed_duration = _probe_video_duration_seconds(local_source)
            duration_seconds = (
                probed_duration
                if probed_duration > 0
                else float(project.get("duration_seconds") or 0.0)
            )
        else:
            duration_seconds = float(project.get("duration_seconds") or 0.0)

        if (
            source_type == "upload"
            and duration_seconds > MAX_NORMAL_UPLOAD_DURATION_SECONDS + 2.0
        ):
            msg = (
                "Normal video uploads are limited to 10 minutes maximum. "
                "For longer videos, please use a YouTube link or pick from Google Drive."
            )
            if job_status == "exporting":
                _refund_remaining_reserved_clips(repo, job, msg)
            repo.update_job(job_id, status="failed", error_message=msg)
            return JobProcessSummary(job_id, project_id, "failed", detail=msg)

        if not project.get("duration_seconds") and duration_seconds > 0:
            repo.update_project_duration(project_id, int(round(duration_seconds)))

        # ------------------------------------------------------------------
        # BRANCH A: Whisper / Groq Transcription
        # ------------------------------------------------------------------
        if job_status == "transcribing":
            repo.update_job(job_id, status="transcribing", progress=18)
            if use_long_windowed_transcription:
                def _on_win_progress(pct: int) -> None:
                    try:
                        repo.update_job(job_id, progress=pct)
                    except Exception:
                        pass

                segments = transcribe_long_remote_windows(
                    source_url=str(source_url),
                    source_type=source_type,
                    video_id=str(project.get("video_id") or "") or None,
                    duration_seconds=duration_seconds,
                    work_dir=work_dir,
                    settings=settings,
                    language=project.get("language"),
                    progress_callback=_on_win_progress,
                )
            else:
                repo.update_job(job_id, status="transcribing", progress=25)
                segments = transcribe_with_groq_whisper(
                    source_video=local_source,
                    work_dir=work_dir,
                    settings=settings,
                    language=project.get("language"),
                )
            repo.save_transcript_segments(project_id, segments)
            repo.update_job(
                job_id,
                status="analyzing",
                progress=30,
                needs_whisper_transcription=False,
            )
            return JobProcessSummary(
                job_id=job_id,
                project_id=project_id,
                final_status="analyzing",
                detail=f"Transcribed {len(segments)} word-timestamped segments",
            )

        # ------------------------------------------------------------------
        # BRANCH B1: Cheap Low-Res Watermarked Previews (Phase 6 Step 6)
        # ------------------------------------------------------------------
        if job_status == "rendering_previews":
            all_clips = repo.get_clips_for_job(job_id)
            preview_candidates = [
                c for c in all_clips if c.get("preview_status") == "queued"
            ][: max(0, settings.max_previews_per_job)]

            total_previews = len(preview_candidates)
            rendered_previews = 0
            failed_previews = 0

            for idx, clip in enumerate(preview_candidates):
                clip_id = str(clip["id"])
                start_t = float(clip["start_time"])
                end_t = float(clip["end_time"])

                try:
                    repo.update_clip(clip_id, preview_status="rendering")
                    clip_src, rel_start, rel_end = _resolve_clip_source(
                        clip_id=f"prev_{clip_id}",
                        start_t=start_t,
                        end_t=end_t,
                        max_height=480,
                    )
                    raw_st_prev = project.get("smart_tracking_enabled")
                    fb_st_prev = extract_fallback_smart_tracking(project.get("caption_style"))
                    prev_smart_tracking = (
                        bool(raw_st_prev)
                        if raw_st_prev is not None
                        else (fb_st_prev if fb_st_prev is not None else True)
                    )
                    prev_layout_mode = (
                        clip.get("layout_mode")
                        or extract_fallback_layout_mode(clip.get("caption_style"))
                        or project.get("layout_mode")
                        or extract_fallback_layout_mode(project.get("caption_style"))
                        or "auto"
                    )
                    reframe_plan = compute_9x16_reframe_plan(
                        video_path=clip_src,
                        start_time=rel_start,
                        end_time=rel_end,
                        smart_tracking=prev_smart_tracking,
                        layout_mode=str(prev_layout_mode),
                    )

                    local_mp4 = work_dir / f"preview_{clip_id}.mp4"
                    local_jpg = work_dir / f"preview_{clip_id}.jpg"
                    render_vertical_clip(
                        source_video=clip_src,
                        start_time=rel_start,
                        end_time=rel_end,
                        reframe_plan=reframe_plan,
                        ass_subtitle_path=None,  # No premium captions/effects on previews
                        output_video_path=local_mp4,
                        output_thumbnail_path=local_jpg,
                        settings=settings,
                        audio_bundle=None,  # No music/SFX on previews
                        output_width=settings.preview_width,
                        output_height=settings.preview_height,
                        ffmpeg_preset=settings.preview_preset,
                        ffmpeg_crf=settings.preview_crf,
                        watermark_text="CLIPPER PREVIEW",
                        enable_audio_fx=False,
                    )

                    if repo.is_project_or_job_cancelled(job_id, project_id):
                        logger.info(
                            "Job %s: project %s deleted during preview loop; aborting cleanly.",
                            job_id,
                            project_id,
                        )
                        return JobProcessSummary(
                            job_id,
                            project_id,
                            "cancelled",
                            clips_rendered=rendered_previews,
                            detail="Project deleted by user",
                        )

                    remote_preview = f"{user_id}/{project_id}/previews/{clip_id}.mp4"
                    remote_thumb = f"{user_id}/{project_id}/previews/{clip_id}.jpg"
                    stored_preview = repo.upload_clip_artifact(local_mp4, remote_preview, "video/mp4")
                    stored_thumb = repo.upload_clip_artifact(local_jpg, remote_thumb, "image/jpeg")

                    # Guard against project deletion occurring mid-upload so zero orphans remain
                    if repo.is_project_or_job_cancelled(job_id, project_id):
                        repo.delete_clip_artifact(stored_preview)
                        repo.delete_clip_artifact(stored_thumb)
                        logger.info(
                            "Job %s: project %s deleted mid-preview-upload; cleaned up uploaded files.",
                            job_id,
                            project_id,
                        )
                        return JobProcessSummary(
                            job_id,
                            project_id,
                            "cancelled",
                            clips_rendered=rendered_previews,
                            detail="Project deleted by user",
                        )

                    repo.update_clip(
                        clip_id,
                        preview_status="done",
                        preview_storage_path=stored_preview,
                        thumbnail_path=stored_thumb,
                    )
                    rendered_previews += 1
                except Exception as prev_exc:
                    failed_previews += 1
                    logger.exception("Job %s: preview %s failed: %s", job_id, clip_id, prev_exc)
                    repo.update_clip(clip_id, preview_status="failed")

                if total_previews > 0:
                    pct = 72 + int(((idx + 1) / total_previews) * 26)
                    repo.update_job(job_id, progress=min(98, pct))

            repo.update_job(job_id, status="awaiting_selection", progress=100)
            return JobProcessSummary(
                job_id=job_id,
                project_id=project_id,
                final_status="awaiting_selection",
                clips_rendered=rendered_previews,
                clips_failed=failed_previews,
                detail=f"Rendered {rendered_previews}/{total_previews} low-res previews",
            )

        # ------------------------------------------------------------------
        # BRANCH B2: Final Export (`exporting`) or Legacy `rendering`
        # ------------------------------------------------------------------
        is_phase6_export = job_status == "exporting"
        all_clips = repo.get_clips_for_job(job_id)
        clips = (
            [c for c in all_clips if bool(c.get("selected_for_export"))]
            if is_phase6_export
            else all_clips
        )

        if not clips:
            msg = "No selected clips found for rendering job."
            repo.update_job(job_id, status="failed", error_message=msg)
            return JobProcessSummary(job_id, project_id, "failed", detail=msg)

        transcript_segments = repo.get_latest_transcript_segments(project_id)
        total_clips = len(clips)
        rendered_count = 0
        failed_count = 0
        clip_errors: List[str] = []

        music_enabled = bool(project.get("music_enabled", True))
        raw_music_vol = project.get("music_volume")
        music_volume_percent: Optional[int] = (
            max(0, min(100, int(round(float(raw_music_vol)))))
            if raw_music_vol is not None
            else extract_fallback_music_volume(project.get("caption_style"))
        )
        # Respect project sfx_enabled (defaults to False so smooth music fades stay clean with no mid-clip whoosh)
        sfx_enabled = bool(project.get("sfx_enabled", False))
        used_music_counts = _get_project_music_usage(project_id)
        hook_banner_enabled = bool(project.get("hook_banner_enabled", True))
        hook_voiceover_enabled = bool(project.get("hook_voiceover_enabled", False))
        raw_smart_tracking = project.get("smart_tracking_enabled")
        fallback_smart_tracking = extract_fallback_smart_tracking(project.get("caption_style"))
        smart_tracking_enabled = (
            bool(raw_smart_tracking)
            if raw_smart_tracking is not None
            else (fallback_smart_tracking if fallback_smart_tracking is not None else True)
        )
        project_layout_mode = str(
            project.get("layout_mode")
            or extract_fallback_layout_mode(project.get("caption_style"))
            or "auto"
        )
        project_caption_style, project_caption_position = (
            resolve_caption_style_and_position(
                project.get("caption_style"),
                project.get("caption_position"),
            )
        )
        export_reservation_id = job.get("export_reservation_id")

        base_export_pct = 48 if is_phase6_export else 62
        span_export_pct = 48 if is_phase6_export else 34

        # Never reset progress backward after download (download moves 12% -> 45%)
        repo.update_job(
            job_id,
            status="exporting" if is_phase6_export else "rendering",
            progress=base_export_pct,
        )

        progress_lock = threading.Lock()
        repo_lock = threading.Lock()
        completed_counter = 0
        highest_reported_pct = base_export_pct

        def _advance_job_progress(target_pct: int) -> None:
            nonlocal highest_reported_pct
            clamped = max(base_export_pct, min(96, int(target_pct)))
            with progress_lock:
                if clamped <= highest_reported_pct:
                    return
                highest_reported_pct = clamped
            with repo_lock:
                try:
                    repo.update_job(job_id, progress=clamped)
                except Exception:
                    pass

        cpu_cores = os.cpu_count() or 4
        has_heavy_two_pass = any(
            str(c.get("clip_style") or job.get("clip_style") or "premium") == "viral_pro"
            or resolve_caption_style_and_position(
                str(c.get("caption_style") or project_caption_style), None
            )[0]
            == "editorial_mix"
            for c in clips
        )
        all_480p = all(
            "480" in str(c.get("resolution") or job.get("resolution") or "480p").lower()
            for c in clips
        )
        # Keep 2-pass frame-composited Viral Pro / Editorial Mix clips sequential (1 worker)
        # so cloud containers never OOM-kill or thrash CPU across parallel Python + FFmpeg passes,
        # and progress updates steadily after every finished clip.
        if has_heavy_two_pass:
            max_render_workers = 1
        else:
            max_render_workers = min(
                3 if (all_480p and cpu_cores >= 6) else 2,
                max(1, total_clips),
            )
        ffmpeg_threads_per_worker = max(2, cpu_cores // max_render_workers)

        # Prefetch network-bound I/O (AI Narrator TTS + per-clip Whisper sync) concurrently
        # while FFmpeg renders clips, turning sequential network round-trips into overlapped I/O.
        io_pool = ThreadPoolExecutor(max_workers=min(5, max(1, total_clips)))
        upload_pool = ThreadPoolExecutor(max_workers=min(3, max(1, total_clips)))
        narrator_futures: Dict[str, Future[Optional[HookVoiceoverResult]]] = {}
        whisper_futures: Dict[str, Future[Optional[List[Dict[str, Any]]]]] = {}
        upload_futures: List[Future[None]] = []
        upload_futures_lock = threading.Lock()

        def _prefetch_narrator(
            clip_id: str,
            hook_text: str,
            clip_category: Optional[str] = None,
        ) -> Optional[HookVoiceoverResult]:
            try:
                return synthesize_hook_voiceover(
                    headline_text=hook_text,
                    output_path=work_dir / f"narrator_{clip_id}.mp3",
                    language=project.get("language"),
                    category=clip_category,
                )
            except Exception as vo_exc:
                logger.warning("Job %s: narrator TTS skipped for %s (%s)", job_id, clip_id[:8], vo_exc)
                return None

        def _prefetch_whisper(
            clip_id: str, src_path: Path, s_t: float, e_t: float
        ) -> Optional[List[Dict[str, Any]]]:
            try:
                exact_segments = transcribe_with_groq_whisper(
                    source_video=src_path,
                    work_dir=work_dir,
                    settings=settings,
                    language=project.get("language"),
                    start_time=s_t,
                    end_time=e_t,
                    audio_stem=f"clip_{clip_id[:8]}",
                )
                if exact_segments:
                    logger.info(
                        "Job %s: clip %s synced with %d word-level Whisper segments",
                        job_id,
                        clip_id[:8],
                        len(exact_segments),
                    )
                    return exact_segments
            except Exception as whisper_exc:
                logger.warning(
                    "Job %s: per-clip Whisper sync skipped for %s (%s); using project transcript",
                    job_id,
                    clip_id[:8],
                    whisper_exc,
                )
            return None

        for clip in clips:
            c_id = str(clip["id"])
            if clip.get("status") == "done" and clip.get("storage_path"):
                continue
            c_style = str(clip.get("clip_style") or job.get("clip_style") or "premium")
            if c_style not in ("premium", "viral_pro"):
                continue
            c_start = float(clip["start_time"])
            c_end = float(clip["end_time"])
            c_hook = clip.get("hook_title")
            c_category = clip.get("category")
            if hook_voiceover_enabled and c_hook and str(c_hook).strip():
                narrator_futures[c_id] = io_pool.submit(
                    _prefetch_narrator,
                    c_id,
                    str(c_hook),
                    str(c_category) if c_category else None,
                )
            if (
                not use_youtube_clip_ranges
                and settings.groq_api_key.strip()
                and not _transcript_has_word_timestamps(transcript_segments, c_start, c_end)
            ):
                whisper_futures[c_id] = io_pool.submit(
                    _prefetch_whisper, c_id, local_source, c_start, c_end
                )

        def _record_clip_failure(
            clip_id: str,
            clip_credit_status: str,
            clip_export_credits: float,
            clip_exc: Exception,
        ) -> None:
            nonlocal failed_count, completed_counter
            logger.exception("Job %s: clip %s failed: %s", job_id, clip_id, clip_exc)
            with progress_lock:
                failed_count += 1
                completed_counter += 1
                done_now = completed_counter
                clip_errors.append(f"{clip_id}: {clip_exc}")

            next_credit_status = clip_credit_status
            with repo_lock:
                if (
                    is_phase6_export
                    and export_reservation_id
                    and clip_credit_status == "reserved"
                    and clip_export_credits > 0
                ):
                    try:
                        repo.refund_clip_credits(
                            str(export_reservation_id),
                            clip_id,
                            clip_export_credits,
                            note=f"Automatic refund: clip {clip_id[:8]} failed to render",
                        )
                        next_credit_status = "refunded"
                    except Exception as ref_exc:
                        logger.exception("Failed refund for clip %s: %s", clip_id, ref_exc)

                repo.update_clip(
                    clip_id,
                    status="failed",
                    credit_status=next_credit_status if is_phase6_export else None,
                )

            pct = base_export_pct + int((done_now / max(1, total_clips)) * span_export_pct)
            _advance_job_progress(pct)

        def _upload_and_settle_clip(
            clip_id: str,
            local_mp4: Path,
            local_jpg: Path,
            remote_mp4: str,
            remote_jpg: str,
            clip_render_style: str,
            clip_resolution: str,
            clip_credit_status: str,
            clip_export_credits: float,
        ) -> None:
            nonlocal rendered_count, completed_counter
            try:
                with repo_lock:
                    cancelled_before = repo.is_project_or_job_cancelled(job_id, project_id)
                if cancelled_before:
                    logger.info(
                        "Job %s: project %s deleted before uploading clip %s; skipping upload.",
                        job_id,
                        project_id,
                        clip_id,
                    )
                    return

                # Independent HTTP/1.1 httpx uploads run concurrently WITHOUT holding repo_lock
                stored_mp4 = repo.upload_clip_artifact(local_mp4, remote_mp4, "video/mp4")
                stored_jpg = repo.upload_clip_artifact(local_jpg, remote_jpg, "image/jpeg")

                # If project was deleted during upload, remove newly uploaded objects immediately
                with repo_lock:
                    cancelled_after = repo.is_project_or_job_cancelled(job_id, project_id)
                if cancelled_after:
                    repo.delete_clip_artifact(stored_mp4)
                    repo.delete_clip_artifact(stored_jpg)
                    logger.info(
                        "Job %s: project %s deleted mid-upload for clip %s; removed orphaned files.",
                        job_id,
                        project_id,
                        clip_id,
                    )
                    return

                with repo_lock:
                    now_utc = datetime.now(timezone.utc)
                    free_until_iso = (now_utc + timedelta(hours=24)).isoformat()
                    next_credit_status = clip_credit_status

                    if (
                        is_phase6_export
                        and export_reservation_id
                        and clip_credit_status == "reserved"
                        and clip_export_credits > 0
                    ):
                        repo.consume_clip_credits(
                            str(export_reservation_id),
                            clip_id,
                            clip_export_credits,
                            note=f"Exported {clip_render_style} {clip_resolution} clip ({clip_id[:8]})",
                        )
                        next_credit_status = "consumed"

                    repo.update_clip(
                        clip_id,
                        status="done",
                        storage_path=stored_mp4,
                        thumbnail_path=stored_jpg,
                        credit_status=next_credit_status if is_phase6_export else None,
                        exported_at=now_utc.isoformat() if is_phase6_export else None,
                        free_rerender_until=free_until_iso if is_phase6_export else None,
                    )

                with progress_lock:
                    rendered_count += 1
                    completed_counter += 1
                    done_now = completed_counter

                pct = base_export_pct + int((done_now / max(1, total_clips)) * span_export_pct)
                _advance_job_progress(pct)
            except Exception as upload_exc:
                _record_clip_failure(
                    clip_id, clip_credit_status, clip_export_credits, upload_exc
                )

        def _render_single_export_clip(idx: int, clip: Dict[str, Any]) -> None:
            nonlocal rendered_count, completed_counter
            clip_id = str(clip["id"])
            with repo_lock:
                cancelled_now = repo.is_project_or_job_cancelled(job_id, project_id)
            if cancelled_now:
                logger.info(
                    "Job %s: project %s deleted; skipping render for clip %s.",
                    job_id,
                    project_id,
                    clip_id,
                )
                return
            if clip.get("status") == "done" and clip.get("storage_path"):
                with progress_lock:
                    rendered_count += 1
                    completed_counter += 1
                return

            start_t = float(clip["start_time"])
            end_t = float(clip["end_time"])
            clip_render_style = str(clip.get("clip_style") or job.get("clip_style") or "premium")
            is_viral_pro = clip_render_style == "viral_pro"
            is_premium = clip_render_style == "premium"
            is_enhanced = is_premium or is_viral_pro
            clip_resolution = str(clip.get("resolution") or job.get("resolution") or "480p")
            target_w, target_h = _resolve_dimensions(clip_resolution, settings)
            clip_max_height = (
                1080
                if "1080" in clip_resolution.lower()
                else (480 if "480" in clip_resolution.lower() else 720)
            )
            clip_ffmpeg_preset = "ultrafast" if "480" in clip_resolution.lower() else None
            is_watermarked = bool(clip.get("watermarked", job.get("watermarked", False)))
            watermark_text = "CLIPPER" if is_watermarked else None

            raw_clip_style = str(clip.get("caption_style") or "").strip()
            raw_clip_pos = clip.get("caption_position")
            parsed_clip_style, parsed_clip_pos = resolve_caption_style_and_position(
                raw_clip_style or project_caption_style,
                raw_clip_pos if raw_clip_pos else None,
            )
            caption_style = parsed_clip_style if raw_clip_style else project_caption_style
            has_clip_pos_override = bool(raw_clip_pos) or ("@" in raw_clip_style)
            caption_position = (
                parsed_clip_pos if has_clip_pos_override else project_caption_position
            )
            clip_category = clip.get("category")
            clip_hook_title = clip.get("hook_title")
            clip_export_credits = float(clip.get("export_credits") or 0.0)
            clip_credit_status = str(clip.get("credit_status") or "none")

            logger.info(
                "Job %s: exporting clip %d/%d (%s) style=%s res=%s wm=%s [%.2fs - %.2fs]",
                job_id,
                idx + 1,
                total_clips,
                clip_id,
                clip_render_style,
                clip_resolution,
                is_watermarked,
                start_t,
                end_t,
            )

            try:
                with repo_lock:
                    repo.update_clip(clip_id, status="rendering")

                clip_src, rel_start, rel_end = _resolve_clip_source(
                    clip_id=clip_id,
                    start_t=start_t,
                    end_t=end_t,
                    max_height=clip_max_height,
                    pad_seconds=6.0 if (is_enhanced and hook_voiceover_enabled) else 2.0,
                )

                # If clip-range download was used, overlap Whisper sync with OpenCV reframe
                clip_whisper_fut: Optional[Future[Optional[List[Dict[str, Any]]]]] = (
                    whisper_futures.get(clip_id)
                )
                if (
                    is_enhanced
                    and clip_whisper_fut is None
                    and settings.groq_api_key.strip()
                    and not _transcript_has_word_timestamps(transcript_segments, start_t, end_t)
                ):
                    clip_whisper_fut = io_pool.submit(
                        _prefetch_whisper, clip_id, clip_src, rel_start, rel_end
                    )

                clip_layout_mode = str(
                    clip.get("layout_mode")
                    or extract_fallback_layout_mode(clip.get("caption_style"))
                    or project_layout_mode
                    or "auto"
                )
                reframe_plan = compute_9x16_reframe_plan(
                    video_path=clip_src,
                    start_time=rel_start,
                    end_time=rel_end,
                    smart_tracking=smart_tracking_enabled,
                    layout_mode=clip_layout_mode,
                )

                # For Split / 3-Person / ScreenShare layouts, place captions cleanly on the
                # center seam if the user left caption position at the default ("bottom")
                if (
                    reframe_plan.layout in ("split", "three_person", "screenshare")
                    and caption_position == "bottom"
                    and not has_clip_pos_override
                ):
                    caption_position = "middle"

                ass_path: Optional[Path] = None
                audio_bundle = None
                narrator_vo: Optional[HookVoiceoverResult] = None
                narrator_end_time: Optional[float] = None
                editorial_mix_cfg: Optional[EditorialMixRenderConfig] = None
                viral_pro_cfg: Optional[ViralProRenderConfig] = None

                # Normal style = video clip only (no text, no sound design)
                # Premium style = animated captions, hook banner / AI narrator voiceover, category background music
                # Viral Pro style = AI-directed @deagzzzshorts edit (neon glow captions, typewriter *ACTION TAGS*,
                #                   floating emojis, color gradient flashes, camera zooms/shakes, 14 SFX & outro beat drop)
                if is_enhanced:
                    if clip_id in narrator_futures:
                        narrator_vo = narrator_futures[clip_id].result()
                        if narrator_vo is not None:
                            probed_vo = probe_audio_duration_seconds(narrator_vo.audio_path)
                            min_vo_dur = (
                                probed_vo + NARRATOR_START_DELAY_SECONDS + 0.08
                                if probed_vo > 0.2
                                else 0.0
                            )
                            narrator_end_time = max(
                                0.6,
                                float(narrator_vo.duration_seconds),
                                min_vo_dur,
                            )

                    clip_segments = transcript_segments
                    caption_start = start_t
                    caption_end = end_t
                    if clip_whisper_fut is not None:
                        exact_segments = clip_whisper_fut.result()
                        if exact_segments:
                            clip_segments = exact_segments
                            caption_start = 0.0
                            caption_end = max(0.5, end_t - start_t)

                    if is_viral_pro:
                        # Only burn aux ASS if optional hook banner, narrator intro captions, or watermark exist
                        if (
                            (hook_banner_enabled and clip_hook_title and str(clip_hook_title).strip())
                            or narrator_vo is not None
                            or watermark_text
                        ):
                            ass_path = work_dir / f"{clip_id}.ass"
                            generate_animated_ass_subtitles(
                                segments=[],  # Main speech captions rendered by ViralProRenderer
                                clip_start=caption_start,
                                clip_end=caption_end,
                                output_path=ass_path,
                                caption_style="editorial_mix",
                                caption_position=caption_position,
                                play_res_x=target_w,
                                play_res_y=target_h,
                                hook_title=str(clip_hook_title) if clip_hook_title else None,
                                category=str(clip_category) if clip_category else None,
                                hook_banner_enabled=hook_banner_enabled,
                                narrator_words=narrator_vo.words if narrator_vo else None,
                                narrator_end_time=narrator_end_time,
                                watermark_text=watermark_text,
                            )
                        viral_pro_cfg = ViralProRenderConfig(
                            segments=clip_segments,
                            clip_start=caption_start,
                            clip_end=caption_end,
                            category=str(clip_category) if clip_category else None,
                            hook_title=str(clip_hook_title) if clip_hook_title else None,
                            music_enabled=music_enabled,
                            music_volume_percent=music_volume_percent,
                            used_music_counts=used_music_counts,
                        )
                    else:
                        ass_path = work_dir / f"{clip_id}.ass"
                        generate_animated_ass_subtitles(
                            segments=clip_segments,
                            clip_start=caption_start,
                            clip_end=caption_end,
                            output_path=ass_path,
                            caption_style=caption_style,
                            caption_position=caption_position,
                            play_res_x=target_w,
                            play_res_y=target_h,
                            hook_title=str(clip_hook_title) if clip_hook_title else None,
                            category=str(clip_category) if clip_category else None,
                            hook_banner_enabled=hook_banner_enabled,
                            narrator_words=narrator_vo.words if narrator_vo else None,
                            narrator_end_time=narrator_end_time,
                            watermark_text=watermark_text,
                        )
                        if caption_style == "editorial_mix":
                            scale_y = max(0.45, target_w / 1080.0)
                            has_banner = bool(
                                hook_banner_enabled and clip_hook_title and str(clip_hook_title).strip()
                            )
                            b_end = (
                                (narrator_end_time if narrator_end_time else 3.2)
                                if has_banner
                                else 0.0
                            )
                            b_bot = int(round(360 * scale_y)) if has_banner else 0
                            raw_overrides = clip.get("caption_overrides")
                            editorial_mix_cfg = EditorialMixRenderConfig(
                                segments=clip_segments,
                                clip_start=caption_start,
                                clip_end=caption_end,
                                caption_overrides=(
                                    raw_overrides if isinstance(raw_overrides, dict) else None
                                ),
                                banner_end_time=b_end,
                                banner_bottom_y=b_bot,
                            )
                        clip_duration_sec = max(0.5, end_t - start_t) + (narrator_end_time or 0.0)
                        with _PROJECT_MUSIC_USAGE_LOCK:
                            audio_bundle = resolve_clip_audio_bundle(
                                category=str(clip_category) if clip_category else None,
                                clip_duration_seconds=clip_duration_sec,
                                music_enabled=music_enabled,
                                music_volume_percent=music_volume_percent,
                                sfx_enabled=sfx_enabled,
                                used_music_counts=used_music_counts,
                            )

                def _on_clip_render_progress(frac: float) -> None:
                    with progress_lock:
                        done_snapshot = completed_counter
                    in_flight = done_snapshot + max(0.0, min(0.95, float(frac)))
                    target = base_export_pct + int((in_flight / max(1, total_clips)) * span_export_pct)
                    _advance_job_progress(target)

                _on_clip_render_progress(0.18)

                local_mp4 = work_dir / f"{clip_id}.mp4"
                local_jpg = work_dir / f"{clip_id}.jpg"
                render_vertical_clip(
                    source_video=clip_src,
                    start_time=rel_start,
                    end_time=rel_end,
                    reframe_plan=reframe_plan,
                    ass_subtitle_path=ass_path,
                    output_video_path=local_mp4,
                    output_thumbnail_path=local_jpg,
                    settings=settings,
                    audio_bundle=audio_bundle,
                    output_width=target_w,
                    output_height=target_h,
                    ffmpeg_preset=clip_ffmpeg_preset,
                    watermark_text=watermark_text,
                    enable_audio_fx=is_premium,
                    narrator_audio_path=narrator_vo.audio_path if narrator_vo else None,
                    narrator_duration=narrator_end_time,
                    narrator_delay_seconds=NARRATOR_START_DELAY_SECONDS,
                    ffmpeg_threads=ffmpeg_threads_per_worker,
                    editorial_mix_config=editorial_mix_cfg,
                    viral_pro_config=viral_pro_cfg,
                    progress_callback=_on_clip_render_progress,
                )

                remote_mp4 = f"{user_id}/{project_id}/{clip_id}.mp4"
                remote_jpg = f"{user_id}/{project_id}/{clip_id}.jpg"

                # Offload network upload + DB settlement to upload_pool so FFmpeg starts the next clip immediately
                u_fut = upload_pool.submit(
                    _upload_and_settle_clip,
                    clip_id,
                    local_mp4,
                    local_jpg,
                    remote_mp4,
                    remote_jpg,
                    clip_render_style,
                    clip_resolution,
                    clip_credit_status,
                    clip_export_credits,
                )
                with upload_futures_lock:
                    upload_futures.append(u_fut)
            except Exception as clip_exc:
                _record_clip_failure(
                    clip_id, clip_credit_status, clip_export_credits, clip_exc
                )

        try:
            with ThreadPoolExecutor(max_workers=max_render_workers) as pool:
                futures = [
                    pool.submit(_render_single_export_clip, idx, clip)
                    for idx, clip in enumerate(clips)
                ]
                for fut in as_completed(futures):
                    fut.result()

            # Wait for all background clip uploads & credit settlements before deleting work_dir
            for u_fut in as_completed(upload_futures):
                u_fut.result()
        finally:
            io_pool.shutdown(wait=True, cancel_futures=False)
            upload_pool.shutdown(wait=True, cancel_futures=False)

        if rendered_count == 0:
            msg = f"All {total_clips} clips failed to render. First error: {clip_errors[0] if clip_errors else 'unknown'}"
            repo.update_job(job_id, status="failed", error_message=msg)
            return JobProcessSummary(
                job_id=job_id,
                project_id=project_id,
                final_status="failed",
                clips_rendered=0,
                clips_failed=failed_count,
                detail=msg,
            )

        minutes_used = 0
        if not is_phase6_export:
            billable_seconds = duration_seconds if duration_seconds > 0 else sum(
                max(0.0, float(c["end_time"]) - float(c["start_time"])) for c in clips
            )
            minutes_used = repo.record_usage_event(user_id, job_id, billable_seconds)

        repo.update_job(job_id, status="done", progress=100)
        return JobProcessSummary(
            job_id=job_id,
            project_id=project_id,
            final_status="done",
            clips_rendered=rendered_count,
            clips_failed=failed_count,
            minutes_used=minutes_used,
            detail=f"Exported {rendered_count}/{total_clips} clips ({failed_count} failed & refunded)",
        )

    except Exception as exc:
        logger.exception("Job %s failed unexpectedly: %s", job_id, exc)
        if job_status == "exporting":
            _refund_remaining_reserved_clips(repo, job, str(exc))
        elif job_status == "transcribing":
            _refund_analysis_fee_if_reserved(repo, job, str(exc))
        repo.update_job(job_id, status="failed", error_message=str(exc)[:500])
        return JobProcessSummary(
            job_id=job_id,
            project_id=project_id,
            final_status="failed",
            detail=str(exc),
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
        # If the user deleted this project, also delete its cached YouTube source immediately
        try:
            if (
                use_youtube_download
                and cached_yt_source.exists()
                and repo.is_project_or_job_cancelled(job_id, project_id)
            ):
                cached_yt_source.unlink(missing_ok=True)
        except Exception:
            pass
        # Prune stale cached YouTube sources (> 6 hours old) so worker disk never fills up
        try:
            cutoff_ts = datetime.now(timezone.utc).timestamp() - (6 * 3600)
            for cached_file in cache_dir.glob("*"):
                if cached_file.is_file() and cached_file.stat().st_mtime < cutoff_ts:
                    cached_file.unlink(missing_ok=True)
        except Exception:
            pass
