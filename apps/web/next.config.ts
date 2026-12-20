import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.NEXT_OUTPUT_STANDALONE === "1" ? "standalone" : undefined,
  transpilePackages: ["@ihatestubhub/core"],
  outputFileTracingRoot: path.join(import.meta.dirname, "../..")
};

export default nextConfig;
