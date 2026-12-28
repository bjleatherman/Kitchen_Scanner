import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };

beforeEach(async () => {
  await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);
  await e.DB.batch(
    ["scan_photos", "scans", "store_products", "items", "kroger_auth", "settings", "device_status"].map((t) =>
      e.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});
