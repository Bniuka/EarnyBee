from functools import lru_cache
from pathlib import Path
from typing import Optional

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Supabase backend credentials (never hardcoded)
    supabase_url: str = ""
    supabase_service_role_key: str = ""

    # Optional bearer secret to protect manual FastAPI trigger routes
    worker_api_secret: str = ""

    # Groq Whisper (for word-level transcription when no YouTube captions exist)
    groq_api_key: str = ""
    groq_whisper_model: str = "whisper-large-v3-turbo"

    # Gemini Vision (for AI viral montage scene capturing & hook quote generation)
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_fallback_model: str = "gemini-3.1-flash-lite"

    # Optional yt-dlp YouTube cookie authentication (needed on cloud datacenter IPs)
    ytdlp_cookies_file: Optional[str] = None
    ytdlp_cookies_b64: str = ""

    # Poller configuration
    poll_interval_seconds: float = 5.0
    enable_poller: bool = True

    # Rendering output defaults (9:16 vertical HD)
    output_width: int = 1080
    output_height: int = 1920
    output_fps: int = 30
    ffmpeg_preset: str = "superfast"
    ffmpeg_crf: int = 23
    ffmpeg_path: Optional[str] = None
    temp_work_dir: Optional[str] = None

    # Phase 6 preview & abuse-protection compute controls
    max_source_video_minutes: Optional[int] = None
    max_previews_per_job: int = 5
    preview_width: int = 540
    preview_height: int = 960
    preview_preset: str = "ultrafast"
    preview_crf: int = 28

    # Storage buckets (Supabase fallback)
    sources_bucket: str = "sources"
    clips_bucket: str = "clips"

    # Cloudflare R2 Object Storage ($0 egress for source videos, clips, previews & thumbnails)
    r2_account_id: str = ""
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    r2_bucket_name: str = ""
    r2_endpoint: str = ""

    @property
    def is_supabase_configured(self) -> bool:
        return bool(self.supabase_url.strip() and self.supabase_service_role_key.strip())

    @property
    def is_r2_configured(self) -> bool:
        return bool(
            self.r2_account_id.strip()
            and self.r2_access_key_id.strip()
            and self.r2_secret_access_key.strip()
            and self.r2_bucket_name.strip()
            and not self.r2_account_id.strip().startswith("your_")
            and not self.r2_access_key_id.strip().startswith("your_")
        )

    def resolve_temp_dir(self) -> Path:
        if self.temp_work_dir:
            p = Path(self.temp_work_dir)
            p.mkdir(parents=True, exist_ok=True)
            return p
        p = Path.cwd() / ".worker_tmp"
        p.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
