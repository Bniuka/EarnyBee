"""
End-to-end local verification script for the Phase 5 Python FastAPI + FFmpeg worker.

Tests:
  1. Generates a synthetic 1280x720 (16:9) 6-second MP4 video with audio
  2. Runs OpenCV 9:16 reframing (`compute_9x16_reframe_plan`)
  3. Generates animated word-by-word ASS subtitles (`generate_animated_ass_subtitles`)
  4. Renders a real 1080x1920 (9:16) H.264/AAC MP4 + JPEG thumbnail via FFmpeg (`render_vertical_clip`)
  5. Verifies output dimensions, frame count, file size, ASS animation tags, and FastAPI /health + /status
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import cv2
from fastapi.testclient import TestClient

# Allow running from repo root or worker/
WORKER_DIR = Path(__file__).resolve().parents[1]
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from app.config import Settings
from app.main import app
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

    # Test FastAPI endpoints
    with TestClient(app) as client:
        health = client.get("/health").json()
        status = client.get("/status").json()
        assert health["ffmpeg_available"] is True, f"Unexpected health: {health}"
        assert "poller_running" in status
        print(f"2. FastAPI /health OK: opencv={health['opencv_version']}, ffmpeg_available={health['ffmpeg_available']}")

    tmp_dir = Path(tempfile.mkdtemp(prefix="clipper_test_"))
    try:
        src_mp4 = tmp_dir / "source_16x9.mp4"
        _create_synthetic_16x9_video(ffmpeg_bin, src_mp4)
        print(f"3. Generated synthetic 16:9 test source ({src_mp4.stat().st_size:,} bytes)")

        # Run 9:16 reframing analysis
        plan = compute_9x16_reframe_plan(src_mp4, start_time=0.5, end_time=5.5)
        print(
            f"4. Reframe plan: src={plan.source_width}x{plan.source_height} -> "
            f"crop={plan.crop_w}x{plan.crop_h}@{plan.default_crop_x},{plan.crop_y} "
            f"(strategy={plan.strategy}, filter={plan.to_ffmpeg_crop_filter()})"
        )
        assert plan.crop_h == 720
        assert abs((plan.crop_w / plan.crop_h) - (9 / 16)) < 0.02

        # Generate animated word-by-word ASS captions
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
        ass_path = tmp_dir / "clip.ass"
        generate_animated_ass_subtitles(
            segments=sample_segments,
            clip_start=0.5,
            clip_end=5.5,
            output_path=ass_path,
            caption_style="bold_yellow",
        )
        ass_content = ass_path.read_text(encoding="utf-8")
        dialogue_count = sum(1 for line in ass_content.splitlines() if line.startswith("Dialogue:"))
        assert dialogue_count >= 12, f"Expected word-by-word dialogues, got {dialogue_count}"
        assert r"\fscx114\fscy114" in ass_content
        print(f"5. Generated animated ASS captions: {dialogue_count} word-by-word Dialogue events")

        # Render full 1080x1920 9:16 vertical clip + thumbnail via FFmpeg
        out_mp4 = tmp_dir / "clip_9x16.mp4"
        out_jpg = tmp_dir / "clip_thumb.jpg"
        artifacts = render_vertical_clip(
            source_video=src_mp4,
            start_time=0.5,
            end_time=5.5,
            reframe_plan=plan,
            ass_subtitle_path=ass_path,
            output_video_path=out_mp4,
            output_thumbnail_path=out_jpg,
            settings=settings,
        )

        # Verify output video dimensions via OpenCV
        cap = cv2.VideoCapture(str(artifacts.video_path))
        out_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        out_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        out_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        cap.release()

        thumb = cv2.imread(str(artifacts.thumbnail_path))
        assert out_w == 1080 and out_h == 1920, f"Expected 1080x1920, got {out_w}x{out_h}"
        assert out_frames >= 120, f"Expected ~150 frames for 5s@30fps, got {out_frames}"
        assert thumb is not None and thumb.shape[1] == 1080 and thumb.shape[0] == 1920

        print(
            f"6. Rendered 9:16 vertical clip OK: {out_w}x{out_h}, {out_frames} frames, "
            f"{artifacts.file_size_bytes:,} bytes | thumbnail={thumb.shape[1]}x{thumb.shape[0]}"
        )
        print("\nALL PHASE 5 WORKER RENDER PIPELINE CHECKS PASSED!")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
