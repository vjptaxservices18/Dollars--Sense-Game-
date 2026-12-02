// Owner fallback: credit a coin pack by hand.
//
// This is the same manual flow the game launched with, kept for the
// rare Stripe payment that arrives WITHOUT a usable player reference
// (the webhook records those as "unmatched" in the stripe_events
// table). Verify the payment in the Stripe Dashboard first, then run:
//
//   bun run admin:credit -- --list-unmatched
//   bun run admin:credit -- --email player@example.com --pack pack550
//   bun run admin:credit -- --player <playerKey>    --pack pack1200
//
// Crediting goes through the game's own creditCoinPack action, so the
// +50 first-purchase bonus and VJP Rewards tier rules apply exactly
// as they do for automatic credits.

import { Actions } from "../server/src/actions";
import { makeCtx } from "../server/src/ctx";
import { getAccountByEmail } from "../server/src/auth";
import { sqlite } from "../server/src/db";

const args = process.argv.slice(2);
function flag(name: string): string | null {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? null) : null;
}

if (args.includes("--list-unmatched")) {
  const rows = sqlite
    .query(
      "SELECT event_id, session_id, amount_total, status, created_at FROM stripe_events WHERE status = 'unmatched' ORDER BY created_at",
    )
    .all() as Array<Record<string, unknown>>;
  if (rows.length === 0) console.log("No unmatched Stripe payments.");
  for (const r of rows) {
    console.log(
      `${new Date(Number(r.created_at)).toISOString()}  amount=$${(Number(r.amount_total) / 100).toFixed(2)}  session=${r.session_id}  event=${r.event_id}`,
    );
  }
  process.exit(0);
}

const pack = flag("pack");
if (pack !== "pack100" && pack !== "pack550" && pack !== "pack1200") {
  console.error("Usage: --pack pack100|pack550|pack1200 with --email or --player");
  process.exit(1);
}

let playerKey = flag("player");
const email = flag("email");
if (!playerKey && email) {
  const account = getAccountByEmail(email.trim().toLowerCase());
  if (!account) {
    console.error(`No account found for ${email}.`);
    process.exit(1);
  }
  playerKey = account.player_key;
}
if (!playerKey) {
  console.error("Give --email or --player.");
  process.exit(1);
}

const result = await Actions.creditCoinPack.handler(makeCtx(), {
  playerKey,
  packKey: pack,
});
console.log(
  `Credited ${pack} to ${email ?? playerKey}: +${result.packCoins} coins` +
    (result.bonusAwarded ? ` + ${result.bonusAwarded} first-purchase bonus` : "") +
    ` — new balance ${result.balance}.`,
);
