from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.config import Settings
from app.services.captions import extract_fallback_layout_mode
from app.services.ffmpeg_renderer import resolve_ffmpeg_binary
from app.services.reframe import (
    _DetectedFace,
    _FrameSample,
    _build_multi_layout_plan,
    compute_9x16_reframe_plan,
    normalize_layout_mode,
)


def _make_sample(
    rel_t: float,
    faces: list[tuple[float, float, float, float]],
    bg_color: int = 30,
    noise_seed: int = 0,
    main_motion: bool = False,
) -> _FrameSample:
    h, w = 216, 384
    if main_motion:
        rng = np.random.default_rng(noise_seed)
        gray = rng.integers(0, 255, size=(h, w), dtype=np.uint8)
        # Keep top-left webcam calm
        gray[0:85, 0:115] = 80
    else:
        gray = np.full((h, w), bg_color, dtype=np.uint8)
        # Draw crisp static UI box lines (ScreenShare slides/YouTube look)
        cv2.rectangle(gray, (130, 30), (360, 190), 210, 2)
        cv2.line(gray, (140, 80), (350, 80), 180, 2)
    bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    fboxes = [
        _DetectedFace(
            cx=cx,
            cy=cy,
            fw=fw,
            fh=fh,
            score=0.95,
            mouth_patch=None,
            torso_hist=None,
            torso_box=(0, 0, 10, 10),
        )
        for (cx, cy, fw, fh) in faces
    ]
    return _FrameSample(
        rel_t=rel_t,
        small_gray=gray,
        small_hsv=hsv,
        faces=fboxes,
        is_cut=False,
    )


