import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          SITE_URL: "http://localhost:8787",
          DEV_LOGIN: "true",
          TOKEN_KEY: "ab".repeat(32),
          GOOGLE_CLIENT_ID: "google-client",
          GOOGLE_CLIENT_SECRET: "google-secret",
          KROGER_CLIENT_ID: "test-client",
          KROGER_CLIENT_SECRET: "test-secret",
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
