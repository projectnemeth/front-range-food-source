import os from "node:os";
import type { NextConfig } from "next";

// The local sandbox (npm run sandbox) is opened from iPads on the same Wi-Fi, so the
// dev server must accept this Mac's network addresses. Never set outside the sandbox.
const sandboxOrigins =
  process.env.FRFS_SANDBOX === "true"
    ? Object.values(os.networkInterfaces())
        .flat()
        .filter((a) => a && a.family === "IPv4" && !a.internal)
        .map((a) => a!.address)
    : [];

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/pickup": [
      "./src/lib/pickup/staff-ui.html",
      "./public/pickup-outbox.js",
    ],
  },
  turbopack: { root: process.cwd() },
  ...(sandboxOrigins.length ? { allowedDevOrigins: sandboxOrigins } : {}),
};

export default nextConfig;
