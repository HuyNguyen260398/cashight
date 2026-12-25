import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Playwright uses an isolated build directory so its local server can run
  // alongside a developer's active `pnpm dev` process without sharing locks.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',

  // Next's dev-only badge sits bottom-left and intercepts real taps on the
  // phone bottom tab bar. Only the Playwright server (NEXT_E2E=1) hides it;
  // a developer's `pnpm dev` keeps it.
  ...(process.env.NEXT_E2E === '1' ? { devIndicators: false as const } : {}),

  // ── Static SPA export ──────────────────────────────────────────────────────
  // CloudFront/S3 serves the static output; there is no Next.js server process.
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },

  // ── Common settings ────────────────────────────────────────────────────────
  poweredByHeader: false,
  transpilePackages: ['@cashight/domain'],

  // Response headers are owned by CloudFront in the static deployment.
  // (The former `headers()` function is removed.)

  experimental: {
    taint: true,
    // Dependabot handles upgrades. Without this, `next dev` adds a block to
    // AGENTS.md telling coding agents to follow the CLI's upgrade prompts.
    agentUpgrade: false,
  },
};

export default nextConfig;
