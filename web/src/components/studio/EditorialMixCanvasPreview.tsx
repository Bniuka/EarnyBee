"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { loadEditorialMixFonts } from "@/lib/editorial-mix/fonts";
import {
  EDITORIAL_MIX_PRESET,
  planEditorialMixPhrases,
} from "@/lib/editorial-mix/planner";
import {
  prepareEditorialMixLayout,
  renderEditorialMixFrame,
  type PreparedEditorialLayout,
} from "@/lib/editorial-mix/renderer";
import type {
  EditorialRenderPlan,
  EditorialTimedWord,
  PhraseSceneHint,
} from "@/lib/editorial-mix/types";

const DEMO_WORDS: EditorialTimedWord[] = [
  // A: Clean line (0.00 - 1.55)
  { text: "What", start: 0.0, end: 0.32 },
  { text: "are", start: 0.32, end: 0.62 },
  { text: "small", start: 0.62, end: 1.45 },
  // E: Outline behind speaker (1.55 - 2.95)
  { text: "behaviors", start: 1.55, end: 2.85 },
  // C: 3-line script stack (2.95 - 4.85)
  { text: "Are", start: 2.95, end: 3.45 },
  { text: "unconsciously", start: 3.45, end: 4.1 },
  { text: "Doing", start: 4.1, end: 4.75 },
  // C2: 2-line mustard script stack (4.85 - 6.35)
  { text: "Appear", start: 4.85, end: 5.45 },
  { text: "weak", start: 5.45, end: 6.25 },
  // B: Single word with script emphasis (6.35 - 7.85)
  { text: "people", start: 6.35, end: 6.72 },
  { text: "who", start: 6.72, end: 7.05 },
  { text: "right", start: 7.05, end: 7.75 },
  // D: Giant yellow behind speaker + italic lead-in (7.85 - 9.95)
  { text: "WHO", start: 7.85, end: 8.15 },
  { text: "ARE", start: 8.15, end: 8.45 },
  { text: "ALWAYS", start: 8.45, end: 8.8 },
  { text: "THEMSELVES", start: 8.8, end: 9.85 },
  // F: Left stack with lime emphasis (9.95 - 12.10)
  { text: "That", start: 9.95, end: 10.3 },
  { text: "makes", start: 10.3, end: 10.72 },
  { text: "you", start: 10.72, end: 11.02 },
  { text: "weak", start: 11.02, end: 11.95 },
];

const DEMO_CUTS = [1.52, 2.92, 4.82, 6.32, 7.82, 9.92];
const DEMO_DURATION = 12.1;

