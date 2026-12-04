from __future__ import annotations

import logging
import math
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from supabase import Client, create_client

from app.config import Settings

logger = logging.getLogger(__name__)


class WorkerRepository:
    """
    Service-role Supabase repository used exclusively by the backend Python worker
    to poll jobs, download user sources, upload rendered clips/thumbnails,
    update progress/status, and record usage_events.
    """

    def __init__(self, settings: Settings) -> None:
        if not settings.is_supabase_configured:
            raise RuntimeError(
                "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in worker/.env."
            )
        self.settings = settings
        self.client: Client = create_client(
            settings.supabase_url.strip(),
            settings.supabase_service_role_key.strip(),
        )

    # ------------------------------------------------------------------
    # Jobs
    # ------------------------------------------------------------------
    def fetch_next_pending_job(self) -> Optional[Dict[str, Any]]:
        """
        Polls the oldest job waiting on the worker:
          - status = 'transcribing' (needs Whisper/Groq word-level transcription)
          - status = 'rendering_previews' (Phase 6 Step 6 cheap low-res previews)
          - status = 'exporting' (Phase 6 Step 7 paid/free final exports with credit settle)
          - status = 'rendering' (legacy Phase 5 direct render)
        """
        res = (
            self.client.table("jobs")
            .select("*")
            .in_("status", ["transcribing", "rendering_previews", "exporting", "rendering"])
            .order("created_at", desc=False)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        return rows[0] if rows else None

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        res = self.client.table("jobs").select("*").eq("id", job_id).limit(1).execute()
        rows = res.data or []
        return rows[0] if rows else None

    def update_job(
        self,
        job_id: str,
        *,
        status: Optional[str] = None,
        progress: Optional[int] = None,
        error_message: Optional[str] = None,
        needs_whisper_transcription: Optional[bool] = None,
    ) -> None:
        payload: Dict[str, Any] = {}
        if status is not None:
            payload["status"] = status
        if progress is not None:
            payload["progress"] = max(0, min(100, int(progress)))
        if error_message is not None:
            payload["error_message"] = error_message
        if needs_whisper_transcription is not None:
            payload["needs_whisper_transcription"] = needs_whisper_transcription

        if payload:
            self.client.table("jobs").update(payload).eq("id", job_id).execute()

    # ------------------------------------------------------------------
    # Projects & Transcripts
    # ------------------------------------------------------------------
    def get_project(self, project_id: str) -> Optional[Dict[str, Any]]:
        res = (
            self.client.table("projects")
            .select("*")
            .eq("id", project_id)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        return rows[0] if rows else None

    def update_project_duration(self, project_id: str, duration_seconds: int) -> None:
        self.client.table("projects").update(
            {"duration_seconds": int(duration_seconds)}
        ).eq("id", project_id).execute()

    def get_latest_transcript_segments(self, project_id: str) -> List[Dict[str, Any]]:
        res = (
            self.client.table("transcripts")
            .select("id, segments")
            .eq("project_id", project_id)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        if not rows:
            return []
        segs = rows[0].get("segments")
        return segs if isinstance(segs, list) else []

    def save_transcript_segments(
        self, project_id: str, segments: List[Dict[str, Any]]
    ) -> str:
        res = (
            self.client.table("transcripts")
            .insert({"project_id": project_id, "segments": segments})
            .execute()
        )
        rows = res.data or []
        return str(rows[0]["id"]) if rows else ""

    # ------------------------------------------------------------------
    # Clips
    # ------------------------------------------------------------------
    def get_clips_for_job(self, job_id: str) -> List[Dict[str, Any]]:
        res = (
            self.client.table("clips")
            .select("*")
            .eq("job_id", job_id)
            .order("score", desc=True)
            .execute()
        )
        return res.data or []

    def update_clip(
        self,
        clip_id: str,
        *,
        status: Optional[str] = None,
        storage_path: Optional[str] = None,
        thumbnail_path: Optional[str] = None,
        preview_status: Optional[str] = None,
        preview_storage_path: Optional[str] = None,
        credit_status: Optional[str] = None,
        exported_at: Optional[str] = None,
        free_rerender_until: Optional[str] = None,
    ) -> None:
        payload: Dict[str, Any] = {}
        if status is not None:
            payload["status"] = status
        if storage_path is not None:
            payload["storage_path"] = storage_path
        if thumbnail_path is not None:
            payload["thumbnail_path"] = thumbnail_path
        if preview_status is not None:
            payload["preview_status"] = preview_status
        if preview_storage_path is not None:
            payload["preview_storage_path"] = preview_storage_path
        if credit_status is not None:
            payload["credit_status"] = credit_status
        if exported_at is not None:
            payload["exported_at"] = exported_at
        if free_rerender_until is not None:
            payload["free_rerender_until"] = free_rerender_until
        if payload:
            self.client.table("clips").update(payload).eq("id", clip_id).execute()

    # ------------------------------------------------------------------
    # Phase 6 Atomic Credit Settlement RPCs (Service Role)
    # ------------------------------------------------------------------
    def consume_clip_credits(
        self,
        reservation_id: str,
        clip_id: str,
        amount: float,
        note: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Atomically consumes reserved credits for a clip that finished rendering."""
        res = self.client.rpc(
            "consume_credits",
            {
                "p_reservation_id": reservation_id,
                "p_idempotency_key": f"clip_consume:{clip_id}",
                "p_amount": round(float(amount), 2),
                "p_clip_id": clip_id,
                "p_note": note or f"Clip {clip_id} exported successfully",
            },
        ).execute()
        rows = res.data if isinstance(res.data, list) else ([res.data] if res.data else [])
        return rows[0] if rows else {"ok": False}

    def refund_clip_credits(
        self,
        reservation_id: str,
        clip_id: str,
        amount: float,
        note: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Atomically refunds reserved credits (exactly once) for a clip that failed."""
        res = self.client.rpc(
            "refund_credits",
            {
                "p_reservation_id": reservation_id,
                "p_idempotency_key": f"clip_refund:{clip_id}",
                "p_amount": round(float(amount), 2),
                "p_clip_id": clip_id,
                "p_note": note or f"Automatic refund: clip {clip_id} failed to render",
            },
        ).execute()
        rows = res.data if isinstance(res.data, list) else ([res.data] if res.data else [])
        return rows[0] if rows else {"ok": False}

    # ------------------------------------------------------------------
    # Usage Events & Credits
    # ------------------------------------------------------------------
    def record_usage_event(
        self, user_id: str, job_id: str, duration_seconds: float
    ) -> int:
        """
        Records a usage_events row (`minutes_used = ceil(duration_seconds / 60)`, min 1)
        and safely decrements profiles.credits_minutes (clamped at 0).
        Idempotent per job_id so retries never double-charge a user.
        """
        existing = (
            self.client.table("usage_events")
            .select("id, minutes_used")
            .eq("job_id", job_id)
            .limit(1)
            .execute()
        )
        if existing.data:
            return int(existing.data[0]["minutes_used"])

        minutes_used = max(1, int(math.ceil(max(1.0, duration_seconds) / 60.0)))

        self.client.table("usage_events").insert(
            {
                "user_id": user_id,
                "job_id": job_id,
                "minutes_used": minutes_used,
            }
        ).execute()

        # Decrement user's remaining credits safely
        profile_res = (
            self.client.table("profiles")
            .select("credits_minutes")
            .eq("id", user_id)
            .limit(1)
            .execute()
        )
        if profile_res.data:
            current_credits = int(profile_res.data[0].get("credits_minutes", 0))
            new_credits = max(0, current_credits - minutes_used)
            self.client.table("profiles").update(
                {"credits_minutes": new_credits}
            ).eq("id", user_id).execute()

        logger.info(
            "Recorded usage_event for user=%s job=%s minutes_used=%d",
            user_id,
            job_id,
            minutes_used,
        )
        return minutes_used

    # ------------------------------------------------------------------
    # Storage (Private per-user buckets: "sources" and "clips")
    # ------------------------------------------------------------------
    def download_source_video(self, storage_path: str, destination: Path) -> Path:
        destination.parent.mkdir(parents=True, exist_ok=True)
        raw_bytes = self.client.storage.from_(self.settings.sources_bucket).download(
            storage_path
        )
        destination.write_bytes(raw_bytes)
        return destination

    def upload_clip_artifact(
        self, local_path: Path, storage_path: str, content_type: str
    ) -> str:
        """
        Uploads a clip MP4/JPEG to Supabase Storage over HTTP/1.1 with generous
        write timeouts (180s) and 3 retries to prevent `httpx.WriteTimeout` on
        larger video files over slower home uplinks.
        """
        data = local_path.read_bytes()
        clean_path = storage_path.lstrip("/")
        url = (
            f"{self.settings.supabase_url.rstrip('/')}"
            f"/storage/v1/object/{self.settings.clips_bucket}/{clean_path}"
        )
        headers = {
            "Authorization": f"Bearer {self.settings.supabase_service_role_key}",
            "apikey": self.settings.supabase_service_role_key,
            "Content-Type": content_type,
            "x-upsert": "true",
        }
        timeout = httpx.Timeout(connect=20.0, read=120.0, write=180.0, pool=20.0)

        last_exc: Optional[Exception] = None
        for attempt in range(1, 4):
            try:
                with httpx.Client(http2=False, timeout=timeout) as client:
                    resp = client.post(url, headers=headers, content=data)
                if resp.status_code in (200, 201):
                    return storage_path
                raise RuntimeError(
                    f"Storage upload failed (HTTP {resp.status_code}): {resp.text[:250]}"
                )
            except Exception as exc:
                last_exc = exc
                logger.warning(
                    "Storage upload attempt %d/3 failed for %s (%s)",
                    attempt,
                    storage_path,
                    exc,
                )
                if attempt < 3:
                    time.sleep(1.5 * attempt)

        raise RuntimeError(f"Upload failed after 3 attempts: {last_exc}")
