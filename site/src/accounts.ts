import { newId, newToken, sha256 } from "./crypto";
import { DAY, type Env, type User } from "./env";

// ---- People and sessions ----

export const SESSION_MS = 30 * DAY;

/** Finds the person by Google's permanent ID, or signs them up with a household of their own. */
export async function findOrCreateUser(
  env: Env,
  p: { sub: string; email: string; name: string | null },
): Promise<string> {
  const update = () =>
    env.DB.prepare("UPDATE users SET email = ?, name = ? WHERE google_sub = ? RETURNING id")
      .bind(p.email, p.name, p.sub)
      .first<string>("id");
  const existing = await update();
  if (existing) return existing;

  const id = newId();
  const household = newId();
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO households (id, created_at) VALUES (?, ?)").bind(household, now),
      env.DB.prepare(
        "INSERT INTO users (id, household_id, google_sub, email, name, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(id, household, p.sub, p.email, p.name, now),
    ]);
    return id;
  } catch (e) {
    // Two first sign-ins at the same moment: the other one won, and this batch was undone.
    const winner = await update();
    if (winner) return winner;
    throw e;
  }
}

export async function startSession(env: Env, userId: string): Promise<string> {
  const token = newToken();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), userId, Date.now() + SESSION_MS)
    .run();
  return token;
}

export async function findSession(env: Env, token: string): Promise<{ user: User; expiresAt: number } | null> {
  const row = await env.DB.prepare(
    `SELECT u.id, u.household_id, u.email, u.name, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256(token), Date.now())
    .first<User & { expires_at: number }>();
  if (!row) return null;
  const { expires_at: expiresAt, ...user } = row;
  return { user, expiresAt };
}

export async function extendSession(env: Env, token: string): Promise<void> {
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
    .bind(Date.now() + SESSION_MS, await sha256(token))
    .run();
}

export async function endSession(env: Env, token: string): Promise<void> {
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
}

// ---- Households ----

export const members = async (env: Env, household: string) =>
  (
    await env.DB.prepare("SELECT id, email, name FROM users WHERE household_id = ? ORDER BY created_at")
      .bind(household)
      .all<{ id: string; email: string; name: string | null }>()
  ).results;

/** Deletes a household, and by cascade everything in it, if nobody is left. */
const deleteIfEmpty = (env: Env, household: string) =>
  env.DB.prepare("DELETE FROM households WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE household_id = ?)")
    .bind(household, household);

export async function createInvite(env: Env, user: User): Promise<string> {
  const token = newToken();
  await env.DB.prepare("INSERT INTO invites (token_hash, household_id, invited_by, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), user.household_id, user.name ?? user.email, Date.now() + 7 * DAY)
    .run();
  return token;
}

export async function findInvite(env: Env, token: string) {
  return env.DB.prepare("SELECT household_id, invited_by FROM invites WHERE token_hash = ? AND expires_at > ?")
    .bind(await sha256(token), Date.now())
    .first<{ household_id: string; invited_by: string }>();
}

/** True if joining another household would throw something away. */
export async function hasOwnData(env: Env, user: User): Promise<boolean> {
  const h = user.household_id;
  const row = await env.DB.prepare(
    `SELECT EXISTS (SELECT 1 FROM users WHERE household_id = ? AND id <> ?)
         OR EXISTS (SELECT 1 FROM scans WHERE household_id = ?)
         OR EXISTS (SELECT 1 FROM scanners WHERE household_id = ?)
         OR EXISTS (SELECT 1 FROM kroger_auth WHERE household_id = ?) AS busy`,
  )
    .bind(h, user.id, h, h, h)
    .first<number>("busy");
  return row === 1;
}

/** Uses up an invite. Returns false if it was already used or has expired. */
export async function acceptInvite(env: Env, user: User, token: string): Promise<boolean> {
  const invite = await env.DB.prepare(
    "DELETE FROM invites WHERE token_hash = ? AND expires_at > ? RETURNING household_id",
  )
    .bind(await sha256(token), Date.now())
    .first<{ household_id: string }>();
  if (!invite) return false;
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET household_id = ? WHERE id = ?").bind(invite.household_id, user.id),
    deleteIfEmpty(env, user.household_id),
  ]);
  return true;
}

/** Ends what a person brought or handed out: their Kroger login and AI key, and links that could let them back in. */
const takeBack = (env: Env, household: string, userId: string) => [
  env.DB.prepare("DELETE FROM kroger_auth WHERE household_id = ? AND added_by = ?").bind(household, userId),
  env.DB.prepare("DELETE FROM ai_keys WHERE household_id = ? AND added_by = ?").bind(household, userId),
  env.DB.prepare("DELETE FROM invites WHERE household_id = ?").bind(household),
  env.DB.prepare("DELETE FROM pairing_codes WHERE household_id = ?").bind(household),
];

/** Takes someone out of a household and gives them a new, empty one. */
export async function removeMember(env: Env, household: string, userId: string): Promise<void> {
  const list = await members(env, household);
  if (list.length < 2 || !list.some((m) => m.id === userId)) return;
  const fresh = newId();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO households (id, created_at) VALUES (?, ?)").bind(fresh, Date.now()),
    env.DB.prepare("UPDATE users SET household_id = ? WHERE id = ? AND household_id = ?").bind(fresh, userId, household),
    ...takeBack(env, household, userId),
    // Two people can take each other out at the same moment.
    deleteIfEmpty(env, household),
  ]);
}

/** Deletes a person, and the whole household if they were the last one in it. */
export async function deleteAccount(env: Env, user: User): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
    ...takeBack(env, user.household_id, user.id),
    deleteIfEmpty(env, user.household_id),
  ]);
}
