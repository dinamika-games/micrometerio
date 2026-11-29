/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { serviceWorkerPlugin } from "./scripts/vite-service-worker.ts";

export default defineConfig({
  // Relative paths: the build works from any sub-path (GitHub Pages serves it from /micrometerio/).
  base: "./",
  worker: { format: "es" },
  plugins: [serviceWorkerPlugin()],
  build: { target: "es2022", assetsInlineLimit: 0 },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts", "tests/synthetic/**/*.test.ts"],
    testTimeout: 120_000,
  },
});
