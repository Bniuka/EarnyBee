import fs from "node:fs";
import path from "node:path";
import {
  selectClips,
  type TranscriptSegmentInput,
} from "../src/lib/ai/clip-selector";

// Load env from web/.env.local and root .env if present
function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].trim();
    }
  }
}

loadEnvFile(path.resolve(__dirname, "../.env.local"));
loadEnvFile(path.resolve(__dirname, "../../.env"));

/**
 * Realistic ~6.5 minute sample podcast transcript with:
 * - Intro & sponsor read (should be skipped)
 * - Surprising/contrarian claim about productivity
 * - Emotional personal burnout story with payoff
 * - Practical 3-step sleep/focus insight
 * - Funny startup pitch disaster punchline
 * - Clear moral lesson about comparison
 * - Outro & subscribe plug (should be skipped)
 */
const SAMPLE_TRANSCRIPT: TranscriptSegmentInput[] = [
  // [0 - 34] Intro + Sponsor Read (SKIP)
  { start: 0.0, end: 5.5, text: "Hey everyone, welcome back to the Deep Focus Podcast, episode 142." },
  { start: 5.5, end: 11.2, text: "Before we dive into today's conversation, huge shoutout to our sponsor CloudDesk." },
  { start: 11.2, end: 19.0, text: "If your team is tired of messy spreadsheets, go to clouddesk.com/focus for twenty percent off your first year." },
  { start: 19.0, end: 26.5, text: "Also make sure to hit subscribe and leave a five-star review on Apple Podcasts, it really helps the show." },
  { start: 26.5, end: 34.0, text: "Alright, let's get comfortable. How's the coffee? Pretty good, right? Okay, let's jump right in." },

  // [34 - 72] Surprising / Contrarian Claim (~38s)
  { start: 34.0, end: 39.8, text: "Most people think waking up at 5 AM is the secret to success, and I think it's actually ruining their careers." },
  { start: 39.8, end: 46.4, text: "Think about what happens when a natural night owl forces a 5 AM alarm just because a billionaire tweeted about it." },
  { start: 46.4, end: 53.5, text: "You trade ninety minutes of deep REM sleep — the exact phase where your brain solves creative problems — for groggy performative busywork." },
  { start: 53.5, end: 60.8, text: "We tracked four hundred engineers over six months, and the top ten percent didn't wake up early; they simply protected three uninterrupted hours at their biological peak." },
  { start: 60.8, end: 67.2, text: "Success has nothing to do with watching the sunrise and everything to do with respecting your own chronotype." },
  { start: 67.2, end: 72.0, text: "Stop copying someone else's alarm clock and start protecting your highest-energy window." },

  // [72 - 84] Small talk transition (SKIP)
  { start: 72.0, end: 78.0, text: "Yeah, that makes a ton of sense. I remember trying the 5 AM thing back in 2021 and lasting like four days." },
  { start: 78.0, end: 84.0, text: "Wait, hold on, let me adjust my mic stand a little bit. Okay, much better." },

  // [84 - 127] Emotional Personal Story (~43s)
  { start: 84.0, end: 90.0, text: "The night my first company collapsed, I sat in my parked car outside my apartment for three hours because I couldn't face my wife." },
  { start: 90.0, end: 97.5, text: "We had burned through two million dollars of investor money, I had just laid off fourteen people who trusted me, and my bank account had four hundred bucks left." },
  { start: 97.5, end: 105.0, text: "I genuinely believed my identity was gone — like if I wasn't the founder anymore, I was nothing." },
  { start: 105.0, end: 112.5, text: "When I finally walked through the front door at 2 AM expecting anger, she just handed me a warm plate of dinner and said, 'I married you, not your company.'" },
  { start: 112.5, end: 120.2, text: "That single sentence rebuilt my entire life. Six months later I started over with zero ego, and we built something ten times stronger." },
  { start: 120.2, end: 127.0, text: "If you're failing right now, please remember your net worth is never your self-worth." },

  // [127 - 140] Filler banter (SKIP)
  { start: 127.0, end: 133.5, text: "Man, that gave me chills. Seriously, shoutout to her. That's real partnership right there." },
  { start: 133.5, end: 140.0, text: "So shifting gears a little bit, people always ask you about tactical habits too." },

  // [140 - 178] Practical Insight (~38s)
  { start: 140.0, end: 145.6, text: "Want to double your deep work output tomorrow without buying a single productivity app? Try the two-tab rule." },
  { start: 145.6, end: 152.5, text: "Every morning before you touch Slack or email, open literally two browser tabs: the one document you're shipping, and one reference tab." },
  { start: 152.5, end: 159.8, text: "Put your phone in another room — not face down on your desk, because studies show even seeing a silent phone drops working memory by ten percent." },
  { start: 159.8, end: 167.0, text: "Set a physical kitchen timer for fifty minutes and refuse to open a third tab until it rings." },
  { start: 167.0, end: 173.4, text: "You will finish more real work before 10:30 AM than most teams accomplish in an entire fragmented workday." },
  { start: 173.4, end: 178.0, text: "Two tabs, fifty minutes, phone in another room — test it once tomorrow and watch what happens." },

  // [178 - 216] Funny Story / Punchline (~38s)
  { start: 178.0, end: 184.0, text: "You will never believe how I accidentally pitched a fake feature to the biggest VC firm on Sand Hill Road." },
  { start: 184.0, end: 191.2, text: "We were ten minutes into our Series A demo when our staging server completely died, so I panicked and clicked a static Figma mockup instead." },
  { start: 191.2, end: 198.5, text: "The senior partner leaned forward and said, 'Whoa, the latency on your AI engine is instantaneous — how did you optimize the inference?'" },
  { start: 198.5, end: 204.8, text: "I looked him dead in the eye and said, 'Zero-network edge architecture,' which is technically true for a JPEG." },
  { start: 204.8, end: 211.0, text: "My co-founder nearly choked on his water, I confessed two minutes later, and somehow they laughed so hard they led the round anyway." },
  { start: 211.0, end: 216.0, text: "Moral of the pitch: never lie to investors, unless your crash recovery is funnier than your code." },

  // [216 - 255] Exciting Reveal / Shocking Fact (~39s)
  { start: 216.0, end: 222.0, text: "Here is the craziest stat we uncovered after analyzing fifty thousand viral short videos last quarter." },
  { start: 222.0, end: 229.4, text: "Everybody obsesses over expensive cameras, lighting rigs, and flashy transitions — yet videos shot on a phone outperformed studio setups by thirty-eight percent." },
  { start: 229.4, end: 236.8, text: "Why? Because the brain's scroll-stop decision happens in the first 1.7 seconds, and overly polished frames trigger our internal ad-blocker." },
  { start: 236.8, end: 244.5, text: "When a clip opens directly on a raw human voice delivering tension or a bold question, retention at the three-second mark jumps from forty percent to over seventy-five percent." },
  { start: 244.5, end: 250.8, text: "Production value is a multiplier, never the foundation — the hook and the emotional payoff are ninety percent of the game." },
  { start: 250.8, end: 255.0, text: "Fix your first three seconds before you ever spend another dollar on gear." },

  // [255 - 296] Moral / Life Lesson (~41s)
  { start: 255.0, end: 261.2, text: "If I could go back and tell my twenty-five-year-old self one truth, it would be this: envy is always comparing your behind-the-scenes to someone else's highlight reel." },
  { start: 261.2, end: 268.8, text: "I spent five years chasing trophies I didn't even want, just because people I went to college with were posting them online." },
  { start: 268.8, end: 276.0, text: "Then I met a billionaire who had everything on my vision board — and he told me privately he hadn't had a calm Sunday with his kids in a decade." },
  { start: 276.0, end: 283.5, text: "Here is what I learned: before you envy someone's outcome, ask yourself if you would trade your entire life — every hidden stress, every sacrifice — for theirs." },
  { start: 283.5, end: 290.5, text: "Nine times out of ten, the answer is no. Define your own scoreboard, because winning someone else's game still feels like losing." },
  { start: 290.5, end: 296.0, text: "Peace of mind is the only metric that compounds forever." },

  // [296 - 330] Outro (SKIP)
  { start: 296.0, end: 304.0, text: "What a great place to wrap up today's episode. Thank you so much for coming on the show." },
  { start: 304.0, end: 312.5, text: "Everybody listening, all the links we mentioned are down in the show notes below, plus that CloudDesk discount code." },
  { start: 312.5, end: 321.0, text: "Don't forget to share this with a friend, hit the bell icon, and we will see you next Tuesday." },
  { start: 321.0, end: 330.0, text: "Take care everybody, bye!" },
];

