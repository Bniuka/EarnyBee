from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

import cv2
from fastapi import Depends, FastAPI, Header, HTTPException

from app.config import Settings, get_settings
from app.db.supabase_client import WorkerRepository
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary
from app.services.processor import process_job

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("clipper.worker")


@dataclass
class WorkerState:
    poller_running: bool = False
    active_job_id: Optional[str] = None
    jobs_processed: int = 0
    jobs_failed: int = 0
    last_poll_at: Optional[str] = None
    last_error: Optional[str] = None


state = WorkerState()
_stop_event = asyncio.Event()
_job_lock = asyncio.Lock()


async def _poll_loop(settings: Settings) -> None:
    if not settings.is_supabase_configured:
        logger.warning(
            "Supabase credentials missing (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY). "
            "Background job poller paused until configured."
        )
        return

    repo = WorkerRepository(settings)
    state.poller_running = True
    logger.info(
        "Job poller started (interval=%.1fs).", settings.poll_interval_seconds
    )

    try:
        while not _stop_event.is_set():
            state.last_poll_at = datetime.now(timezone.utc).isoformat()
            try:
                if not _job_lock.locked():
                    job = await asyncio.to_thread(repo.fetch_next_pending_job)
                    if job:
                        async with _job_lock:
                            state.active_job_id = str(job["id"])
                            try:
                                summary = await asyncio.to_thread(
                                    process_job, repo, settings, job
                                )
                                if summary.final_status == "failed":
                                    state.jobs_failed += 1
                                    state.last_error = summary.detail
                                else:
                                    state.jobs_processed += 1
                            finally:
                                state.active_job_id = None
                        # Immediately check if another job is waiting
                        continue
            except Exception as exc:
                state.last_error = str(exc)
                logger.exception("Error during poll iteration: %s", exc)

            try:
                await asyncio.wait_for(
                    _stop_event.wait(), timeout=settings.poll_interval_seconds
                )
            except asyncio.TimeoutError:
                pass
    finally:
        state.poller_running = False
        logger.info("Job poller stopped.")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    _stop_event.clear()
    poller_task: Optional[asyncio.Task] = None

    if settings.enable_poller:
        poller_task = asyncio.create_task(_poll_loop(settings))

    yield

    _stop_event.set()
    if poller_task:
        try:
            await asyncio.wait_for(poller_task, timeout=10.0)
        except asyncio.TimeoutError:
            poller_task.cancel()


app = FastAPI(
    title="Clipper Video Worker",
    version="0.1.0",
    description="FastAPI + FFmpeg background worker for 9:16 face-focused reframing and animated word-by-word captions.",
    lifespan=lifespan,
)


def _verify_worker_secret(
    authorization: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> None:
    expected = settings.worker_api_secret.strip()
    if not expected:
        return
    if not authorization or authorization != f"Bearer {expected}":
        raise HTTPException(status_code=401, detail="Invalid or missing worker secret.")


@app.get("/health")
def health(settings: Settings = Depends(get_settings)):
    ffmpeg_ok = False
    ffmpeg_bin = None
    try:
        ffmpeg_bin = resolve_ffmpeg_binary(settings)
        ffmpeg_ok = True
    except Exception:
        ffmpeg_ok = False

    return {
        "status": "ok" if ffmpeg_ok else "degraded",
        "ffmpeg_available": ffmpeg_ok,
        "ffmpeg_binary": ffmpeg_bin,
        "opencv_version": cv2.__version__,
        "supabase_configured": settings.is_supabase_configured,
        "groq_whisper_configured": bool(settings.groq_api_key.strip()),
        "gemini_vision_configured": bool(settings.gemini_api_key.strip()),
        "gemini_model": settings.gemini_model,
        "poller_running": state.poller_running,
    }


@app.get("/status")
def worker_status():
    return {
        "poller_running": state.poller_running,
        "active_job_id": state.active_job_id,
        "jobs_processed": state.jobs_processed,
        "jobs_failed": state.jobs_failed,
        "last_poll_at": state.last_poll_at,
        "last_error": state.last_error,
    }


@app.post("/jobs/{job_id}/process", dependencies=[Depends(_verify_worker_secret)])
async def trigger_job_processing(
    job_id: str,
    settings: Settings = Depends(get_settings),
):
    """
    On-demand endpoint to process a specific job immediately (for webhooks or admin triggers).
    """
    if not settings.is_supabase_configured:
        raise HTTPException(
            status_code=503,
            detail="Supabase service credentials are not configured on this worker.",
        )

    repo = WorkerRepository(settings)
    job = await asyncio.to_thread(repo.get_job, job_id)
    if not job:
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")

    if job.get("status") not in ("transcribing", "rendering"):
        raise HTTPException(
            status_code=409,
            detail=f"Job {job_id} has status '{job.get('status')}' and is not ready for worker processing.",
        )

    async with _job_lock:
        state.active_job_id = job_id
        try:
            summary = await asyncio.to_thread(process_job, repo, settings, job)
            if summary.final_status == "failed":
                state.jobs_failed += 1
            else:
                state.jobs_processed += 1
            return {
                "job_id": summary.job_id,
                "project_id": summary.project_id,
                "final_status": summary.final_status,
                "clips_rendered": summary.clips_rendered,
                "clips_failed": summary.clips_failed,
                "minutes_used": summary.minutes_used,
                "detail": summary.detail,
            }
        finally:
            state.active_job_id = None
