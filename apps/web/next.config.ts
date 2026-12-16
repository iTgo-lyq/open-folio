import type { NextConfig } from "next";

const config: NextConfig = {
  distDir: process.env.OPENFOLIO_BUILD_DIR || ".next",
  devIndicators: false,
  poweredByHeader: false,
  transpilePackages: ["@open-folio/ui"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        source: "/((?!diagram-renderer$).*)",
        headers: [{ key: "X-Frame-Options", value: "DENY" }],
      },
    ];
  },
};

export default config;
