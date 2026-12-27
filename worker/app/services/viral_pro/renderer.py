"""
Viral Pro Frame-by-Frame VFX, Color Gradient, Neon Glow Typography & Emoji Compositor.

Recreates the unmistakable @deagzzzshorts high-retention Shorts look:
  - Viral HDR CC (S-curve contrast LUT, saturation pop, micro-clarity, cinematic vignette)
  - Dynamic Color Gradient edge washes, radial flashes (red / green / white), and diagonal light leaks
  - Camera motion: organic micro-zoom, punch-in zooms, damped impact shake, whip/radial motion blur
  - Special beats: B&W dramatic zoom pause, anime radial speed lines, polaroid photo-snap flash
  - Multi-color optical neon glow captions (filled + hollow outline + italic punch) & typewriter *ACTION TAGS*
  - Crisp 256x256 glossy floating glowing emoji sprites with spring pop & burst rings
  - Signature Viral Outro Beat Drop (freeze/slow zoom, ghost-echo pulsing emoji, light leak flare, fade to black)
"""

from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from app.services.viral_pro.types import (
    NEON_COLORS_RGB,
    NEON_GLOW_RGB,
    ViralProActionTag,
    ViralProEditPlan,
    ViralProEmojiCue,
    ViralProPhrase,
    ViralProVfxBeat,
    ViralProWord,
)

logger = logging.getLogger(__name__)

ASSETS_ROOT = Path(__file__).resolve().parents[3] / "assets"
FONT_BOLD_PATH = ASSETS_ROOT / "fonts" / "editorial-mix" / "PlusJakartaSans-ExtraBold.ttf"
FONT_FALLBACK_PATH = ASSETS_ROOT / "fonts" / "editorial-mix" / "Anton-Regular.ttf"
EMOJI_DIR = ASSETS_ROOT / "viral_pro" / "emojis"


def _clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def _ease_out_back(u: float) -> float:
    """Snappy elastic pop-in overshoot (0 -> 1.14 -> 1.0)."""
    x = _clamp01(u)
    c1 = 1.95
    c3 = c1 + 1.0
    return 1.0 + c3 * ((x - 1.0) ** 3) + c1 * ((x - 1.0) ** 2)


def _ease_out_cubic(u: float) -> float:
    x = _clamp01(u)
    return 1.0 - (1.0 - x) ** 3


def _build_hdr_scurve_lut() -> np.ndarray:
    """Precomputes a 256-entry Viral HDR S-curve contrast LUT (crushed blacks, punchy highlights)."""
    x = np.linspace(0.0, 1.0, 256, dtype=np.float32)
    # Gentle S-curve with slight shadow anchor
    curved = 0.5 + 0.5 * np.tanh(2.15 * (x - 0.5)) / math.tanh(2.15 * 0.5)
    blended = 0.42 * curved + 0.58 * x
    return np.clip(np.round(blended * 255.0), 0, 255).astype(np.uint8)


def _alpha_blit(
    dst_rgb: np.ndarray,
    src_rgba: np.ndarray,
    cx: float,
    cy: float,
    scale: float = 1.0,
    opacity: float = 1.0,
    screen_glow_boost: float = 0.0,
) -> None:
    """Fast in-place clipped RGBA sprite composite onto an RGB uint8 frame."""
    if opacity <= 0.01 or scale <= 0.02:
        return
    h, w = dst_rgb.shape[:2]
    sh, sw = src_rgba.shape[:2]
    if abs(scale - 1.0) > 0.015:
        nw = max(2, int(round(sw * scale)))
        nh = max(2, int(round(sh * scale)))
        sprite = cv2.resize(src_rgba, (nw, nh), interpolation=cv2.INTER_LINEAR)
    else:
        sprite = src_rgba
        nw, nh = sw, sh

    x0 = int(round(cx - nw * 0.5))
    y0 = int(round(cy - nh * 0.5))
    x1 = x0 + nw
    y1 = y0 + nh

    dx0 = max(0, x0)
    dy0 = max(0, y0)
    dx1 = min(w, x1)
    dy1 = min(h, y1)
    if dx0 >= dx1 or dy0 >= dy1:
        return

    sx0 = dx0 - x0
    sy0 = dy0 - y0
    sx1 = sx0 + (dx1 - dx0)
    sy1 = sy0 + (dy1 - dy0)

    patch = sprite[sy0:sy1, sx0:sx1]
    alpha = (patch[:, :, 3:4].astype(np.float32) / 255.0) * float(opacity)
    roi = dst_rgb[dy0:dy1, dx0:dx1].astype(np.float32)
    fg = patch[:, :, :3].astype(np.float32)

    if screen_glow_boost > 0.0:
        # Hybrid optical blend: bright halo pixels add light while core stays sharp
        comp = roi * (1.0 - alpha) + fg * alpha + (fg * alpha * float(screen_glow_boost))
        dst_rgb[dy0:dy1, dx0:dx1] = np.clip(comp, 0, 255).astype(np.uint8)
    else:
        comp = roi * (1.0 - alpha) + fg * alpha
        dst_rgb[dy0:dy1, dx0:dx1] = np.clip(comp, 0, 255).astype(np.uint8)


