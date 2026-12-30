import type { NextConfig } from "next";

const buildDir = process.env.OPENFOLIO_BUILD_DIR || ".next";
const serviceSlotMatch = /^\.next-service-(a|b)$/.exec(buildDir);

const config: NextConfig = {
  distDir: buildDir,
  ...(serviceSlotMatch
    ? {
        typescript: {
          tsconfigPath: `./tsconfig.service-${serviceSlotMatch[1]}.json`,
        },
      }
    : {}),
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
        source:
          "/((?!diagram-renderer$|api/repositories/[^/]+/trail-files/|api/shared-trails/trail-files/|api/shared-prototypes/trail-files/).*)",
        headers: [{ key: "X-Frame-Options", value: "DENY" }],
      },
      {
        source: "/share/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/s/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/w/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/open",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default config;
