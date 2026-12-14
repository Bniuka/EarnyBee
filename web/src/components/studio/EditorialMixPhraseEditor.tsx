"use client";

import { useEffect, useMemo, useState } from "react";
import {
  EDITORIAL_MIX_PRESET,
  extractEditorialClipWords,
  planEditorialMixPhrases,
} from "@/lib/editorial-mix/planner";
import type {
  EditorialClipOverrides,
  EditorialLayoutChoice,
  EditorialLayoutId,
  EditorialPhraseOverride,
  TranscriptSegmentInput,
} from "@/lib/editorial-mix/types";
import { EditorialMixCanvasPreview } from "./EditorialMixCanvasPreview";

const LAYOUT_OPTIONS: ReadonlyArray<{ id: EditorialLayoutChoice; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "A", label: "A · Clean line" },
  { id: "B", label: "B · Single word" },
  { id: "C", label: "C · Script stack" },
  { id: "D", label: "D · Giant behind" },
  { id: "E", label: "E · Outline behind" },
  { id: "F", label: "F · Left stack" },
];

export interface EditorialMixPhraseEditorProps {
  clipStart: number;
  clipEnd: number;
  transcriptSegments?: readonly TranscriptSegmentInput[];
  fallbackText?: string | null;
  overrides: EditorialClipOverrides;
  onChange: (next: EditorialClipOverrides) => void;
}

