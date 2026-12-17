from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.audio_assets import CATEGORY_MUSIC_FOLDERS, SUPABASE_MUSIC_PREFIXES
from app.services.viral_montage.pipeline import VIBE_TO_MUSIC_CATEGORY
from app.services.viral_montage.renderer import (
    _compute_subject_crop_rect,
    generate_montage_overlay_ass,
    resolve_montage_dimensions,
)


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


if __name__ == "__main__":
    unittest.main()
