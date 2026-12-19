import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@ihatestubhub/core"],
  outputFileTracingRoot: path.join(import.meta.dirname, "../..")
};

export default nextConfig;
