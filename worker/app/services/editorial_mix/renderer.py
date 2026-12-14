from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from app.services.editorial_mix.planner import (
    FONTS_DIR,
    EditorialRenderPlan,
    EditorialTimedWord,
    PlannedEditorialPhrase,
    load_editorial_mix_preset,
)

logger = logging.getLogger(__name__)


def _hex_to_rgb(hex_str: str) -> Tuple[int, int, int]:
    s = hex_str.lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)


def _display_word(text: str) -> str:
    """Strips distracting trailing commas/periods while keeping apostrophes, hyphens, ?, !."""
    cleaned = re.sub(r"[.,;:]+$", "", text.strip())
    return cleaned if cleaned else text.strip()


def _title_case_first(text: str) -> str:
    if not text:
        return text
    return text[0].upper() + text[1:]


@dataclass(frozen=True)
class _GlyphRun:
    text: str
    font_key: str
    font_size: int
    x: float
    y: float  # top-left anchor for Pillow `draw.text((x, y), ..., anchor="lt")`
    color_rgb: Tuple[int, int, int]
    blend: str  # "difference" | "normal"
    shadow: bool = False
    stroke_width: int = 0
    stroke_only: bool = False
    behind_person: bool = False
    reveal_time: float = 0.0
    hide_time: float = 1e9  # Used by Layout B so only 1 word is on screen at a time


@dataclass
class _PreparedPhrase:
    phrase: PlannedEditorialPhrase
    runs: List[_GlyphRun]
    fallback_runs: Optional[List[_GlyphRun]] = None  # Layout A fallback for D/E if matte unavailable


