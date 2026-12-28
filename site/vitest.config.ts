import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          DEV_NO_LOGIN: "true",
          DEVICE_TOKEN: "test-device-token",
          KROGER_CLIENT_ID: "test-client",
          KROGER_CLIENT_SECRET: "test-secret",
          KROGER_REDIRECT_URI: "http://localhost:8787/kroger/callback",
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
