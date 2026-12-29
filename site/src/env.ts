import type { Context } from "hono";

// Secrets are set with `wrangler secret put`, or in .dev.vars locally, so they are
// not in wrangler.jsonc and have to be declared here.
export interface Env {
  DB: D1Database;
  LIMIT_ENTRY: RateLimit;
  LIMIT_SCANS: RateLimit;
  LIMIT_SEARCH: RateLimit;
  SITE_URL: string;
  AI?: Ai;
  /** Names from photo-reader/models.ts, separated by commas, in the order to try them. */
  PHOTO_READERS?: string;
  /** Only needed for the Claude photo readers. */
  ANTHROPIC_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TOKEN_KEY?: string;
  KROGER_CLIENT_ID?: string;
  KROGER_CLIENT_SECRET?: string;
  DEV_LOGIN?: string;
  /** When "true", only the people in ALLOWED_EMAILS can sign in. An empty list lets nobody in. */
  PRIVATE_SITE?: string;
  ALLOWED_EMAILS?: string;
  /** Stands in for Kroger's servers. Only test-site.tsx sets it. */
  KROGER?: { fetch(url: string, init: RequestInit): Promise<Response> };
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
