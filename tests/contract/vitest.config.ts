import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**"],
    testTimeout: 15_000,
    // Files share one database; run them one at a time so tests stay independent.
    fileParallelism: false,
  },
});
