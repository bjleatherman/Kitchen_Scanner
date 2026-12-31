import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as rawEnv } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { sha256 } from "../src/crypto";
import type { Env } from "../src/env";
import worker from "../src/index";
import { runScheduled } from "../src/scans";

// Cloudflare's free plan allows 5 million rows read and 100,000 written a day, for everyone together.
// A query that can't use an index still works, so only counting shows it.

const env = rawEnv as unknown as Env;
const TOKEN = "ab".repeat(32);
const HOUSEHOLDS = 4;
const SCANS = 500;
const id = (n: number) => n.toString(16).padStart(32, "0");

/** The same database, which also counts what each query reads and writes. */
function counted() {
  const used = { read: 0, written: 0 };
  const note = <T extends D1Result>(r: T) => {
    used.read += r.meta.rows_read;
    used.written += r.meta.rows_written;
    return r;
  };
  const real = new Map<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement) => {
    const w = {
      bind: (...values: unknown[]) => wrap(s.bind(...values)),
      all: async () => note(await s.all()),
      run: async () => note(await s.run()),
      first: async (column?: string) => {
        const row = note(await s.all<Record<string, unknown>>()).results[0];
        return row ? (column ? row[column] : row) : null;
      },
    };
    real.set(w, s);
    return w;
  };
  const DB = {
    prepare: (sql: string) => wrap(env.DB.prepare(sql)),
    batch: async (list: object[]) => (await env.DB.batch(list.map((w) => real.get(w)!))).map(note),
  } as unknown as D1Database;
  return { env: { ...env, DB }, used };
}

async function cost(work: (e: Env) => Promise<unknown>) {
  const c = counted();
  await work(c.env);
  return c.used;
}

const request = (path: string, init: RequestInit = {}) => async (e: Env) => {
  const ctx = createExecutionContext();
  const headers = { Cookie: `session=${TOKEN}`, Authorization: `Bearer ${TOKEN}` };
  const res = await worker.fetch(new Request(`http://localhost:8787${path}`, { ...init, headers }) as Parameters<typeof worker.fetch>[0], e, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status, path).toBe(200);
};

/** Households with a long history: nearly everything bought, 5 unknown items and 20 things in the cart. */
async function fill() {
  const insert = (sql: string, rows: unknown[][]) =>
    env.DB.prepare(`INSERT INTO ${sql} SELECT ${rows[0]!.map((_, i) => `value ->> ${i}`)} FROM json_each(?)`).bind(JSON.stringify(rows)).run();
  const homes = Array.from({ length: HOUSEHOLDS }, (_, h) => id(h + 1));
  const hash = await sha256(TOKEN);
  await insert("households (id, created_at)", homes.map((h) => [h, 1]));
  await insert("users (id, household_id, google_sub, email, created_at)", homes.map((h) => [h, h, h, "a@example.com", 1]));
  await insert("sessions", homes.map((h, i) => [i ? h : hash, h, Date.now() + 1e10]));
  await insert("scanners (id, household_id, name, token_hash, created_at)", homes.map((h, i) => [h, h, "Kitchen", i ? h : hash, 1]));
  await insert("catalog (gtin, name, image_url)", Array.from({ length: SCANS }, (_, i) => [String(i), "Milk", "https://example.com/a.jpg"]));
  await insert(
    "scans (household_id, id, gtin, scanned_at, received_at, updated_at, status, product_id, product_name, bought_at)",
    homes.flatMap((h, n) => Array.from({ length: SCANS }, (_, i) => {
      const at = Date.now() - (i + 1) * 3_600_000;
      return [h, id(n * SCANS + i), String(i), at, at, at, i < 5 ? "needs_you" : "added", String(i), "Milk", i < 25 ? null : at];
    })),
  );
}

test("pages and the 5-minute job read only what they need, however much has been scanned", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
  await fill();
  expect((await cost(request("/live"))).read).toBeLessThan(60);
  expect((await cost(request("/"))).read).toBeLessThan(SCANS);
  expect((await cost(request("/list"))).read).toBeLessThan(SCANS / 2);
  expect((await cost((e) => runScheduled(e, false))).read).toBeLessThan(50);
  expect((await cost(request("/api/device/check-in", { method: "POST", body: "{}" }))).written).toBe(1);
  vi.unstubAllGlobals();
});

test("a photo of the largest allowed size comes back unchanged", async () => {
  await fill();
  const jpeg = new Uint8Array(1_000_000).map((_, i) => i * 7);
  jpeg.set([0xff, 0xd8]);
  const ctx = createExecutionContext();
  const call = (path: string, init: RequestInit) =>
    worker.fetch(new Request(`http://localhost:8787${path}`, init) as Parameters<typeof worker.fetch>[0], env, ctx);
  const headers = { Authorization: `Bearer ${TOKEN}`, "Content-Length": String(jpeg.length) };
  expect((await call(`/api/device/scans/${id(0)}/photo`, { method: "PUT", body: jpeg, headers })).status).toBe(204);
  const shown = await call(`/scans/${id(0)}/photo`, { headers: { Cookie: `session=${TOKEN}` } });
  expect(await sha256Of(await shown.arrayBuffer())).toBe(await sha256Of(jpeg));
  await waitOnExecutionContext(ctx);
});

const sha256Of = async (b: BufferSource) => String(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
