import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Monorepo: shared settings live in the repo-root .env (Next only reads its own folder by default).
// Only NEXT_PUBLIC_* values are ever exposed to the browser.
try {
  process.loadEnvFile("../../.env");
} catch {
  // no root .env: CI/Docker pass env vars directly
}

const media = process.env.NEXT_PUBLIC_MEDIA_BASE_URL;

const nextConfig: NextConfig = {
  output: "standalone", // lean Docker image
  cacheComponents: true,
  partialPrefetching: true,
  experimental: { authInterrupts: true }, // forbidden() -> app/forbidden.tsx (customers on /admin)
  images: {
    // Storefront images come from the S3 bucket's public/ prefix (later: CloudFront).
    remotePatterns: media ? [new URL(`${media.replace(/\/$/, "")}/public/**`)] : [],
    formats: ["image/avif", "image/webp"], // U1: AVIF where supported, WebP otherwise
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// next-intl reads its per-request config (locale + messages) from src/i18n/request.ts.
export default createNextIntlPlugin()(nextConfig);
