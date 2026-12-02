// Email + password accounts for the public game (standalone only).
//
// Design, kept deliberately small:
// - Register: the account adopts the player key the player already has
//   on this device, so guest progress and coins carry into the account.
// - Login: returns the account's player key; the client stores it and
//   plays as that profile on this device — the wallet follows the
//   player across devices.
// - Sessions: stateless signed tokens (HMAC-SHA256 over a small JSON
//   payload) using SESSION_SECRET from the environment. No session
//   table, nothing to leak from the database, 90-day expiry.
// - Passwords: Bun.password (argon2id) hashes — never stored plain.

import { createHmac, timingSafeEqual } from "node:crypto";
import { sqlite } from "./db";

const SESSION_SECRET = process.env.SESSION_SECRET ?? "";
if (!SESSION_SECRET) {
  console.warn(
    "[auth] SESSION_SECRET is not set — account sign-in is disabled until it is.",
  );
}
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface AccountRow {
  id: number;
  email: string;
  password_hash: string;
  player_key: string;
  created_at: number;
}

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 5 || email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function validPlayerKey(raw: unknown): raw is string {
  return typeof raw === "string" && raw.length >= 8 && raw.length <= 64;
}

export function getAccountByEmail(email: string): AccountRow | null {
  return (
    (sqlite.query("SELECT * FROM accounts WHERE email = ?").get(email) as
      | AccountRow
      | undefined) ?? null
  );
}

export function getAccountByPlayerKey(playerKey: string): AccountRow | null {
  return (
    (sqlite
      .query("SELECT * FROM accounts WHERE player_key = ?")
      .get(playerKey) as AccountRow | undefined) ?? null
  );
}

export async function registerAccount(
  rawEmail: unknown,
  rawPassword: unknown,
  rawPlayerKey: unknown,
): Promise<
  | { ok: true; email: string; playerKey: string; token: string }
  | { ok: false; error: string }
> {
  if (!SESSION_SECRET) return { ok: false, error: "Accounts are not enabled yet." };
  const email = normalizeEmail(rawEmail);
  if (!email) return { ok: false, error: "Please enter a valid email address." };
  if (typeof rawPassword !== "string" || rawPassword.length < 8) {
    return { ok: false, error: "Please choose a password of at least 8 characters." };
  }
  if (rawPassword.length > 200) {
    return { ok: false, error: "That password is too long — please pick a shorter one." };
  }
  if (!validPlayerKey(rawPlayerKey)) {
    return { ok: false, error: "Your game profile could not be read — please reload and try again." };
  }
  if (getAccountByEmail(email)) {
    return {
      ok: false,
      error: "That email already has an account — try signing in instead.",
    };
  }
  const existing = getAccountByPlayerKey(rawPlayerKey);
  if (existing) {
    return {
      ok: false,
      error: `This game profile is already linked to ${existing.email}. Sign in with that email, or keep playing as a guest.`,
    };
  }
  const hash = await Bun.password.hash(rawPassword);
  sqlite
    .query(
      "INSERT INTO accounts (email, password_hash, player_key, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(email, hash, rawPlayerKey, Date.now());
  return { ok: true, email, playerKey: rawPlayerKey, token: issueToken(rawPlayerKey) };
}

export async function loginAccount(
  rawEmail: unknown,
  rawPassword: unknown,
): Promise<
  | { ok: true; email: string; playerKey: string; token: string }
  | { ok: false; error: string }
> {
  if (!SESSION_SECRET) return { ok: false, error: "Accounts are not enabled yet." };
  const email = normalizeEmail(rawEmail);
  if (!email || typeof rawPassword !== "string") {
    return { ok: false, error: "Email or password didn't match — please try again." };
  }
  const account = getAccountByEmail(email);
  if (!account) {
    // Spend comparable time so the response doesn't reveal which
    // emails are registered.
    await Bun.password.hash(rawPassword).catch(() => undefined);
    return { ok: false, error: "Email or password didn't match — please try again." };
  }
  const matches = await Bun.password.verify(rawPassword, account.password_hash);
  if (!matches) {
    return { ok: false, error: "Email or password didn't match — please try again." };
  }
  return {
    ok: true,
    email: account.email,
    playerKey: account.player_key,
    token: issueToken(account.player_key),
  };
}

// ---- Signed session tokens ------------------------------------------------

function base64url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function syncHmac(payload: string): string {
  return createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
}

export function issueToken(playerKey: string): string {
  const payload = base64url(
    JSON.stringify({ pk: playerKey, exp: Date.now() + SESSION_TTL_MS }),
  );
  return `${payload}.${syncHmac(payload)}`;
}

export async function verifyToken(token: unknown): Promise<string | null> {
  if (!SESSION_SECRET || typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = syncHmac(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      pk?: unknown;
      exp?: unknown;
    };
    if (typeof data.pk !== "string" || typeof data.exp !== "number") return null;
    if (Date.now() > data.exp) return null;
    return data.pk;
  } catch {
    return null;
  }
}
