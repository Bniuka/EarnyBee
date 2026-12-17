from __future__ import annotations

import logging
import re
import shutil
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.config import Settings
from app.db.supabase_client import WorkerRepository
from app.services.audio_assets import resolve_clip_audio_bundle
from app.services.youtube_downloader import download_youtube_video
from app.services.viral_montage.analyzer import (
    MontagePlan,
    PlannedShot,
    SourceVideoInput,
    extract_candidate_shots,
    plan_viral_montages,
)
from app.services.viral_montage.renderer import render_viral_montage_clip

logger = logging.getLogger(__name__)

VIBE_TO_MUSIC_CATEGORY: Dict[str, str] = {
    "luxury_money": "hard_life_lesson_only",
    "calm_environment": "emotional",
    "happy_vibes": "happy",
    "hustle_grind": "hard_life_lesson_only",
    "aesthetic_mix": "emotional_life_lesson",
}


def extract_viral_montage_config(
    repo: WorkerRepository,
    project: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """
    Reads Viral Montage config from `projects.montage_config`, or falls back to
    the snapshot stored in `transcripts` (when DB migration hasn't been pushed yet).
    """
    raw = project.get("montage_config")
    if isinstance(raw, dict) and raw.get("mode") == "viral_montage":
        return raw

    project_id = str(project.get("id") or "")
    if project_id:
        try:
            segs = repo.get_latest_transcript_segments(project_id)
            if segs and isinstance(segs[0], dict):
                snap = segs[0].get("__viral_montage_config__")
                if isinstance(snap, dict) and snap.get("mode") == "viral_montage":
                    return snap
        except Exception:
            pass
    return None


def is_viral_montage_project(
    repo: WorkerRepository,
    project: Dict[str, Any],
) -> bool:
    if str(project.get("project_mode") or "") == "viral_montage":
        return True
    return extract_viral_montage_config(repo, project) is not None


def _refund_reserved_montage_clips(
    repo: WorkerRepository,
    job: Dict[str, Any],
    reason: str,
) -> None:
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
                        note=f"Automatic refund on montage job abort: {reason[:120]}",
                    )
                    repo.update_clip(clip_id, status="failed", credit_status="refunded")
    except Exception as exc:
        logger.exception("Failed safety-net refund for montage job %s: %s", job.get("id"), exc)


