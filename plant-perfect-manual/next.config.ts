import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page sits behind sign-in and shows live data, so pages are rendered
  // fresh on each request (the newer "cache components" mode is left off).
  poweredByHeader: false,
  devIndicators: false,
  // The embedded development database ships its own files; don't bundle it.
  // The libraries that make exported files (Word, PDF, pictures) and the
  // backup archive are plain Node libraries that read files of their own
  // (fonts, a compiled picture library): they are used as installed.
  serverExternalPackages: ["@electric-sql/pglite", "docx", "pdfmake", "pdfkit", "fontkit", "sharp", "yazl", "yauzl"],
  // The fonts of a PDF and the logo on exports are read from these folders
  // when a file is made, so they have to travel with the two routes that
  // make one (a hosting service ships only the files it is told about).
  outputFileTracingIncludes: {
    "/export/file": ["./assets/fonts/**", "./assets/brand/**"],
    "/export/handbook/[id]/file": ["./assets/fonts/**", "./assets/brand/**"],
  },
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