function createSyntheticStageCanvases(
  width: number,
  height: number
): { bg: HTMLCanvasElement; person: HTMLCanvasElement } {
  const bg = document.createElement("canvas");
  bg.width = width;
  bg.height = height;
  const bctx = bg.getContext("2d");

  const person = document.createElement("canvas");
  person.width = width;
  person.height = height;
  const pctx = person.getContext("2d");

  if (bctx) {
    // Cinematic split backdrop: deep moody charcoal left + warm pale cream-yellow wall right
    // so white `difference` text visually turns white over black and deep navy over the warm wall.
    const grad = bctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, "#0b0d12");
    grad.addColorStop(0.56, "#151720");
    grad.addColorStop(0.72, "#7e7154");
    grad.addColorStop(1, "#e2d4a8");
    bctx.fillStyle = grad;
    bctx.fillRect(0, 0, width, height);

    // Subtle warm window glow on the right side
    const glow = bctx.createRadialGradient(
      width * 0.82,
      height * 0.44,
      width * 0.05,
      width * 0.82,
      height * 0.44,
      width * 0.55
    );
    glow.addColorStop(0, "rgba(240, 224, 168, 0.72)");
    glow.addColorStop(0.55, "rgba(205, 185, 130, 0.28)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    bctx.fillStyle = glow;
    bctx.fillRect(0, 0, width, height);
  }

  if (pctx) {
    const isPortrait = width / Math.max(1, height) < 0.9;
    const cx = isPortrait ? width * 0.54 : width * 0.58;
    const headY = isPortrait ? height * 0.34 : height * 0.35;
    const headRx = isPortrait ? width * 0.165 : width * 0.095;
    const headRy = headRx * 1.24;

    // Shoulders / dark studio jacket
    pctx.save();
    const torsoGrad = pctx.createLinearGradient(cx - headRx * 2.4, headY + headRy, cx + headRx * 2.4, height);
    torsoGrad.addColorStop(0, "#1c1c22");
    torsoGrad.addColorStop(0.55, "#2b2826");
    torsoGrad.addColorStop(1, "#111216");
    pctx.fillStyle = torsoGrad;
    pctx.beginPath();
    pctx.ellipse(
      cx,
      height * 0.92,
      headRx * 2.35,
      height * 0.43,
      0,
      Math.PI,
      Math.PI * 2
    );
    pctx.lineTo(cx + headRx * 2.35, height);
    pctx.lineTo(cx - headRx * 2.35, height);
    pctx.closePath();
    pctx.fill();

    // Neck (warm skin tone so difference blend visibly shifts to light blue over skin!)
    pctx.fillStyle = "#c98f6d";
    pctx.fillRect(
      cx - headRx * 0.42,
      headY + headRy * 0.62,
      headRx * 0.84,
      headRy * 0.85
    );

    // Head (warm lit portrait tone)
    const skinGrad = pctx.createRadialGradient(
      cx - headRx * 0.25,
      headY - headRy * 0.15,
      headRx * 0.1,
      cx,
      headY,
      headRy * 1.2
    );
    skinGrad.addColorStop(0, "#e2a984");
    skinGrad.addColorStop(0.65, "#c58764");
    skinGrad.addColorStop(1, "#8d583e");
    pctx.fillStyle = skinGrad;
    pctx.beginPath();
    pctx.ellipse(cx, headY, headRx, headRy, 0, 0, Math.PI * 2);
    pctx.fill();

    // Hair crown
    pctx.fillStyle = "#1b1615";
    pctx.beginPath();
    pctx.ellipse(
      cx,
      headY - headRy * 0.45,
      headRx * 1.04,
      headRy * 0.66,
      0,
      Math.PI * 0.92,
      Math.PI * 2.08
    );
    pctx.closePath();
    pctx.fill();
    pctx.restore();
  }

  return { bg, person };
}

export interface EditorialMixCanvasPreviewProps {
  /** Optional custom render plan. If omitted, runs the curated 6-layout demo reel. */
  plan?: EditorialRenderPlan;
  /** Controlled playback timestamp in seconds (when provided, renders deterministically at `time`). */
  time?: number;
  /** Optional live video element to composite captions over (editor preview). */
  videoElement?: HTMLVideoElement | null;
  aspect?: "9:16" | "16:9";
  disabled?: boolean;
  className?: string;
  onActiveLayoutChange?: (layout: string | null) => void;
}

