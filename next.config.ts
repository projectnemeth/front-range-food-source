import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/pickup": [
      "./src/lib/pickup/staff-ui.html",
      "./public/pickup-outbox.js",
    ],
  },
  turbopack: { root: process.cwd() },
};

export default nextConfig;
