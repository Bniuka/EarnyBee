import type { StudioClip } from "@/components/studio/ClipCard";

export interface DashboardProjectItem {
  id: string;
  title: string;
  source_type: "youtube" | "twitch" | "upload" | "google_drive";
  source_url: string | null;
  thumbnail_url: string | null;
  channel_name: string | null;
  duration_seconds: number;
  project_mode?: "clipper" | "viral_montage" | string | null;
  created_at: string;
  clipsCount: number;
  latestJob: {
    id: string;
    status: string;
    progress: number;
    clips_requested: number;
    clip_style: "normal" | "premium" | "viral_pro";
    resolution: "480p" | "720p" | "1080p";
    error_message?: string | null;
  };
}

export const MOCK_DASHBOARD_PROJECTS: DashboardProjectItem[] = [
  {
    id: "demo-deep-focus-142",
    title: "Deep Focus Podcast #142 — Chronotypes, Burnout & High-Retention Storytelling",
    source_type: "youtube",
    source_url: "https://www.youtube.com/watch?v=demo142",
    thumbnail_url: null,
    channel_name: "Deep Focus Studio",
    duration_seconds: 2538, // 42m 18s
    created_at: "2026-12-01T14:20:00.000Z",
    clipsCount: 6,
    latestJob: {
      id: "demo-job-1",
      status: "done",
      progress: 100,
      clips_requested: 10,
      clip_style: "premium",
      resolution: "1080p",
    },
  },
  {
    id: "demo-founder-diary-41",
    title: "Founder Diary #41 — Scaling a One-Person Media Studio to 10M Views",
    source_type: "youtube",
    source_url: "https://www.youtube.com/watch?v=demo041",
    thumbnail_url: null,
    channel_name: "Creator Blueprint",
    duration_seconds: 1940, // 32m 20s
    created_at: "2026-11-29T09:45:00.000Z",
    clipsCount: 14,
    latestJob: {
      id: "demo-job-2",
      status: "awaiting_selection",
      progress: 100,
      clips_requested: 20,
      clip_style: "premium",
      resolution: "720p",
    },
  },
  {
    id: "demo-sand-hill-pitch",
    title: "Sand Hill Stories — The Pitch Disaster That Closed Our Series A",
    source_type: "google_drive",
    source_url: null,
    thumbnail_url: null,
    channel_name: "Google Drive Import",
    duration_seconds: 3420, // 57m 00s
    created_at: "2026-11-26T18:10:00.000Z",
    clipsCount: 18,
    latestJob: {
      id: "demo-job-3",
      status: "rendering",
      progress: 74,
      clips_requested: 20,
      clip_style: "normal",
      resolution: "720p",
    },
  },
];

