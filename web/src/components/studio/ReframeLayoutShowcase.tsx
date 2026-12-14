"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import {
  REFRAME_LAYOUT_OPTIONS,
  type ReframeLayoutMode,
} from "@/lib/captions";

type ConcreteLayout = Exclude<ReframeLayoutMode, "auto">;

const CONCRETE_LAYOUTS: readonly ConcreteLayout[] = [
  "fill",
  "split",
  "three_person",
  "gameplay",
  "screenshare",
];

const LAYOUT_META: Record<
  ConcreteLayout,
  { title: string; badge: string; caption: string; description: string }
> = {
  fill: {
    title: "Fill layout",
    badge: "Action & Solo",
    caption: "WATCH THIS PLAY",
    description:
      "Tracks moving athletes, solo creators, and active speakers in a full 9:16 vertical frame.",
  },
  split: {
    title: "Split layout",
    badge: "2-Person Podcast",
    caption: "SUB-NICHES IN",
    description:
      "Detects 2 speakers side-by-side and stacks them 50/50 with captions right on the center seam.",
  },
  three_person: {
    title: "Three-person layout",
    badge: "3-Person Call",
    caption: "BUILD A PIECE",
    description:
      "Frames the active speaker large on top and places the other two speakers cleanly below.",
  },
  gameplay: {
    title: "Gameplay layout",
    badge: "Facecam + Game",
    caption: "THAT WAS INSANE",
    description:
      "Crops the corner webcam cleanly on top while keeping full crosshair gameplay action below.",
  },
  screenshare: {
    title: "ScreenShare layout",
    badge: "Creator + Slides",
    caption: "JUST BREAK DOWN",
    description:
      "Puts the speaker on top and fits the entire shared screen below so zero text gets cut off.",
  },
};

// ---------------------------------------------------------------------------
// 2D CANVAS PROCEDURAL SCENE RENDERER (renders crisp stylized 16:9 "Before"
// scene + live transformed 9:16 "After" frame at 60fps with zero video assets)
// ---------------------------------------------------------------------------

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawAiTagBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  pulse: number
) {
  ctx.save();
  // Subtle translucent fill + crisp golden AI box just like reference screenshots
  ctx.fillStyle = `rgba(250, 204, 21, ${0.06 + 0.04 * pulse})`;
  ctx.fillRect(x, y, w, h);

  ctx.strokeStyle = `rgba(250, 204, 21, ${0.78 + 0.2 * pulse})`;
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, Math.max(2, w - 2), Math.max(2, h - 2));

  // Corner brackets
  const c = Math.min(10, w * 0.16, h * 0.16);
  ctx.strokeStyle = "#fde047";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(x, y + c);
  ctx.lineTo(x, y);
  ctx.lineTo(x + c, y);
  ctx.moveTo(x + w - c, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + c);
  ctx.moveTo(x, y + h - c);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.moveTo(x + w - c, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w, y + h - c);
  ctx.stroke();

  // Small pill "✦ AI" badge at top-center of box
  const bw = 34;
  const bh = 16;
  const bx = x + w / 2 - bw / 2;
  const by = Math.max(4, y + 5);
  drawRoundedRect(ctx, bx, by, bw, bh, 8);
  ctx.fillStyle = "#facc15";
  ctx.fill();

  ctx.fillStyle = "#09090b";
  ctx.font = "800 9px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("✦ AI", bx + bw / 2, by + bh / 2 + 0.5);
  ctx.restore();
}

