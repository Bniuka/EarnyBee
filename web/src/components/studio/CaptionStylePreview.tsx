"use client";

export type CaptionStylePreset =
  | "default"
  | "bold_yellow"
  | "neon_cyan"
  | "electric_green"
  | "minimal_white";

interface PresetMeta {
  id: CaptionStylePreset;
  name: string;
  vibe: string;
  baseClass: string;
  highlightClass: string;
  badgeBg: string;
}

export const CAPTION_PRESETS: readonly PresetMeta[] = [
  {
    id: "default",
    name: "Studio Pop",
    vibe: "Crisp white + golden hook pop",
    baseClass: "text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]",
    highlightClass: "text-amber-300 scale-105",
    badgeBg: "bg-amber-400/20 text-amber-200 border-amber-400/40",
  },
  {
    id: "bold_yellow",
    name: "Viral Yellow",
    vibe: "High-contrast TikTok punch",
    baseClass: "text-white font-black uppercase drop-shadow-[0_3px_0_#000]",
    highlightClass: "bg-yellow-400 text-black px-1.5 rounded",
    badgeBg: "bg-yellow-400/20 text-yellow-200 border-yellow-400/40",
  },
  {
    id: "neon_cyan",
    name: "Neon Cyan",
    vibe: "Tech & podcast electric glow",
    baseClass: "text-zinc-100 font-extrabold drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]",
    highlightClass: "text-cyan-300 drop-shadow-[0_0_12px_rgba(34,211,238,0.85)]",
    badgeBg: "bg-cyan-400/20 text-cyan-200 border-cyan-400/40",
  },
  {
    id: "electric_green",
    name: "Electric Green",
    vibe: "High-energy creator spotlight",
    baseClass: "text-white font-black uppercase drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]",
    highlightClass: "text-emerald-300 drop-shadow-[0_0_12px_rgba(52,211,153,0.85)]",
    badgeBg: "bg-emerald-400/20 text-emerald-200 border-emerald-400/40",
  },
  {
    id: "minimal_white",
    name: "Minimal Cinema",
    vibe: "Editorial clean subtitle",
    baseClass: "text-zinc-100 font-medium tracking-wide bg-black/55 px-2 py-0.5 rounded",
    highlightClass: "text-white font-semibold underline decoration-violet-400 underline-offset-4",
    badgeBg: "bg-white/10 text-zinc-200 border-white/20",
  },
];

interface CaptionStylePreviewProps {
  value: CaptionStylePreset;
  onChange: (next: CaptionStylePreset) => void;
  disabled?: boolean;
}

export function CaptionStylePreview({
  value,
  onChange,
  disabled = false,
}: CaptionStylePreviewProps) {
  const active =
    CAPTION_PRESETS.find((p) => p.id === value) ?? CAPTION_PRESETS[0];

  return (
    <div className="grid gap-4 sm:grid-cols-[1fr_170px]">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {CAPTION_PRESETS.map((preset) => {
          const selected = preset.id === value;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              onClick={() => onChange(preset.id)}
              className={`rounded-xl border px-3 py-2.5 text-left transition disabled:opacity-45 ${
                selected
                  ? "border-violet-400/60 bg-violet-500/15 text-white"
                  : "border-white/10 bg-white/[0.02] text-zinc-300 hover:border-white/20"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">{preset.name}</span>
                {selected && (
                  <span className="h-2 w-2 rounded-full bg-violet-400" />
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-zinc-400">{preset.vibe}</p>
            </button>
          );
        })}
      </div>

      {/* Live 9:16 Mini Frame Preview */}
      <div className="relative mx-auto flex aspect-[9/16] w-[160px] flex-col justify-between overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-zinc-800 via-zinc-900 to-black p-3 shadow-xl">
        <div className="flex items-center justify-between">
          <span
            className={`rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${active.badgeBg}`}
          >
            Life Lesson
          </span>
          <span className="text-[9px] text-zinc-400">9:16</span>
        </div>

        {/* Simulated hook banner */}
        <div className="rounded-lg border border-white/15 bg-black/65 px-2 py-1 text-center text-[10px] font-bold leading-tight text-white backdrop-blur-xs">
          Stop chasing someone else&apos;s scoreboard
        </div>

        {/* Live caption preview */}
        <div className="mb-3 text-center text-xs leading-snug">
          <span className={active.baseClass}>
            PROTECT YOUR{" "}
            <span className={`inline-block transition ${active.highlightClass}`}>
              PEAK
            </span>{" "}
            HOURS
          </span>
        </div>
      </div>
    </div>
  );
}
