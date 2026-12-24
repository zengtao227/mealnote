import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Nothing uses the image endpoint. Both settings are needed: the first answers 404, the second
  // stops Next.js from creating a cache in the read-only release directory before it does so.
  images: { unoptimized: true, maximumDiskCacheSize: 0 },
  // Only for the deployment package: `next start` does not support standalone output.
  output: process.env.BUILD_STANDALONE ? "standalone" : undefined,
};

export default nextConfig;
