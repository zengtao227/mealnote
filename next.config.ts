import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Only for the deployment package: `next start` does not support standalone output.
  output: process.env.BUILD_STANDALONE ? "standalone" : undefined,
};

export default nextConfig;
