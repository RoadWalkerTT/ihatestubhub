import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.NEXT_OUTPUT_STANDALONE === "1" ? "standalone" : undefined,
  transpilePackages: ["@ihatestubhub/core"],
  // Only the read-only widget should appear inside another site.
  async headers() {
    return [{
      source: "/",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" }
      ]
    }];
  },
  outputFileTracingRoot: path.join(import.meta.dirname, "../..")
};

export default nextConfig;
