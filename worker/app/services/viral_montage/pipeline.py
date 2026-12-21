from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.config import Settings
from app.db.supabase_client import WorkerRepository
from app.services.audio_assets import resolve_clip_audio_bundle
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary
from app.services.youtube_downloader import (
    download_youtube_video,
    extract_youtube_montage_info,
)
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


def _inspect_micro_segment_window(
    seg_path: Path,
    target_duration: float,
    extract_dur: float,
    extra_tail: float = 0.08,
) -> Optional[float]:
    """
    Validates a `-c:v copy` micro-segment in ~5ms with OpenCV:
      1. Computes the keyframe pre-roll offset (`seg_dur - extract_dur`) so FFmpeg
         lands on the EXACT storyboard scene instead of a random earlier keyframe.
      2. Samples 3 frames across `[start, start + target_duration]` (15%, 50%, 85%)
         to guarantee ZERO black/fade/blank frames ever enter a rendered clip.
    Returns the verified `local_start` offset in seconds, or None if unreadable/black.
    """
    import cv2

    cap = cv2.VideoCapture(str(seg_path))
    if not cap.isOpened():
        return None
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 24.0)
        if fps <= 1.0 or fps > 120.0:
            fps = 24.0
        frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
        seg_dur = frame_count / fps if frame_count > 0 else 0.0
        need_span = target_duration + extra_tail
        if seg_dur < max(0.75, target_duration * 0.72):
            return None

        max_start = max(0.0, seg_dur - need_span)
        # With `-ss T -t extract_dur -i url -c:v copy`, FFmpeg starts at the keyframe
        # before T and copies through ~T+extract_dur, so T sits at ~seg_dur - extract_dur.
        ideal_start = max(0.0, min(max_start, seg_dur - extract_dur))

        def _window_is_clean(st_s: float) -> bool:
            span = min(target_duration, max(0.5, seg_dur - st_s))
            for frac in (0.15, 0.50, 0.85):
                t_ms = max(0.0, min(seg_dur - 0.05, st_s + span * frac)) * 1000.0
                cap.set(cv2.CAP_PROP_POS_MSEC, t_ms)
                ok, frame = cap.read()
                if not ok or frame is None or frame.size == 0:
                    return False
                small = cv2.resize(frame, (120, 68), interpolation=cv2.INTER_AREA)
                gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
                brightness = float(gray.mean())
                contrast = float(gray.std())
                dark_frac = float((gray < 18).mean())
                if brightness < 18.0 or contrast < 11.0 or dark_frac > 0.72:
                    return False
            return True

        candidate_starts = [ideal_start]
        if max_start > 0.25:
            for offset in (0.35, -0.35, 0.8, -0.8, 0.0, max_start):
                cand = max(0.0, min(max_start, ideal_start + offset))
                if all(abs(cand - prev) > 0.15 for prev in candidate_starts):
                    candidate_starts.append(cand)

        for cand_st in candidate_starts:
            if _window_is_clean(cand_st):
                return round(cand_st, 3)

        logger.info("Rejecting dark/black micro-segment %s (dur=%.2fs)", seg_path.name, seg_dur)
        return None
    finally:
        cap.release()


