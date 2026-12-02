# Dollars & Sense: The Game — Public Deployment Package

The complete game from the Muse app (`dollars-sense-the-game-app`),
packaged to run standalone at **play.vjptaxservices.com** on Render.
Gameplay, levels, art, and rules are the game's real code, unchanged.
What this package adds around it: a standalone HTTP server, email
accounts, automatic Stripe coin crediting, policy pages, and deploy
files.

**To go live, follow [DEPLOY.md](./DEPLOY.md) step by step.**

## Layout

| Path | What it is |
|---|---|
| `client/` | The game's real React client (copied from the Muse app). Two small standalone additions: Buy buttons tag Stripe checkout with the player id, and Settings → My Account has email sign-up/sign-in. `client/build.mjs` is the standalone build script (same bundler configuration the game was built with). |
| `server/src/actions.ts`, `schema.ts` | The game's real server actions and schema — **untouched**. |
| `server/src/index.ts` | Standalone server: static client, `POST /actions` dispatch in the protocol the client already speaks, `/auth/*`, `/webhooks/stripe`, `/privacy`, `/terms`, `/healthz`. |
| `server/src/db.ts` | Opens the SQLite database, runs the game's migrations, creates the two standalone tables (`accounts`, `stripe_events`), seeds the shop's three live Stripe links on a fresh database. |
| `server/src/auth.ts` | Email + password accounts (argon2id hashes, signed session tokens). Registering adopts the device's current player profile; signing in returns the account's player key so the wallet follows the player. |
| `server/src/stripe.ts` | Stripe webhook: signature verification, pack identification, idempotent crediting through the game's own `creditCoinPack` action. |
| `drizzle/` | The game's migrations (0001–0025), untouched. |
| `public/` | `privacy.html` and `terms.html`. |
| `scripts/credit.ts` | Owner fallback for hand-crediting a payment the webhook recorded as unmatched: `bun run admin:credit -- --list-unmatched`, then `--email <email> --pack pack100|pack550|pack1200`. |
| `vendor/space-sdk/` | The exact `@hatch/space-sdk` the game was built against, vendored so the package builds anywhere. |
| `Dockerfile`, `render.yaml` | Render deployment (Docker runtime, Starter plan, 1 GB persistent disk for the database). |

## Persistence choice

One **SQLite** file (the game's native store) on a **Render
persistent disk** — `DATABASE_PATH` points at the mount. Why: the
game's data layer is SQLite/Drizzle end to end, so this keeps every
game rule and migration exactly as shipped, survives restarts and
redeploys, and costs ~$0.25/month instead of ~$6 for a separate
Postgres database. The game's write volume (one player's actions at a
time) is well within SQLite's comfort zone. A Postgres port remains
possible later without touching gameplay code — only `db.ts` and the
schema dialect would change.

## Run it locally

```sh
bun install
bun run build
PORT=3000 DATABASE_PATH=./data/game.db \
SESSION_SECRET=any-long-random-string \
STRIPE_WEBHOOK_SECRET=whsec_... \
bun run start
```

Then open http://localhost:3000.

## Environment variables

`PORT` (Render sets it) · `DATABASE_PATH` · `SESSION_SECRET` ·
`STRIPE_WEBHOOK_SECRET` · `STRIPE_SECRET_KEY` (optional fallback).
No secrets live in this package — see DEPLOY.md.