class ViralProRenderer:
    """
    Deterministic frame-by-frame Viral Pro visual compositor driven by `(frame_rgb, time_sec)`.
    """

    def __init__(
        self,
        *,
        width: int,
        height: int,
        plan: ViralProEditPlan,
        fps: float = 30.0,
    ) -> None:
        self.width = int(width)
        self.height = int(height)
        self.plan = plan
        self.fps = float(fps)

        self.font_path = FONT_BOLD_PATH if FONT_BOLD_PATH.exists() else FONT_FALLBACK_PATH
        self._font_cache: Dict[int, ImageFont.FreeTypeFont] = {}
        self._word_sprite_cache: Dict[Tuple[str, int, str, str, bool], np.ndarray] = {}
        self._emoji_raw_cache: Dict[str, Optional[np.ndarray]] = {}
        self._emoji_glow_cache: Dict[Tuple[str, int, str], np.ndarray] = {}
        self._measure_draw = ImageDraw.Draw(Image.new("RGBA", (16, 16), (0, 0, 0, 0)))

        # Precompute Viral HDR LUT + spatial gradient & vignette templates ONCE
        self._hdr_lut = _build_hdr_scurve_lut()
        self._vignette_mul = self._build_vignette_mask()
        self._ambient_grad_rgb = self._build_ambient_gradient_overlay(plan.mood)
        self._radial_center = self._build_radial_field(cx=0.5, cy=0.46)
        self._diag_leak_field = self._build_diagonal_leak_field()
        self._speed_lines_mask = self._build_anime_speed_lines_mask()

        # Precompute fixed word positions for every dialogue phrase so words NEVER jump/reflow!
        self._phrase_layouts: List[List[Tuple[ViralProWord, float, float, int]]] = [
            self._layout_phrase(p) for p in self.plan.phrases
        ]

        # Captured outro hero frame for authentic freeze/slow-zoom outro beat drop
        self._outro_freeze_frame: Optional[np.ndarray] = None

    # ------------------------------------------------------------------
    # Precomputed Spatial Gradient / Vignette / Speed-Line Masks
    # ------------------------------------------------------------------

    def _build_vignette_mask(self) -> np.ndarray:
        yy, xx = np.mgrid[0 : self.height, 0 : self.width].astype(np.float32)
        nx = (xx / max(1.0, self.width - 1.0)) * 2.0 - 1.0
        ny = (yy / max(1.0, self.height - 1.0)) * 2.0 - 1.0
        r2 = (nx * 0.85) ** 2 + (ny * 0.92) ** 2
        # Subtle dark framing + soft center readability scrim
        vig = np.clip(1.0 - 0.30 * (r2 ** 1.18), 0.56, 1.0)
        return vig[:, :, None]

    def _build_radial_field(self, cx: float = 0.5, cy: float = 0.5) -> np.ndarray:
        yy, xx = np.mgrid[0 : self.height, 0 : self.width].astype(np.float32)
        nx = (xx / max(1.0, self.width)) - cx
        ny = ((yy / max(1.0, self.height)) - cy) * (self.height / max(1.0, float(self.width))) * 0.68
        dist = np.sqrt(nx * nx + ny * ny)
        return np.clip(1.0 - dist * 1.45, 0.0, 1.0)

    def _build_diagonal_leak_field(self) -> np.ndarray:
        yy, xx = np.mgrid[0 : self.height, 0 : self.width].astype(np.float32)
        u = xx / max(1.0, float(self.width))
        v = yy / max(1.0, float(self.height))
        # Diagonal light-leak band from top-right to mid-left
        diag = np.exp(-(((u * 0.78 + (1.0 - v) * 0.62) - 0.88) / 0.36) ** 2)
        corner = np.exp(-(((1.0 - u) ** 2 + v ** 2) / 0.28))
        return np.clip(0.65 * diag + 0.55 * corner, 0.0, 1.0)

    def _build_ambient_gradient_overlay(self, mood: str) -> np.ndarray:
        """Builds a subtle mood-tuned corner color gradient layer (float32 HxWx3 in [0..255])."""
        yy, xx = np.mgrid[0 : self.height, 0 : self.width].astype(np.float32)
        u = xx / max(1.0, float(self.width))
        v = yy / max(1.0, float(self.height))

        # Top-edge & bottom-edge soft color gradient pools
        top_w = np.clip((0.36 - v) / 0.36, 0.0, 1.0) ** 1.7
        bot_w = np.clip((v - 0.64) / 0.36, 0.0, 1.0) ** 1.7
        side_w = (np.abs(u - 0.5) * 2.0) ** 1.5

        if mood == "emotional":
            c_top = np.array([255.0, 75.0, 175.0], dtype=np.float32)  # warm rose-magenta
            c_bot = np.array([255.0, 145.0, 50.0], dtype=np.float32)  # golden amber
        elif mood == "hype":
            c_top = np.array([255.0, 35.0, 55.0], dtype=np.float32)   # crimson neon
            c_bot = np.array([0.0, 195.0, 255.0], dtype=np.float32)   # electric cyan
        elif mood == "funny":
            c_top = np.array([255.0, 185.0, 20.0], dtype=np.float32)  # vibrant gold
            c_bot = np.array([255.0, 55.0, 150.0], dtype=np.float32)  # hot pink
        else:
            c_top = np.array([115.0, 60.0, 255.0], dtype=np.float32)  # electric violet
            c_bot = np.array([20.0, 210.0, 255.0], dtype=np.float32)  # ice cyan

        grad = (
            top_w[:, :, None] * c_top[None, None, :] * (0.65 + 0.35 * side_w[:, :, None])
            + bot_w[:, :, None] * c_bot[None, None, :] * (0.65 + 0.35 * side_w[:, :, None])
        )
        return np.clip(grad, 0.0, 255.0)

    def _build_anime_speed_lines_mask(self) -> np.ndarray:
        """Crisp white radial comic action speed lines around the outer perimeter (float32 HxW)."""
        im = Image.new("L", (self.width, self.height), 0)
        draw = ImageDraw.Draw(im)
        cx = self.width * 0.5
        cy = self.height * 0.48
        max_r = math.hypot(self.width, self.height) * 0.65
        rng = np.random.default_rng(420)
        num_spikes = 38
        for i in range(num_spikes):
            ang = (2.0 * math.pi * i) / num_spikes + float(rng.uniform(-0.04, 0.04))
            inner_r = min(self.width, self.height) * float(rng.uniform(0.36, 0.50))
            half_w = float(rng.uniform(0.012, 0.028))
            p0 = (cx + math.cos(ang) * inner_r, cy + math.sin(ang) * inner_r)
            p1 = (cx + math.cos(ang - half_w) * max_r, cy + math.sin(ang - half_w) * max_r)
            p2 = (cx + math.cos(ang + half_w) * max_r, cy + math.sin(ang + half_w) * max_r)
            draw.polygon([p0, p1, p2], fill=int(rng.integers(190, 255)))
        return np.array(im, dtype=np.float32) / 255.0

    # ------------------------------------------------------------------
    # Font & Neon Glow Word Sprite Caching
    # ------------------------------------------------------------------

    def _get_font(self, size_px: int) -> ImageFont.FreeTypeFont:
        sz = max(14, int(round(size_px)))
        font = self._font_cache.get(sz)
        if font is None:
            font = ImageFont.truetype(str(self.font_path), sz)
            self._font_cache[sz] = font
        return font

    def _measure_word(self, text: str, font_size: int) -> Tuple[float, float]:
        font = self._get_font(font_size)
        adv = float(self._measure_draw.textlength(text, font=font))
        bbox = self._measure_draw.textbbox((0, 0), text, font=font, anchor="lt")
        return max(adv, float(bbox[2] - bbox[0])), max(float(font_size) * 0.85, float(bbox[3] - bbox[1]))

    def _layout_phrase(self, phrase: ViralProPhrase) -> List[Tuple[ViralProWord, float, float, int]]:
        """Precomputes centered 1-to-2-line fixed `(cx, cy, font_size)` for every word in `phrase`."""
        if not phrase.words:
            return []
        base_sz = max(26, int(round(self.width * 0.084)))
        max_line_w = self.width * 0.86
        space_w = base_sz * 0.28

        # Greedy line wrap into max 2 lines
        lines: List[List[Tuple[ViralProWord, float, float, int]]] = [[]]
        cur_w = 0.0
        for w in phrase.words:
            wsz = int(round(base_sz * (1.06 if w.scale_boost > 1.05 else 1.0)))
            ww, wh = self._measure_word(w.text, wsz)
            needed = ww if not lines[-1] else (space_w + ww)
            if lines[-1] and cur_w + needed > max_line_w and len(lines) < 2:
                lines.append([])
                cur_w = 0.0
                needed = ww
            lines[-1].append((w, ww, wh, wsz))
            cur_w += needed

        # Shrink slightly if any line still overflows max_line_w
        max_measured = max(
            sum(item[1] for item in ln) + space_w * max(0, len(ln) - 1)
            for ln in lines
        )
        if max_measured > max_line_w:
            shrink = max(0.68, max_line_w / max(1.0, max_measured))
            scaled_lines = []
            for ln in lines:
                new_ln = []
                for w, _ww, _wh, wsz in ln:
                    nsz = max(18, int(round(wsz * shrink)))
                    nww, nwh = self._measure_word(w.text, nsz)
                    new_ln.append((w, nww, nwh, nsz))
                scaled_lines.append(new_ln)
            lines = scaled_lines
            space_w *= shrink

        line_h = base_sz * 1.18
        total_h = line_h * len(lines)
        center_y = self.height * phrase.y_ratio
        start_y = center_y - total_h * 0.5 + line_h * 0.5

        placed: List[Tuple[ViralProWord, float, float, int]] = []
        for li, ln in enumerate(lines):
            ln_w = sum(item[1] for item in ln) + space_w * max(0, len(ln) - 1)
            cursor_x = (self.width - ln_w) * 0.5
            ly = start_y + li * line_h
            for w, ww, _wh, wsz in ln:
                placed.append((w, cursor_x + ww * 0.5, ly, wsz))
                cursor_x += ww + space_w
        return placed

    def _render_neon_word_sprite(
        self,
        text: str,
        font_size: int,
        color_key: str,
        style: str = "filled",
        italic: bool = False,
    ) -> np.ndarray:
        """
        Renders a cached RGBA sprite with true multi-pass optical neon bloom:
          - Soft deep dark shadow behind (for 100% contrast on bright footage)
          - Wide colored outer Gaussian neon glow
          - Tight intense inner neon halo
          - Crisp dark micro-stroke + saturated core (or hollow translucent core + bright outline!)
        """
        cache_key = (text, int(font_size), color_key, style, bool(italic))
        cached = self._word_sprite_cache.get(cache_key)
        if cached is not None:
            return cached

        font = self._get_font(font_size)
        fg_rgb = NEON_COLORS_RGB.get(color_key, NEON_COLORS_RGB["white"])
        glow_rgb = NEON_GLOW_RGB.get(color_key, NEON_GLOW_RGB["white"])

        stroke_w = max(2, int(round(font_size * 0.055)))
        pad = max(24, int(round(font_size * 0.62)))
        bbox = self._measure_draw.textbbox((0, 0), text, font=font, anchor="lt", stroke_width=stroke_w)
        tw = max(4, int(math.ceil(bbox[2] - bbox[0])))
        th = max(4, int(math.ceil(bbox[3] - bbox[1])))

        shear_extra = int(round(th * 0.22)) if italic else 0
        cw = tw + pad * 2 + shear_extra
        ch = th + pad * 2
        tx = pad - bbox[0] + (shear_extra // 2)
        ty = pad - bbox[1]

        # 1. Deep dark drop shadow layer
        shadow_im = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        sd = ImageDraw.Draw(shadow_im)
        sd.text(
            (tx + 2, ty + max(3, int(font_size * 0.06))),
            text,
            font=font,
            fill=(0, 0, 0, 220),
            stroke_width=stroke_w + 2,
            stroke_fill=(0, 0, 0, 220),
            anchor="lt",
        )
        shadow_im = shadow_im.filter(ImageFilter.GaussianBlur(max(3.5, font_size * 0.10)))

        # 2. Wide colored optical neon bloom layer
        glow_wide = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow_wide)
        glow_alpha = 250 if color_key != "white" else 165
        gd.text(
            (tx, ty),
            text,
            font=font,
            fill=(*glow_rgb, glow_alpha),
            stroke_width=max(3, stroke_w + 1),
            stroke_fill=(*glow_rgb, glow_alpha),
            anchor="lt",
        )
        glow_wide = glow_wide.filter(ImageFilter.GaussianBlur(max(7.5, font_size * 0.27)))

        # 3. Tight inner intense neon halo
        glow_tight = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        gt = ImageDraw.Draw(glow_tight)
        gt.text(
            (tx, ty),
            text,
            font=font,
            fill=(*fg_rgb, 230 if color_key != "white" else 160),
            stroke_width=max(1, stroke_w - 1),
            stroke_fill=(*fg_rgb, 210),
            anchor="lt",
        )
        glow_tight = glow_tight.filter(ImageFilter.GaussianBlur(max(2.2, font_size * 0.075)))

        # 4. Crisp foreground text core
        core = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        cd = ImageDraw.Draw(core)
        if style == "hollow":
            # Signature @deagzzzshorts hollow outlined neon accent!
            outline_col = (*fg_rgb, 255)
            inner_col = (12, 12, 18, 85)
            cd.text(
                (tx, ty),
                text,
                font=font,
                fill=inner_col,
                stroke_width=max(2, int(round(font_size * 0.065))),
                stroke_fill=outline_col,
                anchor="lt",
            )
        else:
            # Slight inner highlight boost for electric neon readability
            bright_core = tuple(min(255, int(c * 0.88 + 255 * 0.12)) for c in fg_rgb)
            cd.text(
                (tx, ty),
                text,
                font=font,
                fill=(*bright_core, 255),
                stroke_width=max(1, int(round(font_size * 0.042))),
                stroke_fill=(10, 10, 14, 215),
                anchor="lt",
            )

        # Combine layers cleanly
        comp = Image.alpha_composite(shadow_im, glow_wide)
        comp = Image.alpha_composite(comp, glow_tight)
        comp = Image.alpha_composite(comp, core)

        # Optional 11° optical italic shear (exact match for @deagzzzshorts italic punch & *TAGS*)
        if italic:
            shear = 0.19
            x_shift = -shear * (ch * 0.5)
            comp = comp.transform(
                (cw, ch),
                Image.Transform.AFFINE,
                (1.0, shear, x_shift, 0.0, 1.0, 0.0),
                resample=Image.Resampling.BICUBIC,
            )

        arr = np.array(comp, dtype=np.uint8)
        if len(self._word_sprite_cache) < 420:
            self._word_sprite_cache[cache_key] = arr
        return arr

    # ------------------------------------------------------------------
    # Glowing High-Res Emoji Sprite Loader & Cache
    # ------------------------------------------------------------------

    def _load_emoji_raw(self, emoji_key: str) -> Optional[np.ndarray]:
        if emoji_key in self._emoji_raw_cache:
            return self._emoji_raw_cache[emoji_key]
        path = EMOJI_DIR / f"{emoji_key}.png"
        if not path.exists():
            path = EMOJI_DIR / "fire.png"
        if not path.exists():
            self._emoji_raw_cache[emoji_key] = None
            return None
        im = Image.open(path).convert("RGBA")
        arr = np.array(im, dtype=np.uint8)
        self._emoji_raw_cache[emoji_key] = arr
        return arr

    def _get_glowing_emoji_sprite(
        self, emoji_key: str, target_px: int, glow_color: str
    ) -> Optional[np.ndarray]:
        sz = max(32, int(round(target_px)))
        key = (emoji_key, sz, glow_color)
        cached = self._emoji_glow_cache.get(key)
        if cached is not None:
            return cached

        raw = self._load_emoji_raw(emoji_key)
        if raw is None:
            return None

        pad = int(round(sz * 0.42))
        cw = sz + pad * 2
        ch = sz + pad * 2
        im_em = Image.fromarray(raw, "RGBA").resize((sz, sz), Image.Resampling.LANCZOS)

        # Build neon radial glow backdrop behind the emoji
        g_rgb = NEON_GLOW_RGB.get(glow_color, (255, 210, 60))
        yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
        dist = np.sqrt(((xx - cw * 0.5) / (sz * 0.62)) ** 2 + ((yy - ch * 0.5) / (sz * 0.62)) ** 2)
        halo_a = np.clip(np.exp(-(dist ** 2) * 1.85) * 170.0, 0.0, 255.0).astype(np.uint8)
        halo_rgba = np.zeros((ch, cw, 4), dtype=np.uint8)
        halo_rgba[:, :, 0] = g_rgb[0]
        halo_rgba[:, :, 1] = g_rgb[1]
        halo_rgba[:, :, 2] = g_rgb[2]
        halo_rgba[:, :, 3] = halo_a

        # Soft dark drop shadow
        alpha_chan = im_em.split()[3]
        sh_im = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        sh_solid = Image.new("RGBA", (sz, sz), (0, 0, 0, 175))
        sh_im.paste(sh_solid, (pad, pad + max(3, int(sz * 0.05))), alpha_chan)
        sh_im = sh_im.filter(ImageFilter.GaussianBlur(max(4.0, sz * 0.08)))

        comp = Image.alpha_composite(Image.fromarray(halo_rgba, "RGBA"), sh_im)
        fg_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        fg_layer.paste(im_em, (pad, pad), im_em)
        comp = Image.alpha_composite(comp, fg_layer)

        arr = np.array(comp, dtype=np.uint8)
        if len(self._emoji_glow_cache) < 64:
            self._emoji_glow_cache[key] = arr
        return arr

    # ------------------------------------------------------------------
    # Camera Motion, Grade, Flashes & Special VFX
    # ------------------------------------------------------------------

    def _compute_camera_state(self, t: float) -> Tuple[float, float, float, float, float]:
        """Returns `(zoom, dx_px, dy_px, angle_deg, motion_blur_strength)`."""
        # Subtle organic breathing zoom so frame is never dead static
        zoom = 1.015 + 0.012 * math.sin(t * 0.85)
        dx = 0.0
        dy = 0.0
        angle = 0.0
        blur = 0.0

        # Active VFX camera impulses
        for b in self.plan.vfx_beats:
            if b.start <= t <= b.start + b.duration:
                u = _clamp01((t - b.start) / max(0.05, b.duration))
                decay = math.exp(-4.2 * u)
                if b.kind == "punch_zoom":
                    # Fast spring punch in & settle
                    zoom += 0.13 * b.intensity * math.sin(math.pi * _ease_out_cubic(u)) * (1.0 - 0.3 * u)
                    if u < 0.35:
                        blur = max(blur, (1.0 - u / 0.35) * 0.75 * b.intensity)
                elif b.kind in ("red_flash", "speed_lines"):
                    # High-energy impact shake + zoom punch!
                    shake_amp = self.width * 0.022 * b.intensity * decay
                    dx += math.sin(t * 95.0) * shake_amp
                    dy += math.cos(t * 118.0) * shake_amp * 0.85
                    angle += math.sin(t * 74.0) * 1.6 * b.intensity * decay
                    zoom += 0.085 * b.intensity * decay
                    if u < 0.28:
                        blur = max(blur, (1.0 - u / 0.28) * 0.65 * b.intensity)
                elif b.kind == "white_flash":
                    zoom += 0.09 * b.intensity * decay
                    if u < 0.35:
                        blur = max(blur, (1.0 - u / 0.35) * 0.60)
                elif b.kind == "bw_zoom_pause":
                    zoom += 0.08 * _ease_out_cubic(u)
                    if u < 0.22:
                        blur = max(blur, (1.0 - u / 0.22) * 0.55)
                elif b.kind == "gradient_leak":
                    zoom += 0.045 * math.sin(math.pi * u)

        # Brief whip blur right on shot cuts
        for cut_t in self.plan.shot_cuts:
            dt = abs(t - cut_t)
            if dt < 0.075:
                blur = max(blur, (1.0 - dt / 0.075) * 0.45)

        # Signature Viral Outro Beat Drop zoom & initial impact blur
        if self.plan.outro and t >= self.plan.outro.start_time:
            ou = _clamp01(
                (t - self.plan.outro.start_time)
                / max(0.2, self.plan.outro.end_time - self.plan.outro.start_time)
            )
            zoom = 1.05 + 0.09 * _ease_out_cubic(ou)
            if ou < 0.16:
                blur = max(blur, (1.0 - ou / 0.16) * 0.90)
                shake_amp = self.width * 0.016 * (1.0 - ou / 0.16)
                dx += math.sin(t * 105.0) * shake_amp
                dy += math.cos(t * 90.0) * shake_amp

        return zoom, dx, dy, angle, blur

    def _apply_camera_and_grade(self, frame_rgb: np.ndarray, t: float) -> np.ndarray:
        """Applies camera zoom/shake/blur, Viral HDR CC LUT, saturation boost & ambient gradient."""
        h, w = self.height, self.width
        out = frame_rgb

        # Capture freeze frame right at signature outro entry (just like @deagzzzshorts!)
        if self.plan.outro and t >= self.plan.outro.start_time:
            if self._outro_freeze_frame is None:
                self._outro_freeze_frame = frame_rgb.copy()
            # Blend from live motion to dramatic freeze over first 0.22s
            ou_t = t - self.plan.outro.start_time
            if ou_t > 0.20:
                out = self._outro_freeze_frame

        zoom, dx, dy, angle, blur_str = self._compute_camera_state(t)
        if abs(zoom - 1.0) > 0.002 or abs(dx) > 0.5 or abs(dy) > 0.5 or abs(angle) > 0.05:
            mat = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), angle, zoom)
            mat[0, 2] += dx
            mat[1, 2] += dy
            out = cv2.warpAffine(
                out,
                mat,
                (w, h),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_REFLECT_101,
            )

        # Fast optical directional/zoom motion blur on heavy transitions & beat drops
        if blur_str > 0.08:
            k = max(3, int(round(blur_str * 19.0)) | 1)
            # Horizontal + vertical soft whip smear blended with sharp core
            smear = cv2.GaussianBlur(out, (k, max(3, (k // 2) | 1)), 0)
            mix = min(0.72, blur_str * 0.78)
            out = cv2.addWeighted(out, 1.0 - mix, smear, mix, 0.0)

        # 1. Viral HDR S-Curve Contrast LUT (sub-millisecond)
        out = cv2.LUT(out, self._hdr_lut)

        # 2. Saturation & clarity boost (matches CapCut/Topaz viral CC)
        hsv = cv2.cvtColor(out, cv2.COLOR_RGB2HSV)
        sat = np.clip(hsv[:, :, 1].astype(np.float32) * 1.18, 0, 255).astype(np.uint8)
        hsv[:, :, 1] = sat
        out = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)

        # Crisp micro-sharpening (unsharp mask)
        blurred = cv2.GaussianBlur(out, (0, 0), sigmaX=1.35)
        out = cv2.addWeighted(out, 1.24, blurred, -0.24, 0.0)

        # 3. Cinematic Vignette + Subtle Breathing Mood Color Gradient Wash
        f_out = out.astype(np.float32) * self._vignette_mul
        breath = 0.10 + 0.04 * math.sin(t * 1.4)
        # Screen-style additive mood color gradient near top/bottom corners
        f_out = f_out + self._ambient_grad_rgb * breath * (1.0 - f_out / 285.0)
        return np.clip(f_out, 0, 255).astype(np.uint8)

    def _apply_vfx_beats(self, frame_rgb: np.ndarray, t: float) -> np.ndarray:
        """Applies timed color gradient flashes, B&W zoom pause, anime speed lines & polaroid snaps."""
        out = frame_rgb
        for b in self.plan.vfx_beats:
            if not (b.start <= t <= b.start + b.duration):
                continue
            u = _clamp01((t - b.start) / max(0.05, b.duration))
            pulse = math.exp(-3.6 * u) * b.intensity

            if b.kind == "red_flash":
                # Signature @deagzzzshorts crimson radial impact flash (`v3_kid 1.1s`, `v2_kfc 4.1s`, `52.6s`)
                alpha = min(0.76, 0.72 * pulse)
                f = out.astype(np.float32)
                red_tint = np.array([255.0, 26.0, 22.0], dtype=np.float32)
                # Edge-intensified crimson glow + screen flash
                grad_w = np.clip(0.55 + 0.45 * (1.0 - self._radial_center), 0.0, 1.0)[:, :, None]
                f = f * (1.0 - alpha * 0.55) + red_tint[None, None, :] * (alpha * grad_w)
                out = np.clip(f, 0, 255).astype(np.uint8)

            elif b.kind == "green_flash":
                # Signature @deagzzzshorts electric green screen pulse (`v2_kfc 00:30 YES!`)
                alpha = min(0.62, 0.58 * pulse)
                f = out.astype(np.float32)
                green_tint = np.array([38.0, 255.0, 48.0], dtype=np.float32)
                f = f * (1.0 - alpha * 0.48) + green_tint[None, None, :] * (alpha * 0.85)
                out = np.clip(f, 0, 255).astype(np.uint8)

            elif b.kind == "white_flash":
                # High-energy bright white optical exposure flash (`v1_robot 18.4s` / `39.8s`)
                alpha = min(0.84, 0.82 * pulse)
                f = out.astype(np.float32)
                w_mask = np.clip(0.45 + 0.55 * self._radial_center, 0.0, 1.0)[:, :, None]
                f = f + (255.0 - f) * (alpha * w_mask)
                out = np.clip(f, 0, 255).astype(np.uint8)

            elif b.kind == "gradient_leak":
                # Warm cinematic diagonal color gradient light leak (`v2_kfc 15.2s`)
                env = math.sin(math.pi * u) ** 0.85 * min(1.0, b.intensity)
                col = np.array(NEON_GLOW_RGB.get(b.color, (255, 110, 35)), dtype=np.float32)
                leak = self._diag_leak_field[:, :, None] * env * 0.62
                f = out.astype(np.float32)
                # True optical screen blend: 255 - (255-a)*(255-b)/255
                b_col = col[None, None, :] * leak
                f = 255.0 - ((255.0 - f) * (255.0 - b_col)) / 255.0
                out = np.clip(f, 0, 255).astype(np.uint8)

            elif b.kind == "bw_zoom_pause":
                # Moody dramatic Black & White pause (`v1_robot 2.5s WAIT`)
                env = min(1.0, u / 0.10) * min(1.0, (1.0 - u) / 0.14)
                gray = cv2.cvtColor(out, cv2.COLOR_RGB2GRAY)
                gray_hi = np.clip((gray.astype(np.float32) - 128.0) * 1.18 + 128.0, 0, 255).astype(np.uint8)
                bw_rgb = np.stack([gray_hi, gray_hi, gray_hi], axis=-1)
                out = cv2.addWeighted(out, 1.0 - env, bw_rgb, env, 0.0)

            elif b.kind == "speed_lines":
                # White radial anime action lines (`v1_robot 25.2s *GETS MAD*`)
                env = min(1.0, u / 0.12) * min(1.0, (1.0 - u) / 0.18)
                # Subtle jitter flip every 2 frames for kinetic anime feel
                mask = self._speed_lines_mask
                if int(t * self.fps) % 2 == 1:
                    mask = mask[:, ::-1]
                alpha = (mask * env * 0.82)[:, :, None]
                f = out.astype(np.float32)
                f = f * (1.0 - alpha) + 255.0 * alpha
                out = np.clip(f, 0, 255).astype(np.uint8)

            elif b.kind == "photo_snap":
                # Polaroid white photo-freeze border + bright flash (`v0_her_life 16.8s`)
                flash = math.exp(-7.5 * u) * 0.72
                f = out.astype(np.float32)
                f = f + (255.0 - f) * flash
                out = np.clip(f, 0, 255).astype(np.uint8)
                border_env = min(1.0, u / 0.08) * min(1.0, (1.0 - u) / 0.22)
                if border_env > 0.05:
                    bar_h = int(round(self.height * 0.075 * border_env))
                    if bar_h > 2:
                        out[:bar_h, :] = np.clip(
                            out[:bar_h, :].astype(np.float32) * (1.0 - border_env) + 250.0 * border_env,
                            0,
                            255,
                        ).astype(np.uint8)
                        out[-bar_h:, :] = np.clip(
                            out[-bar_h:, :].astype(np.float32) * (1.0 - border_env) + 250.0 * border_env,
                            0,
                            255,
                        ).astype(np.uint8)

        return out

    # ------------------------------------------------------------------
    # Overlays: Captions, Typewriter *ACTION TAGS*, Floating Emojis, Outro
    # ------------------------------------------------------------------

    def _draw_dialogue_phrases(self, frame_rgb: np.ndarray, t: float) -> None:
        for phrase, layout in zip(self.plan.phrases, self._phrase_layouts):
            if not (phrase.start <= t <= phrase.end):
                continue
            for word, cx, cy, font_sz in layout:
                if t < word.start:
                    continue
                age = t - word.start
                # Snappy spring pop-in on every spoken word!
                pop_scale = 1.0 + 0.16 * max(0.0, 1.0 - _ease_out_cubic(age / 0.09))
                sprite = self._render_neon_word_sprite(
                    text=word.text,
                    font_size=font_sz,
                    color_key=word.color,
                    style=word.style,
                    italic=phrase.italic or (word.style == "italic_punch"),
                )
                _alpha_blit(
                    frame_rgb,
                    sprite,
                    cx=cx,
                    cy=cy,
                    scale=pop_scale,
                    opacity=1.0,
                    screen_glow_boost=0.14 if word.color != "white" else 0.0,
                )

    def _draw_action_tags(self, frame_rgb: np.ndarray, t: float) -> None:
        font_sz = max(26, int(round(self.width * 0.076)))
        for tag in self.plan.action_tags:
            if not (tag.start <= t <= tag.end):
                continue
            age = t - tag.start
            rem = tag.end - t
            opacity = min(1.0, rem / 0.14)

            if tag.typewriter:
                n_vis = max(2, min(len(tag.text), int(age / max(0.02, tag.char_interval)) + 1))
                visible_text = tag.text[:n_vis]
            else:
                visible_text = tag.text

            # Auto-fit long tags cleanly within 88% frame width
            tw, _ = self._measure_word(tag.text, font_sz)
            eff_sz = font_sz if tw <= self.width * 0.86 else max(18, int(round(font_sz * (self.width * 0.86) / max(1.0, tw))))

            sprite = self._render_neon_word_sprite(
                text=visible_text,
                font_size=eff_sz,
                color_key=tag.color,
                style="filled",
                italic=True,
            )
            pop = 1.0 + 0.12 * max(0.0, 1.0 - _ease_out_cubic(age / 0.10))
            _alpha_blit(
                frame_rgb,
                sprite,
                cx=self.width * 0.5,
                cy=self.height * tag.y_ratio,
                scale=pop,
                opacity=opacity,
                screen_glow_boost=0.22,
            )

    def _draw_floating_emojis(self, frame_rgb: np.ndarray, t: float) -> None:
        for em in self.plan.emojis:
            if not (em.start <= t <= em.end):
                continue
            age = t - em.start
            rem = em.end - t
            pop = _ease_out_back(min(1.0, age / 0.20))
            fade_out = _clamp01(rem / 0.18)
            if fade_out <= 0.01:
                continue

            px_size = max(44, int(round(self.width * em.size_ratio)))
            sprite = self._get_glowing_emoji_sprite(em.emoji_key, px_size, em.glow_color)
            if sprite is None:
                continue

            # Gentle floating bob + slight playful bounce
            bob_y = math.sin(age * 6.2) * (self.height * 0.008)
            cx = self.width * em.x_ratio
            cy = self.height * em.y_ratio + bob_y

            # Optional expanding burst ring on entry
            if em.animation == "burst_ring" and age < 0.45:
                ru = age / 0.45
                rad = int(round(px_size * (0.45 + 0.75 * _ease_out_cubic(ru))))
                ring_col = NEON_GLOW_RGB.get(em.glow_color, (255, 220, 40))
                ring_layer = frame_rgb.copy()
                cv2.circle(ring_layer, (int(cx), int(cy)), rad, ring_col, max(2, int(px_size * 0.045)), cv2.LINE_AA)
                ring_a = (1.0 - ru) * 0.65
                frame_rgb[:] = cv2.addWeighted(frame_rgb, 1.0 - ring_a, ring_layer, ring_a, 0.0)

            _alpha_blit(
                frame_rgb,
                sprite,
                cx=cx,
                cy=cy,
                scale=pop * (0.85 + 0.15 * fade_out),
                opacity=fade_out,
                screen_glow_boost=0.10,
            )

    def _apply_signature_outro(self, frame_rgb: np.ndarray, t: float) -> np.ndarray:
        """
        Renders the unmistakable @deagzzzshorts Viral Outro Beat Drop:
          - Initial optical flash + mood color gradient flare (warm gold / dark crimson / bokeh ring)
          - Large translucent pulsing ghost-echo emoji behind the crisp glowing hero emoji
          - Centered glowing neon italic *OUTRO TAG* (typewriter pop)
          - Silky fade to pure black over the final `fade_out_duration`
        """
        outro = self.plan.outro
        if outro is None or t < outro.start_time:
            return frame_rgb

        dur = max(0.3, outro.end_time - outro.start_time)
        age = t - outro.start_time
        u = _clamp01(age / dur)
        rem = max(0.0, outro.end_time - t)

        out = frame_rgb
        f = out.astype(np.float32)

        if outro.style == "skull_dark":
            # Desaturated dark moody contrast + deep crimson bottom gradient (`v1_robot 40.5s`)
            gray = cv2.cvtColor(out, cv2.COLOR_RGB2GRAY).astype(np.float32)
            bw = np.stack([gray, gray, gray], axis=-1)
            f = f * 0.25 + bw * 0.75
            # Darken edges & add crimson neon bottom glow
            f *= 0.68
            red_glow = np.array([215.0, 20.0, 28.0], dtype=np.float32)
            bot_grad = np.clip((np.linspace(0.0, 1.0, self.height, dtype=np.float32) - 0.35) / 0.65, 0.0, 1.0)[:, None, None]
            f += red_glow[None, None, :] * bot_grad * 0.38
        elif outro.style == "comedy_ring":
            # Warm golden-amber bokeh halo flare (`v2_kfc 58.2s`)
            f *= 0.80
            gold = np.array([255.0, 195.0, 55.0], dtype=np.float32)
            # Soft radial golden ring centered at (0.5, 0.48)
            r = 1.0 - self._radial_center
            ring = np.exp(-((r - 0.34) / 0.11) ** 2) * 0.48 + self._radial_center * 0.22
            f += gold[None, None, :] * ring[:, :, None]
        else:
            # wholesome_glow: Warm dreamy radial heart-glow (`v3_kid 33.2s`, `v0_her_life 48.5s`)
            f *= 0.84
            warm = np.array([255.0, 140.0, 95.0], dtype=np.float32)
            f += warm[None, None, :] * (self._radial_center[:, :, None] * 0.28)

        # Initial crisp beat-drop flash (first 0.22s)
        if age < 0.24:
            fl = math.exp(-11.0 * age) * 0.65
            f = f + (255.0 - f) * fl

        out = np.clip(f, 0, 255).astype(np.uint8)

        # Hero pulsing emoji + expanding translucent ghost-echo behind it!
        em_px = max(72, int(round(self.width * 0.235)))
        em_sprite = self._get_glowing_emoji_sprite(outro.emoji_key, em_px, outro.color)
        if em_sprite is not None:
            em_cx = self.width * 0.5
            em_cy = self.height * 0.44
            pop = _ease_out_back(min(1.0, age / 0.24))
            heartbeat = 1.0 + 0.055 * math.sin(age * 7.5)
            # Large soft translucent ghost-echo emoji behind (signature @deagzzzshorts look!)
            echo_scale = pop * (1.92 + 0.40 * u)
            echo_alpha = 0.30 * (1.0 - 0.45 * u)
            _alpha_blit(out, em_sprite, cx=em_cx, cy=em_cy, scale=echo_scale, opacity=echo_alpha, screen_glow_boost=0.28)
            # Crisp glowing hero emoji in front
            _alpha_blit(out, em_sprite, cx=em_cx, cy=em_cy, scale=pop * heartbeat, opacity=1.0, screen_glow_boost=0.15)

        # Glowing neon italic *OUTRO TAG* below the hero emoji
        tag_sz = max(28, int(round(self.width * 0.080)))
        tw, _ = self._measure_word(outro.tag, tag_sz)
        eff_sz = tag_sz if tw <= self.width * 0.86 else max(18, int(round(tag_sz * (self.width * 0.86) / max(1.0, tw))))
        n_vis = max(2, min(len(outro.tag), int(age / 0.032) + 2))
        tag_sprite = self._render_neon_word_sprite(
            text=outro.tag[:n_vis],
            font_size=eff_sz,
            color_key=outro.color,
            style="filled",
            italic=True,
        )
        tag_pop = _ease_out_back(min(1.0, age / 0.20))
        _alpha_blit(
            out,
            tag_sprite,
            cx=self.width * 0.5,
            cy=self.height * 0.59,
            scale=tag_pop,
            opacity=1.0,
            screen_glow_boost=0.24,
        )

        # Smooth closing fade to black
        if rem < outro.fade_out_duration:
            fade = _clamp01(rem / max(0.05, outro.fade_out_duration)) ** 1.4
            out = np.clip(out.astype(np.float32) * fade, 0, 255).astype(np.uint8)

        return out

    # ------------------------------------------------------------------
    # Public Frame Entrypoint
    # ------------------------------------------------------------------

    def render_frame(self, frame_rgb: np.ndarray, t_sec: float) -> np.ndarray:
        """Composites all Viral Pro layers onto a single RGB24 frame at timestamp `t_sec`."""
        # 1. Camera motion + Viral HDR CC + Vignette + Ambient Color Gradient
        out = self._apply_camera_and_grade(frame_rgb, t_sec)

        # 2. Timed VFX beats (color flashes, diagonal leaks, B&W pause, speed lines, photo snap)
        out = self._apply_vfx_beats(out, t_sec)

        # 3. Signature Outro overrides dialogue during final beat drop
        if self.plan.outro and t_sec >= self.plan.outro.start_time:
            return self._apply_signature_outro(out, t_sec)

        # 4. Floating glowing emojis
        self._draw_floating_emojis(out, t_sec)

        # 5. Center-screen multi-color neon glow dialogue captions
        self._draw_dialogue_phrases(out, t_sec)

        # 6. Typewriter *ACTION TAGS*
        self._draw_action_tags(out, t_sec)

        return out
