import { EDITORIAL_MIX_PRESET } from "./planner";
import type {
  EditorialBlendMode,
  EditorialFontKey,
  EditorialPreset,
  EditorialRenderPlan,
  EditorialTimedWord,
  PlannedEditorialPhrase,
} from "./types";

export interface PreparedGlyphRun {
  text: string;
  fontKey: EditorialFontKey;
  fontCss: string;
  fontSize: number;
  x: number;
  y: number; // top-left (textBaseline = "top", textAlign = "left")
  color: string;
  blend: EditorialBlendMode;
  shadow: boolean;
  strokeWidth: number;
  strokeOnly: boolean;
  behindPerson: boolean;
  revealTime: number;
  hideTime: number;
}

export interface PreparedEditorialPhrase {
  phrase: PlannedEditorialPhrase;
  runs: PreparedGlyphRun[];
  fallbackRuns: PreparedGlyphRun[] | null;
}

export interface PreparedEditorialLayout {
  width: number;
  height: number;
  isPortrait: boolean;
  phrases: PreparedEditorialPhrase[];
}

function displayWord(text: string): string {
  const cleaned = text.trim().replace(/[.,;:]+$/, "");
  return cleaned || text.trim();
}

function titleCaseFirst(text: string): string {
  if (!text) return text;
  return text[0]!.toUpperCase() + text.slice(1);
}

function buildFontCss(
  preset: EditorialPreset,
  fontKey: EditorialFontKey,
  sizePx: number
): string {
  const spec = preset.fonts[fontKey];
  const sz = Math.max(10, Math.round(sizePx));
  return `${spec.style} ${spec.weight} ${sz}px "${spec.family}", sans-serif`;
}

function measureText(
  ctx: CanvasRenderingContext2D,
  text: string,
  preset: EditorialPreset,
  fontKey: EditorialFontKey,
  sizePx: number
): { advW: number; visW: number; visH: number } {
  ctx.font = buildFontCss(preset, fontKey, sizePx);
  const m = ctx.measureText(text);
  const advW = m.width;
  const bboxW =
    typeof m.actualBoundingBoxLeft === "number" &&
    typeof m.actualBoundingBoxRight === "number"
      ? m.actualBoundingBoxLeft + m.actualBoundingBoxRight
      : advW;
  const bboxH =
    typeof m.actualBoundingBoxAscent === "number" &&
    typeof m.actualBoundingBoxDescent === "number" &&
    m.actualBoundingBoxAscent + m.actualBoundingBoxDescent > 0
      ? m.actualBoundingBoxAscent + m.actualBoundingBoxDescent
      : sizePx * 0.85;
  return {
    advW,
    visW: Math.max(advW, bboxW),
    visH: Math.max(sizePx * 0.72, bboxH),
  };
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  preset: EditorialPreset,
  fontKey: EditorialFontKey,
  targetW: number,
  maxH: number,
  minSize = 14,
  maxSize?: number
): number {
  const ref = 160;
  const { visW, visH } = measureText(ctx, text, preset, fontKey, ref);
  const scaleW = targetW / Math.max(1, visW);
  const scaleH = maxH / Math.max(1, visH);
  let sz = Math.round(ref * Math.min(scaleW, scaleH));
  if (maxSize !== undefined) sz = Math.min(maxSize, sz);
  sz = Math.max(minSize, sz);
  for (let i = 0; i < 4; i++) {
    const now = measureText(ctx, text, preset, fontKey, sz);
    if (now.visW <= targetW * 1.02 && now.visH <= maxH * 1.04) break;
    sz = Math.max(minSize, Math.floor(sz * 0.94));
  }
  return sz;
}

