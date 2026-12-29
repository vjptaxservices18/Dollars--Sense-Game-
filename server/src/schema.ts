// Drizzle schema for Dollars & Sense: The Game App.
//
// One player profile row per device/player key (the client generates a
// player key once and keeps it; the profile, wallet, unlocks and settings
// all hang off server-side state so progress saves between visits).

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const players = sqliteTable("players", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull().unique(),
  displayName: text("display_name").notNull().default("Player"),
  difficulty: text("difficulty", {
    enum: ["beginner", "intermediate", "advanced"],
  })
    .notNull()
    .default("beginner"),
  // Settings page choices, saved per player so they follow the account:
  // the roadmap car's color and the app's background theme. Basic colors
  // only, picked from swatches in Settings.
  carColor: text("car_color", {
    enum: ["gold", "red", "blue", "green", "purple", "pink"],
  })
    .notNull()
    .default("gold"),
  bgTheme: text("bg_theme", {
    enum: ["midnight", "ocean", "forest", "sunset", "grape", "rose"],
  })
    .notNull()
    .default("midnight"),
  // Optional ZIP code from Settings: when set, the Smart Money
  // Roadmap names its road after the street near the player (a small
  // built-in ZIP-to-street table on the client, with a friendly
  // fallback). Null = no ZIP set; the roadmap looks as it always has.
  zipCode: text("zip_code"),
  // Friends (Dec 10, 2026): the player's personal invite code —
  // minted lazily by getFriendsState, unique across players, and
  // the identity their invite link carries (?invite=<code>). Null
  // until they first open the Friends area. createdViaInvite is 1
  // when this profile joined by accepting a friend's invite gift.
  inviteCode: text("invite_code"),
  createdViaInvite: integer("created_via_invite").notNull().default(0),
  // The player's selected career key from the Level 4 (Bill Buster)
  // cover picker (e.g. "teacher"). Each selectable career carries its
  // own paycheck, and the chosen career sets the run's starting
  // paycheck; the key is shown on the run's paycheck meter. Null = no
  // career picked yet (the cover defaults to the first career). Older
  // free-text values from the typed-career cover are not valid keys
  // and read back as no career chosen.
  career: text("career"),
  coins: integer("coins").notNull().default(0),
  // 1 once the player's first-ever coin pack purchase has been
  // credited (via creditCoinPack, the manual-crediting step run after
  // a Stripe receipt is verified). The first credit also pays the
  // +50 first-purchase bonus coins; the flag is what stops the bonus
  // from ever paying twice and what hides the shop's "First
  // purchase? +50 bonus coins" badge once the purchase is recorded.
  hasPurchased: integer("has_purchased").notNull().default(0),
  // The largest coin pack ever credited to this player ("pack100" |
  // "pack550" | "pack1200"), raised by creditCoinPack whenever a
  // bigger pack lands and never lowered. It sets the VJP Rewards
  // tax-prep discount tier available at claim time: pack100 → $10
  // off, pack550 → $15 off, pack1200 → $20 off. Null = no purchase
  // credited yet.
  topPackKey: text("top_pack_key"),
  level1Best: integer("level1_best").notNull().default(0),
  level1Wins: integer("level1_wins").notNull().default(0),
  level2Best: integer("level2_best").notNull().default(0),
  level2Wins: integer("level2_wins").notNull().default(0),
  level3Best: integer("level3_best").notNull().default(0),
  level3Wins: integer("level3_wins").notNull().default(0),
  level4Best: integer("level4_best").notNull().default(0),
  level4Wins: integer("level4_wins").notNull().default(0),
  level5Best: integer("level5_best").notNull().default(0),
  level5Wins: integer("level5_wins").notNull().default(0),
  level6Best: integer("level6_best").notNull().default(0),
  level6Wins: integer("level6_wins").notNull().default(0),
  level7Best: integer("level7_best").notNull().default(0),
  level7Wins: integer("level7_wins").notNull().default(0),
  level8Best: integer("level8_best").notNull().default(0),
  level8Wins: integer("level8_wins").notNull().default(0),
  // Smart Money Roadmap road trip bonus: +5 wallet coins paid ONCE per
  // level stop, the first time the player finishes that level (the car
  // drives to the next stop and collects a money bag). Flags make
  // replays unable to farm it.
  roadBonusLevel1: integer("road_bonus_level1").notNull().default(0),
  roadBonusLevel2: integer("road_bonus_level2").notNull().default(0),
  roadBonusLevel3: integer("road_bonus_level3").notNull().default(0),
  roadBonusLevel4: integer("road_bonus_level4").notNull().default(0),
  roadBonusLevel5: integer("road_bonus_level5").notNull().default(0),
  roadBonusLevel6: integer("road_bonus_level6").notNull().default(0),
  roadBonusLevel7: integer("road_bonus_level7").notNull().default(0),
  roadBonusLevel8: integer("road_bonus_level8").notNull().default(0),
  // Roadmap unlock celebrations: 1 once the one-time cinematic
  // "new stop unlocked" moment has played for that stop. Stops 2–8
  // only — Stop 1 is open from the start, so it has no unlock moment.
  // Set by markUnlockCelebrationSeen the moment the celebration
  // starts showing, so a reload mid-moment can never replay it.
  unlockSeenLevel2: integer("unlock_seen_level2").notNull().default(0),
  unlockSeenLevel3: integer("unlock_seen_level3").notNull().default(0),
  unlockSeenLevel4: integer("unlock_seen_level4").notNull().default(0),
  unlockSeenLevel5: integer("unlock_seen_level5").notNull().default(0),
  unlockSeenLevel6: integer("unlock_seen_level6").notNull().default(0),
  unlockSeenLevel7: integer("unlock_seen_level7").notNull().default(0),
  unlockSeenLevel8: integer("unlock_seen_level8").notNull().default(0),
  // Vonya's Book Wisdom — the short book tip pop-up after a finished
  // Brain Gym game. wisdomIndex is the rotation cursor (the NEXT tip
  // to show, taken mod the tip count); wisdomPending is the tip index
  // a finished game has issued and is waiting on its "Got it" claim
  // (null = nothing owed, so reopening screens can never re-issue or
  // re-pay); wisdomShown counts pop-ups issued — every 5th carries
  // the one-line Brain Boost shop pointer.
  wisdomIndex: integer("wisdom_index").notNull().default(0),
  wisdomPending: integer("wisdom_pending"),
  wisdomShown: integer("wisdom_shown").notNull().default(0),
  // Brain Gym repeat-play sponsor card — finished-play counts per
  // exercise as a JSON map ({ "memory-match": 2, ... }). When one
  // game's count reaches 4, recordExerciseResult reports the sponsor
  // card as due and resets that game's count to 0, so the card shows
  // exactly once per 4 finished plays of the same game.
  brainPlayCounts: text("brain_play_counts").notNull().default("{}"),
  memoryBestMoves: integer("memory_best_moves"),
  coinDrillBest: integer("coin_drill_best").notNull().default(0),
  // The Vault — savings balance separate from the spendable wallet.
  vaultCoins: integer("vault_coins").notNull().default(0),
  vaultLastAccrual: integer("vault_last_accrual", { mode: "timestamp_ms" }),
  vaultReached250: integer("vault_reached_250").notNull().default(0),
  vaultReached500: integer("vault_reached_500").notNull().default(0),
  vaultReached1000: integer("vault_reached_1000").notNull().default(0),
  hasLegacyBadge: integer("has_legacy_badge").notNull().default(0),
  // Daily return streak — consecutive calendar days (America/Los_Angeles)
  // the player claimed their daily prize. dailyLastClaim is YYYY-MM-DD.
  dailyStreak: integer("daily_streak").notNull().default(0),
  dailyLastClaim: text("daily_last_claim"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const unlocks = sqliteTable("unlocks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  packKey: text("pack_key").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Accessories the player owns (bought with coins, or won as a Vault
// milestone prize). Equipped items dress the hero.
export const playerAccessories = sqliteTable("player_accessories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  accessoryKey: text("accessory_key").notNull(),
  equipped: integer("equipped").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Gifts of giving — dessert gifts (pie / cookie / cake) earned in
// Level 2's Bonus Reward, one row per gift earned. They wait in the
// Vault's "Gifts to Give" section; giving one to another player opens
// when Friends arrives at the public launch (no transfers yet).
export const playerGifts = sqliteTable("player_gifts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  giftKey: text("gift_key", { enum: ["pie", "cookie", "cake"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Car accessories earned in Level 3's Bonus Reward at point marks past
// the goal (Tinted Windows / Gold Rims / Spoiler). One row per accessory
// owned — earning the same one twice changes nothing. They wait in the
// Vault's "Car Accessories" section and dress up the roadmap car.
export const playerCarAccessories = sqliteTable("player_car_accessories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  accessoryKey: text("accessory_key", {
    enum: ["tinted-windows", "gold-rims", "spoiler"],
  }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 3 Vault gap covers: one row per negotiated signing whose
// over-budget gap the player paid out of Vault coins. cover_id is a
// per-run, per-car token the client generates; its uniqueness is what
// makes a retried payment a no-op instead of a double charge.
export const level3VaultCovers = sqliteTable("level3_vault_covers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  coverId: text("cover_id").notNull().unique(),
  coins: integer("coins").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Vault transaction history — one row per movement of coins into or
// out of the Vault: deposits (+), withdrawals (−), weekly growth (+),
// and Level 3 gap payments (−, labeled with the car). The Vault view
// lists them so every coin the balance gained or lost can be traced
// to a labeled entry whose amount matches the balance change exactly.
export const vaultTransactions = sqliteTable("vault_transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  label: text("label").notNull(),
  // Signed coin amount: positive into the Vault, negative out of it.
  amount: integer("amount").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Your Garage — cars the player signed for in Level 3, saved as
// keepsakes with their keys and full receipt totals, so a later level
// can offer a trade-in. run_key is the per-run token from the client;
// its uniqueness makes a retried save a no-op instead of a duplicate
// car. No trade-in mechanic yet — this only records the purchase.
export const playerCars = sqliteTable("player_cars", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runKey: text("run_key").notNull().unique(),
  carKey: text("car_key").notNull(),
  carName: text("car_name").notNull(),
  sticker: integer("sticker").notNull(),
  taxFees: integer("tax_fees").notNull(),
  insurance: integer("insurance").notNull(),
  upkeep: integer("upkeep").notNull(),
  upkeepLabel: text("upkeep_label").notNull(),
  electric: integer("electric").notNull().default(0),
  addonsTotal: integer("addons_total").notNull().default(0),
  downPayment: integer("down_payment").notNull().default(0),
  loanRate: real("loan_rate"),
  interest: integer("interest").notNull().default(0),
  // The negotiated loan's monthly payment (whole dollars, 60 months),
  // computed by the client from the same amortization as the interest
  // so the Garage record agrees with the receipt. 0 on cash signings
  // and on cars saved before this column existed.
  monthlyPayment: integer("monthly_payment").notNull().default(0),
  vaultCoinsPaid: integer("vault_coins_paid").notNull().default(0),
  finalTotal: integer("final_total").notNull(),
  points: integer("points").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 4 run claims — one row per Bill Buster run, keyed by the
// per-run token the client generates at the start of the week. The
// win-bank payment and the run's final payment each land at most
// once per run: a retried or replayed recordLevel4Result call with
// the same runId sees the flags and pays nothing again, so a
// duplicate win claim is refused instead of double-paying.
export const level4RunClaims = sqliteTable("level4_run_claims", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runId: text("run_id").notNull().unique(),
  winPaid: integer("win_paid").notNull().default(0),
  finalPaid: integer("final_paid").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 5 run claims — one row per Temptation Trip run, keyed by the
// per-run token the client generates when the weekend starts. The
// win-bank payment and the run's final payment each land at most
// once per run: a retried or replayed recordLevel5Result call with
// the same runId sees the flags and pays nothing again, so a
// duplicate win claim is refused instead of double-paying.
export const level5RunClaims = sqliteTable("level5_run_claims", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runId: text("run_id").notNull().unique(),
  winPaid: integer("win_paid").notNull().default(0),
  finalPaid: integer("final_paid").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 6 run claims — one row per House Hunt run, keyed by the
// per-run token the client generates when the hunt starts. The
// win-bank payment and the run's final payment each land at most
// once per run: a retried or replayed recordLevel6Result call with
// the same runId sees the flags and pays nothing again, so a
// duplicate win claim is refused instead of double-paying.
export const level6RunClaims = sqliteTable("level6_run_claims", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runId: text("run_id").notNull().unique(),
  winPaid: integer("win_paid").notNull().default(0),
  finalPaid: integer("final_paid").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 6 Vault gap covers: one row per signing whose over-budget
// gap the player paid out of Vault coins. cover_id is a per-run,
// per-house token the client generates; its uniqueness is what
// makes a retried payment a no-op instead of a double charge.
export const level6VaultCovers = sqliteTable("level6_vault_covers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  coverId: text("cover_id").notNull().unique(),
  coins: integer("coins").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Your Home — the house the player signed for in Level 6, saved as
// a keepsake with its keys and full receipt totals, so a later
// level can offer a trade-in. run_key is the per-run token from
// the client; its uniqueness makes a retried save a no-op instead
// of a duplicate home. No trade-in mechanic yet — this only
// records the purchase.
export const playerHouses = sqliteTable("player_houses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runKey: text("run_key").notNull().unique(),
  houseKey: text("house_key").notNull(),
  houseName: text("house_name").notNull(),
  listPrice: integer("list_price").notNull(),
  price: integer("price").notNull(),
  downPayment: integer("down_payment").notNull(),
  closingCosts: integer("closing_costs").notNull(),
  monthlyPayment: integer("monthly_payment").notNull(),
  addonsTotal: integer("addons_total").notNull().default(0),
  vaultCoinsPaid: integer("vault_coins_paid").notNull().default(0),
  trueCost: integer("true_cost").notNull(),
  points: integer("points").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 7 run claims — one row per Credit Comeback run, keyed by the
// per-run token the client generates when the run starts. The
// win-bank payment and the run's final payment each land at most
// once per run: a retried or replayed recordLevel7Result call with
// the same runId sees the flags and pays nothing again, so a
// duplicate win claim is refused instead of double-paying.
export const level7RunClaims = sqliteTable("level7_run_claims", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runId: text("run_id").notNull().unique(),
  winPaid: integer("win_paid").notNull().default(0),
  finalPaid: integer("final_paid").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Level 8 run claims — one row per Grow Your Money run, keyed by the
// per-run token the client generates when the run starts. The
// win-bank payment and the run's final payment each land at most
// once per run: a retried or replayed recordLevel8Result call with
// the same runId sees the flags and pays nothing again, so a
// duplicate win claim is refused instead of double-paying.
export const level8RunClaims = sqliteTable("level8_run_claims", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  runId: text("run_id").notNull().unique(),
  winPaid: integer("win_paid").notNull().default(0),
  finalPaid: integer("final_paid").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// VJP Rewards — the real-world reward a player unlocks by buying
// ANY coin package (even the $1.99 one; the players.has_purchased
// flag records it): ONE code per player per tax season,
// claimed once, for the player's choice of a tax-prep discount, a
// "Free consultation", "$10 off bookkeeping services", or "$10 off
// business formation" at VJP Tax & Financial Services. The tax-prep
// discount is tiered by the largest pack purchased (players.top_pack_key):
// $1.99 pack → $10 off, $4.99 → $15 off, $9.99 → $20 off, locked in
// on the claim row at claim time. Claiming does
// not spend any coins — the purchase unlocks it. The
// unique player_key is what makes a second claim return the saved
// code instead of minting another; the code itself is unique so the
// office can look a presented code up to exactly one player.
export const vjpRewards = sqliteTable("vjp_rewards", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull().unique(),
  rewardKey: text("reward_key", {
    enum: [
      "tax-10-off",
      "free-consultation",
      "bookkeeping-10-off",
      "business-formation-10-off",
    ],
  }).notNull(),
  // For a tax-discount claim, the dollar amount locked in at claim
  // time from the player's largest purchased pack tier (10 / 15 /
  // 20). Null for a free-consultation claim, and for discount codes
  // claimed before tiers existed (those were worth the flat $10).
  discount: integer("discount"),
  code: text("code").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// New-levels notify list — one row per player who asked to be
// emailed when the next Smart Money Roadmap levels drop (January
// 2027). The unique player_key makes re-submitting an update of the
// saved email instead of a second signup. This is the list the
// owner emails at launch, so it is stored durably and retrievable.
export const notifySignups = sqliteTable("notify_signups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull().unique(),
  email: text("email").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Vonya power-ups owned by the player — consumable boosts bought
// with wallet coins in the Coin Shop (Coin Magnet, Fee Shield,
// Slow-Mo, Second Chance). One row per (player, power-up) with a
// quantity: buying adds 1, arming one for a level run (or spending
// a Second Chance on a fail screen) subtracts 1. The unique pair is
// what keeps the count honest under retries.
export const playerPowerups = sqliteTable("player_powerups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerKey: text("player_key").notNull(),
  powerupKey: text("powerup_key").notNull(),
  quantity: integer("quantity").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Friend coin gifts (Dec 10, 2026) — one row per gift a player
// sends from the Friends area. Sending deducts the coins from the
// sender's Vault at send time; the row then sits "pending" against
// the sender's personal invite code until a BRAND-NEW player opens
// the invite link and accepts — at which point every pending row
// for that sender flips to "accepted" with the friend's key, the
// summed coins land in the friend's wallet, and the sender earns
// the one-time +25 acceptance bonus. A gift still unaccepted
// after 30 days flips to "expired" instead: the held coins
// return to the sender's Vault (with a history entry) and the
// gift can never be accepted afterward. Expiry is checked lazily
// wherever pending gifts are read or sent — no background job.
// (The status column is plain text in SQLite, so the new enum
// value needs no migration.)
export const friendGifts = sqliteTable("friend_gifts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  senderKey: text("sender_key").notNull(),
  giftCoins: integer("gift_coins").notNull(),
  status: text("status", { enum: ["pending", "accepted", "expired"] })
    .notNull()
    .default("pending"),
  friendKey: text("friend_key"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
});

// Friendships — one row per linked pair, created when an invite
// gift is accepted. player_a / player_b are stored in canonical
// (sorted) order so the pair is unique either way around; the
// unique index is what makes a second link between the same two
// players a no-op. Friends are the only players who can send each
// other preset cheers.
export const friendships = sqliteTable("friendships", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerA: text("player_a").notNull(),
  playerB: text("player_b").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Friend cheers — preset-only encouragement between linked friends.
// cheer_key is one of the server's fixed catalog keys (the request
// schema accepts nothing else), so no free text can ever be stored
// or shown: the words a friend sees always come from the catalog.
export const friendCheers = sqliteTable("friend_cheers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fromKey: text("from_key").notNull(),
  toKey: text("to_key").notNull(),
  cheerKey: text("cheer_key").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---- Fundraisers (Dec 28, 2026) -------------------------------------------
// Organizations (nonprofits, schools, community organizations — never
// individuals) apply inside the Vault's Fundraiser section. Vonya
// approves or declines each application; approval mints the org's
// special link slug plus a private dashboard token and starts a
// 10-day window. Purchases and "Just Give" contributions made through
// the org's link are recorded as fundraiser_purchases, and the org
// earns 50% of the sale price. Payout (bank transfer / check /
// Zelle — business accounts only, name matching the organization)
// happens 5–7 business days after the fundraiser ends.

// One row per application. status: "pending" until Vonya decides,
// then "approved" (slug + dashboard_token set, activated_at /
// expires_at bound the 10-day window) or "declined".
export const fundraiserApplications = sqliteTable("fundraiser_applications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orgName: text("org_name").notNull(),
  orgType: text("org_type").notNull(), // "nonprofit" | "school" | "other"
  ein: text("ein"),
  contactName: text("contact_name").notNull(),
  email: text("email").notNull(),
  phone: text("phone"),
  payoutMethod: text("payout_method").notNull(), // "bank" | "check" | "zelle"
  payoutDetail: text("payout_detail"),
  agreesTerms: integer("agrees_terms").notNull().default(0),
  // 1 when the applicant confirmed the eligibility rule (Vonya,
  // Dec 29, 2026): the organization has been in service for at
  // least 3 years. The submit action refuses the application
  // without this confirmation.
  confirmsThreeYears: integer("confirms_three_years").notNull().default(0),
  // 1 when the applicant confirmed the eligibility exclusions
  // (Vonya, Dec 29, 2026): the organization is not a sole
  // proprietorship, and its annual revenue is $1,000,000 or less (schools and school districts exempt from the revenue limit).
  // The submit action refuses the application without this
  // confirmation.
  confirmsEligibility: integer("confirms_eligibility").notNull().default(0),
  // 1 once Vonya has the org's completed Form W-9 on file. This
  // fundraiser pays out real money, so the payout is released only
  // once the W-9 is in — she flips this in the admin panel when the
  // signed form arrives (the welcome email asks the org for it).
  w9OnFile: integer("w9_on_file").notNull().default(0),
  // 1 once the signed Coins for a Cause agreement is back from the
  // organization (Vonya, Dec 29, 2026). California's commercial
  // co-venturer rule requires a written contract signed by two
  // officers of the charity BEFORE any public promotion, so the
  // approve action refuses until she checks this in the admin
  // panel — approval is what makes the org's page/link public.
  agreementSigned: integer("agreement_signed").notNull().default(0),
  // 1 once Vonya has verified the organization is a real charity
  // in good standing (Vonya, Dec 29, 2026): checked in the IRS Tax
  // Exempt Organization Search (EIN matches, status not revoked)
  // and the California Attorney General's charity registry (not on
  // the "may not operate" list). Approval refuses until she checks
  // this in the admin panel, alongside the signed agreement.
  verifiedGoodStanding: integer("verified_good_standing").notNull().default(0),
  status: text("status").notNull().default("pending"),
  slug: text("slug").unique(),
  dashboardToken: text("dashboard_token").unique(),
  activatedAt: integer("activated_at"),
  expiresAt: integer("expires_at"),
  applicantPlayerKey: text("applicant_player_key").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One row per (organization, player) who opened the org's link —
// the "players joined through their link" count on the dashboard.
// share_count is this player's pass-it-on shares of the org link.
export const fundraiserVisits = sqliteTable("fundraiser_visits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orgId: integer("org_id").notNull(),
  playerKey: text("player_key").notNull(),
  shareCount: integer("share_count").notNull().default(0),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One row per fundraiser checkout the game started: created when a
// supporter taps Buy / Just Give on an org's page, carrying their
// optional name and message, and completed by the Stripe webhook
// when the payment lands. The token rides in the checkout's
// client_reference_id so the webhook can match payment → intent.
export const fundraiserCheckouts = sqliteTable("fundraiser_checkouts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  token: text("token").notNull().unique(),
  orgId: integer("org_id").notNull(),
  playerKey: text("player_key").notNull(),
  kind: text("kind").notNull(), // "pack" | "give"
  packKey: text("pack_key"),
  gift: integer("gift").notNull().default(0),
  giftToken: text("gift_token"),
  supporterName: text("supporter_name"),
  message: text("message"),
  status: text("status").notNull().default("pending"), // "pending" | "completed"
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});

// One row per completed fundraiser payment (pack purchase or Just
// Give contribution), written by the Stripe webhook. amount_cents is
// what Stripe actually collected; org_earnings_cents is the org's
// 50% share of the sale price. supporter_name / message are the
// supporter's optional words, shown on the org's dashboard and its
// supporter wall (blank = anonymous).
export const fundraiserPurchases = sqliteTable("fundraiser_purchases", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orgId: integer("org_id").notNull(),
  playerKey: text("player_key"),
  checkoutToken: text("checkout_token"),
  stripeEventId: text("stripe_event_id").unique(),
  kind: text("kind").notNull(), // "pack" | "give"
  packKey: text("pack_key"),
  coins: integer("coins").notNull().default(0),
  amountCents: integer("amount_cents").notNull(),
  orgEarningsCents: integer("org_earnings_cents").notNull(),
  supporterName: text("supporter_name"),
  message: text("message"),
  giftToken: text("gift_token"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Gift-the-coins: a fundraiser pack bought as a gift creates one of
// these. It starts "awaiting-payment"; the Stripe webhook flips it
// to "claimable" when the payment lands (the buyer shares the gift
// link any time — the friend just sees "waiting for payment" until
// then); the friend who opens the link and claims flips it to
// "claimed" and the coins land in their wallet, exactly once.
export const fundraiserGifts = sqliteTable("fundraiser_gifts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  token: text("token").notNull().unique(),
  orgId: integer("org_id").notNull(),
  buyerKey: text("buyer_key").notNull(),
  packKey: text("pack_key").notNull(),
  coins: integer("coins").notNull(),
  status: text("status").notNull().default("awaiting-payment"),
  claimerKey: text("claimer_key"),
  checkoutToken: text("checkout_token"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
});

// One row per automated fundraiser email the game has tried to
// send: kind "welcome" (on approval, with the org's links) or
// "ended" (the closing summary when the 10 days run out). The
// UNIQUE (org_id, kind) index is the exactly-once guard — the row
// is claimed (status "sending") BEFORE the provider is called, so
// the lazy checks, the periodic sweep, and a re-approval can never
// send the same email twice. status ends "sent" or "failed" (with
// the provider's error kept for the admin view); a failed row is
// NOT retried automatically — Vonya sees it in the admin panel and
// can send the links by hand. Rows only exist when email is
// configured (EMAIL_API_KEY + EMAIL_FROM); with no configuration
// nothing is recorded and nothing is sent.
export const fundraiserEmails = sqliteTable("fundraiser_emails", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orgId: integer("org_id").notNull(),
  kind: text("kind").notNull(), // "welcome" | "ended"
  recipient: text("recipient").notNull(),
  subject: text("subject").notNull(),
  status: text("status").notNull().default("sending"), // "sending" | "sent" | "failed"
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
});

// Staff access (Vonya, Dec 29, 2026): a LIMITED role for fundraiser
// support, separate from Vonya's full owner access. She creates one
// row per helper (her intern Sofia is the first) from the fundraiser
// admin panel; the row's high-entropy token is that person's
// personal staff link (?staff=<token>). A staff link opens ONLY the
// fundraiser support panel: read the applications list, flip the
// three paperwork checkboxes (W-9 on file, agreement signed,
// verified in good standing), and open/print payout statements.
// Staff can NOT approve or decline (that stays with Vonya), and the
// token unlocks nothing else — no Owner settings, no Stripe links,
// no admin code. Revoking sets revoked_at and kills the link
// immediately; last_used_at records when the link was last used.
export const staffAccess = sqliteTable("staff_access", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  token: text("token").notNull().unique(),
  role: text("role").notNull().default("fundraiser_support"), // only role today
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
});

// Owner-editable settings (Stripe payment links, pack prices). One row per
// key; seeded with starter defaults on first read.
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
