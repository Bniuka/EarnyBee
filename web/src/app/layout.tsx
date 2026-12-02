import type { Metadata } from "next";
import { StudioProvider } from "@/components/studio/StudioContext";
import { StudioShell } from "@/components/studio/StudioShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "Clipper — AI Long-to-Short Video Studio",
  description:
    "Turn long videos into high-retention 9:16 vertical clips with animated captions, smart pricing, and zero-waste credit billing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="antialiased">
        <StudioProvider>
          <StudioShell>{children}</StudioShell>
        </StudioProvider>
      </body>
    </html>
  );
}
