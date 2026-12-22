from __future__ import annotations

import logging
import math
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from supabase import Client, create_client

from app.config import Settings
from app.storage.r2_storage import R2StorageClient, is_r2_storage_path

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
        self.r2: Optional[R2StorageClient] = (
            R2StorageClient(
                account_id=settings.r2_account_id,
                access_key_id=settings.r2_access_key_id,
                secret_access_key=settings.r2_secret_access_key,
                bucket_name=settings.r2_bucket_name,
                endpoint=settings.r2_endpoint or None,
            )
            if settings.is_r2_configured
            else None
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

    def get_recent_user_montage_quotes(
        self,
        user_id: str,
        limit: int = 120,
    ) -> List[str]:
        """
        Fetches recently used viral montage overlay quotes for this user across all
        past projects/jobs so newly generated clips never repeat old quotes/captions.
        """
        if not user_id:
            return []
        try:
            res = (
                self.client.table("clips")
                .select("hook_line, hook_title, montage_plan")
                .eq("user_id", user_id)
                .order("created_at", desc=True)
                .limit(limit)
                .execute()
            )
            seen: set[str] = set()
            quotes: List[str] = []
            for row in res.data or []:
                mp = row.get("montage_plan")
                mp_quote = mp.get("overlay_quote") if isinstance(mp, dict) else None
                for raw in (mp_quote, row.get("hook_line"), row.get("hook_title")):
                    txt = str(raw or "").strip()
                    if not txt or len(txt) < 4:
                        continue
                    key = txt.lower()
                    if key not in seen:
                        seen.add(key)
                        quotes.append(txt)
            return quotes
        except Exception as exc:
            logger.warning("Could not load past montage quotes for user %s: %s", user_id, exc)
            return []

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
        hook_title: Optional[str] = None,
        hook_line: Optional[str] = None,
        reason: Optional[str] = None,
        score: Optional[float] = None,
        category: Optional[str] = None,
        start_time: Optional[float] = None,
        end_time: Optional[float] = None,
        montage_plan: Optional[Dict[str, Any]] = None,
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
        if hook_title is not None:
            payload["hook_title"] = hook_title
        if hook_line is not None:
            payload["hook_line"] = hook_line
        if reason is not None:
            payload["reason"] = reason
        if score is not None:
            payload["score"] = round(float(score), 2)
        if category is not None:
            payload["category"] = category
        if start_time is not None:
            payload["start_time"] = round(float(start_time), 3)
        if end_time is not None:
            payload["end_time"] = round(float(end_time), 3)
        if montage_plan is not None:
            payload["montage_plan"] = montage_plan
        if payload:
            try:
                self.client.table("clips").update(payload).eq("id", clip_id).execute()
            except Exception as exc:
                if "montage_plan" in payload and "montage_plan" in str(exc).lower():
                    payload.pop("montage_plan", None)
                    if payload:
                        self.client.table("clips").update(payload).eq("id", clip_id).execute()
                else:
                    raise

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
                "p_idempotency_key": f"clip_consume:{reservation_id}:{clip_id}",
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
                "p_idempotency_key": f"clip_refund:{reservation_id}:{clip_id}",
                "p_amount": round(float(amount), 2),
                "p_clip_id": clip_id,
                "p_note": note or f"Automatic refund: clip {clip_id} failed to render",
            },
        ).execute()
        rows = res.data if isinstance(res.data, list) else ([res.data] if res.data else [])
        return rows[0] if rows else {"ok": False}

    def refund_analysis_credits(
        self,
        reservation_id: str,
        job_id: str,
        note: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Atomically refunds reserved analysis fee (idempotent) if transcription fails on the worker."""
        res = self.client.rpc(
            "refund_credits",
            {
                "p_reservation_id": reservation_id,
                "p_idempotency_key": f"analysis_refund:{job_id}",
                "p_amount": None,
                "p_clip_id": None,
                "p_note": note or "Automatic analysis fee refund after transcription failure",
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

    def is_project_or_job_cancelled(self, job_id: str, project_id: str) -> bool:
        """
        Returns True if the user deleted the project (row vanished) or cancelled
        the job while the worker is mid-render so we abort immediately and avoid
        uploading orphaned files into R2 or Supabase Storage.
        """
        try:
            proj_res = (
                self.client.table("projects")
                .select("id")
                .eq("id", project_id)
                .limit(1)
                .execute()
            )
            if not (proj_res.data or []):
                return True
            job_res = (
                self.client.table("jobs")
                .select("id, status, error_message")
                .eq("id", job_id)
                .limit(1)
                .execute()
            )
            rows = job_res.data or []
            if not rows:
                return True
            row = rows[0]
            if row.get("status") == "failed" and "deleted by user" in str(
                row.get("error_message") or ""
            ).lower():
                return True
            return False
        except Exception:
            return False

    # ------------------------------------------------------------------
    # Storage (Cloudflare R2 $0 egress primary; Supabase Storage fallback)
    # ------------------------------------------------------------------
    def download_source_video(self, storage_path: str, destination: Path) -> Path:
        destination.parent.mkdir(parents=True, exist_ok=True)
        if is_r2_storage_path(storage_path):
            if not self.r2:
                raise RuntimeError(
                    "Project source is stored in Cloudflare R2, but R2 credentials are not set in worker/.env."
                )
            return self.r2.download_file(storage_path, destination)

        raw_bytes = self.client.storage.from_(self.settings.sources_bucket).download(
            storage_path
        )
        destination.write_bytes(raw_bytes)
        return destination

    def delete_clip_artifact(self, storage_path: Optional[str]) -> None:
        """Best-effort cleanup for a single artifact (used when a project is deleted mid-upload)."""
        if not storage_path:
            return
        try:
            if is_r2_storage_path(storage_path):
                if self.r2:
                    self.r2.delete_object(storage_path)
            else:
                self.client.storage.from_(self.settings.clips_bucket).remove(
                    [storage_path.lstrip("/")]
                )
        except Exception as exc:
            logger.warning("Cleanup delete failed for %s (%s)", storage_path, exc)

    def upload_clip_artifact(
        self, local_path: Path, storage_path: str, content_type: str
    ) -> str:
        """
        Uploads a clip MP4/JPEG:
          - Primary: Cloudflare R2 (`r2:clips/{storage_path}`) — $0 egress!
          - Fallback: Supabase Storage (`clips` bucket) when R2 is not configured.
        Returns the final storage path to persist in Postgres.
        """
        clean_path = storage_path.lstrip("/")
        if self.r2 is not None:
            r2_key = (
                clean_path
                if clean_path.startswith("clips/")
                else f"clips/{clean_path}"
            )
            return self.r2.upload_file(local_path, r2_key, content_type)

        data = local_path.read_bytes()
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
