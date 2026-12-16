import type { Metadata } from "next";
import { AppShellRouter } from "@/components/studio/AppShellRouter";
import { StudioProvider } from "@/components/studio/StudioContext";
import "./globals.css";

const SITE_URL = "https://www.earnybee.com";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: "EarnyBee",
  title: {
    default: "EarnyBee — AI Long-to-Short Vertical Video Studio",
    template: "%s | EarnyBee",
  },
  description:
    "Turn long videos into cinematic 9:16 vertical shorts with AI viral moment detection, kinetic word-by-word captions, and transparent credit pricing.",
  keywords: [
    "EarnyBee",
    "AI video clipper",
    "long to short video",
    "YouTube Shorts generator",
    "TikTok video editor",
    "Instagram Reels AI",
    "vertical video studio",
    "AI captions",
  ],
  alternates: {
    canonical: "/",
  },
  verification: {
    google: "dFK2sl-6PTrKAX2IYpgv0HGO74w2LesfTHR2ewklthA",
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-48x48.png", sizes: "48x48", type: "image/png" },
      { url: "/favicon-96x96.png", sizes: "96x96", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: [{ url: "/favicon.ico" }],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "EarnyBee",
    title: "EarnyBee — AI Long-to-Short Vertical Video Studio",
    description:
      "Turn long videos into cinematic 9:16 vertical shorts with AI viral moment detection, kinetic word-by-word captions, and transparent credit pricing.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "EarnyBee — AI Long-to-Short Vertical Video Studio",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "EarnyBee — AI Long-to-Short Vertical Video Studio",
    description:
      "Turn long videos into cinematic 9:16 vertical shorts with AI viral moment detection, kinetic word-by-word captions, and transparent credit pricing.",
    images: ["/og-image.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      url: `${SITE_URL}/`,
      name: "EarnyBee",
      alternateName: ["EarnyBee Studio", "earnybee.com"],
      description:
        "AI Long-to-Short Vertical Video Studio for turning long videos into viral 9:16 shorts.",
    },
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: "EarnyBee",
      url: `${SITE_URL}/`,
      logo: {
        "@type": "ImageObject",
        url: `${SITE_URL}/icon-512.png`,
        width: 512,
        height: 512,
      },
    },
  ],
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
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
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
