import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Never run the compiled output in dist/ — only the real TS tests.
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