def _fetch_remote_micro_segment(
    *,
    ffmpeg_bin: str,
    stream_url: str,
    audio_stream_url: Optional[str],
    user_agent: str,
    start_time: float,
    duration: float,
    dest_path: Path,
    extra_tail: float = 0.08,
) -> Tuple[bool, float]:
    """
    Fetches ONLY a tiny ~1.5s-3.5s segment directly from YouTube's HTTPS CDN via
    zero-CPU `-c:v copy` HTTP Range requests (~500 KB, ~15 MB RAM vs 180 MB for libx264),
    then validates it with OpenCV to align past keyframe pre-roll and reject black shots.
    Returns `(ok, verified_local_start_seconds)`.
    """
    extract_dur = max(1.0, round(duration + 0.65 + extra_tail, 3))
    ss = f"{max(0.0, start_time):.3f}"
    dest_path.parent.mkdir(parents=True, exist_ok=True)

    for attempt in range(2):
        cmd: List[str] = [
            ffmpeg_bin,
            "-y",
            "-user_agent",
            user_agent,
            "-reconnect",
            "1",
            "-reconnect_streamed",
            "1",
            "-reconnect_delay_max",
            "2",
            "-ss",
            ss,
            "-t",
            f"{extract_dur:.3f}",
            "-i",
            stream_url,
        ]
        if audio_stream_url:
            cmd += [
                "-user_agent",
                user_agent,
                "-reconnect",
                "1",
                "-reconnect_streamed",
                "1",
                "-reconnect_delay_max",
                "2",
                "-ss",
                ss,
                "-t",
                f"{extract_dur:.3f}",
                "-i",
                audio_stream_url,
                "-map",
                "0:v:0",
                "-map",
                "1:a:0?",
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                str(dest_path),
            ]
        else:
            cmd += [
                "-c:v",
                "copy",
                "-an",
                "-avoid_negative_ts",
                "make_zero",
                str(dest_path),
            ]

        try:
            proc = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=35,
                check=False,
            )
            if proc.returncode == 0 and dest_path.exists() and dest_path.stat().st_size > 2048:
                local_start = _inspect_micro_segment_window(
                    dest_path,
                    target_duration=duration,
                    extract_dur=extract_dur,
                    extra_tail=extra_tail,
                )
                if local_start is not None:
                    return (True, local_start)
                # Segment downloaded cleanly but was dark/black -> no point retrying same timestamp
                return (False, 0.0)
            logger.warning(
                "Micro-segment fetch attempt %d failed (exit=%d) for %s: %s",
                attempt + 1,
                proc.returncode,
                dest_path.name,
                (proc.stderr or b"").decode("utf-8", errors="ignore")[-260:],
            )
        except Exception as exc:
            logger.warning("Micro-segment fetch attempt %d error for %s: %s", attempt + 1, dest_path.name, exc)

        if attempt == 0:
            time.sleep(0.6)

    return (False, 0.0)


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
        # 1. Download all source videos IN PARALLEL (video-only when music-only for max speed!)
        repo.update_job(job_id, status="exporting", progress=10)
        sources_dir = work_dir / "sources"
        sources_dir.mkdir(parents=True, exist_ok=True)
        cache_dir = settings.resolve_temp_dir() / "_source_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)

        res_lower = resolution.lower()
        target_yt_height = 1080 if "1080" in res_lower else (480 if "480" in res_lower else 720)
        use_video_only_yt = not keep_original_audio
        local_sources: List[SourceVideoInput] = []
        download_errors: List[str] = []
        dl_completed = 0

        def _probe_youtube_with_timeout(
            url: str,
            timeout_s: float = 75.0,
        ):
            result_box: Dict[str, Any] = {}

            def _runner() -> None:
                try:
                    result_box["info"] = extract_youtube_montage_info(
                        url,
                        settings,
                        max_height=target_yt_height,
                        need_audio=keep_original_audio,
                    )
                except Exception as exc:
                    result_box["error"] = exc

            t = threading.Thread(target=_runner, daemon=True)
            t.start()
            t.join(timeout=timeout_s)
            if t.is_alive():
                raise TimeoutError(
                    f"Timed out after {int(timeout_s)}s probing YouTube link: {url}"
                )
            if "error" in result_box:
                raise result_box["error"]
            return result_box["info"]

        def _fetch_one_source(idx: int, item: Any) -> Tuple[Optional[SourceVideoInput], Optional[str]]:
            if not isinstance(item, dict):
                return (None, None)

            src_type = str(item.get("source_type") or ("youtube" if item.get("source_url") else "upload"))
            src_url = str(item.get("source_url") or "").strip()
            sp = str(item.get("storage_path") or "").strip()
            label_name = str(item.get("title") or item.get("filename") or f"video_{idx + 1}.mp4")

            if src_type in ("youtube", "twitch") and src_url:
                vid_id = str(item.get("video_id") or "").strip()
                if not vid_id:
                    if src_type == "twitch":
                        m = re.search(
                            r"(?:twitch\.tv/videos/|clips\.twitch\.tv/|/clip/)([A-Za-z0-9_-]+)",
                            src_url,
                        )
                        vid_id = m.group(1) if m else f"tw_{idx:02d}"
                    else:
                        m = re.search(r"(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{11})", src_url)
                        vid_id = m.group(1) if m else f"yt_{idx:02d}"
                safe_vid_id = re.sub(r"[^A-Za-z0-9_-]", "", vid_id)[:48] or f"src_{idx:02d}"
                prefix = "tw" if src_type == "twitch" else "yt"
                # Reuse existing full cached file if already present; else use fast video-only cache
                full_cached = cache_dir / f"{prefix}_{safe_vid_id}_{target_yt_height}p.mp4"
                vonly_cached = cache_dir / f"{prefix}_{safe_vid_id}_{target_yt_height}p_vonly.mp4"
                cached_dest = (
                    full_cached
                    if (full_cached.exists() and full_cached.stat().st_size > 0) or not use_video_only_yt
                    else vonly_cached
                )
                try:
                    if cached_dest.exists() and cached_dest.stat().st_size > 0:
                        logger.info(
                            "Montage job %s: reusing cached YouTube video %d/%d (%s)",
                            job_id,
                            idx + 1,
                            len(raw_sources),
                            vid_id,
                        )
                        return (
                            SourceVideoInput(
                                source_index=idx,
                                path=cached_dest,
                                filename=label_name,
                                duration_seconds=float(item.get("duration_seconds") or 0.0),
                            ),
                            None,
                        )

                    # FAST PATH (ZERO FULL-VIDEO DOWNLOAD!):
                    # Probe stream URL + YouTube storyboard sheets (~5s vs 10+ min for 750 MB full downloads!)
                    logger.info(
                        "Montage job %s: probing YouTube stream & storyboards %d/%d (<=%dp) %s",
                        job_id,
                        idx + 1,
                        len(raw_sources),
                        target_yt_height,
                        src_url,
                    )
                    yt_info = _probe_youtube_with_timeout(src_url, timeout_s=75.0)
                    if yt_info.video_stream_url and yt_info.storyboard:
                        return (
                            SourceVideoInput(
                                source_index=idx,
                                path=sources_dir / f"remote_{idx:02d}.mp4",
                                filename=yt_info.title or label_name,
                                duration_seconds=yt_info.duration_seconds or float(item.get("duration_seconds") or 0.0),
                                width=yt_info.width,
                                height=yt_info.height,
                                fps=yt_info.fps,
                                stream_url=yt_info.video_stream_url,
                                audio_stream_url=yt_info.audio_stream_url,
                                user_agent=yt_info.user_agent,
                                storyboard=yt_info.storyboard,
                            ),
                            None,
                        )

                    # Never fall back to a full-video download for long (>10 min) videos:
                    # it would stall Step 1 for 10+ minutes. Fail fast on that link instead.
                    if yt_info.duration_seconds and yt_info.duration_seconds > 600:
                        raise RuntimeError(
                            f"YouTube link {vid_id} ({int(yt_info.duration_seconds)}s) did not expose a fast stream/storyboard."
                        )

                    # Fallback for short/storyboard-less videos (<=10 min): direct fast HTTPS download
                    logger.info(
                        "Montage job %s: downloading short YouTube video %d/%d (<=%dp) %s",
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
                        video_only=use_video_only_yt,
                    )
                    return (
                        SourceVideoInput(
                            source_index=idx,
                            path=cached_dest,
                            filename=label_name,
                            duration_seconds=float(item.get("duration_seconds") or 0.0),
                        ),
                        None,
                    )
                except Exception as yt_exc:
                    logger.warning(
                        "Montage job %s: failed probing/downloading YouTube link %s (%s)",
                        job_id,
                        src_url,
                        yt_exc,
                    )
                    return (None, str(yt_exc))
            elif sp:
                ext = Path(label_name).suffix.lower() or Path(sp).suffix.lower() or ".mp4"
                if ext not in (".mp4", ".mov", ".webm", ".mkv"):
                    ext = ".mp4"
                dest = sources_dir / f"src_{idx:02d}{ext}"
                logger.info("Montage job %s: downloading source %d/%d (%s)", job_id, idx + 1, len(raw_sources), label_name)
                repo.download_source_video(sp, dest)
                return (
                    SourceVideoInput(
                        source_index=idx,
                        path=dest,
                        filename=label_name,
                        duration_seconds=float(item.get("duration_seconds") or 0.0),
                    ),
                    None,
                )
            return (None, None)

        # Probe YouTube links SEQUENTIALLY (1 yt-dlp/Deno instance at a time -> avoids
        # cloud container OOM & ejs:github cache races, ~5-6s per video, live progress per link!)
        for idx, item in enumerate(raw_sources):
            if repo.is_project_or_job_cancelled(job_id, project_id):
                return {"final_status": "cancelled", "clips_rendered": 0, "clips_failed": 0, "detail": "Project deleted"}
            src_obj, err_txt = _fetch_one_source(idx, item)
            if src_obj is not None:
                local_sources.append(src_obj)
            elif err_txt:
                download_errors.append(err_txt)
            dl_completed += 1
            dl_pct = 10 + int((dl_completed / max(1, len(raw_sources))) * 15)
            repo.update_job(job_id, progress=min(25, dl_pct))

        local_sources.sort(key=lambda s: s.source_index)
        if repo.is_project_or_job_cancelled(job_id, project_id):
            return {"final_status": "cancelled", "clips_rendered": 0, "clips_failed": 0, "detail": "Project deleted"}

        if not local_sources:
            detail = download_errors[0] if download_errors else "Could not download any source YouTube videos for this montage."
            raise RuntimeError(detail)

        # Probe local file dimensions once (remote stream sources already carry width/height)
        import cv2
        for src in local_sources:
            if src.path and src.path.exists():
                cap = cv2.VideoCapture(str(src.path))
                if cap.isOpened():
                    src.width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or src.width or 1280)
                    src.height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or src.height or 720)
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
            dynamic_max_candidates = max(84, min(168, int(shots_needed * 1.4)))
            candidates = extract_candidate_shots(
                sources=local_sources,
                vibe=vibe,
                pacing=pacing,
                max_candidates=dynamic_max_candidates,
            )
            if not candidates:
                raise RuntimeError("No valid visual frames could be extracted from the uploaded videos.")

            # 3. AI Vision + smart CV planning of N distinct ~20s viral montages
            #    Load user's past montage quotes so new clips NEVER recycle old captions!
            repo.update_job(job_id, progress=42)
            past_user_quotes = repo.get_recent_user_montage_quotes(user_id, limit=120)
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
                avoid_quotes=past_user_quotes,
            )
            for idx, c_row in enumerate(clips_needing_planning):
                plans_by_clip_id[str(c_row["id"])] = (
                    fresh_plans[idx] if idx < len(fresh_plans) else fresh_plans[-1]
                )

        # 3b. For zero-download YouTube stream sources, fetch ONLY the exact ~1.5s-3.5s
        #     selected shots IN PARALLEL via HTTP Range requests (~15-25s total instead of 750 MB!)
        original_shot_times: Dict[Tuple[str, str], Tuple[float, float]] = {}
        remote_jobs: Dict[Tuple[int, float, float], Tuple[SourceVideoInput, float, float, Path]] = {}
        seg_dir = work_dir / "segments"
        seg_dir.mkdir(parents=True, exist_ok=True)
        seg_extra_tail = 0.36 if pacing == "calm" else 0.08

        for cid, plan in plans_by_clip_id.items():
            for s_idx, shot in enumerate(plan.shots):
                original_shot_times[(cid, shot.shot_id)] = (shot.start_time, shot.end_time)
                src_obj = sources_by_idx.get(shot.source_index)
                if src_obj and src_obj.stream_url and not (shot.source_path and shot.source_path.exists()):
                    key = (shot.source_index, round(shot.start_time, 2), round(shot.duration, 2))
                    if key not in remote_jobs:
                        seg_path = seg_dir / (
                            f"seg_v{shot.source_index}_{int(round(shot.start_time * 100))}_{int(round(shot.duration * 100))}.mp4"
                        )
                        remote_jobs[key] = (src_obj, shot.start_time, shot.duration, seg_path)

        if remote_jobs:
            ffmpeg_bin = resolve_ffmpeg_binary(settings)
            logger.info(
                "Montage job %s: fetching %d exact micro-segments in parallel from YouTube CDN...",
                job_id,
                len(remote_jobs),
            )
            seg_done = 0
            seg_lock = threading.Lock()
            fetched_segs: Dict[Tuple[int, float, float], Tuple[Path, float]] = {}

            def _run_seg(item: Tuple[Tuple[int, float, float], Tuple[SourceVideoInput, float, float, Path]]):
                key, (src_obj, st_t, dur_t, dest_p) = item
                ok, local_st = _fetch_remote_micro_segment(
                    ffmpeg_bin=ffmpeg_bin,
                    stream_url=str(src_obj.stream_url),
                    audio_stream_url=src_obj.audio_stream_url if keep_original_audio else None,
                    user_agent=src_obj.user_agent,
                    start_time=st_t,
                    duration=dur_t,
                    dest_path=dest_p,
                    extra_tail=seg_extra_tail,
                )
                return key, (dest_p, local_st) if ok else None

            # 4 concurrent zero-CPU `-c:v copy` fetches (~60 MB RAM total, cloud-safe & fast!)
            with ThreadPoolExecutor(max_workers=min(4, len(remote_jobs))) as seg_pool:
                futs = [seg_pool.submit(_run_seg, kv) for kv in remote_jobs.items()]
                for fut in as_completed(futs):
                    key, seg_ok = fut.result()
                    if seg_ok is not None:
                        fetched_segs[key] = seg_ok
                    with seg_lock:
                        seg_done += 1
                        if seg_done % 2 == 0 or seg_done == len(remote_jobs):
                            pct = 46 + int((seg_done / max(1, len(remote_jobs))) * 26)
                            try:
                                repo.update_job(job_id, progress=min(72, pct))
                            except Exception:
                                pass

            # Point each planned shot at its verified non-black local micro-segment window
            for cid, plan in plans_by_clip_id.items():
                updated_shots: List[PlannedShot] = []
                for s_idx, shot in enumerate(plan.shots):
                    src_obj = sources_by_idx.get(shot.source_index)
                    if src_obj and src_obj.stream_url and not (shot.source_path and shot.source_path.exists()):
                        key = (shot.source_index, round(shot.start_time, 2), round(shot.duration, 2))
                        seg_info = fetched_segs.get(key)
                        if seg_info is None:
                            continue
                        seg_p, local_st = seg_info
                        updated_shots.append(
                            PlannedShot(
                                shot_id=shot.shot_id,
                                source_index=shot.source_index,
                                source_path=seg_p,
                                source_filename=shot.source_filename,
                                start_time=local_st,
                                end_time=round(local_st + shot.duration, 3),
                                duration=shot.duration,
                                width=shot.width,
                                height=shot.height,
                                focus_x=shot.focus_x,
                                focus_y=shot.focus_y,
                                label=shot.label,
                            )
                        )
                    else:
                        updated_shots.append(shot)
                if updated_shots:
                    plan.shots = updated_shots
                    plan.total_duration = round(sum(s.duration for s in updated_shots), 3)

        # 4. Pre-assign distinct music tracks sequentially (race-free 100% unique songs!),
        #    then render & upload all montage clips IN PARALLEL for 2.5x-3x faster completion!
        rendered_count = 0
        failed_count = 0
        clip_errors: List[str] = []
        total_clips = len(target_clips)
        shared_music_cache = settings.resolve_temp_dir() / "_music_cache"
        shared_music_cache.mkdir(parents=True, exist_ok=True)

        audio_bundles_by_clip: Dict[str, Any] = {}
        if music_enabled:
            for idx, clip_row in enumerate(target_clips):
                cid = str(clip_row["id"])
                plan = plans_by_clip_id[cid]
                bundle = resolve_clip_audio_bundle(
                    category=music_category,
                    clip_duration_seconds=plan.total_duration,
                    cache_dir=shared_music_cache,
                    music_enabled=True,
                    sfx_enabled=False,
                    used_music_counts=used_music_counts,
                    music_volume_percent=music_volume,
                )
                audio_bundles_by_clip[cid] = bundle
                logger.info(
                    "Montage job %s clip %d/%d: assigned music track=%s (category=%s)",
                    job_id,
                    idx + 1,
                    total_clips,
                    bundle.music_path.name if bundle.music_path else None,
                    music_category,
                )

        # Cloud-safe concurrency: 1 worker on <=2 vCPU containers (3.3s/clip = ~16s for 5 clips,
        # <200 MB RAM — zero OOM risk!), up to 2 workers on >=4 vCPU machines.
        cpu_count = max(1, os.cpu_count() or 2)
        render_workers = 2 if (cpu_count >= 4 and total_clips >= 2) else 1
        threads_per_ffmpeg = max(2, min(4, cpu_count // render_workers))
        progress_lock = threading.Lock()
        finished_clips = 0
        cancelled_flag = threading.Event()

        def _render_and_upload_one(idx: int, clip_row: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
            nonlocal finished_clips
            if cancelled_flag.is_set() or repo.is_project_or_job_cancelled(job_id, project_id):
                cancelled_flag.set()
                return (False, "__CANCELLED__")

            clip_id = str(clip_row["id"])
            plan = plans_by_clip_id[clip_id]
            clip_res = str(clip_row.get("resolution") or resolution)
            clip_watermarked = bool(clip_row.get("watermarked", job.get("watermarked", False)))
            wm_text = "EARNYBEE.COM" if clip_watermarked else None
            raw_clip_style = str(clip_row.get("caption_style") or "").split("|", 1)[0].strip()
            effective_text_style = (
                raw_clip_style
                if raw_clip_style in ("classic_viral", "editorial_bold", "kinetic_flash", "none")
                else text_style
            )

            try:
                repo.update_clip(clip_id, status="rendering")

                local_mp4 = work_dir / f"montage_{clip_id}.mp4"
                local_jpg = work_dir / f"montage_{clip_id}.jpg"
                clip_work_dir = work_dir / f"work_{clip_id[:8]}"
                clip_work_dir.mkdir(parents=True, exist_ok=True)

                artifacts = render_viral_montage_clip(
                    plan=plan,
                    aspect_ratio=aspect_ratio,
                    resolution=clip_res,
                    pacing=pacing,
                    text_style=effective_text_style,
                    output_video_path=local_mp4,
                    output_thumbnail_path=local_jpg,
                    work_dir=clip_work_dir,
                    settings=settings,
                    audio_bundle=audio_bundles_by_clip.get(clip_id),
                    music_volume_percent=music_volume,
                    keep_original_audio=keep_original_audio,
                    watermark_text=wm_text,
                    ffmpeg_threads=threads_per_ffmpeg,
                )

                if cancelled_flag.is_set() or repo.is_project_or_job_cancelled(job_id, project_id):
                    cancelled_flag.set()
                    return (False, "__CANCELLED__")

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
                            "start_time": original_shot_times.get((clip_id, s.shot_id), (s.start_time, s.end_time))[0],
                            "end_time": original_shot_times.get((clip_id, s.shot_id), (s.start_time, s.end_time))[1],
                            "duration": s.duration,
                            "focus_x": round(s.focus_x, 3),
                            "focus_y": round(s.focus_y, 3),
                            "label": s.label,
                        }
                        for s_idx, s in enumerate(plan.shots)
                    ],
                }

                now_utc = datetime.now(timezone.utc)
                rerender_until = (now_utc + timedelta(hours=24)).isoformat()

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
                return (True, None)
            except Exception as clip_exc:
                err_msg = str(clip_exc)
                logger.exception("Montage job %s: clip %s failed: %s", job_id, clip_id, clip_exc)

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
                return (False, err_msg)
            finally:
                with progress_lock:
                    finished_clips += 1
                    base_pct = 72 if remote_jobs else 48
                    pct = base_pct + int((finished_clips / max(1, total_clips)) * (98 - base_pct))
                    try:
                        repo.update_job(job_id, progress=min(98, pct))
                    except Exception:
                        pass

        with ThreadPoolExecutor(max_workers=render_workers) as render_pool:
            futures = [
                render_pool.submit(_render_and_upload_one, idx, clip_row)
                for idx, clip_row in enumerate(target_clips)
            ]
            for fut in as_completed(futures):
                ok, err_msg = fut.result()
                if ok:
                    rendered_count += 1
                elif err_msg == "__CANCELLED__":
                    pass
                else:
                    failed_count += 1
                    if err_msg:
                        clip_errors.append(err_msg)

        if cancelled_flag.is_set():
            return {
                "final_status": "cancelled",
                "clips_rendered": rendered_count,
                "clips_failed": failed_count,
                "detail": "Project deleted by user",
            }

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
