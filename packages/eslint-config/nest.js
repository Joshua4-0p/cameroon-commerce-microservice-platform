import js from "@eslint/js";
import tseslint from "typescript-eslint";

/** Shared flat config for NestJS services and TS libraries. */
export default tseslint.config(
  { ignores: ["dist/**", "src/generated/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
);
