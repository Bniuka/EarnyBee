"""
End-to-end local verification script for the Phase 5 + 5B Python FastAPI + FFmpeg Viral Auto-Editor.

Tests:
  1. FastAPI /health & /status endpoints
  2. Generates a synthetic 1280x720 (16:9) 6-second MP4 video with audio
  3. Runs OpenCV 9:16 reframing (`compute_9x16_reframe_plan`)
  4. Resolves category-matched copyright-free music bed + hook SFX (`resolve_clip_audio_bundle`)
  5. Generates animated Top Hook Banner + Category Badge + word-by-word ASS captions
  6. Renders 1080x1920 (9:16) H.264/AAC MP4 with voice loudnorm + sidechain-ducked music + hook SFX
  7. Verifies output dimensions, frame count, file size, ASS banner/caption tags, and JPEG thumbnail
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import cv2
from fastapi.testclient import TestClient

WORKER_DIR = Path(__file__).resolve().parents[1]
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from app.config import Settings
from app.main import app
from app.services.audio_assets import resolve_clip_audio_bundle
from app.services.captions import generate_animated_ass_subtitles
from app.services.ffmpeg_renderer import render_vertical_clip, resolve_ffmpeg_binary
from app.services.reframe import compute_9x16_reframe_plan


def _create_synthetic_16x9_video(ffmpeg_bin: str, out_path: Path) -> None:
    cmd = [
        ffmpeg_bin,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=1280x720:rate=30:duration=6",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=6",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        str(out_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"Failed to create synthetic video:\n{proc.stderr}")


def main() -> None:
    settings = Settings(enable_poller=False)
    ffmpeg_bin = resolve_ffmpeg_binary(settings)
    print(f"1. Resolved FFmpeg binary: {ffmpeg_bin}")

    with TestClient(app) as client:
        health = client.get("/health").json()
        status = client.get("/status").json()
        assert health["ffmpeg_available"] is True, f"Unexpected health: {health}"
        assert "poller_running" in status
        print(
            f"2. FastAPI /health OK: opencv={health['opencv_version']}, ffmpeg_available={health['ffmpeg_available']}"
        )

    tmp_dir = Path(tempfile.mkdtemp(prefix="clipper_test_5b_"))
    try:
        src_mp4 = tmp_dir / "source_16x9.mp4"
        _create_synthetic_16x9_video(ffmpeg_bin, src_mp4)
        print(f"3. Generated synthetic 16:9 test source ({src_mp4.stat().st_size:,} bytes)")

        plan = compute_9x16_reframe_plan(src_mp4, start_time=0.5, end_time=5.5)
        assert plan.crop_h == 720
        assert abs((plan.crop_w / plan.crop_h) - (9 / 16)) < 0.02
        print(
            f"4. Reframe plan OK: {plan.source_width}x{plan.source_height} -> "
            f"{plan.to_ffmpeg_crop_filter()} ({plan.strategy})"
        )

        sample_segments = [
            {
                "start": 0.5,
                "end": 3.0,
                "text": "Stop copying someone else's alarm clock.",
                "words": [
                    {"word": "Stop", "start": 0.6, "end": 0.9},
                    {"word": "copying", "start": 0.9, "end": 1.35},
                    {"word": "someone", "start": 1.35, "end": 1.8},
                    {"word": "else's", "start": 1.8, "end": 2.15},
                    {"word": "alarm", "start": 2.15, "end": 2.55},
                    {"word": "clock.", "start": 2.55, "end": 2.95},
                ],
            },
            {
                "start": 3.0,
                "end": 5.4,
                "text": "Protect your highest energy window every day.",
            },
        ]

        # Test two distinct categories: exciting (whoosh SFX) & emotional (pop SFX)
        for category, hook_title, style in [
            ("exciting", "Why 5 AM Waking Ruins Careers", "bold_yellow"),
            ("emotional", "Your Net Worth Is Never Your Self-Worth", "neon_cyan"),
        ]:
            bundle = resolve_clip_audio_bundle(
                category=category,
                music_enabled=True,
                sfx_enabled=True,
                cache_dir=tmp_dir / "audio_cache",
            )
            assert bundle.music_path and bundle.music_path.exists()
            assert bundle.hook_sfx_path and bundle.hook_sfx_path.exists()

            ass_path = tmp_dir / f"clip_{category}.ass"
            generate_animated_ass_subtitles(
                segments=sample_segments,
                clip_start=0.5,
                clip_end=5.5,
                output_path=ass_path,
                caption_style=style,
                hook_title=hook_title,
                category=category,
                hook_banner_enabled=True,
            )
            ass_content = ass_path.read_text(encoding="utf-8")
            assert "Style: HookBanner" in ass_content
            assert "Style: CategoryBadge" in ass_content
            assert hook_title.upper() in ass_content
            assert r"\fscx114\fscy114" in ass_content

            out_mp4 = tmp_dir / f"clip_{category}_9x16.mp4"
            out_jpg = tmp_dir / f"clip_{category}_thumb.jpg"
            artifacts = render_vertical_clip(
                source_video=src_mp4,
                start_time=0.5,
                end_time=5.5,
                reframe_plan=plan,
                ass_subtitle_path=ass_path,
                output_video_path=out_mp4,
                output_thumbnail_path=out_jpg,
                settings=settings,
                audio_bundle=bundle,
            )

            cap = cv2.VideoCapture(str(artifacts.video_path))
            out_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
            out_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
            out_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            cap.release()

            thumb = cv2.imread(str(artifacts.thumbnail_path))
            assert out_w == 1080 and out_h == 1920
            assert out_frames >= 120
            assert thumb is not None and thumb.shape[1] == 1080 and thumb.shape[0] == 1920

            print(
                f"5. [{category}] Viral render OK: {out_w}x{out_h}, {out_frames} frames, "
                f"{artifacts.file_size_bytes:,} bytes | music={bundle.music_path.name}, "
                f"sfx={bundle.hook_sfx_path.name}, thumb=1080x1920"
            )

        print("\nALL PHASE 5B VIRAL AUTO-EDITOR CHECKS PASSED!")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
