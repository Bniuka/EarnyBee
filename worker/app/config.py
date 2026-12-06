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
    max_source_video_minutes: int = 180
    max_previews_per_job: int = 5
    preview_width: int = 540
    preview_height: int = 960
    preview_preset: str = "ultrafast"
    preview_crf: int = 28

    # Storage buckets
    sources_bucket: str = "sources"
    clips_bucket: str = "clips"

    @property
    def is_supabase_configured(self) -> bool:
        return bool(self.supabase_url.strip() and self.supabase_service_role_key.strip())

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
