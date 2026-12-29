import { app } from "./app";
import type { Env } from "./env";
import { runScheduled } from "./scans";

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(runScheduled(env)),
} satisfies ExportedHandler<Env>;
