// Secrets are set with `wrangler secret put`, or in .dev.vars locally, so they are
// not in wrangler.jsonc and have to be declared here.
export interface Env {
  DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  KROGER_REDIRECT_URI?: string;
  DEVICE_TOKEN?: string;
  KROGER_CLIENT_ID?: string;
  KROGER_CLIENT_SECRET?: string;
  DEV_NO_LOGIN?: string;
}