function drawIllustratedPerson(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  opts: {
    shirt: string;
    skin: string;
    hair: string;
    talkingPhase: number;
    hasCap?: boolean;
    hasGlasses?: boolean;
    hasMic?: boolean;
    hasHeadphones?: boolean;
    handWave?: number;
  }
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Shoulders / torso
  ctx.fillStyle = opts.shirt;
  drawRoundedRect(ctx, -46, 20, 92, 68, 28);
  ctx.fill();

  // Subtle jacket/collar shading
  ctx.fillStyle = "rgba(0,0,0,0.16)";
  ctx.beginPath();
  ctx.moveTo(-14, 20);
  ctx.lineTo(0, 42);
  ctx.lineTo(14, 20);
  ctx.closePath();
  ctx.fill();

  // Optional gesturing hands
  if (opts.handWave !== undefined) {
    const wy = Math.sin(opts.handWave) * 7;
    ctx.fillStyle = opts.skin;
    ctx.beginPath();
    ctx.ellipse(-42, 48 + wy, 9, 12, -0.3, 0, Math.PI * 2);
    ctx.ellipse(42, 48 - wy, 9, 12, 0.3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Neck
  ctx.fillStyle = opts.skin;
  ctx.fillRect(-9, 8, 18, 18);

  // Head
  const bob = Math.sin(opts.talkingPhase * 0.5) * 1.8;
  ctx.translate(0, bob);

  // Hair back
  ctx.fillStyle = opts.hair;
  ctx.beginPath();
  ctx.ellipse(0, -18, 28, 30, 0, 0, Math.PI * 2);
  ctx.fill();

  // Face
  ctx.fillStyle = opts.skin;
  ctx.beginPath();
  ctx.ellipse(0, -12, 23, 27, 0, 0, Math.PI * 2);
  ctx.fill();

  // Hair front / cap
  if (opts.hasCap) {
    ctx.fillStyle = "#18181b";
    ctx.beginPath();
    ctx.arc(0, -24, 24, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(4, -28, 28, 7);
  } else {
    ctx.fillStyle = opts.hair;
    ctx.beginPath();
    ctx.arc(0, -22, 24, Math.PI * 1.05, Math.PI * 1.95);
    ctx.fill();
  }

  // Headphones
  if (opts.hasHeadphones) {
    ctx.strokeStyle = "#18181b";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, -18, 27, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    ctx.fillStyle = "#7c3aed";
    drawRoundedRect(ctx, -31, -22, 8, 20, 4);
    ctx.fill();
    drawRoundedRect(ctx, 23, -22, 8, 20, 4);
    ctx.fill();
  }

  // Eyes
  ctx.fillStyle = "#18181b";
  ctx.beginPath();
  ctx.arc(-8, -14, 2.5, 0, Math.PI * 2);
  ctx.arc(8, -14, 2.5, 0, Math.PI * 2);
  ctx.fill();

  // Glasses
  if (opts.hasGlasses) {
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1.8;
    ctx.strokeRect(-15, -19, 13, 10);
    ctx.strokeRect(2, -19, 13, 10);
    ctx.beginPath();
    ctx.moveTo(-2, -14);
    ctx.lineTo(2, -14);
    ctx.stroke();
  }

  // Animated talking mouth
  const mouthOpen = 2.2 + Math.abs(Math.sin(opts.talkingPhase)) * 5.2;
  ctx.fillStyle = "#451a1a";
  ctx.beginPath();
  ctx.ellipse(0, 0, 6.5, mouthOpen * 0.65, 0, 0, Math.PI * 2);
  ctx.fill();

  // Podcast microphone
  if (opts.hasMic) {
    ctx.fillStyle = "#27272a";
    drawRoundedRect(ctx, -6, 16, 12, 24, 6);
    ctx.fill();
    ctx.strokeStyle = "#52525b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 40);
    ctx.lineTo(0, 72);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Draws the stylized 16:9 "source scene" onto an offscreen canvas (320×180 logical px)
 * and returns the live AI tracking box(es) in normalized [0..1] source coordinates so
 * BOTH the "Before" view and the "After" 9:16 compositor use the exact same live frame!
 */
interface SourceSceneBoxes {
  boxes: Array<{ x: number; y: number; w: number; h: number }>;
  /** Exact source crop rects for rendering the After 9:16 slots */
  crops: Array<{
    x: number;
    y: number;
    w: number;
    h: number;
    fit?: "cover" | "contain";
  }>;
}

function renderSourceScene16x9(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  layout: ConcreteLayout,
  t: number
): SourceSceneBoxes {
  ctx.clearRect(0, 0, w, h);

  // -------------------------------------------------------------------------
  // 1. FILL LAYOUT: Basketball court live action tracking
  // -------------------------------------------------------------------------
  if (layout === "fill") {
    // Crowd upper bleachers
    const crowdGrad = ctx.createLinearGradient(0, 0, 0, h * 0.36);
    crowdGrad.addColorStop(0, "#171923");
    crowdGrad.addColorStop(1, "#2a2d42");
    ctx.fillStyle = crowdGrad;
    ctx.fillRect(0, 0, w, h * 0.36);

    // Crowd dots
    const crowdColors = ["#3b82f6", "#ef4444", "#f8fafc", "#facc15", "#64748b"];
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 24; col++) {
        ctx.fillStyle = crowdColors[(row * 7 + col * 3) % crowdColors.length];
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.arc(8 + col * (w / 24), 10 + row * 13, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // Sideline banner
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, h * 0.32, w, 10);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(0, h * 0.32 + 8, w, 2);

    // Hardwood basketball court
    const courtGrad = ctx.createLinearGradient(0, h * 0.36, 0, h);
    courtGrad.addColorStop(0, "#d4a574");
    courtGrad.addColorStop(1, "#b88450");
    ctx.fillStyle = courtGrad;
    ctx.fillRect(0, h * 0.36, w, h * 0.64);

    // Court paint & 3pt arc
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(w * 0.62, h * 0.48, w * 0.38, h * 0.32);
    ctx.strokeStyle = "rgba(255,255,255,0.75)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(w * 0.62, h * 0.64, w * 0.24, h * 0.22, 0, Math.PI * 0.5, Math.PI * 1.5);
    ctx.stroke();

    // Moving ball-handler (tracked smoothly by AI!)
    const playX = w * (0.34 + 0.30 * Math.sin(t * 0.95));
    const playY = h * (0.62 + 0.05 * Math.cos(t * 1.9));

    // Teammates & defenders
    const players = [
      { x: playX - 52, y: h * 0.56, col: "#2563eb" },
      { x: playX + 46, y: h * 0.54, col: "#f8fafc" },
      { x: playX + 18, y: h * 0.68, col: "#f8fafc" },
      { x: w * 0.78, y: h * 0.58, col: "#111827" },
    ];
    for (const pl of players) {
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.beginPath();
      ctx.ellipse(pl.x, pl.y + 18, 9, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pl.col;
      drawRoundedRect(ctx, pl.x - 6, pl.y - 6, 12, 20, 4);
      ctx.fill();
      ctx.fillStyle = "#f1c27d";
      ctx.beginPath();
      ctx.arc(pl.x, pl.y - 11, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active ball-handler + bouncing basketball
    ctx.fillStyle = "rgba(0,0,0,0.32)";
    ctx.beginPath();
    ctx.ellipse(playX, playY + 20, 11, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1d4ed8";
    drawRoundedRect(ctx, playX - 8, playY - 8, 16, 23, 5);
    ctx.fill();
    ctx.fillStyle = "#eab38f";
    ctx.beginPath();
    ctx.arc(playX, playY - 14, 6, 0, Math.PI * 2);
    ctx.fill();

    // Bouncing basketball
    const bounce = Math.abs(Math.sin(t * 6.5)) * 14;
    ctx.fillStyle = "#ea580c";
    ctx.beginPath();
    ctx.arc(playX + 14, playY + 14 - bounce, 5.5, 0, Math.PI * 2);
    ctx.fill();

    // Broadcast scorebug at bottom
    drawRoundedRect(ctx, w * 0.10, h - 22, w * 0.80, 16, 4);
    ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
    ctx.fill();
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(w * 0.14, h - 20, 44, 12);
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(w * 0.44, h - 20, 44, 12);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 8px JetBrains Mono, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("FLO  34", w * 0.16, h - 14);
    ctx.fillText("HOU  45", w * 0.46, h - 14);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("2ND 13:29", w * 0.72, h - 14);

    // 9:16 crop window centered on ball-handler
    const cropW = h * (9 / 16);
    const cropX = Math.max(0, Math.min(w - cropW, playX - cropW / 2));
    return {
      boxes: [{ x: cropX, y: 0, w: cropW, h }],
      crops: [{ x: cropX, y: 0, w: cropW, h, fit: "cover" }],
    };
  }

  // -------------------------------------------------------------------------
  // 2. SPLIT LAYOUT: 2-person podcast studio side-by-side
  // -------------------------------------------------------------------------
  if (layout === "split") {
    // Warm brick studio wall
    const wall = ctx.createLinearGradient(0, 0, 0, h);
    wall.addColorStop(0, "#4c2f24");
    wall.addColorStop(1, "#2a1b16");
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, w, h);

    // Subtle brick texture lines
    ctx.strokeStyle = "rgba(255,215,180,0.08)";
    ctx.lineWidth = 1;
    for (let y = 12; y < h * 0.78; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Podcast table at bottom
    ctx.fillStyle = "#18181b";
    ctx.fillRect(0, h * 0.78, w, h * 0.22);

    // Left speaker + Right speaker
    drawIllustratedPerson(ctx, w * 0.25, h * 0.56, 0.92, {
      shirt: "#e2e8f0",
      skin: "#f3c5a2",
      hair: "#271b16",
      talkingPhase: t * 7.5,
      handWave: t * 3.2,
    });
    drawIllustratedPerson(ctx, w * 0.75, h * 0.56, 0.92, {
      shirt: "#f1f5f9",
      skin: "#e8b48e",
      hair: "#1c1917",
      hasCap: true,
      talkingPhase: t * 3.2 + 1.5,
    });

    // Mic between them
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w * 0.42, h * 0.80);
    ctx.lineTo(w * 0.50, h * 0.64);
    ctx.stroke();

    const boxW = w * 0.42;
    const boxH = h * 0.72;
    const b1 = { x: w * 0.04, y: h * 0.10, w: boxW, h: boxH };
    const b2 = { x: w * 0.54, y: h * 0.10, w: boxW, h: boxH };
    return {
      boxes: [b1, b2],
      crops: [
        { ...b1, fit: "cover" },
        { ...b2, fit: "cover" },
      ],
    };
  }

  // -------------------------------------------------------------------------
  // 3. THREE-PERSON LAYOUT: 3-tile podcast call grid
  // -------------------------------------------------------------------------
  if (layout === "three_person") {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);

    const tiles = [
      { x: 10, y: 8, w: w * 0.45, h: h * 0.44, bg: "#3f3832" },
      { x: w * 0.52, y: 8, w: w * 0.45, h: h * 0.44, bg: "#1e293b" },
      { x: w * 0.27, y: h * 0.54, w: w * 0.46, h: h * 0.42, bg: "#334155" },
    ];
    for (const tile of tiles) {
      drawRoundedRect(ctx, tile.x, tile.y, tile.w, tile.h, 6);
      ctx.fillStyle = tile.bg;
      ctx.fill();
    }

    // Speaker 1 (Top-Left, glasses + mic, active talker)
    drawIllustratedPerson(
      ctx,
      tiles[0].x + tiles[0].w * 0.5,
      tiles[0].y + tiles[0].h * 0.64,
      0.55,
      {
        shirt: "#a88f7a",
        skin: "#f3c5a2",
        hair: "#452c1e",
        hasGlasses: true,
        hasMic: true,
        talkingPhase: t * 8.2,
        handWave: t * 4.0,
      }
    );

    // Speaker 2 (Top-Right)
    drawIllustratedPerson(
      ctx,
      tiles[1].x + tiles[1].w * 0.5,
      tiles[1].y + tiles[1].h * 0.64,
      0.55,
      {
        shirt: "#2dd4bf",
        skin: "#e8b48e",
        hair: "#3f2e21",
        hasMic: true,
        talkingPhase: t * 2.4 + 1.0,
      }
    );

    // Speaker 3 (Bottom-Center)
    drawIllustratedPerson(
      ctx,
      tiles[2].x + tiles[2].w * 0.5,
      tiles[2].y + tiles[2].h * 0.64,
      0.55,
      {
        shirt: "#1f2937",
        skin: "#ebc0a0",
        hair: "#292524",
        hasMic: true,
        talkingPhase: t * 3.0 + 2.2,
      }
    );

    return {
      boxes: tiles.map(({ x, y, w: tw, h: th }) => ({ x, y, w: tw, h: th })),
      crops: tiles.map(({ x, y, w: tw, h: th }) => ({
        x,
        y,
        w: tw,
        h: th,
        fit: "cover" as const,
      })),
    };
  }

  // -------------------------------------------------------------------------
  // 4. GAMEPLAY LAYOUT: FPS arena + top-left neon streamer facecam
  // -------------------------------------------------------------------------
  if (layout === "gameplay") {
    // Stylized FPS map background with slight camera sway
    const swayX = Math.sin(t * 2.1) * 8;
    const swayY = Math.cos(t * 1.6) * 4;
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#312e81");
    bg.addColorStop(0.5, "#4c1d95");
    bg.addColorStop(1, "#1e1b4b");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Arena walls & floor perspective
    ctx.fillStyle = "#5b4b63";
    ctx.fillRect(w * 0.25 + swayX, h * 0.08 + swayY, w * 0.55, h * 0.65);
    ctx.fillStyle = "#3f3246";
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(w * 0.28 + swayX, h * 0.65 + swayY);
    ctx.lineTo(w * 0.85 + swayX, h * 0.65 + swayY);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // Glowing cyan energy slash effect
    ctx.strokeStyle = "rgba(167, 139, 250, 0.7)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(w * 0.52 + swayX, h * 0.45 + swayY, 26 + Math.sin(t * 5) * 4, 0, Math.PI * 1.4);
    ctx.stroke();

    // "ACE" pulsing HUD banner
    const aceScale = 1 + Math.sin(t * 4) * 0.04;
    ctx.save();
    ctx.translate(w * 0.52, h * 0.22);
    ctx.scale(aceScale, aceScale);
    drawRoundedRect(ctx, -38, -11, 76, 22, 4);
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 12px Space Grotesk, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("ACE", 0, 0);
    ctx.restore();

    // Crosshair + kill emblem
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 1.6;
    const chx = w * 0.52 + swayX * 0.4;
    const chy = h * 0.50 + swayY * 0.4;
    ctx.beginPath();
    ctx.moveTo(chx - 6, chy);
    ctx.lineTo(chx + 6, chy);
    ctx.moveTo(chx, chy - 6);
    ctx.lineTo(chx, chy + 6);
    ctx.stroke();

    // Bottom health HUD
    ctx.fillStyle = "#34d399";
    ctx.font = "800 10px JetBrains Mono, monospace";
    ctx.textAlign = "left";
    ctx.fillText("♥ 100", w * 0.30, h - 14);

    // Top-left streamer facecam box
    const cam = { x: 6, y: 12, w: w * 0.28, h: h * 0.36 };
    drawRoundedRect(ctx, cam.x, cam.y, cam.w, cam.h, 4);
    const camBg = ctx.createLinearGradient(cam.x, cam.y, cam.x + cam.w, cam.y + cam.h);
    camBg.addColorStop(0, "#4c1d95");
    camBg.addColorStop(1, "#1e1b4b");
    ctx.fillStyle = camBg;
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.rect(cam.x, cam.y, cam.w, cam.h);
    ctx.clip();
    drawIllustratedPerson(
      ctx,
      cam.x + cam.w * 0.52,
      cam.y + cam.h * 0.68,
      0.46,
      {
        shirt: "#111827",
        skin: "#f3c5a2",
        hair: "#18181b",
        hasHeadphones: true,
        talkingPhase: t * 9.0,
      }
    );
    ctx.restore();

    const gameBox = { x: w * 0.27, y: 2, w: w * 0.48, h: h - 4 };
    return {
      boxes: [cam, gameBox],
      crops: [
        { ...cam, fit: "cover" },
        { ...gameBox, fit: "cover" },
      ],
    };
  }

  // -------------------------------------------------------------------------
  // 5. SCREENSHARE LAYOUT: Left speaker webcam + right YouTube/Slides screen
  // -------------------------------------------------------------------------
  ctx.fillStyle = "#090a10";
  ctx.fillRect(0, 0, w, h);

  // Left speaker tile
  const camBox = { x: 8, y: h * 0.24, w: w * 0.22, h: h * 0.50 };
  drawRoundedRect(ctx, camBox.x, camBox.y, camBox.w, camBox.h, 6);
  ctx.fillStyle = "#3f2e25";
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.rect(camBox.x, camBox.y, camBox.w, camBox.h);
  ctx.clip();
  drawIllustratedPerson(
    ctx,
    camBox.x + camBox.w * 0.5,
    camBox.y + camBox.h * 0.62,
    0.55,
    {
      shirt: "#e2e8f0",
      skin: "#f3c5a2",
      hair: "#271b16",
      talkingPhase: t * 7.8,
    }
  );
  ctx.restore();

  // Right shared screen (YouTube breakdown / slides UI)
  const scrBox = { x: w * 0.26, y: 8, w: w * 0.71, h: h - 16 };
  drawRoundedRect(ctx, scrBox.x, scrBox.y, scrBox.w, scrBox.h, 6);
  ctx.fillStyle = "#141622";
  ctx.fill();

  // Animated scrolling highlight row on screen
  const activeRow = Math.floor(t * 0.65) % 2;
  for (let r = 0; r < 2; r++) {
    const ry = scrBox.y + 18 + r * 66;
    drawRoundedRect(ctx, scrBox.x + 10, ry, scrBox.w - 20, 56, 6);
    ctx.fillStyle =
      r === activeRow ? "rgba(139, 92, 246, 0.18)" : "rgba(255,255,255,0.04)";
    ctx.fill();
    // Thumbnail block
    drawRoundedRect(ctx, scrBox.x + 16, ry + 8, 72, 40, 4);
    ctx.fillStyle = r === 0 ? "#be123c" : "#0369a1";
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.moveTo(scrBox.x + 48, ry + 22);
    ctx.lineTo(scrBox.x + 60, ry + 28);
    ctx.lineTo(scrBox.x + 48, ry + 34);
    ctx.closePath();
    ctx.fill();

    // Title & meta lines
    ctx.fillStyle = "#f8fafc";
    drawRoundedRect(ctx, scrBox.x + 96, ry + 12, 92, 8, 3);
    ctx.fill();
    ctx.fillStyle = "#94a3b8";
    drawRoundedRect(ctx, scrBox.x + 96, ry + 26, 68, 6, 3);
    ctx.fill();
    ctx.fillStyle = "#64748b";
    drawRoundedRect(ctx, scrBox.x + 96, ry + 38, 82, 5, 2.5);
    ctx.fill();
  }

  return {
    boxes: [camBox, scrBox],
    crops: [
      { ...camBox, fit: "cover" },
      { ...scrBox, fit: "contain" },
    ],
  };
}

function drawCropToSlot(
  destCtx: CanvasRenderingContext2D,
  srcCanvas: HTMLCanvasElement,
  crop: { x: number; y: number; w: number; h: number; fit?: "cover" | "contain" },
  dx: number,
  dy: number,
  dw: number,
  dh: number
) {
  destCtx.save();
  destCtx.beginPath();
  destCtx.rect(dx, dy, dw, dh);
  destCtx.clip();

  if (crop.fit === "contain") {
    destCtx.fillStyle = "#07080d";
    destCtx.fillRect(dx, dy, dw, dh);
    const scale = Math.min(dw / crop.w, dh / crop.h);
    const rw = crop.w * scale;
    const rh = crop.h * scale;
    destCtx.drawImage(
      srcCanvas,
      crop.x,
      crop.y,
      crop.w,
      crop.h,
      dx + (dw - rw) / 2,
      dy + (dh - rh) / 2,
      rw,
      rh
    );
  } else {
    const scale = Math.max(dw / crop.w, dh / crop.h);
    const rw = crop.w * scale;
    const rh = crop.h * scale;
    destCtx.drawImage(
      srcCanvas,
      crop.x,
      crop.y,
      crop.w,
      crop.h,
      dx + (dw - rw) / 2,
      dy + (dh - rh) / 2,
      rw,
      rh
    );
  }
  destCtx.restore();
}

function ReframeBeforeAfterCanvas({
  layout,
  compact = false,
}: {
  layout: ConcreteLayout;
  compact?: boolean;
}) {
  const beforeRef = useRef<HTMLCanvasElement | null>(null);
  const afterRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    const startMs = performance.now();
    const srcW = 320;
    const srcH = 180;
    const outW = 180;
    const outH = 320;

    const offscreen = document.createElement("canvas");
    offscreen.width = srcW;
    offscreen.height = srcH;
    const offCtx = offscreen.getContext("2d");

    const beforeCanvas = beforeRef.current;
    const afterCanvas = afterRef.current;
    if (!offCtx || !beforeCanvas || !afterCanvas) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    beforeCanvas.width = Math.round(srcW * dpr);
    beforeCanvas.height = Math.round(srcH * dpr);
    afterCanvas.width = Math.round(outW * dpr);
    afterCanvas.height = Math.round(outH * dpr);

    const bCtx = beforeCanvas.getContext("2d");
    const aCtx = afterCanvas.getContext("2d");
    if (!bCtx || !aCtx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const drawFrame = (nowMs: number) => {
      const t = prefersReduced ? 1.2 : (nowMs - startMs) / 1000;
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.5);

      // 1. Render live 16:9 source scene offscreen
      const { boxes, crops } = renderSourceScene16x9(offCtx, srcW, srcH, layout, t);

      // 2. Draw "Before" canvas (source + glowing ✦ AI detection boxes)
      bCtx.save();
      bCtx.scale(dpr, dpr);
      bCtx.drawImage(offscreen, 0, 0);
      for (const box of boxes) {
        drawAiTagBox(bCtx, box.x, box.y, box.w, box.h, pulse);
      }
      bCtx.restore();

      // 3. Composite "After" 9:16 vertical canvas using exact worker slot geometry!
      aCtx.save();
      aCtx.scale(dpr, dpr);
      aCtx.fillStyle = "#07080d";
      aCtx.fillRect(0, 0, outW, outH);

      if (layout === "fill" && crops[0]) {
        drawCropToSlot(aCtx, offscreen, crops[0], 0, 0, outW, outH);
      } else if (layout === "split" && crops.length >= 2) {
        const half = outH / 2;
        drawCropToSlot(aCtx, offscreen, crops[0], 0, 0, outW, half);
        drawCropToSlot(aCtx, offscreen, crops[1], 0, half, outW, half);
        // Subtle seam hairline
        aCtx.fillStyle = "rgba(0,0,0,0.65)";
        aCtx.fillRect(0, half - 1, outW, 2);
      } else if (layout === "three_person" && crops.length >= 3) {
        const halfH = outH / 2;
        const halfW = outW / 2;
        drawCropToSlot(aCtx, offscreen, crops[0], 0, 0, outW, halfH);
        drawCropToSlot(aCtx, offscreen, crops[1], 0, halfH, halfW, halfH);
        drawCropToSlot(aCtx, offscreen, crops[2], halfW, halfH, halfW, halfH);
        aCtx.fillStyle = "rgba(0,0,0,0.65)";
        aCtx.fillRect(0, halfH - 1, outW, 2);
        aCtx.fillRect(halfW - 1, halfH, 2, halfH);
      } else if (layout === "gameplay" && crops.length >= 2) {
        const topH = Math.round(outH * 0.36);
        drawCropToSlot(aCtx, offscreen, crops[0], 0, 0, outW, topH);
        drawCropToSlot(aCtx, offscreen, crops[1], 0, topH, outW, outH - topH);
        aCtx.fillStyle = "rgba(0,0,0,0.65)";
        aCtx.fillRect(0, topH - 1, outW, 2);
      } else if (layout === "screenshare" && crops.length >= 2) {
        const topH = Math.round(outH * 0.45);
        drawCropToSlot(aCtx, offscreen, crops[0], 0, 0, outW, topH);
        drawCropToSlot(aCtx, offscreen, crops[1], 0, topH, outW, outH - topH);
        aCtx.fillStyle = "rgba(0,0,0,0.65)";
        aCtx.fillRect(0, topH - 1, outW, 2);
      }

      // Live kinetic caption pop on the 9:16 output (center seam for multi-region, lower-third for fill/gameplay)
      const words = LAYOUT_META[layout].caption.split(" ");
      const activeIdx = Math.floor(t * 2.4) % words.length;
      const capY =
        layout === "split" || layout === "three_person" || layout === "screenshare"
          ? layout === "screenshare"
            ? outH * 0.45
            : outH * 0.50
          : outH * 0.78;

      aCtx.font = "900 13px Space Grotesk, Inter, system-ui, sans-serif";
      aCtx.textAlign = "center";
      aCtx.textBaseline = "middle";
      const fullLine = words.join(" ");
      const totalW = aCtx.measureText(fullLine).width;
      let cursorX = outW / 2 - totalW / 2;

      for (let i = 0; i < words.length; i++) {
        const word = words[i] + (i < words.length - 1 ? " " : "");
        const ww = aCtx.measureText(word).width;
        const wx = cursorX + ww / 2;
        aCtx.lineWidth = 4;
        aCtx.strokeStyle = "rgba(0,0,0,0.92)";
        aCtx.strokeText(words[i], wx, capY);
        aCtx.fillStyle = i === activeIdx ? "#facc15" : "#ffffff";
        aCtx.fillText(words[i], wx, capY);
        cursorX += ww;
      }

      aCtx.restore();

      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => window.cancelAnimationFrame(rafId);
  }, [layout]);

  const meta = LAYOUT_META[layout];

  return (
    <div
      className={`flex flex-col items-center justify-center gap-4 sm:flex-row ${
        compact ? "sm:gap-5" : "sm:gap-8 lg:gap-10"
      }`}
    >
      {/* BEFORE (16:9 Source with AI Boxes) */}
      <div className="flex w-full flex-col items-center sm:w-auto">
        <div
          className={`overflow-hidden rounded-xl border border-white/15 bg-black shadow-2xl ${
            compact
              ? "w-full max-w-[230px] sm:w-[230px]"
              : "w-full max-w-[300px] sm:w-[340px] lg:w-[380px]"
          }`}
        >
          <canvas
            ref={beforeRef}
            className="block aspect-video w-full"
            aria-label={`Before 16:9 source frame for ${meta.title}`}
          />
        </div>
        <span className="mt-2.5 rounded-full border border-white/12 bg-white/[0.06] px-3 py-1 text-[11px] font-medium text-zinc-300">
          Before (16:9)
        </span>
      </div>

      {/* Animated Dots Connector */}
      <div
        aria-hidden="true"
        className="flex flex-col items-center gap-1.5 py-0.5 sm:flex-row"
      >
        {[0, 1, 2, 3, 4].map((dot) => (
          <span
            key={dot}
            className="h-1.5 w-1.5 rounded-full bg-violet-400"
            style={{
              opacity: 0.35 + dot * 0.16,
              transform: `scale(${0.8 + dot * 0.08})`,
            }}
          />
        ))}
      </div>

      {/* AFTER (9:16 Stacked Card Preview) */}
      <div className="flex flex-col items-center">
        <div className="relative">
          {/* Subtle layered deck backing cards matching OpusClip showcase feel */}
          {!compact && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-3 -left-3 w-full rounded-2xl border border-white/10 bg-violet-950/35 opacity-55"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-3 -right-3 w-full rounded-2xl border border-white/10 bg-fuchsia-950/35 opacity-55"
              />
            </>
          )}
          <div
            className={`relative overflow-hidden rounded-2xl border border-violet-400/45 bg-black shadow-[0_20px_48px_-14px_rgba(124,58,237,0.55)] ${
              compact ? "w-[118px] sm:w-[132px]" : "w-[162px] sm:w-[190px] lg:w-[210px]"
            }`}
          >
            <canvas
              ref={afterRef}
              className="block aspect-[9/16] w-full"
              aria-label={`After 9:16 vertical clip using ${meta.title}`}
            />
          </div>
        </div>
        <span className="mt-2.5 rounded-full border border-violet-400/35 bg-violet-500/15 px-3 py-1 text-[11px] font-semibold text-violet-100">
          {meta.title}
        </span>
      </div>
    </div>
  );
}

// ===========================================================================
// 1. HOMEPAGE SHOWCASE SECTION (Auto-cycling 5-Layout Carousel)
// ===========================================================================

export function ReframeLayoutLandingSection() {
  const [activeIdx, setActiveIdx] = useState(1); // Start on Split so 2-speaker power pops immediately!
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const id = window.setInterval(() => {
      setActiveIdx((i) => (i + 1) % CONCRETE_LAYOUTS.length);
    }, 4500);
    return () => window.clearInterval(id);
  }, [paused]);

  const activeLayout = CONCRETE_LAYOUTS[activeIdx];
  const meta = LAYOUT_META[activeLayout];

  const handleSelect = (idx: number) => {
    setActiveIdx(idx);
    setPaused(true);
  };

  const handleStep = (delta: number) => {
    setActiveIdx(
      (i) => (i + delta + CONCRETE_LAYOUTS.length) % CONCRETE_LAYOUTS.length
    );
    setPaused(true);
  };

  return (
    <section id="ai-reframe" className="relative py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/35 bg-violet-500/15 px-3 py-1 text-xs font-semibold text-violet-200">
            <Sparkles className="h-3.5 w-3.5" />
            AI Multi-Layout Reframe
          </span>
          <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-white sm:text-5xl">
            Every video framed in the{" "}
            <span className="text-gradient-studio">perfect 9:16 layout</span>
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-zinc-400 sm:text-base">
            EarnyBee automatically detects speakers, corner facecams, gameplay,
            and shared screens — switching between 5 studio layouts per clip.
          </p>
        </div>

        {/* Interactive Stage Card */}
        <div
          className="relative mt-10 overflow-hidden rounded-3xl border border-white/[0.09] bg-gradient-to-b from-[#131626]/95 to-[#090b13]/98 p-5 shadow-[0_24px_64px_-20px_rgba(0,0,0,0.8)] sm:p-8 lg:p-10"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
        >
          {/* Ambient radial violet highlight */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 left-1/2 h-64 w-[520px] -translate-x-1/2 rounded-full bg-violet-600/20 blur-3xl"
          />

          {/* Layout Pills Switcher */}
          <div className="relative z-10 flex flex-wrap items-center justify-center gap-2">
            {CONCRETE_LAYOUTS.map((id, idx) => {
              const selected = idx === activeIdx;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelect(idx)}
                  className={`min-h-[36px] rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                    selected
                      ? "border-violet-400/75 bg-violet-600 text-white shadow-[0_0_24px_-6px_rgba(124,58,237,0.85)]"
                      : "border-white/10 bg-white/[0.04] text-zinc-300 hover:border-white/25 hover:text-white"
                  }`}
                >
                  {LAYOUT_META[id].title.replace(" layout", "")}
                </button>
              );
            })}
          </div>

          {/* Live Before -> After 2D Animated Canvas Stage */}
          <div className="relative z-10 mt-8 flex items-center justify-center">
            <button
              type="button"
              onClick={() => handleStep(-1)}
              aria-label="Previous layout"
              className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/12 bg-black/40 text-zinc-200 transition hover:border-violet-400/60 hover:text-white md:inline-flex"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>

            <div className="flex-1 px-1 sm:px-6">
              <ReframeBeforeAfterCanvas layout={activeLayout} />
            </div>

            <button
              type="button"
              onClick={() => handleStep(1)}
              aria-label="Next layout"
              className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/12 bg-black/40 text-zinc-200 transition hover:border-violet-400/60 hover:text-white md:inline-flex"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>

          {/* Concise Caption + CTA Footer */}
          <div className="relative z-10 mt-7 flex flex-col items-center justify-between gap-4 border-t border-white/[0.07] pt-5 text-center sm:flex-row sm:text-left">
            <div>
              <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                <span className="font-display text-base font-bold text-white">
                  {meta.title}
                </span>
                <span className="rounded-full bg-violet-500/20 px-2.5 py-0.5 text-[11px] font-medium text-violet-200">
                  {meta.badge}
                </span>
              </div>
              <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
                {meta.description}
              </p>
            </div>

            <Link
              href="/new"
              className="inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-[0_8px_22px_-6px_rgba(124,58,237,0.75)] transition hover:bg-violet-500 sm:text-sm"
            >
              Try AI Reframe
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

// ===========================================================================
// 2. PROJECT SELECTOR COMPONENT (With Live 2D Animated Preview in `/new`)
// ===========================================================================

export function ReframeLayoutSelector({
  value,
  onChange,
}: {
  value: ReframeLayoutMode;
  onChange: (next: ReframeLayoutMode) => void;
}) {
  const [autoCycleIdx, setAutoCycleIdx] = useState(1);

  useEffect(() => {
    if (value !== "auto") return;
    const id = window.setInterval(() => {
      setAutoCycleIdx((i) => (i + 1) % CONCRETE_LAYOUTS.length);
    }, 3000);
    return () => window.clearInterval(id);
  }, [value]);

  const previewLayout: ConcreteLayout =
    value === "auto" ? CONCRETE_LAYOUTS[autoCycleIdx] : value;

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-sm font-semibold text-white">
            AI Reframe Layout
          </span>
          <p className="mt-0.5 text-[11px] text-zinc-400">
            {value === "auto"
              ? "Auto AI detects speakers, facecams & screens per clip — or lock any layout below."
              : LAYOUT_META[value].description}
          </p>
        </div>
        <span className="rounded-full bg-violet-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-violet-200 ring-1 ring-violet-400/35">
          {REFRAME_LAYOUT_OPTIONS.find((o) => o.id === value)?.label ?? "Auto (AI)"}
        </span>
      </div>

      {/* 6 Layout Selector Buttons */}
      <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {REFRAME_LAYOUT_OPTIONS.map((opt) => {
          const active = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChange(opt.id)}
              title={opt.hint}
              className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-2 text-center transition ${
                active
                  ? "border-violet-400/75 bg-violet-500/20 text-white shadow-[0_0_20px_-8px_rgba(139,92,246,0.75)]"
                  : "border-white/10 bg-black/35 text-zinc-400 hover:border-white/25 hover:text-zinc-200"
              }`}
            >
              <span className="flex h-9 w-5 flex-col overflow-hidden rounded-[4px] border border-white/25 bg-black/70 p-[2px]">
                {opt.id === "auto" && (
                  <span className="flex h-full w-full items-center justify-center rounded-[2px] bg-gradient-to-b from-violet-500/65 to-fuchsia-500/45 text-[7px] font-bold text-white">
                    AI
                  </span>
                )}
                {opt.id === "fill" && (
                  <span className="h-full w-full rounded-[2px] bg-violet-400/60" />
                )}
                {opt.id === "split" && (
                  <span className="flex h-full w-full flex-col gap-[2px]">
                    <span className="flex-1 rounded-[1.5px] bg-violet-400/60" />
                    <span className="flex-1 rounded-[1.5px] bg-fuchsia-400/55" />
                  </span>
                )}
                {opt.id === "three_person" && (
                  <span className="flex h-full w-full flex-col gap-[2px]">
                    <span className="flex-1 rounded-[1.5px] bg-violet-400/60" />
                    <span className="grid flex-1 grid-cols-2 gap-[2px]">
                      <span className="rounded-[1.5px] bg-fuchsia-400/55" />
                      <span className="rounded-[1.5px] bg-emerald-400/55" />
                    </span>
                  </span>
                )}
                {opt.id === "gameplay" && (
                  <span className="flex h-full w-full flex-col gap-[2px]">
                    <span className="h-[36%] rounded-[1.5px] bg-fuchsia-400/60" />
                    <span className="flex-1 rounded-[1.5px] bg-emerald-400/50" />
                  </span>
                )}
                {opt.id === "screenshare" && (
                  <span className="flex h-full w-full flex-col gap-[2px]">
                    <span className="h-[46%] rounded-[1.5px] bg-violet-400/60" />
                    <span className="flex flex-1 items-center justify-center rounded-[1.5px] bg-zinc-800 px-[1px]">
                      <span className="h-[60%] w-full rounded-[1px] bg-cyan-300/60" />
                    </span>
                  </span>
                )}
              </span>
              <span className="text-[10px] font-semibold leading-tight">
                {opt.shortLabel}
              </span>
            </button>
          );
        })}
      </div>

      {/* Live 2D Animated Before -> After Preview */}
      <div className="mt-3.5 rounded-xl border border-white/[0.08] bg-[#070912]/90 px-3 py-4">
        <div className="mb-3 flex items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-violet-200">
            <Sparkles className="h-3 w-3 text-amber-300" />
            {value === "auto"
              ? `Live Auto Preview · ${LAYOUT_META[previewLayout].title}`
              : `Live Preview · ${LAYOUT_META[previewLayout].title}`}
          </span>
          <span className="text-[10px] text-zinc-500">
            {LAYOUT_META[previewLayout].badge}
          </span>
        </div>
        <ReframeBeforeAfterCanvas layout={previewLayout} compact />
      </div>
    </div>
  );
}
