import { Suspense } from "react";
import { SocialMediaSettings } from "@/components/studio/SocialMediaSettings";

export const metadata = {
  title: "Social Media — EarnyBee Studio",
  description:
    "Connect Instagram Reels and TikTok to auto-publish generated clips with AI titles and 25 real working hashtags.",
};

export default function SocialMediaPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center text-sm text-zinc-400">
          Loading Social Media settings...
        </div>
      }
    >
      <SocialMediaSettings />
    </Suspense>
  );
}
