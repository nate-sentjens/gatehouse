import { defineConfig } from "vitest/config";

// Unit tests only. The black-box contract tests have their own package and config under tests/.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