class EditorialMixRenderer:
    """
    Deterministic frame-by-frame renderer for the Editorial Mix caption system.
    Driven purely by `time` — zero animation tweens, zero reflow, exact fixed layout,
    pixel-accurate `difference` blending, and 3-layer behind-person matting.
    """

    def __init__(
        self,
        width: int,
        height: int,
        plan: EditorialRenderPlan,
        preset: Optional[Dict[str, Any]] = None,
        fonts_dir: Optional[Path] = None,
        banner_end_time: float = 0.0,
        banner_bottom_y: int = 0,
    ) -> None:
        self.width = int(width)
        self.height = int(height)
        self.plan = plan
        self.preset = preset or load_editorial_mix_preset()
        self.fonts_dir = fonts_dir or FONTS_DIR
        self.banner_end_time = float(banner_end_time)
        self.banner_bottom_y = int(banner_bottom_y)

        aspect = self.width / max(1.0, float(self.height))
        asc = self.preset["aspectScale"]
        self.is_portrait = aspect < float(asc["portraitAspectThreshold"])
        self.font_mult = float(asc["portraitFontMultiplier"]) if self.is_portrait else 1.0
        self.safe_x = int(round(self.width * float(self.preset["safeMarginRatio"])))
        self.safe_y = int(round(self.height * float(self.preset["safeMarginRatio"])))
        self.max_line_w = self.width * float(
            asc["portraitMaxLineWidthRatio"]
            if self.is_portrait
            else asc["landscapeMaxLineWidthRatio"]
        )

        # Verify & preload font paths upfront (equivalent to waiting for fonts to load before rendering)
        self._font_paths: Dict[str, Path] = {}
        self._font_cache: Dict[Tuple[str, int], ImageFont.FreeTypeFont] = {}
        for key, spec in self.preset["fonts"].items():
            fp = self.fonts_dir / spec["file"]
            if not fp.exists():
                raise FileNotFoundError(
                    f"Bundled Editorial Mix font missing: {fp} (key={key})"
                )
            self._font_paths[key] = fp
            # Warm-load once at 48px to guarantee FreeType parses cleanly before frame 0
            self._get_font(key, 48)

        # Scratch canvas for measuring text accurately
        self._measure_draw = ImageDraw.Draw(Image.new("RGBA", (16, 16), (0, 0, 0, 0)))
        self._patch_cache: Dict[_GlyphRun, Tuple[int, int, np.ndarray]] = {}

        # Precompute deterministic FIXED layout coordinates for every phrase once!
        # Because every word's (x, y) is frozen here, already-visible words NEVER move or reflow.
        self._prepared: List[_PreparedPhrase] = [
            self._prepare_phrase(p) for p in self.plan.phrases
        ]

    def _get_font(self, font_key: str, size_px: int) -> ImageFont.FreeTypeFont:
        sz = max(10, int(round(size_px)))
        cache_key = (font_key, sz)
        font = self._font_cache.get(cache_key)
        if font is None:
            font = ImageFont.truetype(str(self._font_paths[font_key]), sz)
            self._font_cache[cache_key] = font
        return font

    def _measure(
        self, text: str, font_key: str, size_px: int, stroke_width: int = 0
    ) -> Tuple[float, float, float, float]:
        """Returns `(advance_w, visual_w, visual_h, top_bearing)` using FreeType metrics."""
        font = self._get_font(font_key, size_px)
        adv_w = float(self._measure_draw.textlength(text, font=font))
        bbox = self._measure_draw.textbbox(
            (0, 0), text, font=font, anchor="lt", stroke_width=stroke_width
        )
        vis_w = max(adv_w, float(bbox[2] - bbox[0]))
        vis_h = max(float(size_px) * 0.72, float(bbox[3] - bbox[1]))
        top_bearing = float(bbox[1])
        return adv_w, vis_w, vis_h, top_bearing

    def _fit_font_size(
        self,
        text: str,
        font_key: str,
        target_w: float,
        max_h: float,
        *,
        min_size: int = 16,
        max_size: Optional[int] = None,
        stroke_width: int = 0,
    ) -> int:
        ref = 160
        _, vis_w, vis_h, _ = self._measure(text, font_key, ref, stroke_width=stroke_width)
        scale_w = target_w / max(1.0, vis_w)
        scale_h = max_h / max(1.0, vis_h)
        sz = int(round(ref * min(scale_w, scale_h)))
        if max_size is not None:
            sz = min(max_size, sz)
        sz = max(min_size, sz)
        # Fine-adjust down if stroke/hinting makes it slightly wider than target_w
        for _ in range(4):
            _, w_now, h_now, _ = self._measure(
                text, font_key, sz, stroke_width=stroke_width
            )
            if w_now <= target_w * 1.02 and h_now <= max_h * 1.04:
                break
            sz = max(min_size, int(sz * 0.94))
        return sz

    def _avoid_eyes_mouth_y(
        self,
        desired_center_y: float,
        block_h: float,
        phrase: PlannedEditorialPhrase,
        block_x1: float,
        block_x2: float,
    ) -> float:
        """
        Keeps Layouts A, B, C, and F clear of the speaker's eyes & mouth AND
        optional top hook banner while enforcing 5% safe frame margins.
        """
        min_cy = float(self.safe_y) + block_h * 0.5
        max_cy = float(self.height - self.safe_y) - block_h * 0.5

        if (
            self.banner_end_time > 0.0
            and self.banner_bottom_y > 0
            and phrase.start < self.banner_end_time + 0.05
        ):
            min_cy = max(min_cy, float(self.banner_bottom_y) + 16.0 + block_h * 0.5)

        cy = max(min_cy, min(max_cy, desired_center_y))
        em = phrase.scene.eyes_mouth_band
        fb = phrase.scene.face_box
        if not em or not fb:
            return cy

        face_x1 = float(fb["x1"]) * self.width
        face_x2 = float(fb["x2"]) * self.width
        horiz_overlap = min(block_x2, face_x2) - max(block_x1, face_x1)
        if horiz_overlap <= 0.0:
            return cy

        ey_top = float(em["yTop"]) * self.height
        ey_bot = float(em["yBottom"]) * self.height
        top_y = cy - block_h * 0.5
        bot_y = cy + block_h * 0.5

        if bot_y > ey_top and top_y < ey_bot:
            pad = self.height * 0.025
            below_cy = ey_bot + pad + block_h * 0.5
            above_cy = ey_top - pad - block_h * 0.5
            if below_cy <= max_cy:
                return below_cy
            if above_cy >= min_cy:
                return above_cy
            # Whichever has less overlap while staying in safe margins
            return max(min_cy, min(max_cy, below_cy))
        return cy

    # ------------------------------------------------------------------
    # Layout Builders (all fixed-layout upfront!)
    # ------------------------------------------------------------------
    def _build_layout_A(self, phrase: PlannedEditorialPhrase) -> List[_GlyphRun]:
        spec = self.preset["layouts"]["A"]
        font_key = str(spec["font"])
        base_sz = max(18, int(round(self.width * float(spec["sizeRatioW"]) * self.font_mult)))
        color = _hex_to_rgb(str(spec["color"]))
        blend = str(spec["blend"])
        line_h_mult = float(spec["lineHeightMultiplier"])

        disp_words = [(_display_word(w.text), w) for w in phrase.words]
        if not disp_words:
            return []

        # Wrap only when wider than max_line_w (1 line on 16:9, up to 2 lines on narrow 9:16)
        space_w, _, _, _ = self._measure(" ", font_key, base_sz)
        # First check if shrinking slightly (<= 14%) keeps it on one crisp line on landscape
        full_txt = " ".join(t for t, _ in disp_words)
        _, full_w, _, _ = self._measure(full_txt, font_key, base_sz)
        sz = base_sz
        if not self.is_portrait and full_w > self.max_line_w:
            sz = self._fit_font_size(
                full_txt, font_key, self.max_line_w, self.height * 0.14, min_size=18, max_size=base_sz
            )
            space_w, _, _, _ = self._measure(" ", font_key, sz)

        lines: List[List[Tuple[str, EditorialTimedWord, float]]] = []
        cur_line: List[Tuple[str, EditorialTimedWord, float]] = []
        cur_w = 0.0

        for txt, w_obj in disp_words:
            adv_w, vis_w, _, _ = self._measure(txt, font_key, sz)
            w_width = max(adv_w, vis_w)
            if cur_line and (cur_w + space_w + w_width > self.max_line_w):
                lines.append(cur_line)
                cur_line = [(txt, w_obj, adv_w)]
                cur_w = adv_w
            else:
                if cur_line:
                    cur_w += space_w
                cur_line.append((txt, w_obj, adv_w))
                cur_w += adv_w
        if cur_line:
            lines.append(cur_line)

        # Ensure single very long word fits inside max_line_w
        widest_line = max(
            sum(item[2] for item in ln) + space_w * max(0, len(ln) - 1)
            for ln in lines
        )
        if widest_line > self.max_line_w:
            shrink = self.max_line_w / max(1.0, widest_line)
            sz = max(16, int(round(sz * shrink)))
            space_w, _, _, _ = self._measure(" ", font_key, sz)
            lines = [
                [(txt, w_obj, self._measure(txt, font_key, sz)[0]) for txt, w_obj, _ in ln]
                for ln in lines
            ]
            widest_line = max(
                sum(item[2] for item in ln) + space_w * max(0, len(ln) - 1)
                for ln in lines
            )

        line_step = sz * line_h_mult
        total_h = sz + line_step * max(0, len(lines) - 1)
        desired_cy = self.height * float(spec["defaultYRatioH"])
        block_x1 = (self.width - widest_line) * 0.5
        block_x2 = block_x1 + widest_line
        center_y = self._avoid_eyes_mouth_y(desired_cy, total_h, phrase, block_x1, block_x2)
        start_y = center_y - total_h * 0.5

        runs: List[_GlyphRun] = []
        for l_idx, ln in enumerate(lines):
            ln_w = sum(item[2] for item in ln) + space_w * max(0, len(ln) - 1)
            cursor_x = max(
                float(self.safe_x),
                min(float(self.width - self.safe_x) - ln_w, (self.width - ln_w) * 0.5),
            )
            ly = start_y + l_idx * line_step
            for txt, w_obj, adv_w in ln:
                runs.append(
                    _GlyphRun(
                        text=txt,
                        font_key=font_key,
                        font_size=sz,
                        x=cursor_x,
                        y=ly,
                        color_rgb=color,
                        blend=blend,
                        reveal_time=w_obj.start,
                        hide_time=phrase.end,
                    )
                )
                cursor_x += adv_w + space_w
        return runs

    def _build_layout_B(self, phrase: PlannedEditorialPhrase) -> List[_GlyphRun]:
        """
        Single word at a time (~63% H). Each word sits at its exact X slot from the
        hidden centered phrase (shifting left, center, or right). Emphasis word
        switches to the bold connected script.
        """
        spec = self.preset["layouts"]["B"]
        sans_key = str(spec["font"])
        script_key = str(spec["emphasisFont"])
        sans_sz = max(18, int(round(self.width * float(spec["sizeRatioW"]) * self.font_mult)))
        script_sz = max(24, int(round(self.width * float(spec["emphasisSizeRatioW"]) * self.font_mult)))
        color = _hex_to_rgb(str(spec["color"]))
        blend = str(spec["blend"])

        disp_words = [(_display_word(w.text), w) for w in phrase.words]
        if not disp_words:
            return []

        # Compute hidden full-phrase horizontal layout first
        full_txt = " ".join(t for t, _ in disp_words)
        hidden_sz = self._fit_font_size(
            full_txt, sans_key, self.max_line_w, self.height * 0.14, min_size=18, max_size=sans_sz
        )
        space_w, _, _, _ = self._measure(" ", sans_key, hidden_sz)
        widths = [self._measure(t, sans_key, hidden_sz)[0] for t, _ in disp_words]
        total_w = sum(widths) + space_w * max(0, len(widths) - 1)
        hidden_left = (self.width - total_w) * 0.5

        slot_centers: List[float] = []
        cursor_x = hidden_left
        for w_px in widths:
            slot_centers.append(cursor_x + w_px * 0.5)
            cursor_x += w_px + space_w

        desired_cy = self.height * float(spec["yRatioH"])
        max_h = float(max(sans_sz, script_sz))
        center_y = self._avoid_eyes_mouth_y(
            desired_cy, max_h, phrase, hidden_left, hidden_left + total_w
        )

        # Single-word phrases only switch to script when emotional/strong or manually emphasized
        emotional_set = set(self.preset["rules"]["emotionalWords"])
        strong_set = set(self.preset["rules"]["strongKeywords"])

        runs: List[_GlyphRun] = []
        for idx, (txt, w_obj) in enumerate(disp_words):
            clean = re.sub(r"[^a-zA-Z0-9'-]+", "", txt).strip("'-").lower()
            is_emphasis = (idx == phrase.emphasis_word_index) and (
                len(disp_words) == 1
                or clean in emotional_set
                or clean in strong_set
                or len(clean) >= 5
            )
            fk = script_key if is_emphasis else sans_key
            fs = script_sz if is_emphasis else sans_sz
            # Fit inside safe frame width
            _, vis_w, vis_h, _ = self._measure(txt, fk, fs)
            if vis_w > self.max_line_w:
                fs = self._fit_font_size(txt, fk, self.max_line_w, self.height * 0.22, min_size=18, max_size=fs)
                _, vis_w, vis_h, _ = self._measure(txt, fk, fs)

            cx = slot_centers[idx]
            x = max(
                float(self.safe_x),
                min(float(self.width - self.safe_x) - vis_w, cx - vis_w * 0.5),
            )
            y = max(
                float(self.safe_y),
                min(float(self.height - self.safe_y) - vis_h, center_y - vis_h * 0.5),
            )
            hide_t = (
                disp_words[idx + 1][1].start if idx + 1 < len(disp_words) else phrase.end
            )
            runs.append(
                _GlyphRun(
                    text=txt,
                    font_key=fk,
                    font_size=fs,
                    x=x,
                    y=y,
                    color_rgb=color,
                    blend=blend,
                    reveal_time=w_obj.start,
                    hide_time=max(w_obj.start + 0.05, hide_t),
                )
            )
        return runs

    def _build_layout_C(self, phrase: PlannedEditorialPhrase) -> List[_GlyphRun]:
        """
        Script stack: 2-3 staggered, slightly overlapping lines on the empty side
        of the frame away from the face.
        """
        spec = self.preset["layouts"]["C"]
        variants = spec["variants"]
        variant_key = phrase.script_variant if phrase.script_variant in variants else "C2"
        line_specs = variants[variant_key]

        disp_words = [(_display_word(w.text), w) for w in phrase.words]
        if not disp_words:
            return []

        # Partition words across 1..3 lines matching the variant's line specs
        num_slots = min(len(line_specs), len(disp_words))
        if len(disp_words) == 1:
            line_groups = [[disp_words[0]]]
        elif len(disp_words) == 2:
            line_groups = [[disp_words[0]], [disp_words[1]]]
        elif len(disp_words) == 3:
            if len(line_specs) >= 3:
                line_groups = [[disp_words[0]], [disp_words[1]], [disp_words[2]]]
            else:
                line_groups = [[disp_words[0], disp_words[1]], [disp_words[2]]]
        else:
            # 4 words -> 3 lines (pair first two short words, keep last two expressive)
            if len(line_specs) >= 3:
                line_groups = [
                    [disp_words[0], disp_words[1]],
                    [disp_words[2]],
                    [disp_words[3]],
                ]
            else:
                line_groups = [
                    [disp_words[0], disp_words[1]],
                    [disp_words[2], disp_words[3]],
                ]

        # Determine open zone away from face
        fb = phrase.scene.face_box
        em = phrase.scene.eyes_mouth_band
        use_below_face_stack = False
        if self.is_portrait:
            # Check if there is a genuine open side margin beside the face on 9:16
            if fb is not None:
                left_open = float(fb["x1"]) * self.width - self.safe_x
                right_open = (self.width - self.safe_x) - float(fb["x2"]) * self.width
                if max(left_open, right_open) >= self.width * 0.36:
                    side = "left" if left_open >= right_open else "right"
                    if side == "left":
                        zone_left = float(self.safe_x)
                        zone_right = float(fb["x1"]) * self.width - self.width * 0.015
                    else:
                        zone_left = float(fb["x2"]) * self.width + self.width * 0.015
                        zone_right = float(self.width - self.safe_x)
                    zone_cx = 0.5 * (zone_left + zone_right)
                    max_zone_w = max(self.width * 0.34, zone_right - zone_left)
                else:
                    use_below_face_stack = True
                    zone_cx = self.width * 0.5
                    max_zone_w = self.width * 0.84
            else:
                use_below_face_stack = True
                zone_cx = self.width * 0.5
                max_zone_w = self.width * 0.84
        else:
            if fb is not None:
                if phrase.side == "left":
                    zone_left = float(self.safe_x)
                    zone_right = max(
                        zone_left + self.width * 0.28,
                        float(fb["x1"]) * self.width - self.width * 0.012,
                    )
                else:
                    zone_right = float(self.width - self.safe_x)
                    zone_left = min(
                        zone_right - self.width * 0.28,
                        float(fb["x2"]) * self.width + self.width * 0.012,
                    )
                zone_cx = 0.5 * (zone_left + zone_right)
                max_zone_w = max(self.width * 0.30, zone_right - zone_left)
            else:
                zone_cx = self.width * float(
                    spec["leftZoneCenterRatioW"]
                    if phrase.side == "left"
                    else spec["rightZoneCenterRatioW"]
                )
                max_zone_w = self.width * float(spec["maxZoneWidthRatioW"])

        # Measure each line first so we know total vertical block height before placing
        measured_lines: List[Tuple[Dict[str, Any], List[Tuple[str, EditorialTimedWord]], int, float, float]] = []
        for idx, grp in enumerate(line_groups):
            lspec = line_specs[min(idx, len(line_specs) - 1)]
            fk = str(lspec["font"])
            raw_sz = max(
                20,
                int(round(self.width * float(lspec["sizeRatioW"]) * (1.22 if self.is_portrait else 1.0))),
            )
            formatted_grp = [
                (_title_case_first(t) if lspec.get("titleCase") else t, w_obj)
                for t, w_obj in grp
            ]
            line_txt = " ".join(t for t, _ in formatted_grp)
            _, vis_w, vis_h, _ = self._measure(line_txt, fk, raw_sz)
            sz = raw_sz
            if vis_w > max_zone_w:
                sz = self._fit_font_size(
                    line_txt, fk, max_zone_w, self.height * 0.22, min_size=18, max_size=raw_sz
                )
                _, vis_w, vis_h, _ = self._measure(line_txt, fk, sz)
            measured_lines.append((lspec, formatted_grp, sz, vis_w, vis_h))

        # Compute relative Y offsets (slight intentional editorial overlap via dyRatioFont)
        rel_ys: List[float] = []
        cursor_y = 0.0
        for idx, (lspec, _, sz, _, vis_h) in enumerate(measured_lines):
            if idx == 0:
                rel_ys.append(0.0)
            else:
                prev_sz = measured_lines[idx - 1][2]
                cursor_y += prev_sz * float(lspec["dyRatioFont"])
                rel_ys.append(cursor_y)

        total_h = (rel_ys[-1] + measured_lines[-1][4]) if measured_lines else 0.0

        if use_below_face_stack:
            base_y = (
                (float(em["yBottom"]) * self.height + self.height * 0.04)
                if em is not None
                else self.height * 0.56
            )
            base_y = min(base_y, float(self.height - self.safe_y) - total_h)
            base_y = max(float(self.safe_y), base_y)
        else:
            desired_top = self.height * float(spec["yStartRatioH"])
            desired_cy = desired_top + total_h * 0.5
            block_x1 = max(float(self.safe_x), zone_cx - max_zone_w * 0.5)
            block_x2 = min(float(self.width - self.safe_x), zone_cx + max_zone_w * 0.5)
            adj_cy = self._avoid_eyes_mouth_y(desired_cy, total_h, phrase, block_x1, block_x2)
            base_y = max(
                float(self.safe_y),
                min(float(self.height - self.safe_y) - total_h, adj_cy - total_h * 0.5),
            )

        runs: List[_GlyphRun] = []
        for idx, (lspec, formatted_grp, sz, vis_w, _) in enumerate(measured_lines):
            fk = str(lspec["font"])
            color = _hex_to_rgb(str(lspec["color"]))
            blend = str(lspec["blend"])
            shadow = bool(lspec.get("shadow", False))
            off_x = float(lspec["offsetXRatioW"]) * self.width
            if phrase.side == "right":
                off_x = -off_x

            line_x = zone_cx + off_x - vis_w * 0.5
            line_x = max(
                float(self.safe_x),
                min(float(self.width - self.safe_x) - vis_w, line_x),
            )
            line_y = base_y + rel_ys[idx]

            space_w, _, _, _ = self._measure(" ", fk, sz)
            wx = line_x
            for txt, w_obj in formatted_grp:
                adv_w = self._measure(txt, fk, sz)[0]
                runs.append(
                    _GlyphRun(
                        text=txt,
                        font_key=fk,
                        font_size=sz,
                        x=wx,
                        y=line_y,
                        color_rgb=color,
                        blend=blend,
                        shadow=shadow,
                        reveal_time=w_obj.start,
                        hide_time=phrase.end,
                    )
                )
                wx += adv_w + space_w

        return runs

    def _build_layout_D(self, phrase: PlannedEditorialPhrase) -> List[_GlyphRun]:
        """
        Giant word behind speaker (Anton, yellow #EBDD0C, ~0.82 W wide, ~0.24 H tall)
        plus optional small italic caps lead-in (Jost Italic, white, 0.025 W) above left edge.
        """
        spec = self.preset["layouts"]["D"]
        emp_idx = max(0, min(len(phrase.words) - 1, phrase.emphasis_word_index))
        giant_w_obj = phrase.words[emp_idx]
        giant_txt = _display_word(giant_w_obj.text).upper()
        lead_words = [
            (_display_word(w.text).upper(), w)
            for idx, w in enumerate(phrase.words)
            if idx != emp_idx
        ]

        target_w = self.width * (0.88 if self.is_portrait else float(spec["targetWidthRatioW"]))
        target_h = self.height * (0.19 if self.is_portrait else float(spec["targetHeightRatioH"]))
        font_key = str(spec["font"])
        giant_sz = self._fit_font_size(
            giant_txt, font_key, target_w, target_h, min_size=42
        )
        _, vis_w, vis_h, top_b = self._measure(giant_txt, font_key, giant_sz)

        center_y = self.height * float(
            spec["portraitCenterYRatioH"] if self.is_portrait else spec["centerYRatioH"]
        )
        giant_x = max(float(self.safe_x), (self.width - vis_w) * 0.5)
        giant_y = max(
            float(self.safe_y),
            min(float(self.height - self.safe_y) - vis_h, center_y - vis_h * 0.5 - top_b * 0.35),
        )

        runs: List[_GlyphRun] = [
            _GlyphRun(
                text=giant_txt,
                font_key=font_key,
                font_size=giant_sz,
                x=giant_x,
                y=giant_y,
                color_rgb=_hex_to_rgb(str(spec["color"])),
                blend=str(spec["blend"]),
                behind_person=True,
                reveal_time=giant_w_obj.start,
                hide_time=phrase.end,
            )
        ]

        if lead_words:
            lspec = spec["leadIn"]
            l_fk = str(lspec["font"])
            l_sz = max(14, int(round(self.width * float(lspec["sizeRatioW"]) * self.font_mult)))
            lead_full = " ".join(t for t, _ in lead_words)
            max_lead_w = min(self.max_line_w, max(vis_w * 0.85, self.width * 0.45))
            l_sz = self._fit_font_size(
                lead_full, l_fk, max_lead_w, self.height * 0.06, min_size=14, max_size=l_sz
            )
            space_w, _, l_vis_h, _ = self._measure(" ", l_fk, l_sz)
            gap = self.height * float(lspec["gapRatioH"])
            lead_y = max(float(self.safe_y), giant_y + top_b - gap - l_vis_h)
            lx = giant_x
            l_color = _hex_to_rgb(str(lspec["color"]))
            l_blend = str(lspec["blend"])
            for l_txt, l_obj in lead_words:
                adv_w = self._measure(l_txt, l_fk, l_sz)[0]
                runs.append(
                    _GlyphRun(
                        text=l_txt,
                        font_key=l_fk,
                        font_size=l_sz,
                        x=lx,
                        y=lead_y,
                        color_rgb=l_color,
                        blend=l_blend,
                        behind_person=False,  # Small lead-in stays crisp above left edge
                        reveal_time=l_obj.start,
                        hide_time=phrase.end,
                    )
                )
                lx += adv_w + space_w

        return runs

    def _build_layout_E(self, phrase: PlannedEditorialPhrase) -> List[_GlyphRun]:
        """
        Outline word behind speaker: geometric sans (Jost), lowercase, hollow (no fill),
        olive-yellow stroke #B9B84A (~2px at 720p), ~0.76 W wide at ~38% H.
        """
        spec = self.preset["layouts"]["E"]
        emp_idx = max(0, min(len(phrase.words) - 1, phrase.emphasis_word_index))
        w_obj = phrase.words[emp_idx]
        txt = _display_word(w_obj.text).lower()
        font_key = str(spec["font"])

        stroke_px = max(
            1,
            int(round(float(spec["strokeWidthPx720"]) * (min(self.width, self.height) / 720.0))),
        )
        target_w = self.width * (0.86 if self.is_portrait else float(spec["targetWidthRatioW"]))
        max_h = self.height * (0.17 if self.is_portrait else float(spec["maxHeightRatioH"]))
        sz = self._fit_font_size(
            txt, font_key, target_w, max_h, min_size=36, stroke_width=stroke_px
        )
        _, vis_w, vis_h, top_b = self._measure(txt, font_key, sz, stroke_width=stroke_px)

        center_y = self.height * float(
            spec["portraitCenterYRatioH"] if self.is_portrait else spec["centerYRatioH"]
        )
        x = max(float(self.safe_x), (self.width - vis_w) * 0.5)
        y = max(
            float(self.safe_y),
            min(float(self.height - self.safe_y) - vis_h, center_y - vis_h * 0.5 - top_b * 0.35),
        )

        return [
            _GlyphRun(
                text=txt,
                font_key=font_key,
                font_size=sz,
                x=x,
                y=y,
                color_rgb=_hex_to_rgb(str(spec["strokeColor"])),
                blend=str(spec["blend"]),
                stroke_width=stroke_px,
                stroke_only=True,
                behind_person=True,
                reveal_time=w_obj.start,
                hide_time=phrase.end,
            )
        ]

    def _build_layout_F(self, phrase: PlannedEditorialPhrase) -> List[_GlyphRun]:
        """
        Left stack: semibold sans (Inter 600), ~0.035 W, left edge at 9% W,
        starting at 28% H, lines building downward with one lime #D7EB5A accent word.
        """
        spec = self.preset["layouts"]["F"]
        font_key = str(spec["font"])
        sz = max(16, int(round(self.width * float(spec["sizeRatioW"]) * self.font_mult)))
        white = _hex_to_rgb(str(spec["color"]))
        accent = _hex_to_rgb(str(spec["accentColor"]))
        blend = str(spec["blend"])
        line_h_mult = float(spec["lineHeightMultiplier"])
        max_chars_line = int(spec["maxCharsPerLine"])

        disp_words = [(_display_word(w.text), w, idx) for idx, w in enumerate(phrase.words)]
        if not disp_words:
            return []

        # Partition into 2-3 crisp short lines (e.g. "That makes / you look / weak")
        lines: List[List[Tuple[str, EditorialTimedWord, int]]] = []
        cur: List[Tuple[str, EditorialTimedWord, int]] = []
        cur_chars = 0
        for item in disp_words:
            w_len = len(item[0])
            if cur and (len(cur) >= 2 or cur_chars + 1 + w_len > max_chars_line):
                lines.append(cur)
                cur = [item]
                cur_chars = w_len
            else:
                cur.append(item)
                cur_chars += w_len + (1 if len(cur) > 1 else 0)
        if cur:
            lines.append(cur)

        space_w, _, _, _ = self._measure(" ", font_key, sz)
        line_widths = [
            sum(self._measure(t, font_key, sz)[0] for t, _, _ in ln)
            + space_w * max(0, len(ln) - 1)
            for ln in lines
        ]
        max_block_w = max(line_widths) if line_widths else 0.0
        line_step = sz * line_h_mult
        total_h = sz + line_step * max(0, len(lines) - 1)

        x_left = max(float(self.safe_x), self.width * float(spec["xLeftRatioW"]))
        # If speaker's face sits on the left side, shift cleanly to right empty zone on landscape
        fb = phrase.scene.face_box
        if fb is not None and not self.is_portrait:
            face_x1 = float(fb["x1"]) * self.width
            face_x2 = float(fb["x2"]) * self.width
            if face_x1 < x_left + max_block_w and face_x2 < self.width * 0.62:
                alt_x = min(
                    float(self.width - self.safe_x) - max_block_w,
                    max(face_x2 + self.width * 0.04, self.width * 0.65),
                )
                if alt_x > face_x2:
                    x_left = alt_x

        desired_top = self.height * float(spec["yStartRatioH"])
        adj_cy = self._avoid_eyes_mouth_y(
            desired_top + total_h * 0.5,
            total_h,
            phrase,
            x_left,
            x_left + max_block_w,
        )
        start_y = max(
            float(self.safe_y),
            min(float(self.height - self.safe_y) - total_h, adj_cy - total_h * 0.5),
        )

        # Pick accent word: prefer emphasis word (if emphasis is last word on 4+ words, still highlight it cleanly)
        accent_idx = max(0, min(len(phrase.words) - 1, phrase.emphasis_word_index))

        runs: List[_GlyphRun] = []
        for l_idx, ln in enumerate(lines):
            wx = x_left
            ly = start_y + l_idx * line_step
            for txt, w_obj, orig_idx in ln:
                adv_w = self._measure(txt, font_key, sz)[0]
                runs.append(
                    _GlyphRun(
                        text=txt,
                        font_key=font_key,
                        font_size=sz,
                        x=wx,
                        y=ly,
                        color_rgb=accent if orig_idx == accent_idx else white,
                        blend=blend,
                        shadow=True,
                        reveal_time=w_obj.start,
                        hide_time=phrase.end,
                    )
                )
                wx += adv_w + space_w
        return runs

    def _prepare_phrase(self, phrase: PlannedEditorialPhrase) -> _PreparedPhrase:
        layout = phrase.layout
        if layout == "B":
            return _PreparedPhrase(phrase=phrase, runs=self._build_layout_B(phrase))
        if layout == "C":
            return _PreparedPhrase(phrase=phrase, runs=self._build_layout_C(phrase))
        if layout == "D":
            return _PreparedPhrase(
                phrase=phrase,
                runs=self._build_layout_D(phrase),
                fallback_runs=self._build_layout_A(phrase),
            )
        if layout == "E":
            return _PreparedPhrase(
                phrase=phrase,
                runs=self._build_layout_E(phrase),
                fallback_runs=self._build_layout_A(phrase),
            )
        if layout == "F":
            return _PreparedPhrase(phrase=phrase, runs=self._build_layout_F(phrase))
        return _PreparedPhrase(phrase=phrase, runs=self._build_layout_A(phrase))

    # ------------------------------------------------------------------
    # Deterministic per-frame rasterizer & compositor
    # ------------------------------------------------------------------
    def active_phrase_at(self, t: float) -> Optional[_PreparedPhrase]:
        for prep in self._prepared:
            if prep.phrase.start <= t < prep.phrase.end:
                return prep
        return None

    def _rasterize_run_patch(
        self, run: _GlyphRun
    ) -> Tuple[int, int, np.ndarray]:
        """
        Renders a single glyph run into a tight RGBA patch `(px0, py0, rgba_uint8)`
        (cached per immutable run so each word is rasterized once across the clip).
        """
        cached = self._patch_cache.get(run)
        if cached is not None:
            return cached
        font = self._get_font(run.font_key, run.font_size)
        sw = run.stroke_width if run.stroke_only else 0
        bbox = self._measure_draw.textbbox(
            (0, 0), run.text, font=font, anchor="lt", stroke_width=sw
        )
        shadow_cfg = self.preset["shadows"]["accentSoft"]
        blur_r = (
            max(2, int(round(self.width * float(shadow_cfg["blurRatioW"]))))
            if run.shadow
            else 0
        )
        off_y = (
            int(round(self.width * float(shadow_cfg["offsetYRatioW"])))
            if run.shadow
            else 0
        )
        pad = blur_r * 3 + sw + 6

        rel_x0 = bbox[0] - pad
        rel_y0 = bbox[1] - pad
        patch_w = max(4, int(bbox[2] - bbox[0] + pad * 2))
        patch_h = max(4, int(bbox[3] - bbox[1] + pad * 2 + abs(off_y)))

        draw_x = -rel_x0
        draw_y = -rel_y0
        px0 = int(round(run.x + rel_x0))
        py0 = int(round(run.y + rel_y0))

        layer = Image.new("RGBA", (patch_w, patch_h), (0, 0, 0, 0))
        if run.shadow and run.blend == "normal":
            sh_layer = Image.new("RGBA", (patch_w, patch_h), (0, 0, 0, 0))
            sh_alpha = int(round(255 * float(shadow_cfg["alpha"])))
            sh_draw = ImageDraw.Draw(sh_layer)
            sh_draw.text(
                (draw_x, draw_y + off_y),
                run.text,
                font=font,
                fill=(0, 0, 0, sh_alpha),
                anchor="lt",
            )
            sh_layer = sh_layer.filter(ImageFilter.GaussianBlur(radius=blur_r))
            layer = Image.alpha_composite(layer, sh_layer)

        fg_layer = Image.new("RGBA", (patch_w, patch_h), (0, 0, 0, 0))
        fg_draw = ImageDraw.Draw(fg_layer)
        r, g, b = run.color_rgb
        if run.stroke_only:
            fg_draw.text(
                (draw_x, draw_y),
                run.text,
                font=font,
                fill=(0, 0, 0, 0),
                anchor="lt",
                stroke_width=sw,
                stroke_fill=(r, g, b, 255),
            )
        else:
            fg_draw.text(
                (draw_x, draw_y),
                run.text,
                font=font,
                fill=(r, g, b, 255),
                anchor="lt",
            )
        if run.shadow and run.blend == "normal":
            layer = Image.alpha_composite(layer, fg_layer)
        else:
            layer = fg_layer

        result = (px0, py0, np.asarray(layer, dtype=np.uint8))
        self._patch_cache[run] = result
        return result

    def _composite_patch(
        self,
        dst_rgb: np.ndarray,
        orig_rgb: np.ndarray,
        px0: int,
        py0: int,
        patch_rgba: np.ndarray,
        blend: str,
        matte_alpha: Optional[np.ndarray],
    ) -> None:
        h, w = dst_rgb.shape[:2]
        ph, pw = patch_rgba.shape[:2]

        x0 = max(0, px0)
        y0 = max(0, py0)
        x1 = min(w, px0 + pw)
        y1 = min(h, py0 + ph)
        if x1 <= x0 or y1 <= y0:
            return

        sx0 = x0 - px0
        sy0 = y0 - py0
        sx1 = sx0 + (x1 - x0)
        sy1 = sy0 + (y1 - y0)

        sub_rgba = patch_rgba[sy0:sy1, sx0:sx1]
        a = sub_rgba[:, :, 3:4].astype(np.float32) / 255.0
        if not np.any(a > 0.0):
            return

        bg = dst_rgb[y0:y1, x0:x1].astype(np.float32)
        fg = sub_rgba[:, :, :3].astype(np.float32)

        if blend == "difference":
            blended = np.abs(bg - fg)
        else:
            blended = fg

        composited = bg * (1.0 - a) + blended * a

        if matte_alpha is not None:
            pha = matte_alpha[y0:y1, x0:x1, None]
            person_bg = orig_rgb[y0:y1, x0:x1].astype(np.float32)
            composited = composited * (1.0 - pha) + person_bg * pha

        dst_rgb[y0:y1, x0:x1] = np.clip(composited + 0.5, 0.0, 255.0).astype(np.uint8)

    def render_frame(
        self,
        frame_rgb: np.ndarray,
        t: float,
        matte_alpha: Optional[np.ndarray] = None,
    ) -> np.ndarray:
        """
        Deterministically renders captions for exact timestamp `t` onto a copy of `frame_rgb`.
        - Hard-cut pop-in (`t >= run.reveal_time` and `t < run.hide_time`).
        - If a behind-person layout (D/E) has no reliable `matte_alpha`, falls back to Layout A.
        """
        prep = self.active_phrase_at(t)
        if prep is None:
            return frame_rgb

        use_fallback = prep.phrase.behind_person and matte_alpha is None
        runs = prep.fallback_runs if (use_fallback and prep.fallback_runs) else prep.runs
        visible = [r for r in runs if r.reveal_time <= t < r.hide_time]
        if not visible:
            return frame_rgb

        out = frame_rgb.copy()
        for run in visible:
            px0, py0, patch_rgba = self._rasterize_run_patch(run)
            run_matte = matte_alpha if (run.behind_person and not use_fallback) else None
            self._composite_patch(
                dst_rgb=out,
                orig_rgb=frame_rgb,
                px0=px0,
                py0=py0,
                patch_rgba=patch_rgba,
                blend=run.blend,
                matte_alpha=run_matte,
            )
        return out
