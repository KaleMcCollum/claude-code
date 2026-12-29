import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // No test can send a real email (see tests/setup.ts).
    setupFiles: ["tests/setup.ts"],
    // Each test file gets its own fresh database.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