async function main() {
  const clipsRequested = Number(process.argv[2] ?? "5");

  console.log(`Running two-pass Gemini selectClips() requesting ${clipsRequested} clips...`);
  console.log(`Transcript segments: ${SAMPLE_TRANSCRIPT.length} | Duration: 330s\n`);

  const result = await selectClips(SAMPLE_TRANSCRIPT, clipsRequested, {
    durationSeconds: 330,
    videoTitle: "Deep Focus Podcast #142 — Performance, Failure & Viral Storytelling",
    language: "en",
  });

  console.log("=== META ===");
  console.log(JSON.stringify(result.meta, null, 2));

  console.log("\n=== SELECTED CLIPS (STRICT JSON) ===");
  console.log(JSON.stringify(result.clips, null, 2));

  // Verify hard rules automatically
  console.log("\n=== HARD RULE CHECKS ===");
  const sorted = [...result.clips].sort((a, b) => a.start_time - b.start_time);
  let allPassed = true;
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const dur = Number((c.end_time - c.start_time).toFixed(2));
    const inBounds = c.start_time >= 0 && c.end_time <= 330.5;
    const goodLen = dur >= 19.5 && dur <= 60.5;
    const noOverlap = i === 0 || c.start_time >= sorted[i - 1].end_time - 0.25;
    const skippedIntroOutro = c.start_time >= 33 && c.end_time <= 297;
    if (!inBounds || !goodLen || !noOverlap || !skippedIntroOutro) {
      allPassed = false;
    }
    console.log(
      `  [${c.start_time}s - ${c.end_time}s] (${dur}s) score=${c.score} cat=${c.category} | bounds=${inBounds} len=${goodLen} noOverlap=${noOverlap} noIntroOutro=${skippedIntroOutro}`
    );
  }
  console.log(`\nOverall validation: ${allPassed ? "PASS" : "CHECK WARNINGS"}`);
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