function avoidEyesMouthY(
  desiredCy: number,
  blockH: number,
  phrase: PlannedEditorialPhrase,
  blockX1: number,
  blockX2: number,
  width: number,
  height: number,
  safeY: number
): number {
  const minCy = safeY + blockH * 0.5;
  const maxCy = height - safeY - blockH * 0.5;
  const cy = Math.max(minCy, Math.min(maxCy, desiredCy));

  const em = phrase.scene.eyesMouthBand;
  const fb = phrase.scene.faceBox;
  if (!em || !fb) return cy;

  const faceX1 = fb.x1 * width;
  const faceX2 = fb.x2 * width;
  if (Math.min(blockX2, faceX2) - Math.max(blockX1, faceX1) <= 0) {
    return cy;
  }

  const eyTop = em.yTop * height;
  const eyBot = em.yBottom * height;
  const topY = cy - blockH * 0.5;
  const botY = cy + blockH * 0.5;
  if (botY > eyTop && topY < eyBot) {
    const pad = height * 0.025;
    const belowCy = eyBot + pad + blockH * 0.5;
    const aboveCy = eyTop - pad - blockH * 0.5;
    if (belowCy <= maxCy) return belowCy;
    if (aboveCy >= minCy) return aboveCy;
    return Math.max(minCy, Math.min(maxCy, belowCy));
  }
  return cy;
}

/**
 * Precomputes fixed (x, y) coordinates for every word of every phrase upfront.
 * Words already on screen NEVER move or reflow as subsequent words pop in.
 * Mirrors `worker/app/services/editorial_mix/renderer.py` formula-for-formula.
 */
