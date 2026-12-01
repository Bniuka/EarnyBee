from __future__ import annotations

import logging
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List

import cv2

from app.config import Settings
from app.db.supabase_client import WorkerRepository
from app.services.audio_assets import resolve_clip_audio_bundle
from app.services.captions import generate_animated_ass_subtitles
from app.services.ffmpeg_renderer import render_vertical_clip
from app.services.reframe import compute_9x16_reframe_plan
from app.services.transcriber import transcribe_with_groq_whisper

logger = logging.getLogger(__name__)

ALLOWED_SOURCE_TYPES = ("youtube", "google_drive", "upload")
ALLOWED_VIDEO_EXTENSIONS = (".mp4", ".mov", ".webm", ".mkv")
MAX_NORMAL_UPLOAD_DURATION_SECONDS = 600  # 10 minutes max for direct video uploads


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


def process_job(
    repo: WorkerRepository,
    settings: Settings,
    job: Dict[str, Any],
) -> JobProcessSummary:
    """
    Processes a single Clipper job cleanly inside an isolated temp directory:
      - Enforces `projects.rights_confirmed == True` (Rule 6)
      - Downloads source media from private `sources` bucket
      - If status == 'transcribing': runs Groq/Whisper for word-level timestamps & advances to 'analyzing'
      - If status == 'rendering': reframes each clip to 9:16 with face focus, burns animated word-by-word
        ASS captions, uploads MP4 + JPEG thumbnail to `clips` bucket, updates progress/status,
        and records `usage_events` + decrements credits.
    """
    job_id = str(job["id"])
    project_id = str(job["project_id"])
    user_id = str(job["user_id"])
    job_status = str(job["status"])

    project = repo.get_project(project_id)
    if not project:
        msg = f"Project {project_id} not found."
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    # Rule 6: enforce rights confirmation on the worker before touching any video
    if not project.get("rights_confirmed"):
        msg = "Content rights confirmation is required before processing video files."
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    source_type = str(project.get("source_type") or "")
    if source_type not in ALLOWED_SOURCE_TYPES:
        msg = f"Unsupported source_type '{source_type}'. Only YouTube, Google Drive, and direct video uploads are allowed."
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    storage_path = project.get("storage_path")
    if not storage_path:
        msg = (
            "No source video file is uploaded in the 'sources' bucket for this project. "
            "Upload the video file you own or have rights to before rendering."
        )
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    ext = Path(str(storage_path)).suffix.lower() or ".mp4"
    if ext not in ALLOWED_VIDEO_EXTENSIONS:
        msg = f"Unsupported video file extension '{ext}'. Allowed formats: MP4, MOV, WebM, MKV."
        repo.update_job(job_id, status="failed", error_message=msg)
        return JobProcessSummary(job_id, project_id, "failed", detail=msg)

    work_dir = Path(
        tempfile.mkdtemp(prefix=f"clipper_{job_id[:8]}_", dir=settings.resolve_temp_dir())
    )

    try:
        local_source = work_dir / f"source{ext}"

        logger.info("Job %s: downloading source %s", job_id, storage_path)
        repo.download_source_video(str(storage_path), local_source)

        # Measure real video duration via OpenCV and enforce 10-minute cap on normal direct uploads
        probed_duration = _probe_video_duration_seconds(local_source)
        duration_seconds = (
            probed_duration
            if probed_duration > 0
            else float(project.get("duration_seconds") or 0.0)
        )

        if (
            source_type == "upload"
            and duration_seconds > MAX_NORMAL_UPLOAD_DURATION_SECONDS + 2.0
        ):
            msg = (
                "Normal video uploads are limited to 10 minutes maximum. "
                "For longer videos, please use a YouTube link or pick from Google Drive."
            )
            repo.update_job(job_id, status="failed", error_message=msg)
            return JobProcessSummary(job_id, project_id, "failed", detail=msg)

        if not project.get("duration_seconds") and duration_seconds > 0:
            repo.update_project_duration(project_id, int(round(duration_seconds)))

        # ------------------------------------------------------------------
        # BRANCH A: Whisper / Groq Transcription (no YouTube captions)
        # ------------------------------------------------------------------
        if job_status == "transcribing":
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
            logger.info(
                "Job %s: Whisper/Groq transcribed %d segments -> status='analyzing'",
                job_id,
                len(segments),
            )
            return JobProcessSummary(
                job_id=job_id,
                project_id=project_id,
                final_status="analyzing",
                detail=f"Transcribed {len(segments)} word-timestamped segments",
            )

        # ------------------------------------------------------------------
        # BRANCH B: Render 9:16 Captioned Vertical Clips
        # ------------------------------------------------------------------
        clips = repo.get_clips_for_job(job_id)
        if not clips:
            msg = "No clips found for rendering job. Run clip selection first."
            repo.update_job(job_id, status="failed", error_message=msg)
            return JobProcessSummary(job_id, project_id, "failed", detail=msg)

        transcript_segments = repo.get_latest_transcript_segments(project_id)
        total_clips = len(clips)
        rendered_count = 0
        failed_count = 0
        clip_errors: List[str] = []

        music_enabled = bool(project.get("music_enabled", True))
        sfx_enabled = False  # Text pop-up sound effects disabled by preference
        hook_banner_enabled = bool(project.get("hook_banner_enabled", True))
        project_caption_style = str(project.get("caption_style") or "default")

        repo.update_job(job_id, status="rendering", progress=62)

        for idx, clip in enumerate(clips):
            clip_id = str(clip["id"])
            if clip.get("status") == "done" and clip.get("storage_path"):
                rendered_count += 1
                continue

            start_t = float(clip["start_time"])
            end_t = float(clip["end_time"])
            clip_style = str(clip.get("caption_style") or "")
            caption_style = (
                clip_style
                if clip_style and clip_style != "default"
                else project_caption_style
            )
            clip_category = clip.get("category")
            clip_hook_title = clip.get("hook_title")

            logger.info(
                "Job %s: rendering clip %d/%d (%s) cat=%s [%.2fs - %.2fs]",
                job_id,
                idx + 1,
                total_clips,
                clip_id,
                clip_category,
                start_t,
                end_t,
            )

            try:
                repo.update_clip(clip_id, status="rendering")

                # 1. Compute speaker/face-focused 9:16 crop plan
                reframe_plan = compute_9x16_reframe_plan(
                    video_path=local_source,
                    start_time=start_t,
                    end_time=end_t,
                )

                # 2. Build animated Hook Banner + Category Badge + word-by-word ASS subtitles
                ass_path = work_dir / f"{clip_id}.ass"
                generate_animated_ass_subtitles(
                    segments=transcript_segments,
                    clip_start=start_t,
                    clip_end=end_t,
                    output_path=ass_path,
                    caption_style=caption_style,
                    play_res_x=settings.output_width,
                    play_res_y=settings.output_height,
                    hook_title=str(clip_hook_title) if clip_hook_title else None,
                    category=str(clip_category) if clip_category else None,
                    hook_banner_enabled=hook_banner_enabled,
                )

                # 3. Resolve copyright-free category background music & hook SFX
                audio_bundle = resolve_clip_audio_bundle(
                    category=str(clip_category) if clip_category else None,
                    music_enabled=music_enabled,
                    sfx_enabled=sfx_enabled,
                )

                # 4. Cut, reframe 9:16, burn captions + hook banner, duck music & mix SFX -> MP4 + thumbnail
                local_mp4 = work_dir / f"{clip_id}.mp4"
                local_jpg = work_dir / f"{clip_id}.jpg"
                render_vertical_clip(
                    source_video=local_source,
                    start_time=start_t,
                    end_time=end_t,
                    reframe_plan=reframe_plan,
                    ass_subtitle_path=ass_path,
                    output_video_path=local_mp4,
                    output_thumbnail_path=local_jpg,
                    settings=settings,
                    audio_bundle=audio_bundle,
                )

                # 4. Upload to private `clips` bucket inside user's RLS folder: {user_id}/...
                remote_mp4 = f"{user_id}/{project_id}/{clip_id}.mp4"
                remote_jpg = f"{user_id}/{project_id}/{clip_id}.jpg"
                repo.upload_clip_artifact(local_mp4, remote_mp4, "video/mp4")
                repo.upload_clip_artifact(local_jpg, remote_jpg, "image/jpeg")

                # 5. Update clip row -> done
                repo.update_clip(
                    clip_id,
                    status="done",
                    storage_path=remote_mp4,
                    thumbnail_path=remote_jpg,
                )
                rendered_count += 1
            except Exception as clip_exc:
                failed_count += 1
                logger.exception("Job %s: clip %s failed: %s", job_id, clip_id, clip_exc)
                clip_errors.append(f"{clip_id}: {clip_exc}")
                repo.update_clip(clip_id, status="failed")

            # Smooth progress update between 62% and 96%
            pct = 62 + int(((idx + 1) / total_clips) * 34)
            repo.update_job(job_id, progress=min(96, pct))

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

        # Record usage_events & deduct user credits based on processed source duration
        billable_seconds = duration_seconds if duration_seconds > 0 else sum(
            max(0.0, float(c["end_time"]) - float(c["start_time"])) for c in clips
        )
        minutes_used = repo.record_usage_event(user_id, job_id, billable_seconds)

        # Mark job complete!
        repo.update_job(job_id, status="done", progress=100)
        logger.info(
            "Job %s complete: %d/%d clips rendered, %d min billed.",
            job_id,
            rendered_count,
            total_clips,
            minutes_used,
        )
        return JobProcessSummary(
            job_id=job_id,
            project_id=project_id,
            final_status="done",
            clips_rendered=rendered_count,
            clips_failed=failed_count,
            minutes_used=minutes_used,
            detail=f"Rendered {rendered_count}/{total_clips} clips",
        )

    except Exception as exc:
        logger.exception("Job %s failed unexpectedly: %s", job_id, exc)
        repo.update_job(job_id, status="failed", error_message=str(exc)[:500])
        return JobProcessSummary(
            job_id=job_id,
            project_id=project_id,
            final_status="failed",
            detail=str(exc),
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
