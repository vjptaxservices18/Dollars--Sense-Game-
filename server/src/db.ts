// Standalone database setup for the public deployment of
// Dollars & Sense: The Game.
//
// One SQLite file holds everything: the game's own tables (created by
// the game's untouched Drizzle migrations in ../../drizzle) plus the
// two small public-launch tables below (accounts + processed Stripe
// events), which are standalone-only and created here so the game's
// migration history stays exactly as shipped.
//
// On Render the file lives on a persistent disk (DATABASE_PATH points
// at the mount, e.g. /var/data/game.db) so player accounts and coin
// wallets survive restarts and redeploys.

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const DATABASE_PATH =
  process.env.DATABASE_PATH ?? join(packageRoot, "data", "game.db");

const dir = dirname(DATABASE_PATH);
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

const sqlite = new Database(DATABASE_PATH, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");

export const db = drizzle(sqlite);

// The game's own migrations (0001–0025), applied in order on first boot.
migrate(db, { migrationsFolder: join(packageRoot, "drizzle") });

// ---- Public-launch tables (standalone only) ------------------------------

// One row per registered account. An account ADOPTS the player key the
// player already had on their device when they register, so the
// progress and coins they earned as a guest become their account's.
// Signing in on any device returns this player key, and the client
// switches to it — that is how the wallet follows the player.
sqlite.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  player_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
`);

// One row per Stripe event the webhook has seen. The unique event id
// is the idempotency guard: a redelivered event can never credit a
// wallet twice. status: "credited" | "unmatched" (no usable
// client_reference_id — the owner credits it by hand with
// scripts/credit.ts) | "ignored" (not a completed checkout).
sqlite.exec(`
CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  session_id TEXT,
  player_key TEXT,
  pack_key TEXT,
  amount_total INTEGER,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

// Seed the shop with Vonya's three live Stripe payment links when the
// settings table has none yet (a fresh public database). These links
// are public checkout URLs — not secrets — and stay editable in the
// game's Owner settings, exactly as in the Muse app.
const STRIPE_SEED: Record<string, string> = {
  stripe_pack100: "https://buy.stripe.com/28EbJ36ar3AL9fJ55a9EI01",
  stripe_pack550: "https://buy.stripe.com/8x23cx0Q79Z9dvZ2X29EI02",
  stripe_pack1200: "https://buy.stripe.com/8x2aEZcyP8V5eA3fJO9EI03",
};
const current = sqlite
  .query("SELECT value FROM settings WHERE key = 'stripe_pack100'")
  .get() as { value: string } | null;
if (!current || current.value === "") {
  const overwrite = sqlite.query(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  for (const [k, v] of Object.entries(STRIPE_SEED)) overwrite.run(k, v);
}

export { sqlite };
