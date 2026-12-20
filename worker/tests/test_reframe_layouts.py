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

    def test_auto_detects_small_hires_webcam_in_bottom_right_when_384px_misses(self) -> None:
        """
        Regression test: when the 384x216 full-frame pass misses a tiny ~16% corner webcam
        (`faces=[]`), high-res perimeter scanning (`webcam_faces`) on sparse keyframes must
        still auto-detect Gameplay and crop the bottom-right streamer onto the top slot.
        """
        h, w = 216, 384
        samples: list[_FrameSample] = []
        for i in range(20):
            rng = np.random.default_rng(300 + i)
            gray = rng.integers(30, 230, size=(h, w), dtype=np.uint8)
            # Draw a static bottom-right webcam overlay box (x=312..378, y=156..210)
            gray[156:210, 312:378] = 65
            cv2.rectangle(gray, (312, 156), (378, 210), 235, 2)
            bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
            hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
            # High-res pass runs every 2nd sample; detects compact face in bottom-right
            hi_scanned = (i % 2 == 0)
            wf = (
                [
                    _DetectedFace(
                        cx=345.0,
                        cy=182.0,
                        fw=18.0,
                        fh=22.0,
                        score=0.72,
                        mouth_patch=None,
                        torso_hist=None,
                        torso_box=(0, 0, 10, 10),
                    )
                ]
                if hi_scanned
                else []
            )
            samples.append(
                _FrameSample(
                    rel_t=i * 0.25,
                    small_gray=gray,
                    small_hsv=hsv,
                    faces=[],  # 384px pass missed small face completely!
                    is_cut=False,
                    webcam_faces=wf,
                    hi_res_scanned=hi_scanned,
                )
            )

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
        self.assertEqual(plan.layout, "gameplay")
        self.assertEqual(len(plan.regions), 2)
        top_reg, bot_reg = plan.regions[0], plan.regions[1]
        # Top slot MUST capture the bottom-right streamer (x > 900, y > 450), NOT top-left!
        self.assertGreater(top_reg.src_x, 900)
        self.assertGreater(top_reg.src_y, 450)
        # Bottom slot MUST capture the center gameplay
        self.assertGreater(bot_reg.src_x, 200)
        self.assertLess(bot_reg.src_x, 500)
        self.assertEqual(bot_reg.fit_mode, "cover")

    def test_auto_detects_gameplay_with_ingame_npc_face_and_mid_left_cam(self) -> None:
        """
        Regression test: a gaming stream with an inset mid-left webcam (e.g. below minimap)
        AND an in-game character face in the center must resolve to Gameplay (not Split/Fill)
        and attach the mid-left streamer (not the center NPC!) to the top slot.
        """
        h, w = 216, 384
        samples: list[_FrameSample] = []
        for i in range(16):
            rng = np.random.default_rng(500 + i)
            # Moderate tactical shooter motion (~5-7 luminance delta, below old 7.5 cutoff!)
            base = np.full((h, w), 90 + (i % 2) * 6, dtype=np.uint8)
            noise = rng.integers(0, 12, size=(h, w), dtype=np.uint8)
            gray = np.clip(base.astype(np.int16) + noise, 0, 255).astype(np.uint8)
            # Static inset mid-left webcam box (x=4..82, y=76..132)
            gray[76:132, 4:82] = 70
            cv2.rectangle(gray, (4, 76), (82, 132), 230, 2)
            bgr = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
            hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
            faces = [
                _DetectedFace(
                    cx=44.0,
                    cy=102.0,
                    fw=22.0,
                    fh=26.0,
                    score=0.90,
                    mouth_patch=None,
                    torso_hist=None,
                    torso_box=(0, 0, 10, 10),
                ),
                # Wandering in-game NPC face near center of gameplay
                _DetectedFace(
                    cx=185.0 + (i % 5) * 14.0,
                    cy=110.0,
                    fw=34.0,
                    fh=40.0,
                    score=0.82,
                    mouth_patch=None,
                    torso_hist=None,
                    torso_box=(0, 0, 10, 10),
                ),
            ]
            samples.append(
                _FrameSample(
                    rel_t=i * 0.25,
                    small_gray=gray,
                    small_hsv=hsv,
                    faces=faces,
                    is_cut=False,
                )
            )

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
        self.assertEqual(plan.layout, "gameplay")
        top_reg = plan.regions[0]
        # Top slot locks onto the mid-left streamer (x < 100, y around 220..440), NOT center NPC!
        self.assertLess(top_reg.src_x, 100)
        self.assertGreater(top_reg.src_y, 180)
        self.assertLess(top_reg.src_y, 340)

    def test_occluded_face_border_fallback_locates_bottom_right_webcam(self) -> None:
        """
        Regression test: if the streamer covers their face (0 YuNet detections), the border +
        skin-tone webcam scanner must still find a bottom-right webcam instead of blindly
        cropping the top-left corner.
        """
        h, w = 216, 384
        samples: list[_FrameSample] = []
        for i in range(12):
            rng = np.random.default_rng(700 + i)
            bgr = rng.integers(15, 220, size=(h, w, 3), dtype=np.uint8)
            # Static bottom-right OBS webcam box with dark room + warm skin-tone streamer silhouette
            bgr[140:212, 290:382] = (55, 35, 45)
            cv2.ellipse(bgr, (336, 174), (18, 22), 0, 0, 360, (145, 178, 225), -1)  # Warm skin BGR
            cv2.rectangle(bgr, (290, 140), (382, 212), (240, 200, 255), 2)
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
            samples.append(
                _FrameSample(
                    rel_t=i * 0.25,
                    small_gray=gray,
                    small_hsv=hsv,
                    faces=[],
                    is_cut=False,
                )
            )

        for mode in ("gameplay", "auto"):
            plan = _build_multi_layout_plan(
                requested_layout=mode,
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
            self.assertIsNotNone(plan, f"Expected gameplay plan for mode={mode}")
            assert plan is not None
            self.assertEqual(plan.layout, "gameplay")
            self.assertGreater(plan.regions[0].src_x, 850, f"Should locate bottom-right cam for {mode}")
            self.assertGreater(plan.regions[0].src_y, 400, f"Should locate bottom-right cam for {mode}")

    def test_solo_offcenter_interview_stays_fill(self) -> None:
        """Guard against false positives: a solo studio speaker near rule-of-thirds stays Fill."""
        samples = [
            _make_sample(
                i * 0.25,
                [(118, 95, 52, 66)],  # Large speaker slightly left of center, no corner cam
                main_motion=False,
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
        self.assertIsNone(plan)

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
