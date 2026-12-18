import type { MetadataRoute } from "next";

const SITE_URL = "https://www.earnybee.com";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/api/",
          "/dashboard",
          "/billing",
          "/projects/",
          "/new",
          "/social",
          "/auth",
          "/verify-email",
          "/forgot-password",
          "/login",
          "/signup",
        ],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
