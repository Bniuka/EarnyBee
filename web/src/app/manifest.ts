import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "EarnyBee — AI Long-to-Short Vertical Video Studio",
    short_name: "EarnyBee",
    description:
      "Turn long videos into cinematic 9:16 vertical shorts with AI viral moment detection, kinetic word-by-word captions, and transparent credit pricing.",
    start_url: "/",
    display: "standalone",
    background_color: "#05060A",
    theme_color: "#05060A",
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
    ],
  };
}