export function prepareEditorialMixLayout(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  plan: EditorialRenderPlan,
  preset: EditorialPreset = EDITORIAL_MIX_PRESET
): PreparedEditorialLayout {
  const aspect = width / Math.max(1, height);
  const isPortrait = aspect < preset.aspectScale.portraitAspectThreshold;
  const fontMult = isPortrait ? preset.aspectScale.portraitFontMultiplier : 1.0;
  const safeX = Math.round(width * preset.safeMarginRatio);
  const safeY = Math.round(height * preset.safeMarginRatio);
  const maxLineW =
    width *
    (isPortrait
      ? preset.aspectScale.portraitMaxLineWidthRatio
      : preset.aspectScale.landscapeMaxLineWidthRatio);

  const buildA = (phrase: PlannedEditorialPhrase): PreparedGlyphRun[] => {
    const spec = preset.layouts.A;
    const fk = spec.font;
    const baseSz = Math.max(12, Math.round(width * spec.sizeRatioW * fontMult));
    const disp = phrase.words.map((w) => ({ txt: displayWord(w.text), w }));
    if (disp.length === 0) return [];

    let sz = baseSz;
    const fullTxt = disp.map((d) => d.txt).join(" ");
    const fullM = measureText(ctx, fullTxt, preset, fk, sz);
    if (!isPortrait && fullM.visW > maxLineW) {
      sz = fitFontSize(ctx, fullTxt, preset, fk, maxLineW, height * 0.14, 12, baseSz);
    }

    let spaceW = measureText(ctx, " ", preset, fk, sz).advW;
    let lines: Array<Array<{ txt: string; w: EditorialTimedWord; advW: number }>> =
      [];
    let cur: Array<{ txt: string; w: EditorialTimedWord; advW: number }> = [];
    let curW = 0;

    for (const item of disp) {
      const m = measureText(ctx, item.txt, preset, fk, sz);
      if (cur.length > 0 && curW + spaceW + Math.max(m.advW, m.visW) > maxLineW) {
        lines.push(cur);
        cur = [{ txt: item.txt, w: item.w, advW: m.advW }];
        curW = m.advW;
      } else {
        if (cur.length > 0) curW += spaceW;
        cur.push({ txt: item.txt, w: item.w, advW: m.advW });
        curW += m.advW;
      }
    }
    if (cur.length > 0) lines.push(cur);

    let widest = Math.max(
      ...lines.map(
        (ln) =>
          ln.reduce((s, it) => s + it.advW, 0) + spaceW * Math.max(0, ln.length - 1)
      )
    );
    if (widest > maxLineW) {
      sz = Math.max(11, Math.round(sz * (maxLineW / Math.max(1, widest))));
      spaceW = measureText(ctx, " ", preset, fk, sz).advW;
      lines = lines.map((ln) =>
        ln.map((it) => ({
          ...it,
          advW: measureText(ctx, it.txt, preset, fk, sz).advW,
        }))
      );
      widest = Math.max(
        ...lines.map(
          (ln) =>
            ln.reduce((s, it) => s + it.advW, 0) + spaceW * Math.max(0, ln.length - 1)
        )
      );
    }

    const lineStep = sz * spec.lineHeightMultiplier;
    const totalH = sz + lineStep * Math.max(0, lines.length - 1);
    const blockX1 = (width - widest) * 0.5;
    const centerY = avoidEyesMouthY(
      height * spec.defaultYRatioH,
      totalH,
      phrase,
      blockX1,
      blockX1 + widest,
      width,
      height,
      safeY
    );
    const startY = centerY - totalH * 0.5;
    const fontCss = buildFontCss(preset, fk, sz);

    const runs: PreparedGlyphRun[] = [];
    for (let li = 0; li < lines.length; li++) {
      const ln = lines[li]!;
      const lnW =
        ln.reduce((s, it) => s + it.advW, 0) + spaceW * Math.max(0, ln.length - 1);
      let x = Math.max(safeX, Math.min(width - safeX - lnW, (width - lnW) * 0.5));
      const y = startY + li * lineStep;
      for (const it of ln) {
        runs.push({
          text: it.txt,
          fontKey: fk,
          fontCss,
          fontSize: sz,
          x,
          y,
          color: spec.color,
          blend: spec.blend,
          shadow: false,
          strokeWidth: 0,
          strokeOnly: false,
          behindPerson: false,
          revealTime: it.w.start,
          hideTime: phrase.end,
        });
        x += it.advW + spaceW;
      }
    }
    return runs;
  };

  const buildB = (phrase: PlannedEditorialPhrase): PreparedGlyphRun[] => {
    const spec = preset.layouts.B;
    const sansKey = spec.font;
    const scriptKey = spec.emphasisFont;
    const sansSz = Math.max(12, Math.round(width * spec.sizeRatioW * fontMult));
    const scriptSz = Math.max(
      16,
      Math.round(width * spec.emphasisSizeRatioW * fontMult)
    );
    const disp = phrase.words.map((w) => ({ txt: displayWord(w.text), w }));
    if (disp.length === 0) return [];

    const fullTxt = disp.map((d) => d.txt).join(" ");
    const hiddenSz = fitFontSize(
      ctx,
      fullTxt,
      preset,
      sansKey,
      maxLineW,
      height * 0.14,
      12,
      sansSz
    );
    const spaceW = measureText(ctx, " ", preset, sansKey, hiddenSz).advW;
    const widths = disp.map((d) => measureText(ctx, d.txt, preset, sansKey, hiddenSz).advW);
    const totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, widths.length - 1);
    const hiddenLeft = (width - totalW) * 0.5;

    const slotCenters: number[] = [];
    let cxCur = hiddenLeft;
    for (const wp of widths) {
      slotCenters.push(cxCur + wp * 0.5);
      cxCur += wp + spaceW;
    }

    const centerY = avoidEyesMouthY(
      height * spec.yRatioH,
      Math.max(sansSz, scriptSz),
      phrase,
      hiddenLeft,
      hiddenLeft + totalW,
      width,
      height,
      safeY
    );

    const emotionalSet = new Set(preset.rules.emotionalWords);
    const strongSet = new Set(preset.rules.strongKeywords);

    return disp.map((item, idx) => {
      const clean = item.txt
        .replace(/[^a-zA-Z0-9'-]+/g, "")
        .replace(/^['-]+|['-]+$/g, "")
        .toLowerCase();
      const isEmp =
        idx === phrase.emphasisWordIndex &&
        (disp.length === 1 ||
          emotionalSet.has(clean) ||
          strongSet.has(clean) ||
          clean.length >= 5);
      const fk = isEmp ? scriptKey : sansKey;
      let fs = isEmp ? scriptSz : sansSz;
      let m = measureText(ctx, item.txt, preset, fk, fs);
      if (m.visW > maxLineW) {
        fs = fitFontSize(ctx, item.txt, preset, fk, maxLineW, height * 0.22, 12, fs);
        m = measureText(ctx, item.txt, preset, fk, fs);
      }

      const x = Math.max(
        safeX,
        Math.min(width - safeX - m.visW, slotCenters[idx]! - m.visW * 0.5)
      );
      const y = Math.max(
        safeY,
        Math.min(height - safeY - m.visH, centerY - m.visH * 0.5)
      );
      const hideT =
        idx + 1 < disp.length ? disp[idx + 1]!.w.start : phrase.end;
      return {
        text: item.txt,
        fontKey: fk,
        fontCss: buildFontCss(preset, fk, fs),
        fontSize: fs,
        x,
        y,
        color: spec.color,
        blend: spec.blend,
        shadow: false,
        strokeWidth: 0,
        strokeOnly: false,
        behindPerson: false,
        revealTime: item.w.start,
        hideTime: Math.max(item.w.start + 0.05, hideT),
      };
    });
  };

  const buildC = (phrase: PlannedEditorialPhrase): PreparedGlyphRun[] => {
    const spec = preset.layouts.C;
    const lineSpecs = spec.variants[phrase.scriptVariant] ?? spec.variants.C2;
    const disp = phrase.words.map((w) => ({ txt: displayWord(w.text), w }));
    if (disp.length === 0) return [];

    let lineGroups: Array<Array<{ txt: string; w: EditorialTimedWord }>>;
    if (disp.length === 1) {
      lineGroups = [[disp[0]!]];
    } else if (disp.length === 2) {
      lineGroups = [[disp[0]!], [disp[1]!]];
    } else if (disp.length === 3) {
      lineGroups =
        lineSpecs.length >= 3
          ? [[disp[0]!], [disp[1]!], [disp[2]!]]
          : [[disp[0]!, disp[1]!], [disp[2]!]];
    } else {
      lineGroups =
        lineSpecs.length >= 3
          ? [[disp[0]!, disp[1]!], [disp[2]!], [disp[3]!]]
          : [[disp[0]!, disp[1]!], [disp[2]!, disp[3]!]];
    }

    const fb = phrase.scene.faceBox;
    const em = phrase.scene.eyesMouthBand;
    let useBelowFace = false;
    let zoneCx: number;
    let maxZoneW: number;

    if (isPortrait) {
      if (fb) {
        const leftOpen = fb.x1 * width - safeX;
        const rightOpen = width - safeX - fb.x2 * width;
        if (Math.max(leftOpen, rightOpen) >= width * 0.36) {
          const zL = leftOpen >= rightOpen ? safeX : fb.x2 * width + width * 0.015;
          const zR = leftOpen >= rightOpen ? fb.x1 * width - width * 0.015 : width - safeX;
          zoneCx = 0.5 * (zL + zR);
          maxZoneW = Math.max(width * 0.34, zR - zL);
        } else {
          useBelowFace = true;
          zoneCx = width * 0.5;
          maxZoneW = width * 0.84;
        }
      } else {
        useBelowFace = true;
        zoneCx = width * 0.5;
        maxZoneW = width * 0.84;
      }
    } else if (fb) {
      if (phrase.side === "left") {
        const zL = safeX;
        const zR = Math.max(zL + width * 0.28, fb.x1 * width - width * 0.012);
        zoneCx = 0.5 * (zL + zR);
        maxZoneW = Math.max(width * 0.3, zR - zL);
      } else {
        const zR = width - safeX;
        const zL = Math.min(zR - width * 0.28, fb.x2 * width + width * 0.012);
        zoneCx = 0.5 * (zL + zR);
        maxZoneW = Math.max(width * 0.3, zR - zL);
      }
    } else {
      zoneCx =
        width *
        (phrase.side === "left"
          ? spec.leftZoneCenterRatioW
          : spec.rightZoneCenterRatioW);
      maxZoneW = width * spec.maxZoneWidthRatioW;
    }

    const measured = lineGroups.map((grp, idx) => {
      const ls = lineSpecs[Math.min(idx, lineSpecs.length - 1)]!;
      const rawSz = Math.max(
        13,
        Math.round(width * ls.sizeRatioW * (isPortrait ? 1.22 : 1.0))
      );
      const formatted = grp.map((item) => ({
        txt: ls.titleCase ? titleCaseFirst(item.txt) : item.txt,
        w: item.w,
      }));
      const joined = formatted.map((f) => f.txt).join(" ");
      let sz = rawSz;
      let m = measureText(ctx, joined, preset, ls.font, sz);
      if (m.visW > maxZoneW) {
        sz = fitFontSize(ctx, joined, preset, ls.font, maxZoneW, height * 0.22, 12, rawSz);
        m = measureText(ctx, joined, preset, ls.font, sz);
      }
      return { ls, formatted, sz, visW: m.visW, visH: m.visH };
    });

    const relYs: number[] = [];
    let curY = 0;
    for (let i = 0; i < measured.length; i++) {
      if (i === 0) {
        relYs.push(0);
      } else {
        curY += measured[i - 1]!.sz * measured[i]!.ls.dyRatioFont;
        relYs.push(curY);
      }
    }
    const totalH =
      measured.length > 0
        ? relYs[relYs.length - 1]! + measured[measured.length - 1]!.visH
        : 0;

    let baseY: number;
    if (useBelowFace) {
      baseY = em ? em.yBottom * height + height * 0.04 : height * 0.56;
      baseY = Math.max(safeY, Math.min(height - safeY - totalH, baseY));
    } else {
      const desiredCy = height * spec.yStartRatioH + totalH * 0.5;
      const adjCy = avoidEyesMouthY(
        desiredCy,
        totalH,
        phrase,
        Math.max(safeX, zoneCx - maxZoneW * 0.5),
        Math.min(width - safeX, zoneCx + maxZoneW * 0.5),
        width,
        height,
        safeY
      );
      baseY = Math.max(safeY, Math.min(height - safeY - totalH, adjCy - totalH * 0.5));
    }

    const runs: PreparedGlyphRun[] = [];
    for (let i = 0; i < measured.length; i++) {
      const { ls, formatted, sz, visW } = measured[i]!;
      let offX = ls.offsetXRatioW * width;
      if (phrase.side === "right") offX = -offX;
      let wx = Math.max(
        safeX,
        Math.min(width - safeX - visW, zoneCx + offX - visW * 0.5)
      );
      const ly = baseY + relYs[i]!;
      const spaceW = measureText(ctx, " ", preset, ls.font, sz).advW;
      const fontCss = buildFontCss(preset, ls.font, sz);
      for (const item of formatted) {
        const advW = measureText(ctx, item.txt, preset, ls.font, sz).advW;
        runs.push({
          text: item.txt,
          fontKey: ls.font,
          fontCss,
          fontSize: sz,
          x: wx,
          y: ly,
          color: ls.color,
          blend: ls.blend,
          shadow: ls.shadow,
          strokeWidth: 0,
          strokeOnly: false,
          behindPerson: false,
          revealTime: item.w.start,
          hideTime: phrase.end,
        });
        wx += advW + spaceW;
      }
    }
    return runs;
  };

  const buildD = (phrase: PlannedEditorialPhrase): PreparedGlyphRun[] => {
    const spec = preset.layouts.D;
    const empIdx = Math.max(0, Math.min(phrase.words.length - 1, phrase.emphasisWordIndex));
    const giantWord = phrase.words[empIdx]!;
    const giantTxt = displayWord(giantWord.text).toUpperCase();
    const leadWords = phrase.words
      .map((w, idx) => ({ txt: displayWord(w.text).toUpperCase(), w, idx }))
      .filter((item) => item.idx !== empIdx);

    const targetW = width * (isPortrait ? 0.88 : spec.targetWidthRatioW);
    const targetH = height * (isPortrait ? 0.19 : spec.targetHeightRatioH);
    const giantSz = fitFontSize(
      ctx,
      giantTxt,
      preset,
      spec.font,
      targetW,
      targetH,
      24
    );
    const m = measureText(ctx, giantTxt, preset, spec.font, giantSz);
    const centerY =
      height * (isPortrait ? spec.portraitCenterYRatioH : spec.centerYRatioH);
    const giantX = Math.max(safeX, (width - m.visW) * 0.5);
    const giantY = Math.max(
      safeY,
      Math.min(height - safeY - m.visH, centerY - m.visH * 0.5)
    );

    const runs: PreparedGlyphRun[] = [
      {
        text: giantTxt,
        fontKey: spec.font,
        fontCss: buildFontCss(preset, spec.font, giantSz),
        fontSize: giantSz,
        x: giantX,
        y: giantY,
        color: spec.color,
        blend: spec.blend,
        shadow: false,
        strokeWidth: 0,
        strokeOnly: false,
        behindPerson: true,
        revealTime: giantWord.start,
        hideTime: phrase.end,
      },
    ];

    if (leadWords.length > 0) {
      const lspec = spec.leadIn;
      const baseLeadSz = Math.max(
        9,
        Math.round(width * lspec.sizeRatioW * fontMult)
      );
      const leadFull = leadWords.map((lw) => lw.txt).join(" ");
      const maxLeadW = Math.min(maxLineW, Math.max(m.visW * 0.85, width * 0.45));
      const lSz = fitFontSize(
        ctx,
        leadFull,
        preset,
        lspec.font,
        maxLeadW,
        height * 0.06,
        9,
        baseLeadSz
      );
      const spM = measureText(ctx, " ", preset, lspec.font, lSz);
      const leadY = Math.max(safeY, giantY - height * lspec.gapRatioH - spM.visH);
      let lx = giantX;
      const lFontCss = buildFontCss(preset, lspec.font, lSz);
      for (const lw of leadWords) {
        const advW = measureText(ctx, lw.txt, preset, lspec.font, lSz).advW;
        runs.push({
          text: lw.txt,
          fontKey: lspec.font,
          fontCss: lFontCss,
          fontSize: lSz,
          x: lx,
          y: leadY,
          color: lspec.color,
          blend: lspec.blend,
          shadow: false,
          strokeWidth: 0,
          strokeOnly: false,
          behindPerson: false,
          revealTime: lw.w.start,
          hideTime: phrase.end,
        });
        lx += advW + spM.advW;
      }
    }
    return runs;
  };

  const buildE = (phrase: PlannedEditorialPhrase): PreparedGlyphRun[] => {
    const spec = preset.layouts.E;
    const empIdx = Math.max(0, Math.min(phrase.words.length - 1, phrase.emphasisWordIndex));
    const wObj = phrase.words[empIdx]!;
    const txt = displayWord(wObj.text).toLowerCase();
    const strokePx = Math.max(
      1,
      Number((spec.strokeWidthPx720 * (Math.min(width, height) / 720)).toFixed(2))
    );
    const targetW = width * (isPortrait ? 0.86 : spec.targetWidthRatioW);
    const maxH = height * (isPortrait ? 0.17 : spec.maxHeightRatioH);
    const sz = fitFontSize(ctx, txt, preset, spec.font, targetW, maxH, 22);
    const m = measureText(ctx, txt, preset, spec.font, sz);
    const centerY =
      height * (isPortrait ? spec.portraitCenterYRatioH : spec.centerYRatioH);
    const x = Math.max(safeX, (width - m.visW) * 0.5);
    const y = Math.max(
      safeY,
      Math.min(height - safeY - m.visH, centerY - m.visH * 0.5)
    );

    return [
      {
        text: txt,
        fontKey: spec.font,
        fontCss: buildFontCss(preset, spec.font, sz),
        fontSize: sz,
        x,
        y,
        color: spec.strokeColor,
        blend: spec.blend,
        shadow: false,
        strokeWidth: strokePx,
        strokeOnly: true,
        behindPerson: true,
        revealTime: wObj.start,
        hideTime: phrase.end,
      },
    ];
  };

  const buildF = (phrase: PlannedEditorialPhrase): PreparedGlyphRun[] => {
    const spec = preset.layouts.F;
    const fk = spec.font;
    const sz = Math.max(11, Math.round(width * spec.sizeRatioW * fontMult));
    const disp = phrase.words.map((w, idx) => ({
      txt: displayWord(w.text),
      w,
      origIdx: idx,
    }));
    if (disp.length === 0) return [];

    const lines: Array<Array<{ txt: string; w: EditorialTimedWord; origIdx: number }>> =
      [];
    let cur: Array<{ txt: string; w: EditorialTimedWord; origIdx: number }> = [];
    let curChars = 0;
    for (const item of disp) {
      if (
        cur.length > 0 &&
        (cur.length >= 2 || curChars + 1 + item.txt.length > spec.maxCharsPerLine)
      ) {
        lines.push(cur);
        cur = [item];
        curChars = item.txt.length;
      } else {
        cur.push(item);
        curChars += item.txt.length + (cur.length > 1 ? 1 : 0);
      }
    }
    if (cur.length > 0) lines.push(cur);

    const spaceW = measureText(ctx, " ", preset, fk, sz).advW;
    const maxBlockW = Math.max(
      0,
      ...lines.map(
        (ln) =>
          ln.reduce((s, it) => s + measureText(ctx, it.txt, preset, fk, sz).advW, 0) +
          spaceW * Math.max(0, ln.length - 1)
      )
    );
    const lineStep = sz * spec.lineHeightMultiplier;
    const totalH = sz + lineStep * Math.max(0, lines.length - 1);

    let xLeft = Math.max(safeX, width * spec.xLeftRatioW);
    const fb = phrase.scene.faceBox;
    if (fb && !isPortrait) {
      const faceX1 = fb.x1 * width;
      const faceX2 = fb.x2 * width;
      if (faceX1 < xLeft + maxBlockW && faceX2 < width * 0.62) {
        const altX = Math.min(
          width - safeX - maxBlockW,
          Math.max(faceX2 + width * 0.04, width * 0.65)
        );
        if (altX > faceX2) xLeft = altX;
      }
    }

    const adjCy = avoidEyesMouthY(
      height * spec.yStartRatioH + totalH * 0.5,
      totalH,
      phrase,
      xLeft,
      xLeft + maxBlockW,
      width,
      height,
      safeY
    );
    const startY = Math.max(safeY, Math.min(height - safeY - totalH, adjCy - totalH * 0.5));
    const accentIdx = Math.max(0, Math.min(phrase.words.length - 1, phrase.emphasisWordIndex));
    const fontCss = buildFontCss(preset, fk, sz);

    const runs: PreparedGlyphRun[] = [];
    for (let li = 0; li < lines.length; li++) {
      let wx = xLeft;
      const ly = startY + li * lineStep;
      for (const item of lines[li]!) {
        const advW = measureText(ctx, item.txt, preset, fk, sz).advW;
        runs.push({
          text: item.txt,
          fontKey: fk,
          fontCss,
          fontSize: sz,
          x: wx,
          y: ly,
          color: item.origIdx === accentIdx ? spec.accentColor : spec.color,
          blend: spec.blend,
          shadow: true,
          strokeWidth: 0,
          strokeOnly: false,
          behindPerson: false,
          revealTime: item.w.start,
          hideTime: phrase.end,
        });
        wx += advW + spaceW;
      }
    }
    return runs;
  };

  const phrases: PreparedEditorialPhrase[] = plan.phrases.map((phrase) => {
    switch (phrase.layout) {
      case "B":
        return { phrase, runs: buildB(phrase), fallbackRuns: null };
      case "C":
        return { phrase, runs: buildC(phrase), fallbackRuns: null };
      case "D":
        return { phrase, runs: buildD(phrase), fallbackRuns: buildA(phrase) };
      case "E":
        return { phrase, runs: buildE(phrase), fallbackRuns: buildA(phrase) };
      case "F":
        return { phrase, runs: buildF(phrase), fallbackRuns: null };
      default:
        return { phrase, runs: buildA(phrase), fallbackRuns: null };
    }
  });

  return { width, height, isPortrait, phrases };
}

export interface RenderEditorialFrameOptions {
  /** Base video frame or background canvas/image drawn before captions */
  backgroundSource?: CanvasImageSource | null;
  /** Optional foreground cut-out person image/canvas (transparent outside person) for D & E */
  foregroundPersonCutout?: CanvasImageSource | null;
  preset?: EditorialPreset;
  /** If true and foregroundPersonCutout is null, still draws D/E preview instead of falling back to A */
  allowPreviewBehindWithoutCutout?: boolean;
}

function drawGlyphRun(
  ctx: CanvasRenderingContext2D,
  run: PreparedGlyphRun,
  width: number,
  preset: EditorialPreset
): void {
  ctx.save();
  ctx.font = run.fontCss;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.globalCompositeOperation =
    run.blend === "difference" ? "difference" : "source-over";

  if (run.shadow && run.blend === "normal") {
    const sh = preset.shadows.accentSoft;
    ctx.shadowColor = `rgba(0, 0, 0, ${sh.alpha})`;
    ctx.shadowBlur = Math.max(2, width * sh.blurRatioW);
    ctx.shadowOffsetX = width * sh.offsetXRatioW;
    ctx.shadowOffsetY = width * sh.offsetYRatioW;
  } else {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }

  if (run.strokeOnly) {
    ctx.strokeStyle = run.color;
    ctx.lineWidth = run.strokeWidth;
    ctx.lineJoin = "round";
    ctx.strokeText(run.text, run.x, run.y);
  } else {
    ctx.fillStyle = run.color;
    ctx.fillText(run.text, run.x, run.y);
  }
  ctx.restore();
}

/**
 * Deterministic Canvas2D frame renderer driven strictly by `time`.
 * Matches `worker/app/services/editorial_mix/renderer.py` frame-for-frame:
 *  - Layer 1: background video frame
 *  - Layer 2: behind-person text (D / E)
 *  - Layer 3: foreground person cutout (matte)
 *  - Layer 4: foreground text (A / B / C / F + D lead-in) with true `difference` blend
 */
export function renderEditorialMixFrame(
  ctx: CanvasRenderingContext2D,
  layout: PreparedEditorialLayout,
  time: number,
  options: RenderEditorialFrameOptions = {}
): PlannedEditorialPhrase | null {
  const preset = options.preset ?? EDITORIAL_MIX_PRESET;
  const { width, height } = layout;

  if (options.backgroundSource) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(options.backgroundSource, 0, 0, width, height);
    ctx.restore();
  }

  const active = layout.phrases.find(
    (p) => p.phrase.start <= time && time < p.phrase.end
  );
  if (!active) {
    if (options.foregroundPersonCutout) {
      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      ctx.drawImage(options.foregroundPersonCutout, 0, 0, width, height);
      ctx.restore();
    }
    return null;
  }

  const hasCutout = Boolean(options.foregroundPersonCutout);
  const useFallback =
    active.phrase.behindPerson &&
    !hasCutout &&
    !options.allowPreviewBehindWithoutCutout;
  const runs =
    useFallback && active.fallbackRuns ? active.fallbackRuns : active.runs;
  const visible = runs.filter(
    (r) => r.revealTime <= time && time < r.hideTime
  );

  // Layer 2: Behind-person runs (D giant yellow, E hollow olive outline)
  for (const run of visible) {
    if (run.behindPerson && !useFallback) {
      drawGlyphRun(ctx, run, width, preset);
    }
  }

  // Layer 3: Foreground person cutout over behind-person text
  if (options.foregroundPersonCutout) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(options.foregroundPersonCutout, 0, 0, width, height);
    ctx.restore();
  }

  // Layer 4: Foreground runs (A, B, C, F, D italic lead-in) with true difference/normal blend
  for (const run of visible) {
    if (!run.behindPerson || useFallback) {
      drawGlyphRun(ctx, run, width, preset);
    }
  }

  return active.phrase;
}
