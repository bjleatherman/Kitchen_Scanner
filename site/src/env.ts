import type { Context } from "hono";

// Secrets are set with `wrangler secret put`, or in .dev.vars locally, so they are
// not in wrangler.jsonc and have to be declared here.
export interface Env {
  DB: D1Database;
  LIMIT_ENTRY: RateLimit;
  LIMIT_SCANS: RateLimit;
  LIMIT_SEARCH: RateLimit;
  SITE_URL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TOKEN_KEY?: string;
  KROGER_CLIENT_ID?: string;
  KROGER_CLIENT_SECRET?: string;
  DEV_LOGIN?: string;
}

export interface User {
  id: string;
  household_id: string;
  email: string;
  name: string | null;
}

export type App = { Bindings: Env; Variables: { user: User } };
export type Ctx = Context<App>;

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
