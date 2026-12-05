import { defineConfig } from "oxlint";

// Standalone `oxlint` and `vp lint` (through vite.config.ts) read this one file. Oxlint reads TypeScript configs on Node only.
export default defineConfig({
  plugins: ["typescript", "unicorn", "oxc"],
  // The project's own rules, written in TypeScript (apps/web/CLAUDE.md "No components inside components").
  jsPlugins: ["./tools/oxlint/zetta-plugin.ts"],
  categories: { correctness: "error" },
  rules: { "zetta/components-top-level": "error" },
  // Visible text comes from the locale files (apps/web/CLAUDE.md "Visible text goes through i18n"). `src/i18n` holds the locale files.
  overrides: [
    {
      files: ["apps/web/src/**"],
      excludeFiles: ["apps/web/src/i18n/**"],
      rules: { "zetta/no-literal-ui-text": "error" },
    },
  ],
  env: { builtin: true },
  ignorePatterns: [
    "node_modules/**",
    "**/node_modules/**",
    "apps/web/dist/**",
    "apps/web/.tanstack/**",
    "apps/web/src/routeTree.gen.ts",
    "apps/server/dist/**",
    "packages/db/dist/**",
    ".alchemy/**",
  ],
});
