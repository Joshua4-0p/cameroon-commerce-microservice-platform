import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

try {
  process.loadEnvFile("../../.env"); // local dev; CI passes DATABASE_URL through turbo
} catch {
  // no .env
}

// SWC instead of esbuild: Nest DI needs emitDecoratorMetadata.
export default defineConfig({
  plugins: [swc.vite()],
  test: { include: ["src/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000, globalSetup: ["./vitest.teardown.mts"] },
});
