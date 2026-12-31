import { Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { endSession, extendSession, findOrCreateUser, findSession, SESSION_MS, startSession } from "./accounts";
import { newToken, sha256 } from "./crypto";
import type { App, Ctx, Env } from "./env";

const isLocal = (env: Env) => new URL(env.SITE_URL).hostname === "localhost";
/** Both settings would have to be wrong for this to be on in production. */
export const devLogin = (env: Env) => env.DEV_LOGIN === "true" && isLocal(env);
/** A site with a list of people lets in only them. The test site always needs one. */
export function mayUse(env: Env, email: string): boolean {
  if ((env.PRIVATE_SITE !== "true" && env.ALLOWED_EMAILS === undefined) || devLogin(env)) return true;
  return email !== "" && (env.ALLOWED_EMAILS ?? "").toLowerCase().split(/[\s,;]+/).includes(email.toLowerCase());
}
export const googleReady = (env: Env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

// Browsers refuse a __Host- cookie unless it is secure and set by this exact site.
const cookieName = (env: Env, name: string) => (isLocal(env) ? name : `__Host-${name}`);

export function setSafeCookie(c: Ctx, name: string, value: string, seconds: number) {
  setCookie(c, cookieName(c.env, name), value, {
    httpOnly: true,
    secure: !isLocal(c.env),
    sameSite: "Lax",
    path: "/",
    maxAge: seconds,
  });
}

/** Reads a cookie that is meant to be used once, and clears it. */
export function takeCookie(c: Ctx, name: string): string | undefined {
  const full = cookieName(c.env, name);
  const value = getCookie(c, full);
  if (value) deleteCookie(c, full, { path: "/", secure: !isLocal(c.env) });
  return value;
}

/** Stops other websites from submitting forms here with a visitor's login. */
export const sameSiteOnly: MiddlewareHandler<App> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("Origin") !== new URL(c.env.SITE_URL).origin) {
    return c.text("This request came from another site", 403);
  }
  return next();
};

export const requireUser: MiddlewareHandler<App> = async (c, next) => {
  const token = getCookie(c, cookieName(c.env, "session"));
  const session = token ? await findSession(c.env, token) : null;
  if (!token || !session || !mayUse(c.env, session.user.email)) return c.redirect("/login", 303);
  if (session.expiresAt < Date.now() + SESSION_MS / 2) {
    await extendSession(c.env, token);
    setSafeCookie(c, "session", token, SESSION_MS / 1000);
  }
  c.set("user", session.user);
  return next();
};

async function signIn(c: Ctx, person: { sub: string; email: string; name: string | null }) {
  const token = await startSession(c.env, await findOrCreateUser(c.env, person));
  setSafeCookie(c, "session", token, SESSION_MS / 1000);
  const invite = takeCookie(c, "invite");
  return c.redirect(invite && /^[0-9a-f]{64}$/.test(invite) ? `/join/${invite}` : "/", 303);
}

/** Remembers an invite while someone signs in or signs up. */
export const rememberInvite = (c: Ctx, token: string) => setSafeCookie(c, "invite", token, 3600);

export const hasInvite = (c: Ctx) => Boolean(getCookie(c, cookieName(c.env, "invite")));

// ---- A one-time value for sign-in round trips to Google and Kroger ----

export function startState(c: Ctx, name: string): string {
  const state = newToken();
  setSafeCookie(c, name, state, 600);
  return state;
}

/** True only if this browser started the round trip. */
export function finishState(c: Ctx, name: string): string | null {
  const expected = takeCookie(c, name);
  return expected && c.req.query("state") === expected ? expected : null;
}

// ---- Google ----

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const googleRedirect = (env: Env) => new URL("/auth/google/callback", env.SITE_URL).href;

async function askGoogle(env: Env, code: string, state: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: googleRedirect(env),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Google sign-in error ${res.status}`);
  const { id_token } = await res.json<{ id_token: string }>();
  const { payload } = await jwtVerify(id_token, googleKeys, {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: env.GOOGLE_CLIENT_ID!,
    algorithms: ["RS256"],
  });
  if (payload.nonce !== (await sha256(state))) throw new Error("Google sign-in did not match this browser");
  if (!payload.sub || typeof payload.email !== "string" || payload.email_verified !== true) {
    throw new Error("Google account has no verified email");
  }
  return { sub: payload.sub, email: payload.email, name: typeof payload.name === "string" ? payload.name : null };
}

export const auth = new Hono<App>();

auth.use(async (c, next) => {
  const { success } = await c.env.LIMIT_ENTRY.limit({ key: `auth:${c.req.header("CF-Connecting-IP") ?? "local"}` });
  return success ? next() : c.text("Too many tries. Wait a minute.", 429);
});

auth.post("/google", async (c) => {
  if (!googleReady(c.env)) return c.redirect("/login", 303);
  const state = startState(c, "google_state");
  return c.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID!,
      response_type: "code",
      scope: "openid email profile",
      redirect_uri: googleRedirect(c.env),
      state,
      nonce: await sha256(state),
      prompt: "select_account",
    })}`,
    303,
  );
});

auth.get("/google/callback", async (c) => {
  const state = finishState(c, "google_state");
  const code = c.req.query("code");
  if (!state || !code || !googleReady(c.env)) return c.redirect("/login?failed=1");
  let person;
  try {
    person = await askGoogle(c.env, code, state);
  } catch (e) {
    console.error("Google sign-in failed", e instanceof Error ? e.message : e);
    return c.redirect("/login?failed=1");
  }
  if (!mayUse(c.env, person.email)) return c.redirect("/login?refused=1");
  return signIn(c, person);
});

auth.post("/dev", async (c) => {
  if (!devLogin(c.env)) return c.notFound();
  const email = String((await c.req.parseBody()).email ?? "").trim().toLowerCase();
  if (!email) return c.redirect("/login", 303);
  return signIn(c, { sub: `dev:${email}`, email, name: null });
});

auth.post("/logout", async (c) => {
  const token = takeCookie(c, "session");
  if (token) await endSession(c.env, token);
  return c.redirect("/login", 303);
});
