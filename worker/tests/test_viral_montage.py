from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.audio_assets import (
    CATEGORY_MUSIC_FOLDERS,
    SUPABASE_MUSIC_PREFIXES,
    resolve_clip_audio_bundle,
)
from app.services.viral_montage.analyzer import (
    CandidateShot,
    SourceVideoInput,
    plan_viral_montages,
)
from app.services.viral_montage.pipeline import VIBE_TO_MUSIC_CATEGORY
from app.services.viral_montage.renderer import (
    _compute_subject_crop_rect,
    generate_montage_overlay_ass,
    resolve_montage_dimensions,
)
from app.config import Settings
import numpy as np


class ViralMontageRendererUnitTests(unittest.TestCase):
    def test_dimensions_are_even(self):
        for ar in ("9:16", "16:9"):
            for res in ("480p", "720p", "1080p"):
                w, h = resolve_montage_dimensions(ar, res)
                self.assertEqual(w % 2, 0)
                self.assertEqual(h % 2, 0)
                if ar == "9:16":
                    self.assertLess(w, h)
                else:
                    self.assertGreater(w, h)

    def test_subject_crop_centers_on_focus_and_clamps(self):
        # 16:9 source cropped to 9:16 vertical around right-side subject
        cw, ch, cx, cy = _compute_subject_crop_rect(1280, 720, 720, 1280, 0.85, 0.5)
        self.assertEqual(ch, 720)
        self.assertEqual(cw % 2, 0)
        self.assertGreaterEqual(cx, 0)
        self.assertLessEqual(cx + cw, 1280)
        self.assertEqual(cy, 0)

        # 9:16 source cropped to 16:9 widescreen around upper face
        cw2, ch2, cx2, cy2 = _compute_subject_crop_rect(720, 1280, 1280, 720, 0.5, 0.2)
        self.assertEqual(cw2, 720)
        self.assertEqual(ch2 % 2, 0)
        self.assertEqual(cx2, 0)
        self.assertGreaterEqual(cy2, 0)
        self.assertLessEqual(cy2 + ch2, 1280)

    def test_generate_overlay_ass_all_styles(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            boundaries = [(0.0, 4.0), (4.0, 8.0), (8.0, 12.0), (12.0, 16.0), (16.0, 20.0)]

            for style in ("classic_viral", "editorial_bold", "kinetic_flash"):
                out = generate_montage_overlay_ass(
                    output_path=tmp_dir / f"{style}.ass",
                    quote="Trust me bro, 2027 is personal.",
                    text_style=style,
                    play_res_x=720,
                    play_res_y=1280,
                    total_duration=20.0,
                    shot_boundaries=boundaries,
                )
                self.assertIsNotNone(out)
                assert out is not None
                content = out.read_text(encoding="utf-8")
                dialogue_lines = [l for l in content.splitlines() if l.startswith("Dialogue:")]
                # Must display full quote all at once (single Dialogue line, never word-by-word)
                self.assertEqual(len(dialogue_lines), 1)
                self.assertIn("Trust me bro", dialogue_lines[0])
                self.assertIn("personal.", dialogue_lines[0])

            none_out = generate_montage_overlay_ass(
                output_path=tmp_dir / "none.ass",
                quote="Hidden",
                text_style="none",
                play_res_x=720,
                play_res_y=1280,
                total_duration=20.0,
                shot_boundaries=boundaries,
            )
            self.assertIsNone(none_out)

    def test_vibe_music_mappings_are_strict(self):
        self.assertEqual(VIBE_TO_MUSIC_CATEGORY["luxury_money"], "hard_life_lesson_only")
        self.assertEqual(VIBE_TO_MUSIC_CATEGORY["happy_vibes"], "happy")
        self.assertEqual(VIBE_TO_MUSIC_CATEGORY["calm_environment"], "emotional")
        # Luxury & money must ONLY use hard life lesson music (no exciting spillover)
        self.assertNotIn("exciting", CATEGORY_MUSIC_FOLDERS["hard_life_lesson_only"])
        self.assertEqual(SUPABASE_MUSIC_PREFIXES["hard_life_lesson_only"], ("hard_life_lesson",))
        self.assertEqual(SUPABASE_MUSIC_PREFIXES["happy"], ("happy",))
        self.assertEqual(SUPABASE_MUSIC_PREFIXES["emotional"], ("emotional",))

    def test_five_clips_get_five_distinct_music_tracks(self):
        used_counts = {}
        chosen_tracks = []
        with tempfile.TemporaryDirectory() as tmp:
            shared_cache = Path(tmp)
            for _ in range(5):
                bundle = resolve_clip_audio_bundle(
                    category="hard_life_lesson_only",
                    clip_duration_seconds=20.0,
                    cache_dir=shared_cache,
                    music_enabled=True,
                    sfx_enabled=False,
                    used_music_counts=used_counts,
                    music_volume_percent=85,
                )
                self.assertIsNotNone(bundle.music_path)
                assert bundle.music_path is not None
                chosen_tracks.append(bundle.music_path.name)
        # All 5 clips must receive 5 distinct tracks (no repeat!)
        self.assertEqual(len(set(chosen_tracks)), 5, f"Expected 5 unique tracks, got {chosen_tracks}")

    def test_no_duplicate_shots_within_clip_or_across_5_clip_batch(self):
        # Build 75 distinct synthetic candidates across 3 source videos (25 each, 20s apart)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            sources = [
                SourceVideoInput(source_index=i, path=tmp_dir / f"v{i}.mp4", filename=f"v{i}.mp4", duration_seconds=600.0, width=1280, height=720)
                for i in range(3)
            ]
            candidates = []
            idx = 1
            for s_idx in range(3):
                for k in range(25):
                    st = 20.0 + k * 20.0
                    rng = np.random.default_rng(idx * 313)
                    tiny = rng.integers(25, 235, size=(16, 16), dtype=np.uint8)
                    candidates.append(
                        CandidateShot(
                            shot_id=f"S{idx:02d}",
                            source_index=s_idx,
                            source_path=sources[s_idx].path,
                            source_filename=sources[s_idx].filename,
                            start_time=st,
                            end_time=st + 1.6,
                            mid_time=st + 0.8,
                            width=1280,
                            height=720,
                            fps=30.0,
                            focus_x=0.5,
                            focus_y=0.5,
                            sharpness=250.0,
                            brightness=120.0,
                            saturation=90.0,
                            contrast=55.0,
                            motion=15.0,
                            warmth=10.0,
                            has_face=False,
                            face_area_ratio=0.0,
                            cv_vibe_score=90.0 - (k * 0.5),
                            thumb_bgr=np.full((168, 280, 3), (idx * 3) % 255, dtype=np.uint8),
                            tiny_gray=tiny,
                        )
                    )
                    idx += 1

            plans = plan_viral_montages(
                sources=sources,
                candidates=candidates,
                vibe="luxury_money",
                custom_prompt="",
                num_clips=5,
                target_duration=20.0,
                pacing="fast",
                custom_quotes=[],
                work_dir=tmp_dir,
                settings=Settings(gemini_api_key=""),
            )

            self.assertEqual(len(plans), 5)
            all_used_ids = []
            for p in plans:
                ids = [s.shot_id for s in p.shots]
                # Zero duplicates inside a single clip
                self.assertEqual(len(ids), len(set(ids)), f"Duplicate shot inside clip {p.clip_index}: {ids}")
                all_used_ids.extend(ids)
            # Zero overlap across all 5 clips since 75 candidates > 5 * 13 = 65 shots!
            self.assertEqual(len(all_used_ids), len(set(all_used_ids)), "Shots were recycled across clips!")

    def test_long_video_timestamps_never_teleport_to_end_screen(self):
        # Regression test for IEEE-754 `(st + desired) - st < desired` bug on 34-39 min videos
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            durations = [2365.0, 2026.0, 2043.0]
            sources = [
                SourceVideoInput(
                    source_index=i,
                    path=tmp_dir / f"long_{i}.mp4",
                    filename=f"long_{i}.mp4",
                    duration_seconds=durations[i],
                    width=1280,
                    height=720,
                )
                for i in range(3)
            ]
            candidates = []
            idx = 1
            for s_idx, dur in enumerate(durations):
                for k in range(50):
                    st = 30.0 + k * 36.0
                    # Use distinct 16x16 patterns so visual dedup treats them as distinct scenes
                    rng = np.random.default_rng(idx * 997)
                    tiny = rng.integers(30, 230, size=(16, 16), dtype=np.uint8)
                    candidates.append(
                        CandidateShot(
                            shot_id=f"S{idx:03d}",
                            source_index=s_idx,
                            source_path=sources[s_idx].path,
                            source_filename=sources[s_idx].filename,
                            start_time=st,
                            end_time=st + 1.55,
                            mid_time=st + 0.775,
                            width=1280,
                            height=720,
                            fps=30.0,
                            focus_x=0.5,
                            focus_y=0.5,
                            sharpness=250.0,
                            brightness=120.0,
                            saturation=90.0,
                            contrast=55.0,
                            motion=15.0,
                            warmth=10.0,
                            has_face=False,
                            face_area_ratio=0.0,
                            cv_vibe_score=90.0 - (k * 0.2),
                            thumb_bgr=np.full((144, 240, 3), 120, dtype=np.uint8),
                            tiny_gray=tiny,
                        )
                    )
                    idx += 1

            plans = plan_viral_montages(
                sources=sources,
                candidates=candidates,
                vibe="luxury_money",
                custom_prompt="",
                num_clips=10,
                target_duration=20.0,
                pacing="fast",
                custom_quotes=[],
                work_dir=tmp_dir,
                settings=Settings(gemini_api_key=""),
            )

            self.assertEqual(len(plans), 10)
            all_keys = []
            for p in plans:
                clip_keys = []
                for sh in p.shots:
                    src_dur = durations[sh.source_index]
                    # Must NEVER teleport into the final 12s outro/black screen!
                    self.assertLessEqual(
                        sh.end_time,
                        src_dur - 12.0 + 0.01,
                        f"Shot teleported into outro: src={sh.source_index} {sh.start_time}->{sh.end_time} (dur={src_dur})",
                    )
                    k = (sh.source_index, round(sh.start_time, 1))
                    clip_keys.append(k)
                    all_keys.append(k)
                self.assertEqual(len(clip_keys), len(set(clip_keys)), f"Duplicate shot inside clip {p.clip_index}: {clip_keys}")
            # Across all 10 clips (130 shots) from 150 candidates -> 100% unique!
            self.assertEqual(len(all_keys), len(set(all_keys)), "Shots were repeated across the 10 clips!")

    def test_quotes_never_repeat_within_batch_or_from_past_clips(self):
        from app.services.viral_montage.analyzer import (
            FALLBACK_VIRAL_QUOTES,
            _normalize_quote_key,
        )

        # Simulate a user who already used EVERY single curated luxury_money quote in past projects!
        past_quotes = list(FALLBACK_VIRAL_QUOTES["luxury_money"])
        past_keys = {_normalize_quote_key(q) for q in past_quotes}

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            sources = [
                SourceVideoInput(
                    source_index=0,
                    path=tmp_dir / "v0.mp4",
                    filename="v0.mp4",
                    duration_seconds=600.0,
                    width=1280,
                    height=720,
                )
            ]
            candidates = []
            for k in range(40):
                rng = np.random.default_rng((k + 1) * 773)
                candidates.append(
                    CandidateShot(
                        shot_id=f"S{k + 1:02d}",
                        source_index=0,
                        source_path=sources[0].path,
                        source_filename="v0.mp4",
                        start_time=20.0 + k * 12.0,
                        end_time=21.6 + k * 12.0,
                        mid_time=20.8 + k * 12.0,
                        width=1280,
                        height=720,
                        fps=30.0,
                        focus_x=0.5,
                        focus_y=0.5,
                        sharpness=220.0,
                        brightness=120.0,
                        saturation=90.0,
                        contrast=55.0,
                        motion=14.0,
                        warmth=8.0,
                        has_face=False,
                        face_area_ratio=0.0,
                        cv_vibe_score=88.0 - k * 0.2,
                        thumb_bgr=np.full((144, 240, 3), 120, dtype=np.uint8),
                        tiny_gray=rng.integers(25, 235, size=(16, 16), dtype=np.uint8),
                    )
                )

            plans = plan_viral_montages(
                sources=sources,
                candidates=candidates,
                vibe="luxury_money",
                custom_prompt="",
                num_clips=12,
                target_duration=15.0,
                pacing="fast",
                custom_quotes=[],
                work_dir=tmp_dir,
                settings=Settings(gemini_api_key=""),
                avoid_quotes=past_quotes,
            )

            new_quotes = [p.overlay_quote for p in plans]
            new_keys = [_normalize_quote_key(q) for q in new_quotes]
            # 12 brand-new unique quotes inside the batch
            self.assertEqual(len(new_keys), len(set(new_keys)), f"Duplicate quote inside batch: {new_quotes}")
            # ZERO overlap with ANY past clip quote!
            overlap = set(new_keys) & past_keys
            self.assertEqual(len(overlap), 0, f"Reused past clip quote(s): {overlap}")


if __name__ == "__main__":
    unittest.main()
