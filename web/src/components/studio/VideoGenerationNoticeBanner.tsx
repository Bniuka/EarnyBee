"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, CalendarClock } from "lucide-react";
import {
  getVideoGenerationRestriction,
  type VideoGenerationRestriction,
} from "@/lib/abuse/video-generation-restriction";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export function useVideoGenerationRestriction(): VideoGenerationRestriction | null {
  const [restriction, setRestriction] =
    useState<VideoGenerationRestriction | null>(null);

  useEffect(() => {
    let mounted = true;
    const sb = createBrowserSupabaseClient();
    if (!sb) return;

    const updateForEmail = (email: string | null | undefined) => {
      if (!mounted) return;
      const status = getVideoGenerationRestriction(email);
      setRestriction(status.restricted ? status : null);
    };

    const checkUser = async () => {
      try {
        const { data } = await sb.auth.getUser();
        updateForEmail(data.user?.email);
      } catch {
        // ignore
      }
    };

    void checkUser();

    const {
      data: { subscription },
    } = sb.auth.onAuthStateChange((_event, session) => {
      updateForEmail(session?.user?.email);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  return restriction;
}

export function VideoGenerationNoticeBanner() {
  const restriction = useVideoGenerationRestriction();

  if (!restriction?.restricted) return null;

  return (
    <div
      role="alert"
      className="mb-6 rounded-2xl border border-amber-400/35 bg-gradient-to-r from-amber-500/15 via-orange-500/10 to-rose-500/15 p-4 shadow-[0_0_28px_rgba(245,158,11,0.14)]"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/20 text-amber-300">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold tracking-tight text-amber-200">
              Video Generation Temporarily Paused
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
              <CalendarClock className="h-3 w-3" />
              Resumes after January 2, 2027
            </span>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-amber-100/90">
            {restriction.message}
          </p>
        </div>
      </div>
    </div>
  );
}
