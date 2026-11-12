import type { NextConfig } from "next";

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
  // Storefront images come from the S3 bucket's public/ prefix (later: CloudFront).
  images: { remotePatterns: media ? [new URL(`${media.replace(/\/$/, "")}/public/**`)] : [] },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
