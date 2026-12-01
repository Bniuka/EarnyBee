import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Clipper — AI Long-to-Short Video Clips",
  description:
    "Turn long videos into captioned 9:16 vertical clips for TikTok, YouTube Shorts, and Reels.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
