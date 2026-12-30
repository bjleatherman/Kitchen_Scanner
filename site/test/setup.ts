import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };

beforeEach(async () => {
  await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);
  await e.DB.batch(
    ["stock", "kroger_products", "scans", "store_products", "items", "catalog", "users", "households"].map((t) =>
      e.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});
