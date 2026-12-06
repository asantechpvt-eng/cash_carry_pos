import { execSync } from "node:child_process";
import path from "node:path";
import type { NextConfig } from "next";

// The build id that versions the service worker's pages cache
// (public/sw.js + components/InstallPrompt.tsx): a git sha where
// the checkout is available (local builds, VPS worktree builds),
// else a per-build stamp (the Docker builder has no git binary —
// a unique-per-build value is all the cache versioning needs).
// An explicit NEXT_PUBLIC_BUILD_ID in the environment always wins.
function buildId(): string {
  if (process.env.NEXT_PUBLIC_BUILD_ID) {
    return process.env.NEXT_PUBLIC_BUILD_ID;
  }
  try {
    return execSync("git rev-parse --short=12 HEAD", {
      cwd: path.join(process.cwd(), "..", ".."),
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return `b${Date.now().toString(36)}`;
  }
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_ID: buildId(),
  },
  // Standalone output for the Docker image (monorepo-aware tracing root so
  // workspace packages under ../../packages are included in the trace).
  output: "standalone",
  outputFileTracingRoot: path.join(process.cwd(), "..", ".."),
  transpilePackages: ["@asantech/db", "@asantech/billing"],
  serverExternalPackages: ["pg", "bcryptjs"],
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