export function EditorialMixCanvasPreview({
  plan: externalPlan,
  time: controlledTime,
  videoElement,
  aspect = "9:16",
  disabled = false,
  className = "",
  onActiveLayoutChange,
}: EditorialMixCanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fontsLoaded, setFontsLoaded] = useState(false);
  const [activeLayoutBadge, setActiveLayoutBadge] = useState<string | null>("A");
  const lastReportedLayout = useRef<string | null>(null);

  const canvasW = aspect === "16:9" ? 640 : 360;
  const canvasH = aspect === "16:9" ? 360 : 640;

  const demoPlan = useMemo<EditorialRenderPlan>(() => {
    const isPortrait = aspect === "9:16";
    const sceneHint: PhraseSceneHint = {
      hasPerson: true,
      hasReliableMatte: true,
      faceBox: isPortrait
        ? { x1: 0.36, y1: 0.22, x2: 0.72, y2: 0.46 }
        : { x1: 0.48, y1: 0.18, x2: 0.68, y2: 0.52 },
      eyesMouthBand: isPortrait
        ? { yTop: 0.27, yBottom: 0.43 }
        : { yTop: 0.26, yBottom: 0.46 },
      emptySide: "left",
      isCloseUp: true,
      matteOcclusionRatio: 0.32,
    };
    const sceneHints = new Array(8).fill(sceneHint);
    return planEditorialMixPhrases(DEMO_WORDS, {
      preset: EDITORIAL_MIX_PRESET,
      clipDuration: DEMO_DURATION,
      shotCuts: DEMO_CUTS,
      sceneHintsByPhrase: sceneHints,
      defaultHasPersonMatte: true,
      overrides: {
        phrases: {
          "0": { layout: "A" },
          "1": { layout: "E" },
          "2": { layout: "C", scriptVariant: "C1", side: "left" },
          "3": { layout: "C", scriptVariant: "C2", side: "left" },
          "4": { layout: "B", emphasisWordIndex: 2 },
          "5": { layout: "D", emphasisWordIndex: 3 },
          "6": { layout: "F", emphasisWordIndex: 1 },
        },
      },
    });
  }, [aspect]);

  const activePlan = externalPlan ?? demoPlan;

  const stageRef = useRef<{ bg: HTMLCanvasElement; person: HTMLCanvasElement } | null>(
    null
  );
  const layoutRef = useRef<PreparedEditorialLayout | null>(null);

  useEffect(() => {
    let alive = true;
    void loadEditorialMixFonts(EDITORIAL_MIX_PRESET).then(() => {
      if (alive) setFontsLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Build synthetic studio stage & prepare fixed-layout glyph runs whenever plan/size/fonts change
  useEffect(() => {
    if (!fontsLoaded) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    stageRef.current = createSyntheticStageCanvases(canvasW, canvasH);
    layoutRef.current = prepareEditorialMixLayout(
      ctx,
      canvasW,
      canvasH,
      activePlan,
      EDITORIAL_MIX_PRESET
    );
  }, [fontsLoaded, canvasW, canvasH, activePlan]);

  // Render frame deterministically at `controlledTime`, or loop in preview mode
  useEffect(() => {
    if (!fontsLoaded) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const drawAt = (t: number) => {
      const prepared = layoutRef.current;
      const stage = stageRef.current;
      if (!prepared || !stage) return;

      const hasVideo =
        Boolean(videoElement) &&
        (videoElement?.readyState ?? 0) >= 2 &&
        (videoElement?.videoWidth ?? 0) > 0;

      const activePhrase = renderEditorialMixFrame(ctx, prepared, t, {
        backgroundSource: hasVideo ? videoElement : stage.bg,
        foregroundPersonCutout: hasVideo ? null : stage.person,
        preset: EDITORIAL_MIX_PRESET,
        allowPreviewBehindWithoutCutout: hasVideo,
      });

      const nextBadge = activePhrase?.layout ?? null;
      if (nextBadge !== lastReportedLayout.current) {
        lastReportedLayout.current = nextBadge;
        setActiveLayoutBadge(nextBadge);
        onActiveLayoutChange?.(nextBadge);
      }
    };

    if (typeof controlledTime === "number") {
      drawAt(controlledTime);
      return;
    }

    if (disabled) {
      drawAt(0.75);
      return;
    }

    let rafId = 0;
    const startMs = performance.now();
    const totalDur = Math.max(2, activePlan.clipDuration || DEMO_DURATION);

    const tick = (nowMs: number) => {
      const elapsedSec = ((nowMs - startMs) / 1000) % totalDur;
      drawAt(elapsedSec);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    fontsLoaded,
    controlledTime,
    disabled,
    activePlan,
    videoElement,
    onActiveLayoutChange,
  ]);

  return (
    <div className={`relative overflow-hidden ${className}`}>
      <canvas
        ref={canvasRef}
        width={canvasW}
        height={canvasH}
        className="h-full w-full object-cover"
      />
      {!fontsLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-[10px] font-medium text-zinc-300">
          Loading fonts...
        </div>
      )}
      {activeLayoutBadge && fontsLoaded && (
        <span className="pointer-events-none absolute right-2 bottom-2 rounded-md border border-white/15 bg-black/75 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-amber-300">
          Layout {activeLayoutBadge}
        </span>
      )}
    </div>
  );
}