export function EditorialMixPhraseEditor({
  clipStart,
  clipEnd,
  transcriptSegments,
  fallbackText,
  overrides,
  onChange,
}: EditorialMixPhraseEditorProps) {
  const clipDuration = Math.max(1, clipEnd - clipStart);

  const words = useMemo(() => {
    if (transcriptSegments && transcriptSegments.length > 0) {
      const extracted = extractEditorialClipWords(
        transcriptSegments,
        clipStart,
        clipEnd
      );
      if (extracted.length > 0) return extracted;
    }
    // Graceful fallback when transcript isn't loaded (e.g. demo cards)
    const fallback = (fallbackText || "What are small behaviors that make you look weak")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const step = Math.max(0.25, Math.min(0.42, clipDuration / Math.max(1, fallback.length)));
    return fallback.map((text, idx) => ({
      text,
      start: Number((idx * step).toFixed(3)),
      end: Number(((idx + 1) * step).toFixed(3)),
    }));
  }, [transcriptSegments, clipStart, clipEnd, fallbackText, clipDuration]);

  const plan = useMemo(
    () =>
      planEditorialMixPhrases(words, {
        preset: EDITORIAL_MIX_PRESET,
        clipDuration,
        defaultHasPersonMatte: true,
        overrides,
      }),
    [words, clipDuration, overrides]
  );

  const [previewTime, setPreviewTime] = useState(0.4);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const total = Math.max(1, plan.clipDuration || clipDuration);
    const startPerf = performance.now();
    const startT = previewTime >= total - 0.05 ? 0 : previewTime;
    const tick = (now: number) => {
      const next = (startT + (now - startPerf) / 1000) % total;
      setPreviewTime(next);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, plan.clipDuration, clipDuration]);

  const updatePhraseOverride = (
    phraseIndex: number,
    patch: Partial<EditorialPhraseOverride>
  ) => {
    const key = String(phraseIndex);
    const prevMap = overrides.phrases ?? {};
    const prevItem = prevMap[key] ?? {};
    const nextItem: EditorialPhraseOverride = { ...prevItem, ...patch };
    // Clean up empty default overrides
    if (
      (!nextItem.layout || nextItem.layout === "auto") &&
      (nextItem.emphasisWordIndex === undefined || nextItem.emphasisWordIndex === null) &&
      !nextItem.scriptVariant &&
      !nextItem.side
    ) {
      const rest = { ...prevMap };
      delete rest[key];
      onChange({ phrases: rest });
      return;
    }
    onChange({
      phrases: {
        ...prevMap,
        [key]: nextItem,
      },
    });
  };

  const overrideCount = Object.keys(overrides.phrases ?? {}).length;

  return (
    <div className="space-y-2.5 rounded-xl border border-amber-400/25 bg-black/50 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold text-amber-200">
            Editorial Mix · Per-Phrase Layout &amp; Emphasis
          </p>
          <p className="text-[10px] text-zinc-400">
            Click a phrase to preview, choose layout A–F, or tap a word for emphasis.
          </p>
        </div>
        {overrideCount > 0 && (
          <button
            type="button"
            onClick={() => onChange({ phrases: {} })}
            className="shrink-0 rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-zinc-300 hover:bg-white/10"
          >
            Reset ({overrideCount})
          </button>
        )}
      </div>

      {/* Deterministic time-driven Canvas preview synced to the same planner & preset */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="mx-auto w-[124px] shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black sm:mx-0">
          <EditorialMixCanvasPreview
            plan={plan}
            time={previewTime}
            aspect="9:16"
            className="aspect-[9/16] w-full"
          />
          <div className="flex items-center gap-1.5 border-t border-white/10 bg-zinc-950/90 px-2 py-1">
            <button
              type="button"
              onClick={() => setPlaying((v) => !v)}
              className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[9px] font-bold text-amber-200 hover:bg-amber-400/30"
            >
              {playing ? "Pause" : "Play"}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(1, plan.clipDuration || clipDuration)}
              step={0.04}
              value={Math.min(previewTime, Math.max(1, plan.clipDuration || clipDuration))}
              onChange={(e) => {
                setPlaying(false);
                setPreviewTime(Number(e.target.value));
              }}
              aria-label="Preview timestamp"
              className="h-1 flex-1 accent-amber-400"
            />
          </div>
        </div>

        {/* Scrollable per-phrase override rows */}
        <div className="max-h-[215px] flex-1 space-y-1.5 overflow-y-auto pr-1">
          {plan.phrases.map((phrase) => {
            const ov = overrides.phrases?.[String(phrase.index)];
            const currentLayoutChoice: EditorialLayoutChoice =
              ov?.layout ?? "auto";
            const isActiveNow =
              previewTime >= phrase.start && previewTime < phrase.end;
            return (
              <div
                key={phrase.index}
                onClick={() => {
                  setPlaying(false);
                  const lastWord = phrase.words[phrase.words.length - 1];
                  setPreviewTime(
                    lastWord
                      ? Math.min(phrase.end - 0.03, lastWord.start + 0.04)
                      : phrase.start + 0.04
                  );
                }}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 transition ${
                  isActiveNow
                    ? "border-amber-400/60 bg-amber-500/12"
                    : "border-white/10 bg-white/[0.02] hover:border-white/20"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[9px] text-zinc-400">
                    #{phrase.index + 1} · {phrase.start.toFixed(1)}s
                  </span>
                  <select
                    value={currentLayoutChoice}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      updatePhraseOverride(phrase.index, {
                        layout: e.target.value as EditorialLayoutChoice,
                      })
                    }
                    aria-label={`Layout for phrase ${phrase.index + 1}`}
                    className="rounded border border-white/15 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                  >
                    {LAYOUT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.id === "auto"
                          ? `Auto (${phrase.autoLayout})`
                          : opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Clickable words to pick per-phrase emphasis word */}
                <div className="mt-1 flex flex-wrap gap-1">
                  {phrase.words.map((w, wIdx) => {
                    const isEmp = wIdx === phrase.emphasisWordIndex;
                    return (
                      <button
                        key={`${phrase.index}-${wIdx}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updatePhraseOverride(phrase.index, {
                            emphasisWordIndex: wIdx,
                          });
                          setPlaying(false);
                          setPreviewTime(Math.min(phrase.end - 0.03, w.start + 0.04));
                        }}
                        title="Click to make this the emphasis word"
                        className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                          isEmp
                            ? "bg-amber-400/25 font-bold text-amber-200 ring-1 ring-amber-400/50"
                            : "bg-white/[0.05] text-zinc-200 hover:bg-white/12"
                        }`}
                      >
                        {w.text}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <p className="text-[9px] text-zinc-500">
        Layouts D &amp; E place giant/outline text behind the speaker using per-frame
        person matting (automatically falling back to A if no clear person is detected).
      </p>
    </div>
  );
}

export function formatLayoutBadge(layout: EditorialLayoutId): string {
  return EDITORIAL_MIX_PRESET.layouts[layout].label;
}
