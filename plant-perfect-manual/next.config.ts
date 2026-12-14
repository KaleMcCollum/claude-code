import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page sits behind sign-in and shows live data, so pages are rendered
  // fresh on each request (the newer "cache components" mode is left off).
  poweredByHeader: false,
  devIndicators: false,
  // The embedded development database ships its own files; don't bundle it.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Uploaded files (up to 25 MB each) are sent straight to a route handler,
  // src/app/(app)/documents/upload/route.ts, which reads the body as it
  // arrives. That works because this app has no `proxy.ts` (what used to be
  // called middleware). If one is ever added, Next.js keeps a copy of every
  // request body for it and cuts that copy at 10 MB, so larger uploads
  // would arrive cut short (the upload route would then refuse them as
  // "did not arrive whole"). Raise `experimental.proxyClientMaxBodySize`
  // above 25 MB in that same change.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Sign-in links carry a one-time secret; never pass the address on.
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
