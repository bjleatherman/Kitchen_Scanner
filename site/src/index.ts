import { app } from "./app";
import type { Env } from "./env";
import { onTheHour, runScheduled } from "./scans";

export default {
  fetch: app.fetch,
  scheduled: (event, env, ctx) => ctx.waitUntil(runScheduled(env, onTheHour(event))),
} satisfies ExportedHandler<Env>;
