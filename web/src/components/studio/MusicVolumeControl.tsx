"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Music, Play, Square, Volume1, Volume2, VolumeX } from "lucide-react";
import { StudioCheckbox } from "@/components/ui/checkbox";

interface MusicVolumeControlProps {
  enabled: boolean;
  volume: number; // 0 - 100
  onEnabledChange: (next: boolean) => void;
  onVolumeChange: (next: number) => void;
  compact?: boolean;
}

function getVolumeLabel(vol: number): string {
  if (vol <= 0) return "Muted";
  if (vol <= 15) return "Subtle";
  if (vol <= 35) return "Balanced";
  if (vol <= 65) return "Punchy";
  return "Loud";
}

export function MusicVolumeControl({
  enabled,
  volume,
  onEnabledChange,
  onVolumeChange,
  compact = false,
}: MusicVolumeControlProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [manualPlay, setManualPlay] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const manualPlayRef = useRef(false);

  // Web Audio API fallback nodes if MP3 fails to load
  const fallbackCtxRef = useRef<AudioContext | null>(null);
  const fallbackGainRef = useRef<GainNode | null>(null);
  const fallbackOscsRef = useRef<OscillatorNode[]>([]);

  const clearStopTimer = useCallback(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
  }, []);

  const stopFallbackTone = useCallback(() => {
    for (const osc of fallbackOscsRef.current) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // already stopped
      }
    }
    fallbackOscsRef.current = [];
    if (fallbackGainRef.current) {
      try {
        fallbackGainRef.current.disconnect();
      } catch {
        // ignore
      }
      fallbackGainRef.current = null;
    }
  }, []);

  const stopPreview = useCallback(() => {
    clearStopTimer();
    manualPlayRef.current = false;
    setManualPlay(false);
    const audio = audioRef.current;
    if (audio) {
      try {
        audio.pause();
      } catch {
        // ignore
      }
    }
    stopFallbackTone();
    setIsPlaying(false);
  }, [clearStopTimer, stopFallbackTone]);

  const startFallbackTone = useCallback(
    (volPercent: number) => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) return;
        if (!fallbackCtxRef.current) {
          fallbackCtxRef.current = new AudioCtx();
        }
        const ctx = fallbackCtxRef.current;
        if (ctx.state === "suspended") {
          void ctx.resume();
        }
        stopFallbackTone();
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(
          Math.max(0, Math.min(1, volPercent / 100)) * 0.22,
          ctx.currentTime
        );
        gain.connect(ctx.destination);
        fallbackGainRef.current = gain;

        // Warm ambient triad (C4, E4, G4)
        const oscs = [261.63, 329.63, 392.0].map((freq) => {
          const osc = ctx.createOscillator();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(freq, ctx.currentTime);
          osc.connect(gain);
          osc.start();
          return osc;
        });
        fallbackOscsRef.current = oscs;
        setIsPlaying(true);
      } catch {
        // Browser blocked audio playback
      }
    },
    [stopFallbackTone]
  );

  const ensureAudio = useCallback(() => {
    if (!audioRef.current && typeof window !== "undefined") {
      const audio = new Audio("/audio/music-preview.mp3");
      audio.loop = true;
      audio.preload = "auto";
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const applyVolume = useCallback((volPercent: number) => {
    const normalized = Math.max(0, Math.min(1, volPercent / 100));
    if (audioRef.current) {
      audioRef.current.volume = normalized;
    }
    if (fallbackGainRef.current && fallbackCtxRef.current) {
      fallbackGainRef.current.gain.setTargetAtTime(
        normalized * 0.22,
        fallbackCtxRef.current.currentTime,
        0.02
      );
    }
  }, []);

  const startPreviewAtVolume = useCallback(
    (volPercent: number, autoStopMs: number | null) => {
      clearStopTimer();
      const clamped = Math.max(0, Math.min(100, volPercent));
      if (clamped <= 0) {
        applyVolume(0);
        if (!isDraggingRef.current && !manualPlayRef.current) {
          stopPreview();
        }
        return;
      }

      const audio = ensureAudio();
      if (audio) {
        audio.volume = clamped / 100;
        if (audio.paused) {
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.then === "function") {
            playPromise
              .then(() => {
                setIsPlaying(true);
              })
              .catch(() => {
                startFallbackTone(clamped);
              });
          } else {
            setIsPlaying(true);
          }
        } else {
          setIsPlaying(true);
        }
      } else {
        startFallbackTone(clamped);
      }

      if (autoStopMs !== null && !manualPlayRef.current) {
        stopTimerRef.current = window.setTimeout(() => {
          if (!isDraggingRef.current && !manualPlayRef.current) {
            stopPreview();
          }
        }, autoStopMs);
      }
    },
    [
      applyVolume,
      clearStopTimer,
      ensureAudio,
      startFallbackTone,
      stopPreview,
    ]
  );

  // Stop audio immediately when music is turned OFF
  useEffect(() => {
    if (!enabled) {
      stopPreview();
    }
  }, [enabled, stopPreview]);

  // Keep live audio volume synced if parent updates volume externally
  useEffect(() => {
    applyVolume(volume);
  }, [volume, applyVolume]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearStopTimer();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      stopFallbackTone();
      if (fallbackCtxRef.current) {
        void fallbackCtxRef.current.close().catch(() => {});
        fallbackCtxRef.current = null;
      }
    };
  }, [clearStopTimer, stopFallbackTone]);

  const handleSliderPointerDown = () => {
    isDraggingRef.current = true;
    startPreviewAtVolume(volume, null);
  };

  const handleSliderPointerUp = () => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    if (!manualPlayRef.current) {
      // Play briefly after release so user hears the settled volume (Windows-style feedback)
      clearStopTimer();
      stopTimerRef.current = window.setTimeout(() => {
        if (!isDraggingRef.current && !manualPlayRef.current) {
          stopPreview();
        }
      }, 1300);
    }
  };

  const handleSliderChange = (nextVal: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVal)));
    onVolumeChange(clamped);
    applyVolume(clamped);
    // If clicked/nudged via keyboard rather than dragged, play a short 1.8s sample burst
    startPreviewAtVolume(clamped, isDraggingRef.current ? null : 1800);
  };

  const handleToggleManualPreview = () => {
    if (isPlaying && manualPlayRef.current) {
      stopPreview();
      return;
    }
    manualPlayRef.current = true;
    setManualPlay(true);
    startPreviewAtVolume(volume > 0 ? volume : 50, null);
  };

  const VolumeIcon =
    !enabled || volume <= 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;

  const sliderBackground = `linear-gradient(to right, #8b5cf6 0%, #22d3ee ${volume}%, rgba(255,255,255,0.14) ${volume}%, rgba(255,255,255,0.14) 100%)`;

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-zinc-300">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onEnabledChange(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-white/25 bg-black/50 accent-violet-500"
          />
          <span>Background Music</span>
        </label>

        {enabled ? (
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1">
            <VolumeIcon className="h-3.5 w-3.5 text-cyan-300" />
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={volume}
              aria-label="Background music volume"
              onPointerDown={handleSliderPointerDown}
              onPointerUp={handleSliderPointerUp}
              onPointerCancel={handleSliderPointerUp}
              onBlur={handleSliderPointerUp}
              onChange={(e) => handleSliderChange(Number(e.target.value))}
              style={{ background: sliderBackground }}
              className="h-1.5 w-24 cursor-pointer appearance-none rounded-full accent-cyan-300"
            />
            <span className="w-8 text-right font-mono text-[11px] font-bold tabular-nums text-white">
              {volume}%
            </span>
            <button
              type="button"
              onClick={handleToggleManualPreview}
              title={
                isPlaying && manualPlay
                  ? "Stop music preview"
                  : "Preview background music volume"
              }
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                isPlaying
                  ? "bg-cyan-500/25 text-cyan-200 ring-1 ring-cyan-400/40"
                  : "bg-white/10 text-zinc-200 hover:bg-white/15"
              }`}
            >
              {isPlaying && manualPlay ? (
                <>
                  <Square className="h-2.5 w-2.5 fill-current" />
                  Stop
                </>
              ) : (
                <>
                  <Play className="h-2.5 w-2.5 fill-current" />
                  Test
                </>
              )}
            </button>
          </div>
        ) : (
          <span className="text-[11px] text-zinc-500">Off (no music)</span>
        )}
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Music className="h-4 w-4 text-violet-300" />
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Background Music
          </span>
        </div>
        <span className="text-[11px] text-zinc-400">
          {enabled
            ? "Exact volume level mixed cleanly under the speaker's voice"
            : "Off — clips will keep original voice audio only"}
        </span>
      </div>

      <div className="mt-3">
        <StudioCheckbox
          checked={enabled}
          onChange={onEnabledChange}
          label={
            <span>
              Add category-matched background music to clips{" "}
              <span className="text-xs font-normal text-zinc-400">
                (untick to export with no music)
              </span>
            </span>
          }
        />
      </div>

      {enabled && (
        <div className="mt-3 rounded-xl border border-white/[0.08] bg-black/40 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <VolumeIcon
                className={`h-4 w-4 transition ${
                  isPlaying ? "text-cyan-300" : "text-violet-300"
                }`}
              />
              <span className="text-xs font-semibold text-white">
                Music Volume
              </span>
              <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                {getVolumeLabel(volume)}
              </span>
              {isPlaying && (
                <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-300" />
                  Previewing
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold tabular-nums text-white">
                {volume}%
              </span>
              <button
                type="button"
                onClick={handleToggleManualPreview}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  isPlaying && manualPlay
                    ? "border-cyan-400/50 bg-cyan-500/20 text-cyan-200"
                    : "border-white/15 bg-white/[0.06] text-zinc-200 hover:bg-white/12"
                }`}
              >
                {isPlaying && manualPlay ? (
                  <>
                    <Square className="h-3 w-3 fill-current" />
                    Stop Sample
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3 fill-current" />
                    Hear Sample
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Windows-style live preview range slider */}
          <div className="mt-3 flex items-center gap-3">
            <span className="font-mono text-[10px] text-zinc-500">0%</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={volume}
              aria-label="Background music volume"
              onPointerDown={handleSliderPointerDown}
              onPointerUp={handleSliderPointerUp}
              onPointerCancel={handleSliderPointerUp}
              onBlur={handleSliderPointerUp}
              onChange={(e) => handleSliderChange(Number(e.target.value))}
              style={{ background: sliderBackground }}
              className="h-2 flex-1 cursor-pointer appearance-none rounded-full accent-cyan-300"
            />
            <span className="font-mono text-[10px] text-zinc-500">100%</span>
          </div>

          <p className="mt-2 text-[11px] text-zinc-400">
            Drag or click the slider to hear a live sample at this exact volume
            level.
          </p>
        </div>
      )}
    </div>
  );
}
