import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      // Tests bring their own pretend AI, so they need no Cloudflare login.
      remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          SITE_URL: "http://localhost:8787",
          PHOTO_READERS: "", // photo-reader.test.ts turns them on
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