class TestAiReframeLayouts(unittest.TestCase):
    def test_normalize_and_fallback_layout_token(self) -> None:
        self.assertEqual(normalize_layout_mode("SPLIT"), "split")
        self.assertEqual(normalize_layout_mode("three_person"), "three_person")
        self.assertEqual(normalize_layout_mode("unknown"), "auto")
        self.assertEqual(
            extract_fallback_layout_mode("default@middle#v40#st1#lm_gameplay"),
            "gameplay",
        )
        self.assertEqual(
            extract_fallback_layout_mode("bold_yellow#lm_screenshare"),
            "screenshare",
        )
        self.assertIsNone(extract_fallback_layout_mode("default#v25"))

    def test_auto_detects_three_person_layout(self) -> None:
        samples = [
            _make_sample(
                i * 0.25,
                [
                    (100, 60, 34, 42),   # Top-left speaker
                    (284, 60, 34, 42),   # Top-right speaker
                    (192, 160, 34, 42),  # Bottom-center speaker
                ],
            )
            for i in range(10)
        ]
        plan = _build_multi_layout_plan(
            requested_layout="auto",
            samples=samples,
            src_w=1280,
            src_h=720,
            small_w=384,
            small_h=216,
            scale=384.0 / 1280.0,
            crop_w=404,
            crop_h=720,
            crop_y=0,
            center_crop_x=438,
        )
        self.assertIsNotNone(plan)
        assert plan is not None
        self.assertEqual(plan.layout, "three_person")
        self.assertEqual(len(plan.regions), 3)

    def test_auto_detects_two_person_split_layout(self) -> None:
        samples = [
            _make_sample(
                i * 0.25,
                [
                    (92, 95, 38, 48),   # Left speaker
                    (292, 95, 38, 48),  # Right speaker
                ],
            )
            for i in range(10)
        ]
        plan = _build_multi_layout_plan(
            requested_layout="auto",
            samples=samples,
            src_w=1280,
            src_h=720,
            small_w=384,
            small_h=216,
            scale=384.0 / 1280.0,
            crop_w=404,
            crop_h=720,
            crop_y=0,
            center_crop_x=438,
        )
        self.assertIsNotNone(plan)
        assert plan is not None
        self.assertEqual(plan.layout, "split")
        self.assertEqual(len(plan.regions), 2)
        self.assertLess(plan.regions[0].src_x, plan.regions[1].src_x)

    def test_auto_detects_gameplay_vs_screenshare_corner_cam(self) -> None:
        gameplay_samples = [
            _make_sample(
                i * 0.25,
                [(55, 42, 28, 34)],  # Fixed top-left webcam
                noise_seed=100 + i,
                main_motion=True,
            )
            for i in range(10)
        ]
        gp_plan = _build_multi_layout_plan(
            requested_layout="auto",
            samples=gameplay_samples,
            src_w=1280,
            src_h=720,
            small_w=384,
            small_h=216,
            scale=384.0 / 1280.0,
            crop_w=404,
            crop_h=720,
            crop_y=0,
            center_crop_x=438,
        )
        self.assertIsNotNone(gp_plan)
        assert gp_plan is not None
        self.assertEqual(gp_plan.layout, "gameplay")
        self.assertEqual(gp_plan.regions[1].fit_mode, "cover")

        screenshare_samples = [
            _make_sample(
                i * 0.25,
                [(55, 92, 28, 34)],  # Fixed left sidebar webcam
                main_motion=False,
            )
            for i in range(10)
        ]
        ss_plan = _build_multi_layout_plan(
            requested_layout="auto",
            samples=screenshare_samples,
            src_w=1280,
            src_h=720,
            small_w=384,
            small_h=216,
            scale=384.0 / 1280.0,
            crop_w=404,
            crop_h=720,
            crop_y=0,
            center_crop_x=438,
        )
        self.assertIsNotNone(ss_plan)
        assert ss_plan is not None
        self.assertEqual(ss_plan.layout, "screenshare")
        self.assertEqual(ss_plan.regions[1].fit_mode, "contain")

    def test_ffmpeg_renders_all_five_layouts_to_exact_9x16(self) -> None:
        settings = Settings()
        ffmpeg = resolve_ffmpeg_binary(settings)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src_mp4 = tmp_dir / "source_16x9.mp4"

            # Generate a crisp 1.2s 1280x720 4-color-quadrant test clip via FFmpeg
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=1280x720:rate=24:duration=1.2",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    str(src_mp4),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

            for mode in ("fill", "split", "three_person", "gameplay", "screenshare"):
                plan = compute_9x16_reframe_plan(
                    video_path=src_mp4,
                    start_time=0.0,
                    end_time=1.0,
                    smart_tracking=True,
                    layout_mode=mode,
                )
                self.assertEqual(plan.layout, mode)

                fc_parts = plan.build_ffmpeg_video_filter(
                    input_label="0:v",
                    output_label="vout",
                    target_w=540,
                    target_h=960,
                    tag_prefix=f"t_{mode}",
                )
                out_mp4 = tmp_dir / f"out_{mode}.mp4"
                subprocess.run(
                    [
                        ffmpeg,
                        "-y",
                        "-i",
                        str(src_mp4),
                        "-filter_complex",
                        ";".join(fc_parts),
                        "-map",
                        "[vout]",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "ultrafast",
                        "-pix_fmt",
                        "yuv420p",
                        str(out_mp4),
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                self.assertTrue(out_mp4.exists() and out_mp4.stat().st_size > 2000)

                cap = cv2.VideoCapture(str(out_mp4))
                try:
                    ok, frame = cap.read()
                    self.assertTrue(ok and frame is not None, f"Failed reading frame for {mode}")
                    assert frame is not None
                    self.assertEqual(frame.shape[1], 540, f"Wrong width for {mode}")
                    self.assertEqual(frame.shape[0], 960, f"Wrong height for {mode}")
                    # Verify both top and bottom halves contain real non-black rendered pixels
                    self.assertGreater(float(np.mean(frame[:440, :])), 10.0, f"Top empty for {mode}")
                    self.assertGreater(float(np.mean(frame[520:, :])), 10.0, f"Bottom empty for {mode}")
                finally:
                    cap.release()


if __name__ == "__main__":
    unittest.main()
