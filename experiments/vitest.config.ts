import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["experiments/**/*.experiment.ts"],
    testTimeout: 1_800_000,
  },
});
