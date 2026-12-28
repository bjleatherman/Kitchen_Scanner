import { createRemoteJWKSet, jwtVerify } from "jose";
import type { MiddlewareHandler } from "hono";
import type { Env } from "./env";

const isLocal = (host: string) => host === "localhost" || host === "127.0.0.1";

let keys: { domain: string; get: ReturnType<typeof createRemoteJWKSet> } | null = null;

/** Lets a person in only with a valid Cloudflare Access login. Refuses everyone if it is not set up. */
export const requirePerson: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const url = new URL(c.req.url);
  // Stops other websites from submitting forms here with your login.
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("Origin") !== url.origin) {
    return c.text("This request came from another site", 403);
  }
  if (c.env.DEV_NO_LOGIN === "true" && isLocal(url.hostname)) return next();

  const { ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: audience } = c.env;
  if (!domain || !audience) {
    return c.text("Login is not set up. See docs/setup.md, step 3.", 503);
  }
  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token) return c.text("Please log in", 403);
  if (keys?.domain !== domain) {
    keys = { domain, get: createRemoteJWKSet(new URL(`https://${domain}/cdn-cgi/access/certs`)) };
  }
  try {
    await jwtVerify(token, keys.get, { issuer: `https://${domain}`, audience });
  } catch {
    return c.text("Please log in again", 403);
  }
  return next();
};

/** The board cannot do a person's login, so it sends its own secret instead. */
export const requireDevice: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const expected = c.env.DEVICE_TOKEN;
  const given = c.req.header("Authorization")?.replace(/^Bearer /, "");
  if (!expected || !given) return c.json({ error: "unauthorized" }, 401);
  const digest = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [a, b] = await Promise.all([digest(expected), digest(given)]);
  if (!crypto.subtle.timingSafeEqual(a, b)) return c.json({ error: "unauthorized" }, 401);
  return next();
};