export const MOCK_PROJECT_CLIPS: StudioClip[] = [
  {
    id: "clip-demo-1",
    start_time: 184,
    end_time: 223,
    score: 97,
    category: "exciting",
    hook_line:
      "Here is the craziest stat we uncovered after analyzing 50,000 viral short videos last quarter.",
    hook_title: "Phone-Shot Videos Beat $20K Studio Rigs by 38%",
    moral_summary:
      "Fix your first 3 seconds before you ever spend another dollar on camera gear.",
    reason: "Immediate pattern-interrupt stat with a counterintuitive reveal.",
    virality_reasons: [
      "Strong curiosity hook in 1.5s",
      "Concrete 38% data proof",
      "Actionable takeaway for creators",
    ],
    caption_style: "bold_yellow",
    clip_style: "premium",
    resolution: "1080p",
    status: "done",
    preview_status: "done",
    export_credits: 11,
    credit_status: "consumed",
    exported_at: new Date().toISOString(),
    free_rerender_until: new Date(Date.now() + 22 * 60 * 60 * 1000).toISOString(),
    watermarked: false,
  },
  {
    id: "clip-demo-2",
    start_time: 522,
    end_time: 565,
    score: 95,
    category: "emotional",
    hook_line:
      "The night my first company collapsed, I sat in my parked car outside my apartment for three hours.",
    hook_title: "The 2 AM Sentence That Rebuilt My Entire Life",
    moral_summary: "Your net worth is never your self-worth.",
    reason: "Deep vulnerability with an unforgettable emotional payoff line.",
    virality_reasons: [
      "Instant narrative tension",
      "High share/save emotional resonance",
      "Complete 3-act story arc in 43s",
    ],
    caption_style: "default",
    clip_style: "premium",
    resolution: "1080p",
    status: "done",
    preview_status: "done",
    export_credits: 11,
    credit_status: "consumed",
    exported_at: new Date().toISOString(),
    free_rerender_until: new Date(Date.now() + 22 * 60 * 60 * 1000).toISOString(),
    watermarked: false,
  },
  {
    id: "clip-demo-3",
    start_time: 940,
    end_time: 981,
    score: 93,
    category: "moral_lesson",
    hook_line:
      "If I could tell my 25-year-old self one truth, envy is comparing your behind-the-scenes to someone else's highlight reel.",
    hook_title: "Winning Someone Else's Game Still Feels Like Losing",
    moral_summary: "Peace of mind is the only metric that compounds forever.",
    reason: "Timeless life-lesson framing with a memorable billionaire anecdote.",
    virality_reasons: [
      "High bookmark rate",
      "Quotable closing line",
      "Universal life advice",
    ],
    caption_style: "word_by_word",
    clip_style: "premium",
    resolution: "1080p",
    status: "done",
    preview_status: "done",
    export_credits: 11,
    credit_status: "consumed",
    exported_at: new Date().toISOString(),
    free_rerender_until: new Date(Date.now() + 21 * 60 * 60 * 1000).toISOString(),
    watermarked: false,
  },
  {
    id: "clip-demo-4",
    start_time: 1310,
    end_time: 1348,
    score: 91,
    category: "funny",
    hook_line:
      "You will never believe how I accidentally pitched a fake feature to the biggest VC firm on Sand Hill Road.",
    hook_title: "I Pitched a Static Figma JPEG to a Tier-1 VC Firm",
    moral_summary:
      "Never fake a demo — unless your recovery is funnier than your code.",
    reason: "Escalating startup comedy culminating in a sharp punchline.",
    virality_reasons: [
      "Laugh-out-loud punchline",
      "Relatable founder chaos",
      "Tight 38s pacing",
    ],
    caption_style: "bold_yellow",
    clip_style: "premium",
    resolution: "1080p",
    status: "done",
    preview_status: "done",
    export_credits: 11,
    credit_status: "consumed",
    exported_at: new Date().toISOString(),
    free_rerender_until: new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString(),
    watermarked: false,
  },
  {
    id: "clip-demo-5",
    start_time: 1790,
    end_time: 1828,
    score: 88,
    category: "exciting",
    hook_line:
      "Most people think waking up at 5 AM is the secret to success — I think it's ruining their careers.",
    hook_title: "Why 5 AM Alarms Quietly Destroy Deep Creative Work",
    moral_summary:
      "Stop copying someone else's alarm clock and protect your biological peak window.",
    reason: "Bold contrarian opening backed by a 400-engineer study.",
    virality_reasons: [
      "Debate-sparking contrarian hook",
      "High comment engagement potential",
    ],
    caption_style: "bold_yellow",
    clip_style: "premium",
    resolution: "720p",
    status: "queued",
    preview_status: "done",
    export_credits: 0,
    credit_status: "none",
    watermarked: true,
  },
  {
    id: "clip-demo-6",
    start_time: 2145,
    end_time: 2183,
    score: 84,
    category: "moral_lesson",
    hook_line:
      "Want to double your deep work output tomorrow without buying a single app? Try the two-tab rule.",
    hook_title: "The Two-Tab Rule That Doubles Output Before 10:30 AM",
    moral_summary:
      "Two browser tabs, 50 minutes, phone in another room — test it once tomorrow.",
    reason: "Immediately actionable 3-step habit framework.",
    virality_reasons: ["Ultra-clear tactical hook", "High save-to-try ratio"],
    caption_style: "default",
    clip_style: "normal",
    resolution: "720p",
    status: "queued",
    preview_status: "skipped",
    export_credits: 0,
    credit_status: "none",
    watermarked: true,
  },
];