def process_viral_montage_job(
    repo: WorkerRepository,
    settings: Settings,
    job: Dict[str, Any],
    project: Dict[str, Any],
    used_music_counts: Dict[str, int],
) -> Dict[str, Any]:
    """
    End-to-end worker pipeline for a Multi-Video Viral Montage job:
      1. Downloads all uploaded source videos from R2 / Supabase Storage
      2. Scans every video for sharp, vibe-matching visual highlights & subject focus centers
      3. Uses Gemini Vision (with smart CV fallback) to pick the best vibe moments & quotes
      4. Renders each ~20s montage clip (smart crop + color grade + stitch + viral text + music)
      5. Uploads finished MP4 + thumbnail and atomically consumes/refunds credits per clip
    """
    job_id = str(job["id"])
    project_id = str(project["id"])
    user_id = str(job["user_id"])
    reservation_id = job.get("export_reservation_id")

    config = extract_viral_montage_config(repo, project)
    if not config:
        msg = "Viral montage configuration is missing for this project."
        _refund_reserved_montage_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return {"final_status": "failed", "clips_rendered": 0, "clips_failed": 0, "detail": msg}

    raw_sources = config.get("source_videos") or project.get("source_videos") or []
    if not isinstance(raw_sources, list) or not raw_sources:
        msg = "No uploaded source videos were found for this viral montage project."
        _refund_reserved_montage_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return {"final_status": "failed", "clips_rendered": 0, "clips_failed": 0, "detail": msg}

    all_clips = repo.get_clips_for_job(job_id)
    selected_clips = [c for c in all_clips if bool(c.get("selected_for_export", True))]
    if not selected_clips:
        selected_clips = all_clips
    # If some clips are already done (e.g. single-clip 24h free re-render), only render queued ones
    queued_clips = [c for c in selected_clips if str(c.get("status") or "") == "queued"]
    target_clips = queued_clips if queued_clips else selected_clips
    if not target_clips:
        msg = "No queued montage clips found for this job."
        _refund_reserved_montage_clips(repo, job, msg)
        repo.update_job(job_id, status="failed", error_message=msg)
        return {"final_status": "failed", "clips_rendered": 0, "clips_failed": 0, "detail": msg}

    vibe = str(config.get("vibe") or "luxury_money")
    custom_prompt = str(config.get("custom_prompt") or "")
    target_duration = float(config.get("clip_duration_seconds") or job.get("clip_duration_seconds") or 20)
    aspect_ratio = str(config.get("aspect_ratio") or "9:16")
    pacing = str(config.get("pacing") or "fast")
    text_style = str(config.get("text_style") or "classic_viral")
    custom_quotes = [str(q) for q in (config.get("custom_quotes") or []) if str(q).strip()]
    resolution = str(config.get("resolution") or job.get("resolution") or "720p")
    music_enabled = bool(config.get("music_enabled", True))
    music_volume = int(config.get("music_volume", 85))
    keep_original_audio = bool(config.get("keep_original_audio", False))
    music_category = VIBE_TO_MUSIC_CATEGORY.get(vibe, "exciting")

    work_dir = Path(
        tempfile.mkdtemp(prefix=f"montage_{job_id[:8]}_", dir=settings.resolve_temp_dir())
    )

    try:
        # 1. Download all source videos (YouTube links with local cache OR legacy storage_path)
        repo.update_job(job_id, status="exporting", progress=10)
        sources_dir = work_dir / "sources"
        sources_dir.mkdir(parents=True, exist_ok=True)
        cache_dir = settings.resolve_temp_dir() / "_source_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)

        res_lower = resolution.lower()
        target_yt_height = 1080 if "1080" in res_lower else (480 if "480" in res_lower else 720)
        local_sources: List[SourceVideoInput] = []
        download_errors: List[str] = []

        for idx, item in enumerate(raw_sources):
            if repo.is_project_or_job_cancelled(job_id, project_id):
                return {"final_status": "cancelled", "clips_rendered": 0, "clips_failed": 0, "detail": "Project deleted"}

            if not isinstance(item, dict):
                continue

            src_type = str(item.get("source_type") or ("youtube" if item.get("source_url") else "upload"))
            src_url = str(item.get("source_url") or "").strip()
            sp = str(item.get("storage_path") or "").strip()
            label_name = str(item.get("title") or item.get("filename") or f"video_{idx + 1}.mp4")

            if src_type == "youtube" and src_url:
                vid_id = str(item.get("video_id") or "").strip()
                if not vid_id:
                    m = re.search(r"(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{11})", src_url)
                    vid_id = m.group(1) if m else f"yt_{idx:02d}"
                cached_dest = cache_dir / f"yt_{vid_id}_{target_yt_height}p.mp4"
                try:
                    if cached_dest.exists() and cached_dest.stat().st_size > 0:
                        logger.info(
                            "Montage job %s: reusing cached YouTube video %d/%d (%s)",
                            job_id,
                            idx + 1,
                            len(raw_sources),
                            vid_id,
                        )
                    else:
                        logger.info(
                            "Montage job %s: downloading YouTube video %d/%d (<=%dp) %s",
                            job_id,
                            idx + 1,
                            len(raw_sources),
                            target_yt_height,
                            src_url,
                        )
                        download_youtube_video(
                            src_url,
                            cached_dest,
                            settings,
                            max_height=target_yt_height,
                        )
                    local_sources.append(
                        SourceVideoInput(
                            source_index=idx,
                            path=cached_dest,
                            filename=label_name,
                            duration_seconds=float(item.get("duration_seconds") or 0.0),
                        )
                    )
                except Exception as yt_exc:
                    logger.warning(
                        "Montage job %s: failed downloading YouTube link %s (%s)",
                        job_id,
                        src_url,
                        yt_exc,
                    )
                    download_errors.append(str(yt_exc))
            elif sp:
                ext = Path(label_name).suffix.lower() or Path(sp).suffix.lower() or ".mp4"
                if ext not in (".mp4", ".mov", ".webm", ".mkv"):
                    ext = ".mp4"
                dest = sources_dir / f"src_{idx:02d}{ext}"
                logger.info("Montage job %s: downloading source %d/%d (%s)", job_id, idx + 1, len(raw_sources), label_name)
                repo.download_source_video(sp, dest)
                local_sources.append(
                    SourceVideoInput(
                        source_index=idx,
                        path=dest,
                        filename=label_name,
                        duration_seconds=float(item.get("duration_seconds") or 0.0),
                    )
                )

            dl_pct = 10 + int(((idx + 1) / max(1, len(raw_sources))) * 15)
            repo.update_job(job_id, progress=min(25, dl_pct))

        if not local_sources:
            detail = download_errors[0] if download_errors else "Could not download any source YouTube videos for this montage."
            raise RuntimeError(detail)

        # Probe source dimensions once for saved-plan re-renders
        import cv2
        for src in local_sources:
            cap = cv2.VideoCapture(str(src.path))
            if cap.isOpened():
                src.width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1280)
                src.height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 720)
                cap.release()

        sources_by_idx = {s.source_index: s for s in local_sources}

        # Check if all target_clips already carry a saved montage_plan (24h free re-render)
        plans_by_clip_id: Dict[str, MontagePlan] = {}
        clips_needing_planning: List[Dict[str, Any]] = []
        for idx, c_row in enumerate(target_clips):
            saved = c_row.get("montage_plan")
            if isinstance(saved, dict) and isinstance(saved.get("shots"), list) and saved["shots"]:
                rebuilt_shots: List[PlannedShot] = []
                for s_idx, s_item in enumerate(saved["shots"]):
                    if not isinstance(s_item, dict):
                        continue
                    src_i = int(s_item.get("source_index", 0))
                    src_obj = sources_by_idx.get(src_i) or local_sources[0]
                    st_t = float(s_item.get("start_time", 0.0))
                    ed_t = float(s_item.get("end_time", st_t + 1.5))
                    dur_t = float(s_item.get("duration", max(0.8, ed_t - st_t)))
                    rebuilt_shots.append(
                        PlannedShot(
                            shot_id=f"R{s_idx + 1:02d}",
                            source_index=src_obj.source_index,
                            source_path=src_obj.path,
                            source_filename=src_obj.filename,
                            start_time=st_t,
                            end_time=ed_t,
                            duration=dur_t,
                            width=src_obj.width or 1280,
                            height=src_obj.height or 720,
                            focus_x=float(s_item.get("focus_x", 0.5)),
                            focus_y=float(s_item.get("focus_y", 0.45)),
                            label=str(s_item.get("label") or ""),
                        )
                    )
                if rebuilt_shots:
                    updated_quote = str(
                        c_row.get("hook_title")
                        or saved.get("overlay_quote")
                        or c_row.get("hook_line")
                        or ""
                    ).strip()
                    plans_by_clip_id[str(c_row["id"])] = MontagePlan(
                        clip_index=idx,
                        vibe=str(saved.get("vibe") or vibe),
                        overlay_quote=updated_quote,
                        reason=str(c_row.get("reason") or "Re-rendered viral montage edit."),
                        score=float(c_row.get("score") or 92.0),
                        shots=rebuilt_shots,
                        total_duration=round(sum(s.duration for s in rebuilt_shots), 3),
                    )
                    continue
            clips_needing_planning.append(c_row)

        if clips_needing_planning:
            # 2. Scan all source videos richly so every clip gets unique, theme-matched shots
            repo.update_job(job_id, progress=30)
            avg_shot_est = 1.55 if pacing == "fast" else (2.2 if pacing == "balanced" else 3.0)
            shots_needed = int(round((target_duration / avg_shot_est) * len(clips_needing_planning)))
            dynamic_max_candidates = max(72, min(144, int(shots_needed * 2.0)))
            candidates = extract_candidate_shots(
                sources=local_sources,
                vibe=vibe,
                pacing=pacing,
                max_candidates=dynamic_max_candidates,
            )
            if not candidates:
                raise RuntimeError("No valid visual frames could be extracted from the uploaded videos.")

            # 3. AI Vision + smart CV planning of N distinct ~20s viral montages
            repo.update_job(job_id, progress=42)
            fresh_plans = plan_viral_montages(
                sources=local_sources,
                candidates=candidates,
                vibe=vibe,
                custom_prompt=custom_prompt,
                num_clips=len(clips_needing_planning),
                target_duration=target_duration,
                pacing=pacing,
                custom_quotes=custom_quotes,
                work_dir=work_dir,
                settings=settings,
            )
            for idx, c_row in enumerate(clips_needing_planning):
                plans_by_clip_id[str(c_row["id"])] = (
                    fresh_plans[idx] if idx < len(fresh_plans) else fresh_plans[-1]
                )

        # 4. Render each planned viral montage clip
        rendered_count = 0
        failed_count = 0
        clip_errors: List[str] = []
        total_clips = len(target_clips)

        for idx, clip_row in enumerate(target_clips):
            if repo.is_project_or_job_cancelled(job_id, project_id):
                return {
                    "final_status": "cancelled",
                    "clips_rendered": rendered_count,
                    "clips_failed": failed_count,
                    "detail": "Project deleted by user",
                }

            clip_id = str(clip_row["id"])
            plan = plans_by_clip_id[clip_id]
            clip_res = str(clip_row.get("resolution") or resolution)
            clip_watermarked = bool(clip_row.get("watermarked", job.get("watermarked", False)))
            wm_text = "EARNYBEE.COM" if clip_watermarked else None
            # Allow per-clip text_style override on 24h free re-render
            raw_clip_style = str(clip_row.get("caption_style") or "").split("|", 1)[0].strip()
            effective_text_style = (
                raw_clip_style
                if raw_clip_style in ("classic_viral", "editorial_bold", "kinetic_flash", "none")
                else text_style
            )

            try:
                repo.update_clip(clip_id, status="rendering")

                audio_bundle = None
                if music_enabled:
                    shared_music_cache = settings.resolve_temp_dir() / "_music_cache"
                    shared_music_cache.mkdir(parents=True, exist_ok=True)
                    audio_bundle = resolve_clip_audio_bundle(
                        category=music_category,
                        clip_duration_seconds=plan.total_duration,
                        cache_dir=shared_music_cache,
                        music_enabled=True,
                        sfx_enabled=False,
                        used_music_counts=used_music_counts,
                        music_volume_percent=music_volume,
                    )
                    logger.info(
                        "Montage job %s clip %d/%d: selected music track=%s (category=%s)",
                        job_id,
                        idx + 1,
                        total_clips,
                        audio_bundle.music_path.name if audio_bundle.music_path else None,
                        music_category,
                    )

                local_mp4 = work_dir / f"montage_{clip_id}.mp4"
                local_jpg = work_dir / f"montage_{clip_id}.jpg"

                artifacts = render_viral_montage_clip(
                    plan=plan,
                    aspect_ratio=aspect_ratio,
                    resolution=clip_res,
                    pacing=pacing,
                    text_style=effective_text_style,
                    output_video_path=local_mp4,
                    output_thumbnail_path=local_jpg,
                    work_dir=work_dir,
                    settings=settings,
                    audio_bundle=audio_bundle,
                    music_volume_percent=music_volume,
                    keep_original_audio=keep_original_audio,
                    watermark_text=wm_text,
                )

                if repo.is_project_or_job_cancelled(job_id, project_id):
                    return {
                        "final_status": "cancelled",
                        "clips_rendered": rendered_count,
                        "clips_failed": failed_count,
                        "detail": "Project deleted by user",
                    }

                remote_mp4 = f"{user_id}/{project_id}/{clip_id}.mp4"
                remote_jpg = f"{user_id}/{project_id}/{clip_id}.jpg"
                stored_mp4 = repo.upload_clip_artifact(local_mp4, remote_mp4, "video/mp4")
                stored_jpg = repo.upload_clip_artifact(local_jpg, remote_jpg, "image/jpeg")

                montage_plan_json = {
                    "vibe": plan.vibe,
                    "aspect_ratio": aspect_ratio,
                    "pacing": pacing,
                    "text_style": effective_text_style,
                    "overlay_quote": plan.overlay_quote,
                    "total_duration": artifacts.duration_seconds,
                    "source_video_count": len({s.source_index for s in plan.shots}),
                    "shots": [
                        {
                            "source_index": s.source_index,
                            "source_filename": s.source_filename,
                            "start_time": s.start_time,
                            "end_time": s.end_time,
                            "duration": s.duration,
                            "focus_x": round(s.focus_x, 3),
                            "focus_y": round(s.focus_y, 3),
                            "label": s.label,
                        }
                        for s in plan.shots
                    ],
                }

                now_utc = datetime.now(timezone.utc)
                rerender_until = (now_utc + timedelta(hours=24)).isoformat()

                # Consume reserved credits atomically on success
                clip_credit_status = clip_row.get("credit_status")
                clip_export_credits = float(clip_row.get("export_credits") or 0.0)
                new_credit_status = clip_credit_status
                if reservation_id and clip_credit_status == "reserved" and clip_export_credits > 0:
                    repo.consume_clip_credits(
                        str(reservation_id),
                        clip_id,
                        clip_export_credits,
                        note=f"Viral montage clip {clip_id} rendered successfully",
                    )
                    new_credit_status = "consumed"

                repo.update_clip(
                    clip_id,
                    status="done",
                    storage_path=stored_mp4,
                    thumbnail_path=stored_jpg,
                    credit_status=new_credit_status,
                    exported_at=now_utc.isoformat(),
                    free_rerender_until=rerender_until,
                    hook_title=plan.overlay_quote[:110],
                    hook_line=plan.overlay_quote,
                    reason=plan.reason,
                    score=plan.score,
                    start_time=0.0,
                    end_time=artifacts.duration_seconds,
                    montage_plan=montage_plan_json,
                )
                rendered_count += 1
            except Exception as clip_exc:
                failed_count += 1
                err_msg = str(clip_exc)
                clip_errors.append(err_msg)
                logger.exception("Montage job %s: clip %s failed: %s", job_id, clip_id, clip_exc)

                # Refund reserved credits automatically on failure
                clip_credit_status = clip_row.get("credit_status")
                clip_export_credits = float(clip_row.get("export_credits") or 0.0)
                refunded_status = clip_credit_status
                if reservation_id and clip_credit_status == "reserved" and clip_export_credits > 0:
                    try:
                        repo.refund_clip_credits(
                            str(reservation_id),
                            clip_id,
                            clip_export_credits,
                            note=f"Automatic refund: viral montage clip {clip_id} failed",
                        )
                        refunded_status = "refunded"
                    except Exception:
                        logger.exception("Failed refunding montage clip %s", clip_id)

                repo.update_clip(clip_id, status="failed", credit_status=refunded_status)

            pct = 48 + int(((idx + 1) / max(1, total_clips)) * 50)
            repo.update_job(job_id, progress=min(98, pct))

        if rendered_count == 0:
            err_detail = clip_errors[0] if clip_errors else "All viral montage clips failed to render."
            repo.update_job(job_id, status="failed", error_message=err_detail[:400])
            return {
                "final_status": "failed",
                "clips_rendered": 0,
                "clips_failed": failed_count,
                "detail": err_detail,
            }

        repo.update_job(job_id, status="done", progress=100)
        return {
            "final_status": "done",
            "clips_rendered": rendered_count,
            "clips_failed": failed_count,
            "detail": f"Rendered {rendered_count}/{total_clips} viral montage clip(s)",
        }

    except Exception as exc:
        err_msg = str(exc)[:400]
        logger.exception("Viral montage job %s failed: %s", job_id, exc)
        _refund_reserved_montage_clips(repo, job, err_msg)
        repo.update_job(job_id, status="failed", error_message=err_msg)
        return {
            "final_status": "failed",
            "clips_rendered": 0,
            "clips_failed": len(target_clips),
            "detail": err_msg,
        }
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
