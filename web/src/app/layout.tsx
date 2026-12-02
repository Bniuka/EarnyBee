import type { Metadata } from "next";
import { AppShellRouter } from "@/components/studio/AppShellRouter";
import { StudioProvider } from "@/components/studio/StudioContext";
import "./globals.css";

export const metadata: Metadata = {
  title: "EarnyBee — AI Long-to-Short Vertical Video Studio",
  description:
    "Turn long videos into cinematic 9:16 vertical shorts with AI viral moment detection, kinetic word-by-word captions, and transparent credit pricing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-[#05060A] font-sans antialiased text-slate-100">
        <StudioProvider>
          <AppShellRouter>{children}</AppShellRouter>
        </StudioProvider>
      </body>
    </html>
  );
}
