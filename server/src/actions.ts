// Actions for Dollars & Sense: The Game App.
//
// Server-side game state: one player profile per player key (coin wallet,
// level progress, best scores), brain-pack unlocks, and owner-editable shop
// settings (Stripe payment links + pack prices). Coin awards are computed
// here from validated results so the wallet can't be inflated by the client
// beyond the game's real reward schedule.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
  GOOGLE_REVIEW_LINK_DEFAULT,
  emailConfigured,
  getFundraiserEmailLog,
  listFundraiserEmails,
  sendFundraiserEndedEmail,
  sendFundraiserStaffInviteEmail,
  sendFundraiserWelcomeEmail,
  staffInviteUrl,
} from "./email";

// ---- Shared catalog -------------------------------------------------------

export const COIN_PACKS = [
  { key: "pack100", coins: 100 },
  { key: "pack550", coins: 550 },
  { key: "pack1200", coins: 1200 },
] as const;

export const BRAIN_PACKS = [
  {
    key: "memory-plus",
    name: "Memory Plus Pack",
    blurb: "A bigger 12-pair Money Match board plus the Sequence Recall trainer.",
  },
  {
    key: "money-math-pro",
    name: "Money Math Pro Pack",
    blurb: "Timed Coin Counter rounds, bigger amounts, and the Make-Change Challenge.",
  },
] as const;

// ---- Coin Shop expansion catalogs (Dec 10, 2026) ---------------------------
// Prices for the power-ups and the Pro+ Brain Gym packs live HERE, in
// one place, so they're easy to retune: they're plain constants, not
// owner settings. (The original two Brain Gym packs above keep their
// owner-editable settings costs.)

// Vonya power-ups — consumables bought with VAULT coins in the Coin
// Shop, held in the player's inventory (player_powerups), and armed
// for a single level run from the level's start screen. Second
// Chance is spent from a level's fail screen instead.
export const POWERUPS = [
  {
    key: "coin-magnet",
    name: "Coin Magnet",
    blurb: "For one level run, coins and money drift toward Vonya — easier catches, less chasing.",
    cost: 150,
  },
  {
    key: "fee-shield",
    name: "Fee Shield",
    blurb: "For one level run, blocks the first red fee that would have cost you — no lost points, no strike.",
    cost: 100,
  },
  {
    key: "slow-mo",
    name: "Slow-Mo",
    blurb: "For one level run, tap the Slow-Mo button mid-run and everything falling slows down for about 10 seconds.",
    cost: 120,
  },
  {
    key: "second-chance",
    name: "Second Chance",
    blurb: "Keep it in your pocket: after a run ends in Game Over, spend it to play that level again on the spot. Coins you already banked stay banked.",
    cost: 200,
  },
] as const;

export type PowerupKey = (typeof POWERUPS)[number]["key"];

export const POWERUP_KEYS = POWERUPS.map((p) => p.key) as unknown as [
  PowerupKey,
  ...PowerupKey[],
];

// Brain Gym Pro+ packs — permanent unlocks (rows in the same
// `unlocks` table as the original packs), bought with VAULT coins.
export const BRAIN_GYM_PACKS = [
  {
    key: "money-math-pro-plus",
    name: "Money Math Pro+",
    blurb: "Extra rounds for the Coin Counter Pro drill: 12 rounds on one clock instead of 8, with the same 3 coins per correct answer.",
    cost: 300,
  },
  {
    key: "matching-pro",
    name: "Matching Pro",
    blurb: "A harder 12-pair matching board of advanced money words — Interest, Mortgage, Compound, and friends.",
    cost: 250,
  },
  {
    key: "timed-challenge",
    name: "Timed Challenge",
    blurb: "Money Match against the clock: clear all 8 pairs before the timer runs out.",
    cost: 250,
  },
] as const;

// ---- Vonya's Book Wisdom (Dec 10, 2026) ------------------------------------
// One short tip from "Dollars & Sense" pops up after every finished
// Brain Gym game; tapping "Got it" pays +2 wallet coins (claimWisdom-
// Bonus). The owner asked for SHORT and SIMPLE — plain words, one
// idea, roughly 15 words or fewer each. Tips rotate in order off the
// player's saved cursor, so nobody sees the same one twice in a row.
export const BOOK_WISDOM_TIPS = [
  "Tell your money where to go, or it will leave on its own.",
  "Save a little from every paycheck, even five dollars.",
  "A budget is not a punishment. It is a plan.",
  "Needs first. Wants second. That order protects you.",
  "An emergency fund turns a crisis into a small problem.",
  "Start saving today. Small steps beat big someday plans.",
  "Pay yourself first, before you pay anyone else.",
  "Credit is borrowed money. It always wants to be repaid.",
  "Pay more than the minimum, or interest eats your money.",
  "A late fee is paying extra for the same thing.",
  "Check your credit report. Mistakes cost you money.",
  "Keep old credit cards open. Age helps your score.",
  "File your taxes on time, even if money is tight.",
  "Keep your tax papers together all year. Future you says thanks.",
  "Money you do not touch can grow while you sleep.",
  "Investing is planting seeds. Time helps them grow.",
  "Do not spend tomorrow's money today.",
  "If a deal rushes you, slow down. Real help answers questions.",
  "Know your true cost, not just the monthly payment.",
  "Write your money goal down. Goals on paper get done.",
  "A legacy is built one honest money talk at a time.",
] as const;

// The Brain Boost shelf's bonus: every purchase through that section
// credits the base pack's coins PLUS this many bonus coins.
export const BRAIN_BOOST_BONUS_COINS = 50;

// ---- Fundraisers (Dec 28, 2026) --------------------------------------------
// Organizations (nonprofits, schools, community organizations —
// never individuals) apply in the Vault; Vonya approves; the org
// gets a special link for a 10-day fundraiser and earns 50% of
// every purchase and "Just Give" contribution made through it. Payout
// 5–7 business days after the fundraiser ends, by the method the
// org chose (bank transfer / check / Zelle — business accounts
// only, in the organization's name).

// The fundraiser-only coin packs. The regular shop packs
// ($1.99 / $4.99 / $9.99) are untouched and never count toward a
// fundraiser; these are sold only through an organization's link.
export const FUND_PACKS = [
  { key: "fund1200", coins: 1200, priceCents: 999 },
  { key: "fund2750", coins: 2750, priceCents: 1999 },
  { key: "fund7500", coins: 7500, priceCents: 5000 },
] as const;

export type FundPackKey = (typeof FUND_PACKS)[number]["key"];

export const FUND_PACK_KEYS = FUND_PACKS.map((p) => p.key) as unknown as [
  FundPackKey,
  ...FundPackKey[],
];

// The organization's share of every fundraiser sale: 50% of the
// sale price (Vonya's decision, Dec 28, 2026 — "as it is for
// financial literacy"). VJP covers the Stripe fee out of its half.
export const FUND_ORG_SHARE = 0.5;

// How long an approved organization's link stays live.
export const FUND_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;

// ---- Friends (Dec 10, 2026) -----------------------------------------------
// Invite a friend, gift them coins, earn on acceptance — plus preset
// cheers between linked friends (the safe stand-in for live chat:
// the request schema takes a catalog key only, never free text).

// The gift sizes a player can send from the Friends area, paid out
// of their VAULT balance and held as pending until accepted.
export const FRIEND_GIFT_AMOUNTS = [25, 50, 100] as const;

// What the SENDER earns the moment a new friend accepts their gift:
// +25 wallet coins, paid once per invited friend, only on
// acceptance — never on sending.
export const FRIEND_ACCEPT_BONUS = 25;

// How long a sent gift waits for a friend to accept it. A gift
// still unaccepted after 30 days expires and the held coins
// return to the sender's Vault (owner's decision, Dec 10, 2026).
export const FRIEND_GIFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// The preset cheers. Short, in the owner's voice; the client renders
// exactly these strings and the send action accepts only these keys.
export const CHEERS = [
  { key: "you-got-this", text: "You got this! 💪" },
  { key: "great-job", text: "Great job! 🎉" },
  { key: "save-together", text: "Let's save together! 💰" },
  { key: "proud-of-you", text: "Proud of you! 💚" },
  { key: "keep-going", text: "Keep going — your future self says thanks! 🌟" },
  { key: "money-star", text: "You're a money star! ⭐" },
] as const;

export type CheerKey = (typeof CHEERS)[number]["key"];

export const CHEER_KEYS = CHEERS.map((c) => c.key) as unknown as [
  CheerKey,
  ...CheerKey[],
];

export function cheerText(key: string): string {
  return CHEERS.find((c) => c.key === key)?.text ?? "💛";
}

// Simple anti-spam sanity for cheers: at most this many sent by one
// player in a rolling hour. Generous for real friends, a hard stop
// for a runaway loop.
export const CHEER_HOURLY_CAP = 30;

export type BrainGymPackKey = (typeof BRAIN_GYM_PACKS)[number]["key"];

export const BRAIN_GYM_PACK_KEYS = BRAIN_GYM_PACKS.map((p) => p.key) as unknown as [
  BrainGymPackKey,
  ...BrainGymPackKey[],
];

export const ACCESSORIES = [
  { key: "cool-sunglasses", name: "Cool Sunglasses", cost: 75, blurb: "Classic dark shades for a cool-headed saver." },
  { key: "trendy-cap", name: "Trendy Cap", cost: 100, blurb: "A sporty cap for everyday money moves." },
  { key: "gold-necklace", name: "Gold $ Necklace", cost: 150, blurb: "A gold chain with a dollar-sign pendant." },
  { key: "sparkle-trail", name: "Sparkle Coin Trail", cost: 200, blurb: "Sparkles trail behind Vonya as she plays." },
  { key: "golden-crown", name: "Golden Crown", cost: 500, blurb: "For savers who rule their money." },
  { key: "money-bag", name: "Money Bag", cost: 300, blurb: "Worth every coin — a helper in every level." },
  { key: "gold-star-shades", name: "Gold Star Shades", cost: 0, blurb: "Exclusive star shades — only won by saving 500 in the Vault." },
] as const;

export type AccessoryKey = (typeof ACCESSORIES)[number]["key"];

// ---- Level 4 careers ------------------------------------------------------
// Selectable careers for Bill Buster: each career carries its own
// paycheck (in cents), and the chosen career SETS the run's starting
// paycheck on every difficulty. The stored `career` value is the
// career key. The lowest paycheck ($2,400) still covers every
// difficulty's must-pay bills plus the $35 credit-card minimum:
// Beginner $1,926 + $35 = $1,961 (leaves $439), Intermediate
// $2,126 + $35 = $2,161 (leaves $239), Advanced $2,172 + $35 =
// $2,207 (leaves $193 — the tightest case).
export const CAREERS = [
  { key: "barista", name: "Barista", paycheck: 240000 },
  { key: "retail-associate", name: "Retail Associate", paycheck: 250000 },
  { key: "office-administrator", name: "Office Administrator", paycheck: 300000 },
  { key: "teacher", name: "Teacher", paycheck: 320000 },
  { key: "truck-driver", name: "Truck Driver", paycheck: 340000 },
  { key: "ap-mechanic", name: "A&P Mechanic", paycheck: 360000 },
  { key: "electrician", name: "Electrician", paycheck: 370000 },
  { key: "nurse", name: "Nurse", paycheck: 390000 },
  { key: "small-business-owner", name: "Small Business Owner", paycheck: 420000 },
  { key: "software-developer", name: "Software Developer", paycheck: 460000 },
] as const;

export type CareerKey = (typeof CAREERS)[number]["key"];

export const CAREER_KEYS = CAREERS.map((c) => c.key) as unknown as [
  CareerKey,
  ...CareerKey[],
];

export function isCareerKey(value: string | null): value is CareerKey {
  return value != null && (CAREER_KEYS as readonly string[]).includes(value);
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// ---- Daily streak prizes --------------------------------------------------
// Come back every day, collect a prize. Prizes cycle every 7 days:
// Day 1 = 10, 2 = 15, 3 = 20, 4 = 25, 5 = 30, 6 = 40, 7 = 50, then the
// cycle repeats at Day 1 values while the streak count keeps growing.
// Missing a calendar day resets the streak to Day 1. Days are counted
// in America/Los_Angeles (the game's home timezone).
export const DAILY_PRIZES = [10, 15, 20, 25, 30, 40, 50] as const;

function laDateString(d: Date): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function todayLA(): string {
  return laDateString(new Date());
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y = 1970, m = 1, dd = 1] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, dd));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function dailyInfoFor(player: { dailyStreak: number; dailyLastClaim: string | null }) {
  const today = todayLA();
  const yesterday = shiftDateStr(today, -1);
  const last = player.dailyLastClaim;
  const canClaim = last !== today;
  // Effective streak: still alive if the last claim was today or yesterday.
  const alive = last === today || last === yesterday;
  const effectiveStreak = alive ? player.dailyStreak : 0;
  // dailyNext* always describe the NEXT claim: today's if it's still
  // claimable, tomorrow's (streak + 1) once today's is collected.
  const nextStreak = canClaim ? (last === yesterday ? player.dailyStreak + 1 : 1) : player.dailyStreak + 1;
  const cycleDay = ((Math.max(1, nextStreak) - 1) % 7) + 1;
  const nextPrize = DAILY_PRIZES[cycleDay - 1] ?? 10;
  return {
    dailyStreak: effectiveStreak,
    dailyCanClaim: canClaim,
    dailyCycleDay: cycleDay,
    dailyNextPrize: nextPrize,
    dailyNextStreak: nextStreak,
  };
}

const SETTING_DEFAULTS: Record<string, string> = {
  stripe_pack100: "",
  stripe_pack550: "",
  stripe_pack1200: "",
  price_pack100: "1.99",
  price_pack550: "4.99",
  price_pack1200: "9.99",
  cost_memory_plus: "150",
  cost_money_math_pro: "250",
  cost_memory_plus_round: "10",
  cost_money_math_pro_round: "10",
  // Pay It Forward: the Coin Shop's give-back section buys through
  // its own Stripe link so workshop funding can be tracked (and
  // priced) separately from the regular packs. PLACEHOLDER DEFAULT:
  // until Vonya creates a dedicated Pay It Forward product in
  // Stripe, this points at the existing 550-coin pack link — the
  // buyer gets that pack's 550 coins as a thank-you, credited by the
  // same webhook path as any pack purchase. She can paste a
  // dedicated link in Owner settings any time.
  pay_it_forward_link: "https://buy.stripe.com/8x23cx0Q79Z9dvZ2X29EI02",
  // Brain Boost: the Coin Shop's Brain Gym shelf buys through its
  // own Stripe link, and the webhook adds +50 bonus coins to any
  // pack bought through it (the client marks the checkout with a
  // ":bb" suffix on the client_reference_id). PLACEHOLDER DEFAULT:
  // until Vonya creates a dedicated Brain Boost product in Stripe,
  // this points at the existing 100-coin pack link — a purchase
  // credits 100 + 50 bonus = 150 coins. She can paste a dedicated
  // link in Owner settings any time.
  brain_boost_link: "https://buy.stripe.com/28EbJ36ar3AL9fJ55a9EI01",
  // Fundraiser Stripe links (Dec 28, 2026). PLACEHOLDER DEFAULT for
  // the $9.99 fundraiser pack: it points at the existing 1,200-coin
  // pack link, which works today because fundraiser attribution
  // rides in the checkout's client_reference_id marker, not in
  // which link was used. The $19.99 / $50 / Just Give links have no
  // existing match — they stay blank (the org page shows "Checkout
  // opening soon" for them) until Vonya creates those products in
  // Stripe and pastes the links here. The Just Give link must be a
  // Stripe payment link with customer-set pricing (the supporter
  // types their own amount on Stripe's page).
  fundraiser_link_999: "https://buy.stripe.com/8x2aEZcyP8V5eA3fJO9EI03",
  fundraiser_link_1999: "",
  fundraiser_link_5000: "",
  fundraiser_link_give: "",
  // The code Vonya types to open the fundraiser admin view (approve
  // / decline applications). Blank = the admin view stays closed
  // until she sets one here. Stored like every other owner setting.
  fundraiser_admin_code: "",
  // Vonya's Google review link (Dec 29, 2026). Defaults to her
  // official g.page review link so the review asks — in the
  // fundraiser-ended email, on the org dashboard's ended state,
  // and as a small line in the Vault — work immediately. She can
  // replace it in Owner settings; clearing it hides the asks.
  google_review_link: GOOGLE_REVIEW_LINK_DEFAULT,
};

// ---- Helpers --------------------------------------------------------------

type Db = ReturnType<Ctx["db"]>;

async function ensureSettings(db: Db) {
  const rows = await db.select().from(schema.settings);
  const have = new Map(rows.map((r) => [r.key, r.value]));
  const missing = Object.entries(SETTING_DEFAULTS).filter(([k]) => !have.has(k));
  if (missing.length > 0) {
    await db
      .insert(schema.settings)
      .values(missing.map(([key, value]) => ({ key, value })));
    for (const [k, v] of missing) have.set(k, v);
  }
  return have;
}

async function getOrCreatePlayer(db: Db, playerKey: string) {
  // Insert-or-ignore then read back: safe even if two first visits race.
  await db
    .insert(schema.players)
    .values({ playerKey })
    .onConflictDoNothing({ target: schema.players.playerKey });
  const rows = await db
    .select()
    .from(schema.players)
    .where(eq(schema.players.playerKey, playerKey))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("getOrCreatePlayer: player row missing after insert");
  return row;
}

async function getAccessories(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.playerAccessories)
    .where(eq(schema.playerAccessories.playerKey, playerKey));
  return rows.map((r) => ({ key: r.accessoryKey, equipped: r.equipped === 1 }));
}

// Awards any Vault milestone prizes the current vault balance has earned
// but not yet claimed. Each prize is earned ONCE (flag columns), so
// deposit/withdraw cycling can never re-farm them. Returns prize keys
// earned by this call: "milestone-250" | "milestone-500" | "milestone-1000".
async function awardMilestones(
  db: Db,
  playerKey: string,
): Promise<string[]> {
  const rows = await db
    .select()
    .from(schema.players)
    .where(eq(schema.players.playerKey, playerKey))
    .limit(1);
  const p = rows[0];
  if (!p) return [];
  const prizes: string[] = [];
  const vault = p.vaultCoins;
  if (vault >= 250 && p.vaultReached250 === 0) {
    await db
      .update(schema.players)
      .set({
        vaultReached250: 1,
        coins: sql`${schema.players.coins} + 25`,
        updatedAt: new Date(),
      })
      .where(eq(schema.players.playerKey, playerKey));
    prizes.push("milestone-250");
  }
  if (vault >= 500 && p.vaultReached500 === 0) {
    await db
      .update(schema.players)
      .set({ vaultReached500: 1, updatedAt: new Date() })
      .where(eq(schema.players.playerKey, playerKey));
    await db
      .insert(schema.playerAccessories)
      .values({ playerKey, accessoryKey: "gold-star-shades" })
      .onConflictDoNothing();
    prizes.push("milestone-500");
  }
  if (vault >= 1000 && p.vaultReached1000 === 0) {
    await db
      .update(schema.players)
      .set({
        vaultReached1000: 1,
        hasLegacyBadge: 1,
        coins: sql`${schema.players.coins} + 150`,
        updatedAt: new Date(),
      })
      .where(eq(schema.players.playerKey, playerKey));
    prizes.push("milestone-1000");
  }
  return prizes;
}

// Credits 5% Vault growth for each full week elapsed since the last
// accrual (compounding per full week), then checks milestones — growth
// alone can carry a saver over a milestone line. Returns the interest
// credited by this call and any prizes it triggered.
async function accrueVault(
  db: Db,
  playerKey: string,
): Promise<{ interestEarned: number; prizes: string[] }> {
  const rows = await db
    .select()
    .from(schema.players)
    .where(eq(schema.players.playerKey, playerKey))
    .limit(1);
  const p = rows[0];
  if (!p) return { interestEarned: 0, prizes: [] };
  const now = new Date();
  if (!p.vaultLastAccrual) {
    await db
      .update(schema.players)
      .set({ vaultLastAccrual: now })
      .where(eq(schema.players.playerKey, playerKey));
    return { interestEarned: 0, prizes: [] };
  }
  const elapsed = now.getTime() - p.vaultLastAccrual.getTime();
  const weeks = Math.floor(elapsed / WEEK_MS);
  if (weeks <= 0 || p.vaultCoins <= 0) {
    // Still check milestones in case a deposit landed between loads.
    const prizes = await awardMilestones(db, playerKey);
    return { interestEarned: 0, prizes };
  }
  let balance = p.vaultCoins;
  for (let i = 0; i < weeks; i++) {
    // 5% per week, rounded, with a 1-coin minimum so even small savers
    // visibly grow — saving should always feel rewarding.
    balance += Math.max(1, Math.round(balance * 0.05));
  }
  const interestEarned = balance - p.vaultCoins;
  const newAccrual = new Date(p.vaultLastAccrual.getTime() + weeks * WEEK_MS);
  await db
    .update(schema.players)
    .set({
      vaultCoins: balance,
      vaultLastAccrual: newAccrual,
      updatedAt: new Date(),
    })
    .where(eq(schema.players.playerKey, playerKey));
  await logVaultTransaction(db, playerKey, "Weekly savings growth", interestEarned);
  const prizes = await awardMilestones(db, playerKey);
  return { interestEarned, prizes };
}

// Gifts of giving: counts by kind from the player's earned gift rows.
async function getGiftCounts(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.playerGifts)
    .where(eq(schema.playerGifts.playerKey, playerKey));
  const counts = { pie: 0, cookie: 0, cake: 0 };
  for (const r of rows) counts[r.giftKey] += 1;
  return counts;
}

// Records one Vault movement in the player's transaction history.
// Called in the same handler (and only on the path) that actually
// moves the coins, so the history can never disagree with the
// balance: deposits +, withdrawals −, weekly growth +, Level 3 gap
// payments − (labeled with the car they covered).
async function logVaultTransaction(
  db: Db,
  playerKey: string,
  label: string,
  amount: number,
): Promise<void> {
  if (amount === 0) return;
  await db.insert(schema.vaultTransactions).values({ playerKey, label, amount });
}

// The player's Vault history, newest first — what the Vault view's
// activity list shows.
async function getVaultTransactions(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.vaultTransactions)
    .where(eq(schema.vaultTransactions.playerKey, playerKey))
    .orderBy(desc(schema.vaultTransactions.id))
    .limit(25);
  return rows.map((r) => ({
    label: r.label,
    amount: r.amount,
    createdAt: r.createdAt.toISOString(),
  }));
}

// Your Garage: the cars the player has signed for in Level 3, newest
// first, with their receipt totals — kept for a future trade-in.
async function getGarageCars(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.playerCars)
    .where(eq(schema.playerCars.playerKey, playerKey))
    .orderBy(desc(schema.playerCars.id))
    .limit(20);
  return rows.map((r) => ({
    carKey: r.carKey,
    carName: r.carName,
    sticker: r.sticker,
    taxFees: r.taxFees,
    insurance: r.insurance,
    upkeep: r.upkeep,
    upkeepLabel: r.upkeepLabel,
    electric: r.electric === 1,
    addonsTotal: r.addonsTotal,
    downPayment: r.downPayment,
    loanRate: r.loanRate,
    interest: r.interest,
    monthlyPayment: r.monthlyPayment,
    vaultCoinsPaid: r.vaultCoinsPaid,
    finalTotal: r.finalTotal,
    points: r.points,
    boughtAt: r.createdAt.toISOString(),
  }));
}

// Your Home: the house the player signed for in Level 6, newest
// first, with its receipt totals — kept for a future trade-in.
async function getVaultHouses(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.playerHouses)
    .where(eq(schema.playerHouses.playerKey, playerKey))
    .orderBy(desc(schema.playerHouses.id))
    .limit(20);
  return rows.map((r) => ({
    houseKey: r.houseKey,
    houseName: r.houseName,
    listPrice: r.listPrice,
    price: r.price,
    downPayment: r.downPayment,
    closingCosts: r.closingCosts,
    monthlyPayment: r.monthlyPayment,
    addonsTotal: r.addonsTotal,
    vaultCoinsPaid: r.vaultCoinsPaid,
    trueCost: r.trueCost,
    points: r.points,
    boughtAt: r.createdAt.toISOString(),
  }));
}

// VJP Rewards tax-prep discount tiers, in $5 steps by coin pack:
// the $1.99 pack earns $10 off, $4.99 earns $15 off, $9.99 earns
// $20 off. The tier is set by the LARGEST pack the player has
// purchased (players.topPackKey) at the moment they claim; the
// claimed row keeps the amount it was minted with.
const PACK_DISCOUNTS: Record<string, number> = {
  pack100: 10,
  pack550: 15,
  pack1200: 20,
};

function packRank(packKey: string | null | undefined): number {
  if (!packKey) return -1;
  return COIN_PACKS.findIndex((p) => p.key === packKey);
}

// The tax-prep discount the player's purchases have earned so far
// (0 = no purchase yet, so no reward available).
function rewardDiscountFor(topPackKey: string | null | undefined): number {
  if (!topPackKey) return 0;
  return PACK_DISCOUNTS[topPackKey] ?? 0;
}

// The player's claimed VJP Reward (real-world reward earned by
// purchasing any coin package), or null when they haven't claimed
// one yet.
async function getVjpReward(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.vjpRewards)
    .where(eq(schema.vjpRewards.playerKey, playerKey))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    rewardKey: r.rewardKey,
    discount: r.discount,
    code: r.code,
    claimedAt: r.createdAt.toISOString(),
  };
}

// ---- Fundraiser helpers (Dec 28, 2026) -------------------------------------

type FundraiserApplicationRow = typeof schema.fundraiserApplications.$inferSelect;

// A URL-safe slug from an organization name: lowercase words joined
// with hyphens. Uniqueness is handled at approval time by suffixing.
function fundraiserSlugBase(orgName: string): string {
  const base = orgName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base || "organization";
}

// A long random token (dashboard links, checkout intents, gift
// links). Unguessable is the whole security model for the org
// dashboard — there is no password — so these are 24 characters.
function newFundraiserToken(prefix: string): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let body = "";
  for (const b of bytes) body += alphabet[b % alphabet.length] ?? "a";
  return `${prefix}${body}`;
}

// Supporter names and messages are optional and public-facing (org
// dashboard + supporter wall), so they are trimmed, length-capped,
// and run past a small blocklist — a hit swaps the whole text for a
// heart, keeping the wall clean and positive. Blank stays blank
// (the wall shows "Anonymous supporter").
const SUPPORTER_BLOCKLIST = [
  "damn", "hell", "shit", "fuck", "bitch", "asshole", "bastard",
  "dick", "pussy", "whore", "slut", "nigger", "nigga", "faggot",
];
function cleanSupporterText(
  value: string | null | undefined,
  maxLen: number,
): string | null {
  if (value == null) return null;
  const trimmed = value.trim().slice(0, maxLen);
  if (!trimmed) return null;
  const lower = ` ${trimmed.toLowerCase()} `;
  const hit = SUPPORTER_BLOCKLIST.some((w) =>
    new RegExp(`[^a-z]${w}[^a-z]`).test(lower),
  );
  return hit ? "💛" : trimmed;
}

async function getFundraiserOrgBySlug(db: Db, slug: string) {
  const rows = await db
    .select()
    .from(schema.fundraiserApplications)
    .where(eq(schema.fundraiserApplications.slug, slug))
    .limit(1);
  return rows[0] ?? null;
}

async function getFundraiserOrgByToken(db: Db, token: string) {
  const rows = await db
    .select()
    .from(schema.fundraiserApplications)
    .where(eq(schema.fundraiserApplications.dashboardToken, token))
    .limit(1);
  return rows[0] ?? null;
}

// "pending" | "declined" pass through; an approved org is "active"
// inside its 10-day window and "ended" after it.
function fundraiserOrgStatus(
  org: FundraiserApplicationRow,
  nowMs: number,
): "pending" | "declined" | "active" | "ended" {
  if (org.status === "pending") return "pending";
  if (org.status === "declined") return "declined";
  if (org.expiresAt != null && nowMs > org.expiresAt) return "ended";
  return "active";
}

function fundraiserDaysLeft(org: FundraiserApplicationRow, nowMs: number): number {
  if (org.expiresAt == null) return 0;
  return Math.max(0, Math.ceil((org.expiresAt - nowMs) / (24 * 60 * 60 * 1000)));
}

// ---- Fundraiser round limits (Vonya, Dec 29, 2026) -------------------------
// Each fundraiser runs a full 10 days with NO extensions — when the
// 10 days end, the fundraiser closes. An organization may run at
// most 2 fundraisers per calendar year, at least 3 months apart, so
// its supporters stay fresh and every round gets real attention. A
// "round" is an APPROVED application (one that got a slug and a
// window); pending and declined applications never count. Rounds
// are matched to an organization by its EIN (required on every
// application since Dec 29, 2026); a row with no EIN stored falls
// back to the contact email.
const FUND_MAX_ROUNDS_PER_YEAR = 2;
const FUND_GAP_MONTHS = 3;

function fundraiserEinDigits(ein: string | null | undefined): string {
  return (ein ?? "").replace(/\D/g, "");
}

// The approved rounds in `approved` that belong to the same
// organization as the given EIN/email.
function fundraiserRoundsForOrg(
  approved: FundraiserApplicationRow[],
  ein: string | null | undefined,
  email: string | null | undefined,
): FundraiserApplicationRow[] {
  const key = fundraiserEinDigits(ein);
  const emailKey = (email ?? "").trim().toLowerCase();
  return approved.filter((r) => {
    const rk = fundraiserEinDigits(r.ein);
    if (key && rk) return rk === key;
    // At least one side has no EIN to match on — fall back to the
    // contact email.
    return emailKey !== "" && r.email.trim().toLowerCase() === emailKey;
  });
}

async function getApprovedFundraiserRounds(
  db: Db,
): Promise<FundraiserApplicationRow[]> {
  return db
    .select()
    .from(schema.fundraiserApplications)
    .where(eq(schema.fundraiserApplications.status, "approved"));
}

// How many of these rounds started in the given calendar year.
function fundraiserRoundsInYear(
  rounds: FundraiserApplicationRow[],
  year: number,
): number {
  return rounds.filter((r) => {
    const start = r.activatedAt ?? r.createdAt.getTime();
    return new Date(start).getFullYear() === year;
  }).length;
}

// The earliest a new round may start after a round that ended at
// `endMs`: the end plus the 3-month gap, in calendar months.
function fundraiserEarliestRestart(endMs: number): Date {
  const d = new Date(endMs);
  d.setMonth(d.getMonth() + FUND_GAP_MONTHS);
  return d;
}

function formatFundDate(d: Date): string {
  return d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

type FundraiserRoundLimit =
  | { ok: true; roundsThisYear: number }
  | {
      ok: false;
      reason: "cap" | "gap";
      roundsThisYear: number;
      lastEnd: Date | null;
      earliestStart: Date | null;
    };

// Checks the 2-per-year cap and the 3-month gap for an organization
// that wants to START a new round now. `excludeId` leaves one
// application out of the count (the one being approved — it is
// still pending, so normally not counted anyway).
async function checkFundraiserRoundLimits(
  db: Db,
  ein: string | null | undefined,
  email: string | null | undefined,
  excludeId?: number,
): Promise<FundraiserRoundLimit> {
  const now = Date.now();
  const year = new Date(now).getFullYear();
  const approved = await getApprovedFundraiserRounds(db);
  let rounds = fundraiserRoundsForOrg(approved, ein, email);
  if (excludeId != null) rounds = rounds.filter((r) => r.id !== excludeId);
  const roundsThisYear = fundraiserRoundsInYear(rounds, year);
  if (roundsThisYear >= FUND_MAX_ROUNDS_PER_YEAR) {
    return {
      ok: false,
      reason: "cap",
      roundsThisYear,
      lastEnd: null,
      earliestStart: null,
    };
  }
  let lastEndMs = 0;
  for (const r of rounds) {
    const end =
      r.expiresAt ??
      (r.activatedAt != null ? r.activatedAt + FUND_WINDOW_MS : 0);
    if (end > lastEndMs) lastEndMs = end;
  }
  if (lastEndMs > 0) {
    const earliest = fundraiserEarliestRestart(lastEndMs);
    if (now < earliest.getTime()) {
      return {
        ok: false,
        reason: "gap",
        roundsThisYear,
        lastEnd: new Date(lastEndMs),
        earliestStart: earliest,
      };
    }
  }
  return { ok: true, roundsThisYear };
}

// Records (or refreshes) this player's visit to an org's link —
// the "players joined" count is the number of these rows.
async function recordFundraiserVisit(db: Db, orgId: number, playerKey: string) {
  await db
    .insert(schema.fundraiserVisits)
    .values({ orgId, playerKey })
    .onConflictDoUpdate({
      target: [schema.fundraiserVisits.orgId, schema.fundraiserVisits.playerKey],
      set: { lastSeenAt: new Date() },
    });
}

// The Stripe payment link for a fundraiser pack key (or "give"),
// from the owner settings. "" when Vonya hasn't created it yet.
function fundraiserLinkFor(
  have: Map<string, string>,
  packKey: string | null,
  kind: "pack" | "give",
): string {
  if (kind === "give") return have.get("fundraiser_link_give") ?? "";
  if (packKey === "fund1200") return have.get("fundraiser_link_999") ?? "";
  if (packKey === "fund2750") return have.get("fundraiser_link_1999") ?? "";
  if (packKey === "fund7500") return have.get("fundraiser_link_5000") ?? "";
  return "";
}

// The recent supporter wall for an org: completed purchases, newest
// first, names/messages exactly as recorded (blank name = null).
async function getFundraiserSupporters(db: Db, orgId: number, limit: number) {
  const rows = await db
    .select()
    .from(schema.fundraiserPurchases)
    .where(eq(schema.fundraiserPurchases.orgId, orgId))
    .orderBy(desc(schema.fundraiserPurchases.id))
    .limit(limit);
  return rows.map((r) => ({
    name: r.supporterName,
    message: r.message,
    kind: r.kind as "pack" | "give",
    packKey: r.packKey,
    coins: r.coins,
    amountCents: r.amountCents,
    createdAt: r.createdAt.toISOString(),
  }));
}

async function getFundraiserTotals(db: Db, orgId: number) {
  const purchases = await db
    .select()
    .from(schema.fundraiserPurchases)
    .where(eq(schema.fundraiserPurchases.orgId, orgId));
  const visits = await db
    .select()
    .from(schema.fundraiserVisits)
    .where(eq(schema.fundraiserVisits.orgId, orgId));
  let grossCents = 0;
  let earningsCents = 0;
  let giveCents = 0;
  const byPack: Record<string, { count: number; grossCents: number }> = {};
  for (const p of purchases) {
    grossCents += p.amountCents;
    earningsCents += p.orgEarningsCents;
    if (p.kind === "give") giveCents += p.amountCents;
    if (p.kind === "pack" && p.packKey) {
      const entry = byPack[p.packKey] ?? { count: 0, grossCents: 0 };
      entry.count += 1;
      entry.grossCents += p.amountCents;
      byPack[p.packKey] = entry;
    }
  }
  return {
    playersJoined: visits.length,
    shares: visits.reduce((sum, v) => sum + v.shareCount, 0),
    purchaseCount: purchases.length,
    grossCents,
    earningsCents,
    giveCents,
    byPack: FUND_PACKS.map((p) => ({
      packKey: p.key as string,
      coins: p.coins,
      priceCents: p.priceCents,
      count: byPack[p.key]?.count ?? 0,
      grossCents: byPack[p.key]?.grossCents ?? 0,
    })),
  };
}

// ---- Fundraiser friendly competition (Vonya, Dec 29, 2026) ----------------
// Two recognition boards for Coins for a Cause. Recognition only —
// the money rules never change: every organization earns the same
// flat 50%. (1) A public season leaderboard in the Vault ranks
// organizations by total raised in the current season (the current
// calendar quarter). (2) A Top Supporters strip on each org's
// public page ranks its top named supporters by total given —
// names only, never a per-person amount.

const FUND_SEASON_LABELS = ["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"];

// The current season: the calendar quarter containing `nowMs`,
// as [startMs, endMs) plus its plain label ("Jan–Mar").
function fundraiserSeason(nowMs: number): {
  startMs: number;
  endMs: number;
  label: string;
} {
  const d = new Date(nowMs);
  const quarter = Math.floor(d.getMonth() / 3);
  const start = new Date(d.getFullYear(), quarter * 3, 1);
  const end = new Date(d.getFullYear(), quarter * 3 + 3, 1);
  return {
    startMs: start.getTime(),
    endMs: end.getTime(),
    label: FUND_SEASON_LABELS[quarter] ?? "",
  };
}

type FundraiserLeaderboardEntry = {
  orgId: number;
  orgName: string;
  totalRaisedCents: number;
};

// Every approved organization with at least one purchase inside
// the current season, ranked by total raised — gross collected,
// the same total the org pages and dashboards report. Ties break
// on the organization name so the board order is stable.
async function getFundraiserLeaderboard(
  db: Db,
  nowMs: number,
): Promise<{ seasonLabel: string; entries: FundraiserLeaderboardEntry[] }> {
  const season = fundraiserSeason(nowMs);
  const orgs = await db
    .select()
    .from(schema.fundraiserApplications)
    .where(eq(schema.fundraiserApplications.status, "approved"));
  const names = new Map(orgs.map((o) => [o.id, o.orgName]));
  const purchases = await db.select().from(schema.fundraiserPurchases);
  const totals = new Map<number, number>();
  for (const p of purchases) {
    const t = p.createdAt.getTime();
    if (t < season.startMs || t >= season.endMs) continue;
    if (!names.has(p.orgId)) continue;
    totals.set(p.orgId, (totals.get(p.orgId) ?? 0) + p.amountCents);
  }
  const entries = [...totals.entries()]
    .map(([orgId, totalRaisedCents]) => ({
      orgId,
      orgName: names.get(orgId) ?? "Organization",
      totalRaisedCents,
    }))
    .sort(
      (a, b) =>
        b.totalRaisedCents - a.totalRaisedCents ||
        a.orgName.localeCompare(b.orgName),
    );
  return { seasonLabel: season.label, entries };
}

// The top named supporters of one organization's round, ranked by
// total given (packs + Just Give attributed by buyer name). Names
// only — the amounts rank them but are never returned. Blank names
// (anonymous supporters) are skipped here; they still appear on
// the supporter wall as "Anonymous supporter".
async function getFundraiserTopSupporters(
  db: Db,
  orgId: number,
  limit: number,
): Promise<{ name: string }[]> {
  const purchases = await db
    .select()
    .from(schema.fundraiserPurchases)
    .where(eq(schema.fundraiserPurchases.orgId, orgId));
  const byName = new Map<string, { name: string; totalCents: number }>();
  for (const p of purchases) {
    const name = (p.supporterName ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const entry = byName.get(key) ?? { name, totalCents: 0 };
    entry.totalCents += p.amountCents;
    byName.set(key, entry);
  }
  return [...byName.values()]
    .sort(
      (a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name),
    )
    .slice(0, limit)
    .map((e) => ({ name: e.name }));
}

// The admin gate: the code Vonya set in Owner settings. An empty
// saved code means the admin view is closed to everyone.
async function fundraiserAdminOk(db: Db, adminCode: string): Promise<boolean> {
  const have = await ensureSettings(db);
  const saved = (have.get("fundraiser_admin_code") ?? "").trim();
  return saved.length > 0 && adminCode.trim() === saved;
}

// ---- Staff access (Vonya, Dec 29, 2026) ------------------------------------
// A LIMITED fundraiser-support role, separate from Vonya's owner
// access: she creates a personal staff link per helper (the first
// is for her intern Sofia) in the admin panel, and the link's token
// is the whole credential for the staff actions below. Staff may
// read the applications list, flip the three paperwork checkboxes,
// and open payout statements — and NOTHING else: there is no staff
// review action (approving/declining stays with Vonya), and a staff
// token is not the admin code, so every owner action keeps
// refusing it. Revoking a row kills its link at once.

type StaffAccessRow = typeof schema.staffAccess.$inferSelect;

async function getStaffByToken(
  db: Db,
  token: string,
): Promise<StaffAccessRow | null> {
  const clean = (token ?? "").trim();
  if (!clean) return null;
  const rows = await db
    .select()
    .from(schema.staffAccess)
    .where(eq(schema.staffAccess.token, clean))
    .limit(1);
  const row = rows[0];
  if (!row || row.revokedAt != null) return null;
  if (row.role !== "fundraiser_support") return null;
  return row;
}

// The staff gate for every staff action: resolves the token to a
// live staff row and stamps last_used_at (throttled to one write a
// minute — the panel polls). Returns null for an unknown, revoked,
// or wrong-role token; callers answer with the one plain message.
async function requireStaff(
  db: Db,
  token: string,
): Promise<StaffAccessRow | null> {
  const row = await getStaffByToken(db, token);
  if (!row) return null;
  const now = Date.now();
  if (row.lastUsedAt == null || now - row.lastUsedAt.getTime() > 60_000) {
    await db
      .update(schema.staffAccess)
      .set({ lastUsedAt: new Date(now) })
      .where(eq(schema.staffAccess.id, row.id));
  }
  return row;
}

const STAFF_LINK_DEAD =
  "This staff link is no longer active — please ask Vonya for a fresh one.";

// The applications list both admin views render (owner panel and
// staff panel). One builder so the two views can never drift; the
// org's private dashboard token is only included for the owner —
// staff support never needs it.
async function buildFundraiserApplicationList(
  db: Db,
  opts: { includeDashboardToken: boolean },
) {
  const rows = await db
    .select()
    .from(schema.fundraiserApplications)
    .orderBy(desc(schema.fundraiserApplications.id));
  const sorted = [...rows].sort((a, b) => {
    const rank = (s: string) => (s === "pending" ? 0 : s === "approved" ? 1 : 2);
    return rank(a.status) - rank(b.status) || b.id - a.id;
  });
  const emailsByOrg = new Map<number, Awaited<ReturnType<typeof listFundraiserEmails>>>();
  for (const a of sorted) {
    emailsByOrg.set(a.id, await listFundraiserEmails(db, a.id));
  }
  // Rounds this calendar year per organization (EIN-keyed, email
  // fallback) — the 2-per-year limit at a glance.
  const approvedRows = rows.filter((a) => a.status === "approved");
  const thisYear = new Date().getFullYear();
  const roundsById = new Map<number, number>();
  for (const a of sorted) {
    roundsById.set(
      a.id,
      fundraiserRoundsInYear(
        fundraiserRoundsForOrg(approvedRows, a.ein, a.email),
        thisYear,
      ),
    );
  }
  return sorted.map((a) => ({
    id: a.id,
    orgName: a.orgName,
    orgType: a.orgType,
    ein: a.ein,
    contactName: a.contactName,
    email: a.email,
    phone: a.phone,
    payoutMethod: a.payoutMethod,
    payoutDetail: a.payoutDetail,
    w9OnFile: a.w9OnFile === 1,
    agreementSigned: a.agreementSigned === 1,
    verifiedGoodStanding: a.verifiedGoodStanding === 1,
    roundsThisYear: roundsById.get(a.id) ?? 0,
    status: fundraiserOrgStatus(a, Date.now()),
    slug: a.slug,
    dashboardToken: opts.includeDashboardToken ? a.dashboardToken : null,
    activatedAt:
      a.activatedAt != null ? new Date(a.activatedAt).toISOString() : null,
    expiresAt:
      a.expiresAt != null ? new Date(a.expiresAt).toISOString() : null,
    createdAt: a.createdAt.toISOString(),
    emails: (emailsByOrg.get(a.id) ?? []).map((e) => ({
      kind: e.kind,
      status: e.status,
      recipient: e.recipient,
      error: e.error,
      createdAt: e.createdAt.toISOString(),
      sentAt: e.sentAt ? e.sentAt.toISOString() : null,
    })),
  }));
}

// The payout-statement payload for one approved application — the
// written accounting that goes with each payout. Shared by the
// owner action and the staff action so both print the identical
// document; every money figure comes from getFundraiserTotals, the
// same helper the org's dashboard uses.
async function buildFundraiserPayoutStatement(
  db: Db,
  app: FundraiserApplicationRow,
) {
  const totals = await getFundraiserTotals(db, app.id);
  // Memo breakdowns off the same purchase rows: how many of the
  // sales were Just Give contributions, and how many pack sales
  // were gift purchases (gift sales are already counted inside the
  // pack lines — never added twice).
  const purchases = await db
    .select()
    .from(schema.fundraiserPurchases)
    .where(eq(schema.fundraiserPurchases.orgId, app.id));
  let giveCount = 0;
  let giftCount = 0;
  let giftGrossCents = 0;
  for (const p of purchases) {
    if (p.kind === "give") giveCount += 1;
    if (p.kind === "pack" && p.giftToken) {
      giftCount += 1;
      giftGrossCents += p.amountCents;
    }
  }
  return {
    orgName: app.orgName,
    ein: app.ein,
    contactName: app.contactName,
    email: app.email,
    payoutMethod: app.payoutMethod,
    payoutDetail: app.payoutDetail,
    w9OnFile: app.w9OnFile === 1,
    status: fundraiserOrgStatus(app, Date.now()),
    activatedAt:
      app.activatedAt != null ? new Date(app.activatedAt).toISOString() : null,
    expiresAt:
      app.expiresAt != null ? new Date(app.expiresAt).toISOString() : null,
    byPack: totals.byPack,
    giveCount,
    giveCents: totals.giveCents,
    giftCount,
    giftGrossCents,
    purchaseCount: totals.purchaseCount,
    grossCents: totals.grossCents,
    earningsCents: totals.earningsCents,
  };
}

// The closing email: when an approved org's 10 days are up, it gets
// exactly one "fundraiser has ended" summary. Triggered lazily from
// the org page / dashboard loads and by the periodic sweep in
// index.ts. The cheap checks run first (ended? configured? already
// logged?) so the common page load costs one small query; the
// claim-before-send inside sendFundraiserEndedEmail makes it
// exactly-once even if two triggers race.
async function maybeSendFundraiserEndedEmail(
  db: Db,
  org: FundraiserApplicationRow,
  nowMs: number,
): Promise<void> {
  try {
    if (org.status !== "approved") return;
    if (fundraiserOrgStatus(org, nowMs) !== "ended") return;
    if (!emailConfigured()) return;
    const existing = await getFundraiserEmailLog(db, org.id, "ended");
    if (existing) return;
    const totals = await getFundraiserTotals(db, org.id);
    await sendFundraiserEndedEmail(db, org, totals);
  } catch (err) {
    console.error(`[fundraiser-email] ended-email check for org ${org.id} failed:`, err);
  }
}

// The sweep the standalone server runs on a timer (index.ts):
// every approved fundraiser whose window has closed gets its
// closing email, even if nobody ever opens its page again.
export async function sweepFundraiserEndedEmails(db: Db): Promise<void> {
  if (!emailConfigured()) return;
  const now = Date.now();
  const rows = await db
    .select()
    .from(schema.fundraiserApplications)
    .where(eq(schema.fundraiserApplications.status, "approved"));
  for (const org of rows) {
    if (org.expiresAt != null && now > org.expiresAt) {
      await maybeSendFundraiserEndedEmail(db, org, now);
    }
  }
}

// The player's new-levels notify signup (email + when they signed
// up), or null when they haven't signed up yet. One row per player.
async function getNotifySignup(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.notifySignups)
    .where(eq(schema.notifySignups.playerKey, playerKey))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return { email: r.email, signedUpAt: r.createdAt.toISOString() };
}

// A short, office-friendly reward code: "VJP-" plus 8 characters
// from an alphabet with no look-alikes (no 0/O, 1/I/L).
function newRewardCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let body = "";
  for (const b of bytes) body += alphabet[b % alphabet.length] ?? "A";
  return `VJP-${body.slice(0, 4)}-${body.slice(4)}`;
}

// Car accessories earned in Level 3's Bonus Reward: the owned keys.
async function getCarAccessories(db: Db, playerKey: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(schema.playerCarAccessories)
    .where(eq(schema.playerCarAccessories.playerKey, playerKey));
  return rows.map((r) => r.accessoryKey);
}

async function getUnlockKeys(db: Db, playerKey: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(schema.unlocks)
    .where(eq(schema.unlocks.playerKey, playerKey));
  return rows.map((r) => r.packKey);
}

// The player's power-up inventory: every catalog power-up with the
// quantity they currently hold (0 when they've never bought one), so
// the shop, the Vault, and the level start screens all read the same
// counts from getState.
async function getPowerups(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.playerPowerups)
    .where(eq(schema.playerPowerups.playerKey, playerKey));
  const byKey = new Map(rows.map((r) => [r.powerupKey, r.quantity]));
  return POWERUPS.map((p) => ({
    key: p.key as string,
    quantity: Math.max(0, byKey.get(p.key) ?? 0),
  }));
}

// ---- Friends helpers --------------------------------------------------------

// A short, friendly invite code from the same no-look-alike alphabet
// as the VJP reward codes (no 0/O, 1/I/L): "DS-" plus 8 characters.
// It is the identity a player's personal invite link carries.
function newInviteCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let body = "";
  for (const b of bytes) body += alphabet[b % alphabet.length] ?? "A";
  return `DS-${body.slice(0, 4)}-${body.slice(4)}`;
}

// The player's personal invite code, minted on first need and then
// stable for life. The unique index is the backstop: if a random
// code ever collides, mint another.
async function getOrMintInviteCode(db: Db, playerKey: string): Promise<string> {
  const player = await getOrCreatePlayer(db, playerKey);
  if (player.inviteCode) return player.inviteCode;
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = newInviteCode();
    try {
      const updated = await db
        .update(schema.players)
        .set({ inviteCode: code, updatedAt: new Date() })
        .where(
          and(
            eq(schema.players.playerKey, playerKey),
            sql`${schema.players.inviteCode} IS NULL`,
          ),
        )
        .returning({ inviteCode: schema.players.inviteCode });
      if (updated[0]?.inviteCode) return updated[0].inviteCode;
      const fresh = await getOrCreatePlayer(db, playerKey);
      if (fresh.inviteCode) return fresh.inviteCode;
    } catch {
      // Unique-index collision with another player's code — retry
      // with a fresh random code.
    }
  }
  throw new Error("Could not mint an invite code — please try again.");
}

// Who sent the invite this code belongs to (null when the code is
// unknown — a mistyped or stale link).
async function getPlayerByInviteCode(db: Db, code: string) {
  const rows = await db
    .select()
    .from(schema.players)
    .where(eq(schema.players.inviteCode, code))
    .limit(1);
  return rows[0] ?? null;
}

// The sender's gifts still waiting for a friend to accept them.
async function getPendingGifts(db: Db, senderKey: string) {
  return db
    .select()
    .from(schema.friendGifts)
    .where(
      and(
        eq(schema.friendGifts.senderKey, senderKey),
        eq(schema.friendGifts.status, "pending"),
      ),
    )
    .orderBy(desc(schema.friendGifts.id));
}

// Expires a sender's gifts that have waited the full 30 days
// unaccepted and refunds the held coins to the sender's Vault,
// with a history entry the sender can see. Runs lazily wherever
// pending gifts matter — the sender's Friends state, invite
// preview/claim, and sending a new gift — so no background job is
// needed. The refund rides on one atomic conditional flip
// (pending → expired) whose RETURNING rows are the only gifts
// paid back, so repeat or racing calls can never refund the same
// gift twice; an expired gift can never be accepted afterward
// because the claim flip only matches "pending" rows. Returns the
// coins this call refunded (0 when nothing was stale).
async function expireStaleFriendGifts(
  db: Db,
  senderKey: string,
): Promise<number> {
  const cutoff = new Date(Date.now() - FRIEND_GIFT_TTL_MS);
  const flipped = await db
    .update(schema.friendGifts)
    .set({ status: "expired" })
    .where(
      and(
        eq(schema.friendGifts.senderKey, senderKey),
        eq(schema.friendGifts.status, "pending"),
        lt(schema.friendGifts.createdAt, cutoff),
      ),
    )
    .returning({ giftCoins: schema.friendGifts.giftCoins });
  const refunded = flipped.reduce((sum, g) => sum + g.giftCoins, 0);
  if (refunded <= 0) return 0;
  await db
    .update(schema.players)
    .set({
      vaultCoins: sql`${schema.players.vaultCoins} + ${refunded}`,
      updatedAt: new Date(),
    })
    .where(eq(schema.players.playerKey, senderKey));
  await logVaultTransaction(
    db,
    senderKey,
    "↩️ Gift came back (not accepted in 30 days)",
    refunded,
  );
  return refunded;
}

// Canonical (sorted) order for a friendship pair, so a pair is the
// same row whichever side created it.
function friendPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

async function getFriendship(db: Db, a: string, b: string) {
  const [pa, pb] = friendPair(a, b);
  const rows = await db
    .select()
    .from(schema.friendships)
    .where(
      and(
        eq(schema.friendships.playerA, pa),
        eq(schema.friendships.playerB, pb),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

// The player's linked friends: the other side of each friendship
// row, with their display name and the day they linked up.
async function getFriendsList(db: Db, playerKey: string) {
  const rows = await db
    .select()
    .from(schema.friendships)
    .where(
      sql`${schema.friendships.playerA} = ${playerKey} OR ${schema.friendships.playerB} = ${playerKey}`,
    )
    .orderBy(desc(schema.friendships.id));
  const friends: { playerKey: string; displayName: string; since: string }[] = [];
  for (const r of rows) {
    const otherKey = r.playerA === playerKey ? r.playerB : r.playerA;
    const other = await getOrCreatePlayer(db, otherKey);
    friends.push({
      playerKey: otherKey,
      displayName: other.displayName,
      since: r.createdAt.toISOString(),
    });
  }
  return friends;
}

// Cheers this player has received, newest first, with the sender's
// display name and the catalog text (never anything the sender
// typed — cheers are preset-only by construction).
async function getCheersReceived(db: Db, playerKey: string, limit = 30) {
  const rows = await db
    .select()
    .from(schema.friendCheers)
    .where(eq(schema.friendCheers.toKey, playerKey))
    .orderBy(desc(schema.friendCheers.id))
    .limit(limit);
  const cheers: {
    id: number;
    fromName: string;
    cheerKey: string;
    text: string;
    createdAt: string;
  }[] = [];
  for (const r of rows) {
    const sender = await getOrCreatePlayer(db, r.fromKey);
    cheers.push({
      id: r.id,
      fromName: sender.displayName,
      cheerKey: r.cheerKey,
      text: cheerText(r.cheerKey),
      createdAt: r.createdAt.toISOString(),
    });
  }
  return cheers;
}

// "Brand-new player" — the gate a gift acceptance hangs on. A
// profile counts as new only when ALL of these hold:
//   • it was created within the last 24 hours (the invite flow
//     happens in one sitting; a profile minted by this very visit
//     qualifies, an old returning profile never does), AND
//   • it has made no progress at all — no coins, no Vault savings,
//     no level wins or best scores, no purchases, no unlocks,
//     accessories or power-ups, no daily-streak claim, AND
//   • it has never accepted an invite gift before, and is not
//     already linked to anyone as a friend.
// Anything else is an existing player: opening the link is friendly,
// but no gift and no bonus can ever pay out to or through them.
const NEW_PLAYER_WINDOW_MS = 24 * 60 * 60 * 1000;

async function isBrandNewPlayer(
  db: Db,
  player: typeof schema.players.$inferSelect,
): Promise<boolean> {
  if (Date.now() - player.createdAt.getTime() > NEW_PLAYER_WINDOW_MS) return false;
  if (player.coins !== 0 || player.vaultCoins !== 0) return false;
  if (player.hasPurchased !== 0) return false;
  if (player.coinDrillBest !== 0 || player.memoryBestMoves != null) return false;
  if (player.dailyLastClaim != null) return false;
  const winsAndBests = [
    player.level1Wins, player.level2Wins, player.level3Wins, player.level4Wins,
    player.level5Wins, player.level6Wins, player.level7Wins, player.level8Wins,
    player.level1Best, player.level2Best, player.level3Best, player.level4Best,
    player.level5Best, player.level6Best, player.level7Best, player.level8Best,
  ];
  if (winsAndBests.some((n) => n !== 0)) return false;
  const unlockRows = await db
    .select()
    .from(schema.unlocks)
    .where(eq(schema.unlocks.playerKey, player.playerKey))
    .limit(1);
  if (unlockRows.length > 0) return false;
  const accessoryRows = await db
    .select()
    .from(schema.playerAccessories)
    .where(eq(schema.playerAccessories.playerKey, player.playerKey))
    .limit(1);
  if (accessoryRows.length > 0) return false;
  const powerupRows = await db
    .select()
    .from(schema.playerPowerups)
    .where(
      and(
        eq(schema.playerPowerups.playerKey, player.playerKey),
        gte(schema.playerPowerups.quantity, 1),
      ),
    )
    .limit(1);
  if (powerupRows.length > 0) return false;
  const acceptedRows = await db
    .select()
    .from(schema.friendGifts)
    .where(
      and(
        eq(schema.friendGifts.friendKey, player.playerKey),
        eq(schema.friendGifts.status, "accepted"),
      ),
    )
    .limit(1);
  if (acceptedRows.length > 0) return false;
  const friendshipRows = await db
    .select()
    .from(schema.friendships)
    .where(
      sql`${schema.friendships.playerA} = ${player.playerKey} OR ${schema.friendships.playerB} = ${player.playerKey}`,
    )
    .limit(1);
  if (friendshipRows.length > 0) return false;
  return true;
}

// The shared invite resolution behind previewInvite and
// claimInvite: given the viewer and a code, what is this link to
// them? Keeping it in one place means the accept card the friend
// sees can never promise something the claim would refuse.
type InviteState =
  | "available"
  | "own"
  | "friends"
  | "already-playing"
  | "no-gift"
  | "not-found";

async function resolveInvite(
  db: Db,
  viewerKey: string,
  code: string,
): Promise<{
  state: InviteState;
  sender: typeof schema.players.$inferSelect | null;
  giftCoins: number;
}> {
  const sender = await getPlayerByInviteCode(db, code);
  if (!sender) return { state: "not-found", sender: null, giftCoins: 0 };
  if (sender.playerKey === viewerKey) {
    return { state: "own", sender, giftCoins: 0 };
  }
  if (await getFriendship(db, viewerKey, sender.playerKey)) {
    return { state: "friends", sender, giftCoins: 0 };
  }
  // A gift that waited 30 days has already gone back to the
  // sender's Vault — expire before counting what is waiting, so
  // an all-expired link resolves to "no-gift" and a claim on it
  // pays nothing.
  await expireStaleFriendGifts(db, sender.playerKey);
  const pending = await getPendingGifts(db, sender.playerKey);
  const giftCoins = pending.reduce((sum, g) => sum + g.giftCoins, 0);
  if (giftCoins <= 0) return { state: "no-gift", sender, giftCoins: 0 };
  const viewer = await getOrCreatePlayer(db, viewerKey);
  if (!(await isBrandNewPlayer(db, viewer))) {
    return { state: "already-playing", sender, giftCoins };
  }
  return { state: "available", sender, giftCoins };
}

function shopFromSettings(have: Map<string, string>) {
  const num = (k: string, fallback: number) => {
    const v = Number(have.get(k));
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    coinPacks: COIN_PACKS.map((p) => ({
      key: p.key,
      coins: p.coins,
      price: num(`price_${p.key}`, 0),
      stripeUrl: have.get(`stripe_${p.key}`) ?? "",
    })),
    brainPacks: BRAIN_PACKS.map((p) => ({
      key: p.key,
      name: p.name,
      blurb: p.blurb,
      cost: Math.round(num(`cost_${p.key.replace(/-/g, "_")}`, 0)),
    })),
    proRoundCosts: {
      memoryPlus: Math.round(num("cost_memory_plus_round", 10)),
      moneyMathPro: Math.round(num("cost_money_math_pro_round", 10)),
    },
    accessories: ACCESSORIES.map((a) => ({
      key: a.key,
      name: a.name,
      blurb: a.blurb,
      cost: a.cost,
      milestoneOnly: a.key === "gold-star-shades",
    })),
    powerups: POWERUPS.map((p) => ({
      key: p.key,
      name: p.name,
      blurb: p.blurb,
      cost: p.cost,
    })),
    brainGymPacks: BRAIN_GYM_PACKS.map((p) => ({
      key: p.key,
      name: p.name,
      blurb: p.blurb,
      cost: p.cost,
    })),
    // Pay It Forward's own Stripe link (owner-editable). Seeded with
    // the 550-coin pack link as a placeholder — see SETTING_DEFAULTS.
    payItForwardUrl: have.get("pay_it_forward_link") ?? "",
    // Brain Boost's own Stripe link (owner-editable). Seeded with
    // the 100-coin pack link as a placeholder — see SETTING_DEFAULTS.
    brainBoostUrl: have.get("brain_boost_link") ?? "",
  };
}

const playerShape = z.object({
  displayName: z.string(),
  difficulty: z.enum(["beginner", "intermediate", "advanced"]),
  carColor: z.enum(["gold", "red", "blue", "green", "purple", "pink"]),
  bgTheme: z.enum(["midnight", "ocean", "forest", "sunset", "grape", "rose"]),
  zipCode: z.string().nullable(),
  career: z.string().nullable(),
  coins: z.number(),
  hasPurchased: z.boolean(),
  level1Best: z.number(),
  level1Wins: z.number(),
  level2Best: z.number(),
  level2Wins: z.number(),
  level3Best: z.number(),
  level3Wins: z.number(),
  level4Best: z.number(),
  level4Wins: z.number(),
  level5Best: z.number(),
  level5Wins: z.number(),
  level6Best: z.number(),
  level6Wins: z.number(),
  level7Best: z.number(),
  level7Wins: z.number(),
  level8Best: z.number(),
  level8Wins: z.number(),
  roadBonusLevel1: z.boolean(),
  roadBonusLevel2: z.boolean(),
  roadBonusLevel3: z.boolean(),
  roadBonusLevel4: z.boolean(),
  roadBonusLevel5: z.boolean(),
  roadBonusLevel6: z.boolean(),
  roadBonusLevel7: z.boolean(),
  roadBonusLevel8: z.boolean(),
  unlockSeenLevel2: z.boolean(),
  unlockSeenLevel3: z.boolean(),
  unlockSeenLevel4: z.boolean(),
  unlockSeenLevel5: z.boolean(),
  unlockSeenLevel6: z.boolean(),
  unlockSeenLevel7: z.boolean(),
  unlockSeenLevel8: z.boolean(),
  memoryBestMoves: z.number().nullable(),
  coinDrillBest: z.number(),
  unlockedPacks: z.array(z.string()),
  vaultCoins: z.number(),
  vaultInterestEarned: z.number(),
  vaultPrizesEarned: z.array(z.string()),
  vaultReached250: z.boolean(),
  vaultReached500: z.boolean(),
  vaultReached1000: z.boolean(),
  hasLegacyBadge: z.boolean(),
  dailyStreak: z.number(),
  dailyCanClaim: z.boolean(),
  dailyCycleDay: z.number(),
  dailyNextPrize: z.number(),
  dailyNextStreak: z.number(),
  accessories: z.array(z.object({ key: z.string(), equipped: z.boolean() })),
  gifts: z.object({ pie: z.number(), cookie: z.number(), cake: z.number() }),
  carAccessories: z.array(z.string()),
  vaultTransactions: z.array(
    z.object({ label: z.string(), amount: z.number(), createdAt: z.string() }),
  ),
  garageCars: z.array(
    z.object({
      carKey: z.string(),
      carName: z.string(),
      sticker: z.number(),
      taxFees: z.number(),
      insurance: z.number(),
      upkeep: z.number(),
      upkeepLabel: z.string(),
      electric: z.boolean(),
      addonsTotal: z.number(),
      downPayment: z.number(),
      loanRate: z.number().nullable(),
      interest: z.number(),
      monthlyPayment: z.number(),
      vaultCoinsPaid: z.number(),
      finalTotal: z.number(),
      points: z.number(),
      boughtAt: z.string(),
    }),
  ),
  vaultHouses: z.array(
    z.object({
      houseKey: z.string(),
      houseName: z.string(),
      listPrice: z.number(),
      price: z.number(),
      downPayment: z.number(),
      closingCosts: z.number(),
      monthlyPayment: z.number(),
      addonsTotal: z.number(),
      vaultCoinsPaid: z.number(),
      trueCost: z.number(),
      points: z.number(),
      boughtAt: z.string(),
    }),
  ),
  // The player's new-levels notify signup, or null when they haven't
  // signed up to be emailed about the January 2027 levels yet.
  notifySignup: z
    .object({ email: z.string(), signedUpAt: z.string() })
    .nullable(),
  // The tax-prep discount the player's largest purchased pack has
  // earned toward a VJP Reward claim (10 / 15 / 20; 0 = no purchase
  // yet). Steps up when a bigger pack is credited, until claimed.
  vjpRewardDiscount: z.number(),
  vjpReward: z
    .object({
      rewardKey: z.enum([
        "tax-10-off",
        "free-consultation",
        "bookkeeping-10-off",
        "business-formation-10-off",
      ]),
      discount: z.number().nullable(),
      code: z.string(),
      claimedAt: z.string(),
    })
    .nullable(),
  // The player's Vonya power-up inventory: every catalog power-up
  // with the quantity currently held (bought in the Coin Shop, spent
  // by arming them for a level run or on a Second Chance).
  powerups: z.array(z.object({ key: z.string(), quantity: z.number() })),
  // How many friends this player is linked with (accepted invite
  // gifts). The full Friends area (invite code, pending gifts,
  // cheers) loads separately through getFriendsState.
  friendsCount: z.number(),
});

const shopShape = z.object({
  coinPacks: z.array(
    z.object({
      key: z.string(),
      coins: z.number(),
      price: z.number(),
      stripeUrl: z.string(),
    }),
  ),
  brainPacks: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      blurb: z.string(),
      cost: z.number(),
    }),
  ),
  proRoundCosts: z.object({
    memoryPlus: z.number(),
    moneyMathPro: z.number(),
  }),
  accessories: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      blurb: z.string(),
      cost: z.number(),
      milestoneOnly: z.boolean(),
    }),
  ),
  powerups: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      blurb: z.string(),
      cost: z.number(),
    }),
  ),
  brainGymPacks: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      blurb: z.string(),
      cost: z.number(),
    }),
  ),
  // The Pay It Forward section's own Stripe payment link
  // (owner-editable; placeholder-defaulted to the 550-coin pack link).
  payItForwardUrl: z.string(),
  // The Brain Boost section's own Stripe payment link
  // (owner-editable; placeholder-defaulted to the 100-coin pack link).
  brainBoostUrl: z.string(),
});

const notifySignupResponse = z.object({ email: z.string() });

const stateResponse = z.object({ player: playerShape, shop: shopShape });

// Shared response shapes for the fundraiser admin surfaces (owner
// panel + the limited staff panel, Dec 29, 2026). The staff actions
// below use these exact shapes; the owner actions keep their inline
// copies, which are identical field for field.
const fundraiserApplicationShape = z.object({
  id: z.number(),
  orgName: z.string(),
  orgType: z.string(),
  ein: z.string().nullable(),
  contactName: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  payoutMethod: z.string(),
  payoutDetail: z.string().nullable(),
  w9OnFile: z.boolean(),
  agreementSigned: z.boolean(),
  verifiedGoodStanding: z.boolean(),
  roundsThisYear: z.number(),
  status: z.string(),
  slug: z.string().nullable(),
  dashboardToken: z.string().nullable(),
  activatedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  emails: z.array(
    z.object({
      kind: z.string(),
      status: z.string(),
      recipient: z.string(),
      error: z.string().nullable(),
      createdAt: z.string(),
      sentAt: z.string().nullable(),
    }),
  ),
});

const fundraiserStatementShape = z.object({
  orgName: z.string(),
  ein: z.string().nullable(),
  contactName: z.string(),
  email: z.string(),
  payoutMethod: z.string(),
  payoutDetail: z.string().nullable(),
  w9OnFile: z.boolean(),
  status: z.string(),
  activatedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  byPack: z.array(
    z.object({
      packKey: z.string(),
      coins: z.number(),
      priceCents: z.number(),
      count: z.number(),
      grossCents: z.number(),
    }),
  ),
  giveCount: z.number(),
  giveCents: z.number(),
  giftCount: z.number(),
  giftGrossCents: z.number(),
  purchaseCount: z.number(),
  grossCents: z.number(),
  earningsCents: z.number(),
});

// ---- Actions ---------------------------------------------------------------

export const Actions = {
  getState: defineAction({
    description:
      "Loads (creating on first visit) the player profile, coin wallet, unlocks, and the shop catalog with owner-configured prices and Stripe links.",
    request: z.object({ playerKey: z.string().min(8).max(64) }),
    response: stateResponse,
    async handler(ctx, args): Promise<z.infer<typeof stateResponse>> {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      // The Vault grows while you're away: credit weekly 5% growth (and
      // any milestone prizes it triggers) before reading the profile back.
      const accrual = await accrueVault(db, args.playerKey);
      const [player, have] = await Promise.all([
        getOrCreatePlayer(db, args.playerKey),
        ensureSettings(db),
      ]);
      const unlockedPacks = await getUnlockKeys(db, args.playerKey);
      const accessories = await getAccessories(db, args.playerKey);
      const gifts = await getGiftCounts(db, args.playerKey);
      const carAccessories = await getCarAccessories(db, args.playerKey);
      const vaultTransactions = await getVaultTransactions(db, args.playerKey);
      const garageCars = await getGarageCars(db, args.playerKey);
      const vaultHouses = await getVaultHouses(db, args.playerKey);
      const vjpReward = await getVjpReward(db, args.playerKey);
      const powerups = await getPowerups(db, args.playerKey);
      const friendsCount = (await getFriendsList(db, args.playerKey)).length;
      const notifySignup = await getNotifySignup(db, args.playerKey);
      const daily = dailyInfoFor(player);
      // Gold Star Shades perk (while equipped): +5 coins on every
      // daily streak prize — the next-prize preview includes it so
      // the Collect button promises exactly what the claim pays.
      const starShadesOn = accessories.some(
        (a) => a.key === "gold-star-shades" && a.equipped,
      );
      return {
        player: {
          displayName: player.displayName,
          difficulty: player.difficulty,
          carColor: player.carColor,
          bgTheme: player.bgTheme,
          zipCode: player.zipCode,
          // Legacy free-text careers (from the short-lived typed
          // career cover) are not selectable career keys — they read
          // back as no career chosen, and the cover's picker (which
          // defaults to the first career) replaces them on the next
          // pick.
          career: isCareerKey(player.career) ? player.career : null,
          coins: player.coins,
          hasPurchased: player.hasPurchased === 1,
          level1Best: player.level1Best,
          level1Wins: player.level1Wins,
          level2Best: player.level2Best,
          level2Wins: player.level2Wins,
          level3Best: player.level3Best,
          level3Wins: player.level3Wins,
          level4Best: player.level4Best,
          level4Wins: player.level4Wins,
          level5Best: player.level5Best,
          level5Wins: player.level5Wins,
          level6Best: player.level6Best,
          level6Wins: player.level6Wins,
          level7Best: player.level7Best,
          level7Wins: player.level7Wins,
          level8Best: player.level8Best,
          level8Wins: player.level8Wins,
          roadBonusLevel1: player.roadBonusLevel1 === 1,
          roadBonusLevel2: player.roadBonusLevel2 === 1,
          roadBonusLevel3: player.roadBonusLevel3 === 1,
          roadBonusLevel4: player.roadBonusLevel4 === 1,
          roadBonusLevel5: player.roadBonusLevel5 === 1,
          roadBonusLevel6: player.roadBonusLevel6 === 1,
          roadBonusLevel7: player.roadBonusLevel7 === 1,
          roadBonusLevel8: player.roadBonusLevel8 === 1,
          unlockSeenLevel2: player.unlockSeenLevel2 === 1,
          unlockSeenLevel3: player.unlockSeenLevel3 === 1,
          unlockSeenLevel4: player.unlockSeenLevel4 === 1,
          unlockSeenLevel5: player.unlockSeenLevel5 === 1,
          unlockSeenLevel6: player.unlockSeenLevel6 === 1,
          unlockSeenLevel7: player.unlockSeenLevel7 === 1,
          unlockSeenLevel8: player.unlockSeenLevel8 === 1,
          memoryBestMoves: player.memoryBestMoves,
          coinDrillBest: player.coinDrillBest,
          unlockedPacks,
          vaultCoins: player.vaultCoins,
          vaultInterestEarned: accrual.interestEarned,
          vaultPrizesEarned: accrual.prizes,
          vaultReached250: player.vaultReached250 === 1,
          vaultReached500: player.vaultReached500 === 1,
          vaultReached1000: player.vaultReached1000 === 1,
          hasLegacyBadge: player.hasLegacyBadge === 1,
          dailyStreak: daily.dailyStreak,
          dailyCanClaim: daily.dailyCanClaim,
          dailyCycleDay: daily.dailyCycleDay,
          dailyNextPrize: daily.dailyNextPrize + (starShadesOn ? 5 : 0),
          dailyNextStreak: daily.dailyNextStreak,
          accessories,
          gifts,
          carAccessories,
          vaultTransactions,
          garageCars,
          vaultHouses,
          notifySignup,
          vjpRewardDiscount: rewardDiscountFor(player.topPackKey),
          vjpReward,
          powerups,
          friendsCount,
        },
        shop: shopFromSettings(have),
      };
    },
  }),

  claimDailyPrize: defineAction({
    description:
      "Claims today's daily return prize: credits wallet coins on a 7-day cycle (10/15/20/25/30/40/50) and grows the consecutive-day streak; missing a day resets the streak to Day 1. Can only be claimed once per calendar day (America/Los_Angeles), saved server-side so reopening cannot farm it. Gold Star Shades perk: while those shades are equipped, every claim pays +5 extra coins.",
    request: z.object({ playerKey: z.string().min(8).max(64) }),
    response: z.object({
      ok: z.boolean(),
      awarded: z.number(),
      balance: z.number(),
      streak: z.number(),
      cycleDay: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const today = todayLA();
      const yesterday = shiftDateStr(today, -1);
      if (player.dailyLastClaim === today) {
        return {
          ok: false,
          awarded: 0,
          balance: player.coins,
          streak: player.dailyStreak,
          cycleDay: ((Math.max(1, player.dailyStreak) - 1) % 7) + 1,
          error: "You've already collected today's prize — come back tomorrow to keep your streak going!",
        };
      }
      const streak = player.dailyLastClaim === yesterday ? player.dailyStreak + 1 : 1;
      const cycleDay = ((streak - 1) % 7) + 1;
      // Gold Star Shades perk: +5 extra coins on every claim while worn.
      const claimAccessories = await getAccessories(db, args.playerKey);
      const starBonus = claimAccessories.some(
        (a) => a.key === "gold-star-shades" && a.equipped,
      )
        ? 5
        : 0;
      const awarded = (DAILY_PRIZES[cycleDay - 1] ?? 10) + starBonus;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          dailyStreak: streak,
          dailyLastClaim: today,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({ coins: schema.players.coins });
      const row = updated[0];
      if (!row) throw new Error("claimDailyPrize: update returned no rows");
      ctx.invalidateQueries();
      return { ok: true, awarded, balance: row.coins, streak, cycleDay, error: null };
    },
  }),

  setDisplayName: defineAction({
    description: "Sets the player's display name on their profile.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      displayName: z.string().trim().min(1).max(24),
    }),
    response: z.object({ displayName: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      await db
        .update(schema.players)
        .set({ displayName: args.displayName, updatedAt: new Date() })
        .where(eq(schema.players.playerKey, args.playerKey));
      ctx.invalidateQueries();
      return { displayName: args.displayName };
    },
  }),

  setDifficulty: defineAction({
    description:
      "Sets the player's difficulty level (beginner, intermediate, or advanced), saved with their profile; new profiles default to beginner.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      difficulty: z.enum(["beginner", "intermediate", "advanced"]),
    }),
    response: z.object({
      difficulty: z.enum(["beginner", "intermediate", "advanced"]),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      await db
        .update(schema.players)
        .set({ difficulty: args.difficulty, updatedAt: new Date() })
        .where(eq(schema.players.playerKey, args.playerKey));
      ctx.invalidateQueries();
      return { difficulty: args.difficulty };
    },
  }),

  setCarColor: defineAction({
    description:
      "Saves the player's roadmap car color (gold, red, blue, green, purple, or pink) to their profile from the Settings page; the roadmap car renders in the chosen color.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      carColor: z.enum(["gold", "red", "blue", "green", "purple", "pink"]),
    }),
    response: z.object({
      carColor: z.enum(["gold", "red", "blue", "green", "purple", "pink"]),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      await db
        .update(schema.players)
        .set({ carColor: args.carColor, updatedAt: new Date() })
        .where(eq(schema.players.playerKey, args.playerKey));
      ctx.invalidateQueries();
      return { carColor: args.carColor };
    },
  }),

  setBgTheme: defineAction({
    description:
      "Saves the player's app background theme (midnight, ocean, forest, sunset, grape, or rose) to their profile from the Settings page; it recolors the app's page backgrounds and header, never the in-game boards' own scenes.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      bgTheme: z.enum(["midnight", "ocean", "forest", "sunset", "grape", "rose"]),
    }),
    response: z.object({
      bgTheme: z.enum(["midnight", "ocean", "forest", "sunset", "grape", "rose"]),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      await db
        .update(schema.players)
        .set({ bgTheme: args.bgTheme, updatedAt: new Date() })
        .where(eq(schema.players.playerKey, args.playerKey));
      ctx.invalidateQueries();
      return { bgTheme: args.bgTheme };
    },
  }),

  setZipCode: defineAction({
    description:
      "Saves the player's optional ZIP code from the Settings page; when one is set, the Smart Money Roadmap names its road after the street near the player (a small built-in ZIP-to-street table on the client, with a friendly fallback for ZIPs it doesn't know). An empty ZIP clears it, and the roadmap looks exactly as before. It never blocks or changes gameplay.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      zipCode: z
        .string()
        .trim()
        .max(5)
        .regex(/^(\d{5})?$/, "Enter a 5-digit ZIP code, or leave it blank to clear it."),
    }),
    response: z.object({
      zipCode: z.string().nullable(),
    }),
    async handler(ctx, args): Promise<{ zipCode: string | null }> {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const zip = args.zipCode === "" ? null : args.zipCode;
      await db
        .update(schema.players)
        .set({ zipCode: zip, updatedAt: new Date() })
        .where(eq(schema.players.playerKey, args.playerKey));
      ctx.invalidateQueries();
      return { zipCode: zip };
    },
  }),

  setCareer: defineAction({
    description:
      "Saves the player's selected career from the Level 4 (Bill Buster) cover picker. Each selectable career carries its own paycheck (Barista $2,400 up to Software Developer $4,600), and the chosen career sets the run's starting paycheck on every difficulty; the paycheck meter reads \"Paycheck — [Career] · $[amount]\". The stored value is the career key, replacing the earlier free-text career.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      career: z.enum(CAREER_KEYS),
    }),
    response: z.object({
      career: z.string().nullable(),
    }),
    async handler(ctx, args): Promise<{ career: string | null }> {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      await db
        .update(schema.players)
        .set({ career: args.career, updatedAt: new Date() })
        .where(eq(schema.players.playerKey, args.playerKey));
      ctx.invalidateQueries();
      return { career: args.career };
    },
  }),

  saveNotifySignup: defineAction({
    description:
      "Saves (or updates) the player's email on the new-levels notify list, offered on the Level 8 win screen and the completed Roadmap once all 8 stops are cleared: when the next Smart Money Roadmap levels drop in January 2027, the owner emails this list. One signup per player — re-submitting replaces the saved email. The email format is validated server-side.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .min(3)
        .max(254)
        .regex(
          /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
          "Please enter a valid email address, like you@example.com.",
        ),
    }),
    response: notifySignupResponse,
    async handler(ctx, args): Promise<z.infer<typeof notifySignupResponse>> {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const now = new Date();
      await db
        .insert(schema.notifySignups)
        .values({ playerKey: args.playerKey, email: args.email })
        .onConflictDoUpdate({
          target: schema.notifySignups.playerKey,
          set: { email: args.email, updatedAt: now },
        });
      ctx.invalidateQueries();
      return { email: args.email };
    },
  }),

  recordLevel1Result: defineAction({
    description:
      "Records a finished Level 1 Coin Catch run: coins carry in-level point values (10/15/20, rare 100) toward a per-difficulty score target; a win banks a flat 35 wallet coins (45 on Advanced) and updates best score and win count. At every difficulty, reaching the target banks the win immediately and the run continues in a Bonus Reward phase — to 1,000 points at every difficulty. The Bonus Reward phase's final score is saved with alreadyBanked=true, which pays the bonus-phase earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the target (max 40 on Beginner, 40 on Intermediate, 35 on Advanced), kept even when the Bonus Reward ends on the 3rd fee or the missed-points limit; it never re-pays the win prize or counts a second win. Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize (35→40, 45→50), paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 coins caught, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      coinsCaught: z.number().int().min(0).max(1000),
      score: z.number().int().min(0).max(100000),
      won: z.boolean(),
      // Bonus phase only (every difficulty): the win was already banked
      // when the player crossed the target, so this final call never
      // pays the win prize a second time or counts a second win — it
      // saves the final best score and pays the bonus-phase earnings
      // (5 coins per full 100 bonus points) once, at the run's end.
      alreadyBanked: z.boolean().optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      balance: z.number(),
      level1Best: z.number(),
      level1Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // Coin values are in-level score only — they never pay into the
      // wallet directly. A win (score at or past the difficulty target)
      // banks a flat 35 wallet coins on Beginner/Intermediate, 45 on
      // Advanced (including its +10 challenge bonus), no matter which
      // coins were caught. A non-win still banks 1 wallet coin per coin
      // caught, as before.
      // Single atomic UPDATE so concurrent calls can never lose an award.
      const WIN_TARGETS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const won = args.won && args.score >= WIN_TARGETS[player.difficulty];
      // Bonus-phase final save: the win payout was already banked at
      // the target, so never re-pay it and don't count another win.
      // Instead this call pays the bonus-phase earnings, once, now
      // that the run has ended: 5 wallet coins per full 100 bonus
      // points beyond the target, with the score clamped to the
      // bonus cap — 1,000 at every difficulty (Beginner → max 40;
      // Intermediate → max 40; Advanced → max 35). Paying only here, on
      // the final score, means reopening or replaying mid-run can't
      // farm it, and the player keeps the bonus coins however the
      // Bonus Reward ended (cap, 3rd fee, or missed-points limit).
      const alreadyBanked = args.alreadyBanked === true;
      const BONUS_CAPS = { beginner: 1000, intermediate: 1000, advanced: 1000 } as const;
      const bonusAward = won
        ? Math.floor(
            Math.max(
              0,
              Math.min(args.score, BONUS_CAPS[player.difficulty]) -
                WIN_TARGETS[player.difficulty],
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped —
      // small, and they stack when several pieces are worn.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 coins caught, paid once
      // when the run ENDS — the alreadyBanked final save after a win,
      // or the single final call of a non-win. The mid-run win bank
      // (won, not alreadyBanked) is not the end, so it never pays here.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor(args.coinsCaught / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.coinsCaught) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level1Best: sql`max(${schema.players.level1Best}, ${args.score})`,
          level1Wins: sql`${schema.players.level1Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level1Best: schema.players.level1Best,
          level1Wins: schema.players.level1Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel1Result: update returned no rows");
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        balance: row.coins,
        level1Best: row.level1Best,
        level1Wins: row.level1Wins,
      };
    },
  }),

  recordLevel2Result: defineAction({
    description:
      "Records a finished Level 2 Budget Maze run: the player shops a grocery list on a fixed budget (Beginner $45 / 6 needs, Intermediate $40 / 8 needs, Advanced $35 / 10 needs — the lists include pet food, Dog Food $6.99 and Cat Food $5.49, and every list still completes within its budget at store-brand prices); collecting every list need without going over budget wins and banks a flat 35 wallet coins (45 on Advanced) and updates best score and win count. Reaching the win banks the prize immediately and the run continues in a Bonus Reward phase toward a points cap of 1,000 at every difficulty; the Bonus Reward phase's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the win-goal score (150 / 200 / 250 by difficulty; max 40 / 40 / 35), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win. A non-win banks 1 wallet coin per need collected. At a shelf decision the player may instead check out and end the trip there: the final save reports checkedOut=true with the trip's spentCents, and the server pays a one-time +5 coins for staying in budget only on that final save (never on the mid-run win bank), only when at least 2 needs were collected and the reported spend is at or under the difficulty's budget (plus the Money Bag's $5 overspend forgiveness when the bag is equipped) — so entering and immediately checking out cannot farm it. Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 needs collected, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      needsCollected: z.number().int().min(0).max(500),
      score: z.number().int().min(0).max(100000),
      won: z.boolean(),
      // Bonus phase only: the win was already banked when the list
      // was completed, so this final call never pays the win prize a
      // second time or counts a second win — it saves the final best
      // score and pays the bonus-phase earnings once, at run end.
      alreadyBanked: z.boolean().optional(),
      // Checkout at a shelf decision: the player ended the trip early
      // on purpose. The final save reports the trip's total spend so
      // the server can verify the stay-in-budget +5 itself.
      checkedOut: z.boolean().optional(),
      spentCents: z.number().int().min(0).max(100000).optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      checkoutAwarded: z.number(),
      balance: z.number(),
      level2Best: z.number(),
      level2Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // The win is list-based: every need on the difficulty's shopping
      // list collected (the client also enforces the budget; the
      // server validates the list size so a win can't be claimed
      // short of a full list). Bonus math mirrors Level 1: the
      // win-goal score is the list's base points (25 per need).
      const LIST_SIZES = { beginner: 6, intermediate: 8, advanced: 10 } as const;
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const BONUS_CAPS = { beginner: 1000, intermediate: 1000, advanced: 1000 } as const;
      const BUDGETS = { beginner: 4500, intermediate: 4000, advanced: 3500 } as const;
      const won = args.won && args.needsCollected >= LIST_SIZES[player.difficulty];
      const alreadyBanked = args.alreadyBanked === true;
      const bonusAward = won
        ? Math.floor(
            Math.max(
              0,
              Math.min(args.score, BONUS_CAPS[player.difficulty]) -
                WIN_GOALS[player.difficulty],
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 needs collected, paid once
      // when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor(args.needsCollected / 10)
          : 0;
      // Checkout bonus: +5 for checking out at a shelf decision while
      // staying in budget. Verified here, on the run's final save only
      // (the alreadyBanked save after a win, or the single save of a
      // non-win) — never on the mid-run win bank — and only for a real
      // trip: at least 2 needs collected and the reported spend at or
      // under the difficulty's budget, plus the Money Bag's $5
      // overspend forgiveness when the bag is equipped. Entering and
      // immediately checking out therefore pays nothing extra.
      const bagOn = perkAccessories.some(
        (a) => a.key === "money-bag" && a.equipped,
      );
      const checkoutAwarded =
        args.checkedOut === true &&
        (alreadyBanked || !won) &&
        args.spentCents != null &&
        args.needsCollected >= 2 &&
        args.spentCents <= BUDGETS[player.difficulty] + (bagOn ? 500 : 0)
          ? 5
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.needsCollected) +
        crownAwarded +
        sparkleAwarded +
        checkoutAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level2Best: sql`max(${schema.players.level2Best}, ${args.score})`,
          level2Wins: sql`${schema.players.level2Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level2Best: schema.players.level2Best,
          level2Wins: schema.players.level2Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel2Result: update returned no rows");
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        checkoutAwarded,
        balance: row.coins,
        level2Best: row.level2Best,
        level2Wins: row.level2Wins,
      };
    },
  }),

  recordLevel3Result: defineAction({
    description:
      "Records a finished Level 3 Car Lot Cruise run: a walk-the-lot choice game where the player inspects cars, reveals each car's true total (sticker + tax & fees + first-year insurance + first-year gas & upkeep), handles the salesperson's add-on pitches, negotiates (a down payment plus countering Jay's interest rate — each counter that lowers the rate earns points), and wins by signing for a car whose true total plus accepted add-ons fits the difficulty's car budget (Beginner $18,000 / Intermediate $15,000 / Advanced $12,000) with at least $500 of cushion left — or, when a negotiated deal is still over budget, by paying the gap out of Vault coins via payLevel3VaultGap. A win banks a flat 35 wallet coins (45 on Advanced) and updates best score and win count; the server only counts a win when the client reports the car was actually signed (signed=true). Signing banks the prize immediately and the run continues in a Bonus Reward phase of quick YES/NO offers from Jay toward a points cap of 500 at every difficulty (Level 3 only — Levels 1 and 2 keep their 1,000 cap); the Bonus Reward phase's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the win-goal score (150 / 200 / 250 by difficulty; max 15 / 15 / 10), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win. A non-win banks 1 wallet coin per smart decision (a declined pitch, a walked-away car that didn't fit, or a correct call in the Bonus Reward). Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 smart decisions, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      smartDecisions: z.number().int().min(0).max(500),
      score: z.number().int().min(0).max(100000),
      won: z.boolean(),
      // The win is signing-based: the client reports the player
      // signed for a car that fit the budget with cushion. The
      // server requires it so a win can't be claimed without the
      // signing moment (the score alone proves nothing here — a
      // run's points vary with how many pitches were declined).
      signed: z.boolean(),
      // Bonus phase only: the win was already banked at signing,
      // so this final call never pays the win prize a second time
      // or counts a second win — it saves the final best score and
      // pays the bonus-phase earnings once, at run end.
      alreadyBanked: z.boolean().optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      balance: z.number(),
      level3Best: z.number(),
      level3Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      // Level 3's Bonus Reward ends at 500 (Vonya's call, Nov 20,
      // 2026) — Levels 1 and 2 keep their own 1,000 cap in their
      // record actions; this one is Level 3 only.
      const BONUS_CAPS = { beginner: 500, intermediate: 500, advanced: 500 } as const;
      const won = args.won && args.signed;
      const alreadyBanked = args.alreadyBanked === true;
      const bonusAward = won
        ? Math.floor(
            Math.max(
              0,
              Math.min(args.score, BONUS_CAPS[player.difficulty]) -
                WIN_GOALS[player.difficulty],
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 smart decisions, paid
      // once when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor(args.smartDecisions / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.smartDecisions) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level3Best: sql`max(${schema.players.level3Best}, ${args.score})`,
          level3Wins: sql`${schema.players.level3Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level3Best: schema.players.level3Best,
          level3Wins: schema.players.level3Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel3Result: update returned no rows");
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        balance: row.coins,
        level3Best: row.level3Best,
        level3Wins: row.level3Wins,
      };
    },
  }),

  recordLevel4Result: defineAction({
    description:
      "Records a finished Level 4 Bill Buster run: at home, the player catches bill envelopes falling into the mailbox across a Monday-to-Friday week and pays each must-pay bill out of the paycheck (the paycheck comes from the player's selected career — $2,400 to $4,600 — on every difficulty; bill counts are 6 / 8 / 9 by difficulty, and even the lowest career paycheck covers every must-pay bill plus the credit-card minimum with a cushion left on every difficulty). Paying every must-pay bill AND reaching the points target (150 / 200 / 250 by difficulty) wins and banks a flat 35 wallet coins (45 on Advanced); the server counts a win only when the client reports at least the difficulty's full must-pay bill count paid and a score at or over the target, so a win can't be claimed short of the bills or the points. Reaching the win banks the prize immediately and the run continues in a Bonus Reward phase toward a points cap of 500 at every difficulty (Level 4 only — Levels 1 and 2 keep their 1,000 cap); during the Bonus Reward a rare golden Bonus Check envelope worth +100 points also falls (about 3% / 6% / 10% of bonus drops by difficulty, bonus phase only, pure gain with no strike or bill attached). The Bonus Reward phase's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the win-goal score (max 15 / 15 / 10), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win, so a duplicate win claim is refused by construction. A non-win banks 1 wallet coin per must-pay bill paid. Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 bills paid (must-pay plus Bonus Reward overtime bills, reported as billsPaidTotal), paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank. When the last must-pay bill is paid, the game's \"Bills are paid!\" prompt lets the player save leftover paycheck money into the Vault (converted client-side at $10 of leftover = 1 coin); the chosen amount arrives as vaultSaveCoins and is credited to the Vault on the run's final save only — logged in Vault activity and milestone-checked like any other deposit, and never double-credited because the run-claim guard refuses a retried final save.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      // Must-pay bills paid this run — the win is validated against
      // the difficulty's full must-pay list size.
      billsPaid: z.number().int().min(0).max(500),
      // Every bill paid including Bonus Reward overtime bills — the
      // Sparkle Coin Trail's collection count.
      billsPaidTotal: z.number().int().min(0).max(5000).optional(),
      score: z.number().int().min(0).max(100000),
      won: z.boolean(),
      // Per-run token the client generates when the week starts.
      // The win bank and the run's final payment each land at most
      // once per runId (tracked in level4_run_claims): a retried or
      // replayed call with the same runId is refused — it pays
      // nothing and counts no second win.
      runId: z.string().min(8).max(80).optional(),
      // Bonus phase only: the win was already banked when the last
      // bill was paid and the target reached, so this final call
      // never pays the win prize a second time or counts a second
      // win — it saves the final best score and pays the bonus-phase
      // earnings once, at run end.
      alreadyBanked: z.boolean().optional(),
      // The "Bills are paid!" choice: Vault coins the player chose to
      // save out of their leftover paycheck (the client converts
      // leftover dollars at $10 = 1 coin, so a whole week's leftover
      // is worth at most ~65). Credited to the Vault only on this
      // run's final save — the run-claim guard makes that land at
      // most once per run — and logged in Vault activity like any
      // other deposit. Never read on the mid-run win bank.
      vaultSaveCoins: z.number().int().min(0).max(500).optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      vaultSaved: z.number(),
      balance: z.number(),
      level4Best: z.number(),
      level4Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // The win is bills-plus-points: every must-pay bill on the
      // difficulty's list paid (6 / 8 / 9) AND the points target
      // reached (150 / 200 / 250) — the client enforces the week,
      // the paycheck, and the strikes; the server validates the two
      // numbers a win claim stands on. Bonus cap is 500 at every
      // difficulty — Level 4 only (Vonya's call, Nov 21, 2026:
      // the 1,000-point bonus ran too long); Levels 1–2 keep their
      // own 1,000 cap in their record actions.
      const BILL_COUNTS = { beginner: 6, intermediate: 8, advanced: 9 } as const;
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const BONUS_CAPS = { beginner: 500, intermediate: 500, advanced: 500 } as const;
      const won =
        args.won &&
        args.billsPaid >= BILL_COUNTS[player.difficulty] &&
        args.score >= WIN_GOALS[player.difficulty];
      const alreadyBanked = args.alreadyBanked === true;
      // Duplicate-claim guard: with a runId, the win bank pays at
      // most once per run and the run's final payment (the
      // alreadyBanked save after a win, or a non-win's single save)
      // pays at most once per run. Claim the run row first (unique
      // runId) — the same claim-first pattern as Level 3's Vault
      // covers — then read its flags.
      const isWinBank = won && !alreadyBanked;
      const isFinalSave = alreadyBanked || !won;
      let claim: { winPaid: number; finalPaid: number } | null = null;
      if (args.runId) {
        await db
          .insert(schema.level4RunClaims)
          .values({ playerKey: args.playerKey, runId: args.runId })
          .onConflictDoNothing();
        const claimRows = await db
          .select()
          .from(schema.level4RunClaims)
          .where(eq(schema.level4RunClaims.runId, args.runId))
          .limit(1);
        claim = claimRows[0] ?? null;
      }
      const refused =
        claim != null &&
        ((isWinBank && claim.winPaid === 1) ||
          (isFinalSave && claim.finalPaid === 1));
      if (refused) {
        return {
          coinsAwarded: 0,
          sparkleAwarded: 0,
          crownAwarded: 0,
          vaultSaved: 0,
          balance: player.coins,
          level4Best: player.level4Best,
          level4Wins: player.level4Wins,
        };
      }
      const bonusAward = won
        ? Math.floor(
            Math.max(
              0,
              Math.min(args.score, BONUS_CAPS[player.difficulty]) -
                WIN_GOALS[player.difficulty],
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 bills paid, paid once
      // when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor((args.billsPaidTotal ?? args.billsPaid) / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.billsPaid) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level4Best: sql`max(${schema.players.level4Best}, ${args.score})`,
          level4Wins: sql`${schema.players.level4Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level4Best: schema.players.level4Best,
          level4Wins: schema.players.level4Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel4Result: update returned no rows");
      // The payment landed: mark this run's claim so a retry of the
      // same call is refused above instead of paying twice.
      if (args.runId && claim) {
        await db
          .update(schema.level4RunClaims)
          .set({
            ...(isWinBank ? { winPaid: 1 } : {}),
            ...(isFinalSave ? { finalPaid: 1 } : {}),
          })
          .where(eq(schema.level4RunClaims.runId, args.runId));
      }
      // The "Bills are paid!" Vault save lands here — on the run's
      // final save only, after the claim flag is set, so a retried
      // call (refused above) can never credit it twice. It is a real
      // Vault deposit: balance up, an activity entry, and any
      // milestone prizes the new balance earns.
      let vaultSaved = 0;
      let balance = row.coins;
      if (isFinalSave && (args.vaultSaveCoins ?? 0) > 0) {
        vaultSaved = args.vaultSaveCoins ?? 0;
        await db
          .update(schema.players)
          .set({
            vaultCoins: sql`${schema.players.vaultCoins} + ${vaultSaved}`,
            vaultLastAccrual: player.vaultLastAccrual ?? new Date(),
            updatedAt: new Date(),
          })
          .where(eq(schema.players.playerKey, args.playerKey));
        await logVaultTransaction(
          db,
          args.playerKey,
          "Bill Buster · Saved from leftover paycheck",
          vaultSaved,
        );
        await awardMilestones(db, args.playerKey);
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        balance = fresh.coins;
      }
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        vaultSaved,
        balance,
        level4Best: row.level4Best,
        level4Wins: row.level4Wins,
      };
    },
  }),

  recordLevel5Result: defineAction({
    description:
      "Records a finished Level 5 Temptation Trip run: Vonya walks her neighborhood street over a weekend while six friends invite her out, and each invitation gets one of three kind answers — go all in, make it cheaper, or say no kindly — against a fixed fun budget ($140 / $120 / $100 by difficulty, the 30% wants slice planned on purpose). Answering all 6 invitations AND reaching the points target (150 / 200 / 250 by difficulty) wins and banks a flat 35 wallet coins (45 on Advanced); the server counts a win only when the client reports all 6 invitations answered and a score at or over the target, so a win can't be claimed short of the weekend or the points. Reaching the win banks the prize at the moment the last invitation is answered, and after the \"Weekend done!\" wrap-up the player may continue into a Bonus Reward of quick YES/NO last-minute invite rounds toward a points cap of 500 at every difficulty (the shorter cap Vonya picked for Levels 3 and 4 — 1,000 ran too long). The Bonus Reward's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the win-goal score (max 15 / 15 / 10), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win, so a duplicate win claim is refused by construction. A non-win banks 1 wallet coin per invitation answered. Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 save-coins collected on the street, reported as saveCoinsCollected, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank. When the weekend ends, the wrap-up lets the player save leftover fun money into the Vault (converted client-side at $10 of leftover = 1 coin); the chosen amount arrives as vaultSaveCoins and is credited to the Vault on the run's final save only — logged in Vault activity as \"Temptation Trip · Saved from leftover fun budget\" and milestone-checked like any other deposit, and never double-credited because the run-claim guard refuses a retried final save.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      // Invitations answered this run (of 6) — the win is validated
      // against the full weekend of 6.
      invitationsAnswered: z.number().int().min(0).max(6),
      // Save-coins collected on the street — the Sparkle Coin
      // Trail's collection count.
      saveCoinsCollected: z.number().int().min(0).max(5000).optional(),
      score: z.number().int().min(0).max(100000),
      won: z.boolean(),
      // Per-run token the client generates when the weekend starts.
      // The win bank and the run's final payment each land at most
      // once per runId (tracked in level5_run_claims): a retried or
      // replayed call with the same runId is refused — it pays
      // nothing and counts no second win.
      runId: z.string().min(8).max(80).optional(),
      // Bonus phase only: the win was already banked when the last
      // invitation was answered and the target reached, so this
      // final call never pays the win prize a second time or counts
      // a second win — it saves the final best score and pays the
      // bonus-phase earnings once, at run end.
      alreadyBanked: z.boolean().optional(),
      // The "Weekend done!" choice: Vault coins the player chose to
      // save out of their leftover fun budget (the client converts
      // leftover dollars at $10 = 1 coin, so a whole weekend's
      // leftover is worth at most 14). Credited to the Vault only on
      // this run's final save — the run-claim guard makes that land
      // at most once per run — and logged in Vault activity like any
      // other deposit. Never read on the mid-run win bank.
      vaultSaveCoins: z.number().int().min(0).max(500).optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      vaultSaved: z.number(),
      balance: z.number(),
      level5Best: z.number(),
      level5Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // The win is weekend-plus-points: all 6 invitations answered
      // AND the points target reached (150 / 200 / 250) — the client
      // enforces the walk, the fun budget, and the strikes; the
      // server validates the two numbers a win claim stands on.
      // Bonus cap is 500 at every difficulty (Vonya's call for
      // Levels 3–5: the 1,000-point bonus ran too long); Levels 1–2
      // keep their own 1,000 cap in their record actions.
      const INVITATION_COUNT = 6;
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const BONUS_CAPS = { beginner: 500, intermediate: 500, advanced: 500 } as const;
      const won =
        args.won &&
        args.invitationsAnswered >= INVITATION_COUNT &&
        args.score >= WIN_GOALS[player.difficulty];
      const alreadyBanked = args.alreadyBanked === true;
      // Duplicate-claim guard: with a runId, the win bank pays at
      // most once per run and the run's final payment (the
      // alreadyBanked save after a win, or a non-win's single save)
      // pays at most once per run. Claim the run row first (unique
      // runId) — the same claim-first pattern as Level 4's run
      // claims — then read its flags.
      const isWinBank = won && !alreadyBanked;
      const isFinalSave = alreadyBanked || !won;
      let claim: { winPaid: number; finalPaid: number } | null = null;
      if (args.runId) {
        await db
          .insert(schema.level5RunClaims)
          .values({ playerKey: args.playerKey, runId: args.runId })
          .onConflictDoNothing();
        const claimRows = await db
          .select()
          .from(schema.level5RunClaims)
          .where(eq(schema.level5RunClaims.runId, args.runId))
          .limit(1);
        claim = claimRows[0] ?? null;
      }
      const refused =
        claim != null &&
        ((isWinBank && claim.winPaid === 1) ||
          (isFinalSave && claim.finalPaid === 1));
      if (refused) {
        return {
          coinsAwarded: 0,
          sparkleAwarded: 0,
          crownAwarded: 0,
          vaultSaved: 0,
          balance: player.coins,
          level5Best: player.level5Best,
          level5Wins: player.level5Wins,
        };
      }
      const bonusAward = won
        ? Math.floor(
            Math.max(
              0,
              Math.min(args.score, BONUS_CAPS[player.difficulty]) -
                WIN_GOALS[player.difficulty],
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 save-coins collected,
      // paid once when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor((args.saveCoinsCollected ?? 0) / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.invitationsAnswered) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level5Best: sql`max(${schema.players.level5Best}, ${args.score})`,
          level5Wins: sql`${schema.players.level5Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level5Best: schema.players.level5Best,
          level5Wins: schema.players.level5Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel5Result: update returned no rows");
      // The payment landed: mark this run's claim so a retry of the
      // same call is refused above instead of paying twice.
      if (args.runId && claim) {
        await db
          .update(schema.level5RunClaims)
          .set({
            ...(isWinBank ? { winPaid: 1 } : {}),
            ...(isFinalSave ? { finalPaid: 1 } : {}),
          })
          .where(eq(schema.level5RunClaims.runId, args.runId));
      }
      // The "Weekend done!" Vault save lands here — on the run's
      // final save only, after the claim flag is set, so a retried
      // call (refused above) can never credit it twice. It is a real
      // Vault deposit: balance up, an activity entry, and any
      // milestone prizes the new balance earns.
      let vaultSaved = 0;
      let balance = row.coins;
      if (isFinalSave && (args.vaultSaveCoins ?? 0) > 0) {
        vaultSaved = args.vaultSaveCoins ?? 0;
        await db
          .update(schema.players)
          .set({
            vaultCoins: sql`${schema.players.vaultCoins} + ${vaultSaved}`,
            vaultLastAccrual: player.vaultLastAccrual ?? new Date(),
            updatedAt: new Date(),
          })
          .where(eq(schema.players.playerKey, args.playerKey));
        await logVaultTransaction(
          db,
          args.playerKey,
          "Temptation Trip · Saved from leftover fun budget",
          vaultSaved,
        );
        await awardMilestones(db, args.playerKey);
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        balance = fresh.coins;
      }
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        vaultSaved,
        balance,
        level5Best: row.level5Best,
        level5Wins: row.level5Wins,
      };
    },
  }),

  recordLevel6Result: defineAction({
    description:
      "Records a finished Level 6 House Hunt run: the player drives their roadmap car down their own street at golden hour (the street sign wears the name from their saved ZIP code) and pulls over to inspect three homes for sale against their pre-approval budget (Beginner $550,000 / Intermediate $520,000 / Advanced $500,000 — the max home price). Signing a house that fits the pre-approval with at least $10,000 of cushion left (accepted price plus closing costs within budget) — or covering the over-budget gap from the Vault via payLevel6VaultGap — AND reaching the points target (150 / 200 / 250 by difficulty) wins and banks a flat 35 wallet coins (45 on Advanced); the server counts a win only when the client reports a fitting house was actually signed (signed=true) and a score at or over the target, so a win can't be claimed without the signing moment or the points. Reaching the win banks the prize at the signing moment, and after the receipt the player may continue into a Bonus Reward of quick YES/NO open-house rounds toward a points cap of 500 at every difficulty (the shorter cap Vonya picked for Levels 3, 4 and 5 — the 1,000 cap is retired). The Bonus Reward's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the win-goal score (max 15 / 15 / 10), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win, so a duplicate win claim is refused by construction. A non-win banks 1 wallet coin per smart decision (an inspected house, a declined realtor pitch, a walked-away house that didn't fit, a smart call in the Bonus Reward). Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 smart decisions, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      // Smart decisions this run — the non-win payout count and the
      // Sparkle Coin Trail's collection count.
      smartDecisions: z.number().int().min(0).max(500),
      score: z.number().int().min(0).max(100000),
      won: z.boolean(),
      // The win is signing-based: the client reports the player
      // signed for a house that fit the pre-approval with cushion
      // (or covered the gap from the Vault). The server requires
      // it so a win can't be claimed without the signing moment.
      signed: z.boolean(),
      // Per-run token the client generates when the hunt starts.
      // The win bank and the run's final payment each land at most
      // once per runId (tracked in level6_run_claims): a retried or
      // replayed call with the same runId is refused — it pays
      // nothing and counts no second win.
      runId: z.string().min(8).max(80).optional(),
      // Bonus phase only: the win was already banked at signing,
      // so this final call never pays the win prize a second time
      // or counts a second win — it saves the final best score and
      // pays the bonus-phase earnings once, at run end.
      alreadyBanked: z.boolean().optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      balance: z.number(),
      level6Best: z.number(),
      level6Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // The win is signing-plus-points: a fitting house signed AND
      // the points target reached (150 / 200 / 250) — the client
      // enforces the walk, the budgets, the cushion and the gap
      // cover; the server validates the two numbers a win claim
      // stands on. Bonus cap is 500 at every difficulty (Vonya's
      // call for Levels 3–6: the 1,000-point bonus ran too long);
      // Levels 1–2 keep their own 1,000 cap in their record actions.
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const BONUS_CAPS = { beginner: 500, intermediate: 500, advanced: 500 } as const;
      const won =
        args.won && args.signed && args.score >= WIN_GOALS[player.difficulty];
      const alreadyBanked = args.alreadyBanked === true;
      // Duplicate-claim guard: with a runId, the win bank pays at
      // most once per run and the run's final payment (the
      // alreadyBanked save after a win, or a non-win's single save)
      // pays at most once per run. Claim the run row first (unique
      // runId) — the same claim-first pattern as Level 5's run
      // claims — then read its flags.
      const isWinBank = won && !alreadyBanked;
      const isFinalSave = alreadyBanked || !won;
      let claim: { winPaid: number; finalPaid: number } | null = null;
      if (args.runId) {
        await db
          .insert(schema.level6RunClaims)
          .values({ playerKey: args.playerKey, runId: args.runId })
          .onConflictDoNothing();
        const claimRows = await db
          .select()
          .from(schema.level6RunClaims)
          .where(eq(schema.level6RunClaims.runId, args.runId))
          .limit(1);
        claim = claimRows[0] ?? null;
      }
      const refused =
        claim != null &&
        ((isWinBank && claim.winPaid === 1) ||
          (isFinalSave && claim.finalPaid === 1));
      if (refused) {
        return {
          coinsAwarded: 0,
          sparkleAwarded: 0,
          crownAwarded: 0,
          balance: player.coins,
          level6Best: player.level6Best,
          level6Wins: player.level6Wins,
        };
      }
      const bonusAward = won
        ? Math.floor(
            Math.max(
              0,
              Math.min(args.score, BONUS_CAPS[player.difficulty]) -
                WIN_GOALS[player.difficulty],
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 smart decisions, paid
      // once when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor(args.smartDecisions / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.smartDecisions) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level6Best: sql`max(${schema.players.level6Best}, ${args.score})`,
          level6Wins: sql`${schema.players.level6Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level6Best: schema.players.level6Best,
          level6Wins: schema.players.level6Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel6Result: update returned no rows");
      // The payment landed: mark this run's claim so a retry of the
      // same call is refused above instead of paying twice.
      if (args.runId && claim) {
        await db
          .update(schema.level6RunClaims)
          .set({
            ...(isWinBank ? { winPaid: 1 } : {}),
            ...(isFinalSave ? { finalPaid: 1 } : {}),
          })
          .where(eq(schema.level6RunClaims.runId, args.runId));
      }
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        balance: row.coins,
        level6Best: row.level6Best,
        level6Wins: row.level6Wins,
      };
    },
  }),

  recordLevel7Result: defineAction({
    description:
      "Records a finished Level 7 Credit Comeback run: at the bright Credit Comeback Center (a credit-union office), Vonya catches falling credit cards and statements under a big score meter — good moves (on-time payments, balances under 30% of the limit, old cards in good standing, limit increases, fixed disputes) earn points instantly, while catching a bad card (late payment, maxed-out card, mystery collection, hard inquiry spam) opens its card so the player picks a smart fix (+25) or leaves it (−15 points and 1 strike); a bad card that reaches the floor unanswered dings the score −10 points, and 3 strikes end the run. Reaching the points target (150 / 200 / 250 by difficulty) with fewer than 3 strikes wins and banks a flat 35 wallet coins (45 on Advanced); the server counts a win only when the reported score is at or over the target AND the reported strikes are under 3, so a win can't be claimed short of the points or after the third strike. Reaching the win banks the prize at the crossing moment, and the run continues into a Bonus Reward of quick YES/NO credit-smart rounds (+40 per smart call) and golden Bonus Checks (+100); the regular round's score is capped at 1,000 points at every difficulty, and the Bonus Reward phase counts at most 500 points past the goal (Vonya's caps for Level 7, Nov 24, 2026 — Levels 3–6 keep their 500 total cap). The Bonus Reward's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 bonus points scored beyond the win-goal score, counting at most 500 bonus points (max 25), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win, so a duplicate win claim is refused by construction. A non-win banks 1 wallet coin per good move caught. Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 good moves caught, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      // Good moves caught this run (good cards caught, smart fixes,
      // and smart decision-moment picks) — the non-win payout count
      // and the Sparkle Coin Trail's collection count.
      goodMoves: z.number().int().min(0).max(5000),
      score: z.number().int().min(0).max(100000),
      // Strikes taken in the main run (leaving a bad card unfixed).
      // A win requires fewer than 3 — the run ends at the third.
      strikes: z.number().int().min(0).max(3),
      won: z.boolean(),
      // Per-run token the client generates when the run starts.
      // The win bank and the run's final payment each land at most
      // once per runId (tracked in level7_run_claims): a retried or
      // replayed call with the same runId is refused — it pays
      // nothing and counts no second win.
      runId: z.string().min(8).max(80).optional(),
      // Bonus phase only: the win was already banked when the score
      // crossed the target, so this final call never pays the win
      // prize a second time or counts a second win — it saves the
      // final best score and pays the bonus-phase earnings once, at
      // run end.
      alreadyBanked: z.boolean().optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      balance: z.number(),
      level7Best: z.number(),
      level7Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // The win is points with a clean sheet: the points target
      // reached (150 / 200 / 250) AND fewer than 3 strikes — the
      // client enforces the falling cards, the fixes, and the
      // decision moments; the server validates the two numbers a
      // win claim stands on. Caps (Vonya's call for Level 7,
      // Nov 24, 2026): the regular round's score caps at 1,000
      // points at every difficulty, and the Bonus Reward phase
      // counts at most 500 points past the goal toward bonus coins.
      // Levels 3–6 keep their own 500 total cap in their record
      // actions; Levels 1–2 keep their 1,000 cap.
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const SCORE_CAP = 1000;
      const BONUS_POINTS_CAP = 500;
      // The score this call may stand on: never above the regular
      // round's 1,000-point cap, however the run ended.
      const cappedScore = Math.min(args.score, SCORE_CAP);
      const won =
        args.won &&
        args.score >= WIN_GOALS[player.difficulty] &&
        args.strikes < 3;
      const alreadyBanked = args.alreadyBanked === true;
      // Duplicate-claim guard: with a runId, the win bank pays at
      // most once per run and the run's final payment (the
      // alreadyBanked save after a win, or a non-win's single save)
      // pays at most once per run. Claim the run row first (unique
      // runId) — the same claim-first pattern as Level 4's run
      // claims — then read its flags.
      const isWinBank = won && !alreadyBanked;
      const isFinalSave = alreadyBanked || !won;
      let claim: { winPaid: number; finalPaid: number } | null = null;
      if (args.runId) {
        await db
          .insert(schema.level7RunClaims)
          .values({ playerKey: args.playerKey, runId: args.runId })
          .onConflictDoNothing();
        const claimRows = await db
          .select()
          .from(schema.level7RunClaims)
          .where(eq(schema.level7RunClaims.runId, args.runId))
          .limit(1);
        claim = claimRows[0] ?? null;
      }
      const refused =
        claim != null &&
        ((isWinBank && claim.winPaid === 1) ||
          (isFinalSave && claim.finalPaid === 1));
      if (refused) {
        return {
          coinsAwarded: 0,
          sparkleAwarded: 0,
          crownAwarded: 0,
          balance: player.coins,
          level7Best: player.level7Best,
          level7Wins: player.level7Wins,
        };
      }
      // Bonus earnings: 5 coins per full 100 points past the goal,
      // counting at most the Bonus Reward's 500 points past the goal
      // (max 25), on the score as capped at the regular round's
      // 1,000-point cap.
      const bonusAward = won
        ? Math.floor(
            Math.min(
              Math.max(0, cappedScore - WIN_GOALS[player.difficulty]),
              BONUS_POINTS_CAP,
            ) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 good moves caught, paid
      // once when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor(args.goodMoves / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.goodMoves) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level7Best: sql`max(${schema.players.level7Best}, ${cappedScore})`,
          level7Wins: sql`${schema.players.level7Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level7Best: schema.players.level7Best,
          level7Wins: schema.players.level7Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel7Result: update returned no rows");
      // The payment landed: mark this run's claim so a retry of the
      // same call is refused above instead of paying twice.
      if (args.runId && claim) {
        await db
          .update(schema.level7RunClaims)
          .set({
            ...(isWinBank ? { winPaid: 1 } : {}),
            ...(isFinalSave ? { finalPaid: 1 } : {}),
          })
          .where(eq(schema.level7RunClaims.runId, args.runId));
      }
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        balance: row.coins,
        level7Best: row.level7Best,
        level7Wins: row.level7Wins,
      };
    },
  }),

  recordLevel8Result: defineAction({
    description:
      "Records a finished Level 8 Grow Your Money run — the FINAL stop on the Smart Money Roadmap, at the sunny Money Garden, where Vonya invests her first $100: good investment chances drift down and she catches them (Dividend Coin +25 points, Steady Growth +30, rare golden Compound Bonus +40), while catching a hype trap (Hot Tip Stock, High-Fee Fund, Get-Rich-Quick Scheme) opens a fix-it sheet with a kind Vonya tip — the smart call pays +25, the hype call costs −15 points (and 1 strike on the two money-losing traps); a trap that reaches the floor costs −10 points, and 3 strikes end the run. Two or three $100 decision moments pause the run (split the $100 diversified, stay invested through a dip, pick the low fee). Reaching the points target (150 / 200 / 250 by difficulty) with fewer than 3 strikes wins and banks a flat 35 wallet coins (45 on Advanced); the server counts a win only when the reported score is at or over the target AND the reported strikes are under 3, so a win can't be claimed short of the points or after the third strike. Reaching the win banks the prize at the crossing moment, and the run continues into a Bonus Reward of quick YES/NO investment rounds (+40 per smart call) and golden Bonus Checks (+100); the whole run's score is capped at 500 points (the Levels 3–6 total-cap pattern), so the Bonus Reward counts at most 500 − target points past the goal toward bonus coins. The Bonus Reward's final score is saved with alreadyBanked=true, which pays the bonus earnings exactly once, at the end of the run: 5 wallet coins per full 100 points scored beyond the win-goal score, counted on the score as capped at 500 (a 900-point final pays exactly what a 500-point final pays), kept however the Bonus Reward ended; it never re-pays the win prize or counts a second win, so a duplicate win claim is refused by construction. A non-win banks 1 wallet coin per good catch. Accessory perks (only while equipped, checked server-side): the Golden Crown adds +5 to the win prize, paid with the win bank; the Sparkle Coin Trail pays +1 wallet coin per full 10 good catches, paid once when the run ends (on the alreadyBanked final save for a win, or on the single final call for a non-win) — never on the mid-run win bank.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      // Good catches this run (good chances caught, smart trap
      // fixes, and smart decision-moment picks) — the non-win
      // payout count and the Sparkle Coin Trail's collection count.
      goodMoves: z.number().int().min(0).max(5000),
      score: z.number().int().min(0).max(100000),
      // Strikes taken in the main run (falling for a hype trap).
      // A win requires fewer than 3 — the run ends at the third.
      strikes: z.number().int().min(0).max(3),
      won: z.boolean(),
      // Per-run token the client generates when the run starts.
      // The win bank and the run's final payment each land at most
      // once per runId (tracked in level8_run_claims): a retried or
      // replayed call with the same runId is refused — it pays
      // nothing and counts no second win.
      runId: z.string().min(8).max(80).optional(),
      // Bonus phase only: the win was already banked when the score
      // crossed the target, so this final call never pays the win
      // prize a second time or counts a second win — it saves the
      // final best score and pays the bonus-phase earnings once, at
      // run end.
      alreadyBanked: z.boolean().optional(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      sparkleAwarded: z.number(),
      crownAwarded: z.number(),
      balance: z.number(),
      level8Best: z.number(),
      level8Wins: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // The win is points with a clean sheet: the points target
      // reached (150 / 200 / 250) AND fewer than 3 strikes — the
      // client enforces the falling chances, the trap sheets, and
      // the decision moments; the server validates the two numbers
      // a win claim stands on. Cap (the Levels 3–6 pattern): the
      // whole run's score caps at 500 points, so the Bonus Reward
      // counts at most 500 − target points past the goal toward
      // bonus coins, however high the reported final climbs.
      const WIN_GOALS = { beginner: 150, intermediate: 200, advanced: 250 } as const;
      const SCORE_CAP = 500;
      // The score this call may stand on: never above the run's
      // 500-point cap, however the run ended.
      const cappedScore = Math.min(args.score, SCORE_CAP);
      const won =
        args.won &&
        args.score >= WIN_GOALS[player.difficulty] &&
        args.strikes < 3;
      const alreadyBanked = args.alreadyBanked === true;
      // Duplicate-claim guard: with a runId, the win bank pays at
      // most once per run and the run's final payment (the
      // alreadyBanked save after a win, or a non-win's single save)
      // pays at most once per run. Claim the run row first (unique
      // runId) — the same claim-first pattern as Level 4's run
      // claims — then read its flags.
      const isWinBank = won && !alreadyBanked;
      const isFinalSave = alreadyBanked || !won;
      let claim: { winPaid: number; finalPaid: number } | null = null;
      if (args.runId) {
        await db
          .insert(schema.level8RunClaims)
          .values({ playerKey: args.playerKey, runId: args.runId })
          .onConflictDoNothing();
        const claimRows = await db
          .select()
          .from(schema.level8RunClaims)
          .where(eq(schema.level8RunClaims.runId, args.runId))
          .limit(1);
        claim = claimRows[0] ?? null;
      }
      const refused =
        claim != null &&
        ((isWinBank && claim.winPaid === 1) ||
          (isFinalSave && claim.finalPaid === 1));
      if (refused) {
        return {
          coinsAwarded: 0,
          sparkleAwarded: 0,
          crownAwarded: 0,
          balance: player.coins,
          level8Best: player.level8Best,
          level8Wins: player.level8Wins,
        };
      }
      // Bonus earnings: 5 coins per full 100 points past the goal,
      // counted on the score as capped at the run's 500-point cap.
      const bonusAward = won
        ? Math.floor(
            Math.max(0, cappedScore - WIN_GOALS[player.difficulty]) / 100,
          ) * 5
        : 0;
      // Accessory perks, checked against what's actually equipped.
      const perkAccessories = await getAccessories(db, args.playerKey);
      const crownOn = perkAccessories.some(
        (a) => a.key === "golden-crown" && a.equipped,
      );
      const sparkleOn = perkAccessories.some(
        (a) => a.key === "sparkle-trail" && a.equipped,
      );
      // Golden Crown: +5 on the win prize, paid with the win bank.
      const crownAwarded = won && !alreadyBanked && crownOn ? 5 : 0;
      // Sparkle Coin Trail: +1 per full 10 good catches, paid
      // once when the run ENDS — never on the mid-run win bank.
      const sparkleAwarded =
        sparkleOn && (alreadyBanked || !won)
          ? Math.floor(args.goodMoves / 10)
          : 0;
      const awarded =
        (alreadyBanked
          ? bonusAward
          : won
            ? player.difficulty === "advanced"
              ? 45
              : 35
            : args.goodMoves) +
        crownAwarded +
        sparkleAwarded;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          level8Best: sql`max(${schema.players.level8Best}, ${cappedScore})`,
          level8Wins: sql`${schema.players.level8Wins} + ${won && !alreadyBanked ? 1 : 0}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          level8Best: schema.players.level8Best,
          level8Wins: schema.players.level8Wins,
        });
      const row = updated[0];
      if (!row) throw new Error("recordLevel8Result: update returned no rows");
      // The payment landed: mark this run's claim so a retry of the
      // same call is refused above instead of paying twice.
      if (args.runId && claim) {
        await db
          .update(schema.level8RunClaims)
          .set({
            ...(isWinBank ? { winPaid: 1 } : {}),
            ...(isFinalSave ? { finalPaid: 1 } : {}),
          })
          .where(eq(schema.level8RunClaims.runId, args.runId));
      }
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        sparkleAwarded,
        crownAwarded,
        balance: row.coins,
        level8Best: row.level8Best,
        level8Wins: row.level8Wins,
      };
    },
  }),

  awardGift: defineAction({
    description:
      "Saves a gift of giving the player caught in Level 2's Bonus Reward — a pie, cookie, or cake dessert — to their account. Gifts wait in the Vault's Gifts to Give section; giving one to another player opens when Friends arrives at the public launch, so this only records the earned gift and returns the player's counts by kind.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      giftKey: z.enum(["pie", "cookie", "cake"]),
    }),
    response: z.object({
      gifts: z.object({ pie: z.number(), cookie: z.number(), cake: z.number() }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      await db.insert(schema.playerGifts).values({
        playerKey: args.playerKey,
        giftKey: args.giftKey,
      });
      const gifts = await getGiftCounts(db, args.playerKey);
      ctx.invalidateQueries();
      return { gifts };
    },
  }),

  awardCarAccessory: defineAction({
    description:
      "Saves a car accessory the player earned in Level 3's Bonus Reward — Tinted Windows, Gold Rims, or a Spoiler, won at point marks past the goal. Accessories are kept in the Vault's Car Accessories section and dress up the player's roadmap car. Earning the same accessory twice changes nothing (no duplicates), so replays and repeat calls are harmless.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      accessoryKey: z.enum(["tinted-windows", "gold-rims", "spoiler"]),
    }),
    response: z.object({
      carAccessories: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const owned = await getCarAccessories(db, args.playerKey);
      if (!owned.includes(args.accessoryKey)) {
        await db
          .insert(schema.playerCarAccessories)
          .values({ playerKey: args.playerKey, accessoryKey: args.accessoryKey })
          .onConflictDoNothing();
      }
      const carAccessories = await getCarAccessories(db, args.playerKey);
      ctx.invalidateQueries();
      return { carAccessories };
    },
  }),

  payLevel3VaultGap: defineAction({
    description:
      "Pays the over-budget gap on a negotiated Level 3 signing out of the player's Vault coins (the client prices the gap at 1 coin per $500, rounded up, from the negotiated true-cost-with-the-loan versus the difficulty budget). The debit is server-verified against the real Vault balance with the Vault's atomic conditional-update pattern, and it is keyed by a per-run, per-car coverId: the cover row is claimed first, so a retried or replayed call with the same coverId returns alreadyPaid and never charges twice. A successful debit is also written to the player's Vault transaction history, labeled with the car (e.g. 'Level 3 · Dream Cruiser VX1 gap payment') for exactly the coins charged, so the payment shows in the Vault's activity list and on the run's sales receipt with the same amount everywhere. Fails cleanly — claiming nothing — when the Vault balance can't cover the coins, so the player can be offered the work-harder path instead.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      coverId: z.string().min(8).max(80),
      coins: z.number().int().min(1).max(10000),
      // The car being signed for — used only for the history label.
      carName: z.string().min(1).max(60).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      alreadyPaid: z.boolean(),
      charged: z.number(),
      vaultCoins: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // Already covered? A retry of a payment that landed returns
      // success without charging again.
      const existing = await db
        .select()
        .from(schema.level3VaultCovers)
        .where(eq(schema.level3VaultCovers.coverId, args.coverId))
        .limit(1);
      if (existing[0]) {
        return {
          ok: true,
          alreadyPaid: true,
          charged: 0,
          vaultCoins: player.vaultCoins,
          error: null,
        };
      }
      // Claim the coverId first (unique): only the call that inserts
      // the row goes on to charge, so concurrent retries can't both
      // debit the Vault.
      const claimed = await db
        .insert(schema.level3VaultCovers)
        .values({ playerKey: args.playerKey, coverId: args.coverId, coins: args.coins })
        .onConflictDoNothing()
        .returning({ id: schema.level3VaultCovers.id });
      if (!claimed[0]) {
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return {
          ok: true,
          alreadyPaid: true,
          charged: 0,
          vaultCoins: fresh.vaultCoins,
          error: null,
        };
      }
      // Atomic conditional debit: lands only when the Vault covers it.
      const debited = await db
        .update(schema.players)
        .set({
          vaultCoins: sql`${schema.players.vaultCoins} - ${args.coins}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.vaultCoins, args.coins),
          ),
        )
        .returning({ vaultCoins: schema.players.vaultCoins });
      const row = debited[0];
      if (!row) {
        // Not enough saved — release the claim so a later, smaller
        // payment (e.g. after work-harder credit) can use this cover.
        await db
          .delete(schema.level3VaultCovers)
          .where(eq(schema.level3VaultCovers.coverId, args.coverId));
        return {
          ok: false,
          alreadyPaid: false,
          charged: 0,
          vaultCoins: player.vaultCoins,
          error: `Your Vault holds ${player.vaultCoins} coins — that's not enough to cover this gap. No coins were taken.`,
        };
      }
      // The payment lands in the Vault's transaction history with
      // the exact amount charged — written only here, on the one
      // path that actually debits, so a retry (alreadyPaid above)
      // can never log it twice.
      await logVaultTransaction(
        db,
        args.playerKey,
        `Level 3 · ${args.carName ?? "Car"} gap payment`,
        -args.coins,
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        alreadyPaid: false,
        charged: args.coins,
        vaultCoins: row.vaultCoins,
        error: null,
      };
    },
  }),

  saveGarageCar: defineAction({
    description:
      "Saves a car the player signed for in Level 3 to their Garage in the Vault — the car, its shiny keys, and the full sales-receipt totals (sticker, tax & fees, insurance, upkeep, add-ons, down payment, negotiated rate, interest and monthly payment when there was a loan, Vault coins paid when the cover was used, and the final true cost). The save is keyed by the run's unique token, so a retried save for the same run is a no-op instead of a duplicate car. The car is kept so a later level can offer a trade-in; there is no trade-in mechanic yet.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      runKey: z.string().min(8).max(80),
      carKey: z.string().min(1).max(40),
      carName: z.string().min(1).max(60),
      sticker: z.number().int().min(0).max(10000000),
      taxFees: z.number().int().min(0).max(10000000),
      insurance: z.number().int().min(0).max(10000000),
      upkeep: z.number().int().min(0).max(10000000),
      upkeepLabel: z.string().min(1).max(40),
      electric: z.boolean(),
      addonsTotal: z.number().int().min(0).max(10000000),
      downPayment: z.number().int().min(0).max(10000000),
      loanRate: z.number().min(0).max(100).nullable(),
      interest: z.number().int().min(0).max(10000000),
      monthlyPayment: z.number().int().min(0).max(1000000),
      vaultCoinsPaid: z.number().int().min(0).max(10000),
      finalTotal: z.number().int().min(0).max(10000000),
      points: z.number().int().min(0).max(100000),
    }),
    response: z.object({
      saved: z.boolean(),
      garageCars: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const inserted = await db
        .insert(schema.playerCars)
        .values({
          playerKey: args.playerKey,
          runKey: args.runKey,
          carKey: args.carKey,
          carName: args.carName,
          sticker: args.sticker,
          taxFees: args.taxFees,
          insurance: args.insurance,
          upkeep: args.upkeep,
          upkeepLabel: args.upkeepLabel,
          electric: args.electric ? 1 : 0,
          addonsTotal: args.addonsTotal,
          downPayment: args.downPayment,
          loanRate: args.loanRate,
          interest: args.interest,
          monthlyPayment: args.monthlyPayment,
          vaultCoinsPaid: args.vaultCoinsPaid,
          finalTotal: args.finalTotal,
          points: args.points,
        })
        .onConflictDoNothing()
        .returning({ id: schema.playerCars.id });
      const cars = await getGarageCars(db, args.playerKey);
      ctx.invalidateQueries();
      return { saved: inserted.length > 0, garageCars: cars.map((c) => c.carKey) };
    },
  }),

  payLevel6VaultGap: defineAction({
    description:
      "Pays the over-budget gap on a Level 6 House Hunt signing out of the player's Vault coins (the client prices the gap at 1 coin per $500, rounded up, from the accepted price plus closing costs versus the difficulty's pre-approval budget). The debit is server-verified against the real Vault balance with the Vault's atomic conditional-update pattern, and it is keyed by a per-run, per-house coverId: the cover row is claimed first, so a retried or replayed call with the same coverId returns alreadyPaid and never charges twice. A successful debit is also written to the player's Vault transaction history, labeled with the house (e.g. 'Level 6 · Roomy Ranch gap payment') for exactly the coins charged, so the payment shows in the Vault's activity list and on the run's sales receipt with the same amount everywhere. Fails cleanly — claiming nothing — when the Vault balance can't cover the coins, so the player can be offered the work-harder path instead.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      coverId: z.string().min(8).max(80),
      coins: z.number().int().min(1).max(10000),
      // The house being signed for — used only for the history label.
      houseName: z.string().min(1).max(60).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      alreadyPaid: z.boolean(),
      charged: z.number(),
      vaultCoins: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      // Already covered? A retry of a payment that landed returns
      // success without charging again.
      const existing = await db
        .select()
        .from(schema.level6VaultCovers)
        .where(eq(schema.level6VaultCovers.coverId, args.coverId))
        .limit(1);
      if (existing[0]) {
        return {
          ok: true,
          alreadyPaid: true,
          charged: 0,
          vaultCoins: player.vaultCoins,
          error: null,
        };
      }
      // Claim the coverId first (unique): only the call that inserts
      // the row goes on to charge, so concurrent retries can't both
      // debit the Vault.
      const claimed = await db
        .insert(schema.level6VaultCovers)
        .values({ playerKey: args.playerKey, coverId: args.coverId, coins: args.coins })
        .onConflictDoNothing()
        .returning({ id: schema.level6VaultCovers.id });
      if (!claimed[0]) {
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return {
          ok: true,
          alreadyPaid: true,
          charged: 0,
          vaultCoins: fresh.vaultCoins,
          error: null,
        };
      }
      // Atomic conditional debit: lands only when the Vault covers it.
      const debited = await db
        .update(schema.players)
        .set({
          vaultCoins: sql`${schema.players.vaultCoins} - ${args.coins}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.vaultCoins, args.coins),
          ),
        )
        .returning({ vaultCoins: schema.players.vaultCoins });
      const row = debited[0];
      if (!row) {
        // Not enough saved — release the claim so a later, smaller
        // payment (e.g. after work-harder credit) can use this cover.
        await db
          .delete(schema.level6VaultCovers)
          .where(eq(schema.level6VaultCovers.coverId, args.coverId));
        return {
          ok: false,
          alreadyPaid: false,
          charged: 0,
          vaultCoins: player.vaultCoins,
          error: `Your Vault holds ${player.vaultCoins} coins — that's not enough to cover this gap. No coins were taken.`,
        };
      }
      // The payment lands in the Vault's transaction history with
      // the exact amount charged — written only here, on the one
      // path that actually debits, so a retry (alreadyPaid above)
      // can never log it twice.
      await logVaultTransaction(
        db,
        args.playerKey,
        `Level 6 · ${args.houseName ?? "House"} gap payment`,
        -args.coins,
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        alreadyPaid: false,
        charged: args.coins,
        vaultCoins: row.vaultCoins,
        error: null,
      };
    },
  }),

  saveVaultHouse: defineAction({
    description:
      "Saves the house the player signed for in Level 6 to their Your Home keepsake section in the Vault — the house, its keys, and the full sales-receipt totals (list price, accepted price, down payment, closing costs, monthly payment, accepted upgrade costs, Vault coins paid when the gap cover was used, and the true cost to move in). The save is keyed by the run's unique token, so a retried save for the same run is a no-op instead of a duplicate home. The home is kept so a later level can offer a trade-in; there is no trade-in mechanic yet.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      runKey: z.string().min(8).max(80),
      houseKey: z.string().min(1).max(40),
      houseName: z.string().min(1).max(60),
      listPrice: z.number().int().min(0).max(10000000),
      price: z.number().int().min(0).max(10000000),
      downPayment: z.number().int().min(0).max(10000000),
      closingCosts: z.number().int().min(0).max(10000000),
      monthlyPayment: z.number().int().min(0).max(1000000),
      addonsTotal: z.number().int().min(0).max(10000000),
      vaultCoinsPaid: z.number().int().min(0).max(10000),
      trueCost: z.number().int().min(0).max(10000000),
      points: z.number().int().min(0).max(100000),
    }),
    response: z.object({
      saved: z.boolean(),
      vaultHouses: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const inserted = await db
        .insert(schema.playerHouses)
        .values({
          playerKey: args.playerKey,
          runKey: args.runKey,
          houseKey: args.houseKey,
          houseName: args.houseName,
          listPrice: args.listPrice,
          price: args.price,
          downPayment: args.downPayment,
          closingCosts: args.closingCosts,
          monthlyPayment: args.monthlyPayment,
          addonsTotal: args.addonsTotal,
          vaultCoinsPaid: args.vaultCoinsPaid,
          trueCost: args.trueCost,
          points: args.points,
        })
        .onConflictDoNothing()
        .returning({ id: schema.playerHouses.id });
      const houses = await getVaultHouses(db, args.playerKey);
      ctx.invalidateQueries();
      return { saved: inserted.length > 0, vaultHouses: houses.map((h) => h.houseKey) };
    },
  }),

  claimRoadTripBonus: defineAction({
    description:
      "Pays the Smart Money Roadmap road trip bonus: +5 wallet coins the first time a player finishes a level (level 1, 2, 3, 4, 5, 6, 7, or 8), collected as the roadmap car drives to the next stop and picks up a money bag. Paid exactly once per stop — a per-player flag is set in the same atomic update, and the update only lands when that level has actually been won and the bonus is still unclaimed, so replays and repeat calls can never farm it. Calling again for an already-collected stop returns awarded 0 with alreadyClaimed true.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8)]),
    }),
    response: z.object({
      ok: z.boolean(),
      awarded: z.number(),
      alreadyClaimed: z.boolean(),
      balance: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const wins =
        args.level === 1
          ? player.level1Wins
          : args.level === 2
            ? player.level2Wins
            : args.level === 3
              ? player.level3Wins
              : args.level === 4
                ? player.level4Wins
                : args.level === 5
                  ? player.level5Wins
                  : args.level === 6
                    ? player.level6Wins
                    : args.level === 7
                      ? player.level7Wins
                      : player.level8Wins;
      const claimed =
        args.level === 1
          ? player.roadBonusLevel1 === 1
          : args.level === 2
            ? player.roadBonusLevel2 === 1
            : args.level === 3
              ? player.roadBonusLevel3 === 1
              : args.level === 4
                ? player.roadBonusLevel4 === 1
                : args.level === 5
                  ? player.roadBonusLevel5 === 1
                  : args.level === 6
                    ? player.roadBonusLevel6 === 1
                    : args.level === 7
                      ? player.roadBonusLevel7 === 1
                      : player.roadBonusLevel8 === 1;
      if (claimed) {
        return { ok: true, awarded: 0, alreadyClaimed: true, balance: player.coins, error: null };
      }
      if (wins <= 0) {
        return {
          ok: false,
          awarded: 0,
          alreadyClaimed: false,
          balance: player.coins,
          error: "Finish this level first — the money bag waits at the next stop once you've cleared it.",
        };
      }
      // Atomic conditional award: the +5 and the claimed flag land
      // together, and only while the flag is still 0 and the level has
      // a recorded win — a racing second call matches no rows.
      const flagCol =
        args.level === 1
          ? schema.players.roadBonusLevel1
          : args.level === 2
            ? schema.players.roadBonusLevel2
            : args.level === 3
              ? schema.players.roadBonusLevel3
              : args.level === 4
                ? schema.players.roadBonusLevel4
                : args.level === 5
                  ? schema.players.roadBonusLevel5
                  : args.level === 6
                    ? schema.players.roadBonusLevel6
                    : args.level === 7
                      ? schema.players.roadBonusLevel7
                      : schema.players.roadBonusLevel8;
      const winsCol =
        args.level === 1
          ? schema.players.level1Wins
          : args.level === 2
            ? schema.players.level2Wins
            : args.level === 3
              ? schema.players.level3Wins
              : args.level === 4
                ? schema.players.level4Wins
                : args.level === 5
                  ? schema.players.level5Wins
                  : args.level === 6
                    ? schema.players.level6Wins
                    : args.level === 7
                      ? schema.players.level7Wins
                      : schema.players.level8Wins;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + 5`,
          ...(args.level === 1
            ? { roadBonusLevel1: 1 }
            : args.level === 2
              ? { roadBonusLevel2: 1 }
              : args.level === 3
                ? { roadBonusLevel3: 1 }
                : args.level === 4
                  ? { roadBonusLevel4: 1 }
                  : args.level === 5
                    ? { roadBonusLevel5: 1 }
                    : args.level === 6
                      ? { roadBonusLevel6: 1 }
                      : args.level === 7
                        ? { roadBonusLevel7: 1 }
                        : { roadBonusLevel8: 1 }),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            eq(flagCol, 0),
            gte(winsCol, 1),
          ),
        )
        .returning({ coins: schema.players.coins });
      const row = updated[0];
      if (!row) {
        // Lost a race with a concurrent claim — treat as already claimed.
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return { ok: true, awarded: 0, alreadyClaimed: true, balance: fresh.coins, error: null };
      }
      ctx.invalidateQueries();
      return { ok: true, awarded: 5, alreadyClaimed: false, balance: row.coins, error: null };
    },
  }),

  markUnlockCelebrationSeen: defineAction({
    description:
      "Marks the one-time Smart Money Roadmap unlock celebration for a stop (2–8) as seen. The client calls this the moment the celebration starts showing, so a reload mid-moment can never replay it. The flag only lands when the previous level has actually been won — a moment can only be marked for a genuine unlock — and the atomic conditional update makes repeat calls harmless: they return alreadySeen true and change nothing.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      stop: z.union([
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal(6),
        z.literal(7),
        z.literal(8),
      ]),
    }),
    response: z.object({
      ok: z.boolean(),
      marked: z.boolean(),
      alreadySeen: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const seen =
        args.stop === 2
          ? player.unlockSeenLevel2 === 1
          : args.stop === 3
            ? player.unlockSeenLevel3 === 1
            : args.stop === 4
              ? player.unlockSeenLevel4 === 1
              : args.stop === 5
                ? player.unlockSeenLevel5 === 1
                : args.stop === 6
                  ? player.unlockSeenLevel6 === 1
                  : args.stop === 7
                    ? player.unlockSeenLevel7 === 1
                    : player.unlockSeenLevel8 === 1;
      if (seen) {
        return { ok: true, marked: false, alreadySeen: true, error: null };
      }
      const prevWins =
        args.stop === 2
          ? player.level1Wins
          : args.stop === 3
            ? player.level2Wins
            : args.stop === 4
              ? player.level3Wins
              : args.stop === 5
                ? player.level4Wins
                : args.stop === 6
                  ? player.level5Wins
                  : args.stop === 7
                    ? player.level6Wins
                    : player.level7Wins;
      if (prevWins <= 0) {
        return {
          ok: false,
          marked: false,
          alreadySeen: false,
          error: "That stop isn't unlocked yet — finish the stop before it first.",
        };
      }
      const flagCol =
        args.stop === 2
          ? schema.players.unlockSeenLevel2
          : args.stop === 3
            ? schema.players.unlockSeenLevel3
            : args.stop === 4
              ? schema.players.unlockSeenLevel4
              : args.stop === 5
                ? schema.players.unlockSeenLevel5
                : args.stop === 6
                  ? schema.players.unlockSeenLevel6
                  : args.stop === 7
                    ? schema.players.unlockSeenLevel7
                    : schema.players.unlockSeenLevel8;
      const winsCol =
        args.stop === 2
          ? schema.players.level1Wins
          : args.stop === 3
            ? schema.players.level2Wins
            : args.stop === 4
              ? schema.players.level3Wins
              : args.stop === 5
                ? schema.players.level4Wins
                : args.stop === 6
                  ? schema.players.level5Wins
                  : args.stop === 7
                    ? schema.players.level6Wins
                    : schema.players.level7Wins;
      // Atomic conditional mark: the flag lands only while it is still
      // 0 and the previous level has a recorded win — a racing second
      // call matches no rows and reads back as already seen.
      const updated = await db
        .update(schema.players)
        .set({
          ...(args.stop === 2
            ? { unlockSeenLevel2: 1 }
            : args.stop === 3
              ? { unlockSeenLevel3: 1 }
              : args.stop === 4
                ? { unlockSeenLevel4: 1 }
                : args.stop === 5
                  ? { unlockSeenLevel5: 1 }
                  : args.stop === 6
                    ? { unlockSeenLevel6: 1 }
                    : args.stop === 7
                      ? { unlockSeenLevel7: 1 }
                      : { unlockSeenLevel8: 1 }),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            eq(flagCol, 0),
            gte(winsCol, 1),
          ),
        )
        .returning({ playerKey: schema.players.playerKey });
      if (!updated[0]) {
        return { ok: true, marked: false, alreadySeen: true, error: null };
      }
      ctx.invalidateQueries();
      return { ok: true, marked: true, alreadySeen: false, error: null };
    },
  }),

  chargeExercise: defineAction({
    description:
      "Charges the coin entry fee for a paid brain-exercise round (pro packs). Fails cleanly when the balance is too low.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      exercise: z.enum(["memory-plus", "money-math-pro"]),
    }),
    response: z.object({
      ok: z.boolean(),
      charged: z.number(),
      balance: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const unlocked = await getUnlockKeys(db, args.playerKey);
      const packKey = args.exercise;
      if (!unlocked.includes(packKey)) {
        return {
          ok: false,
          charged: 0,
          balance: player.coins,
          error: "Unlock this pack first.",
        };
      }
      const have = await ensureSettings(db);
      const costKey =
        args.exercise === "memory-plus"
          ? "cost_memory_plus_round"
          : "cost_money_math_pro_round";
      const cost = Math.max(0, Math.round(Number(have.get(costKey)) || 0));
      // Atomic conditional charge: the UPDATE only lands when the balance
      // covers the cost, so concurrent charges can't overdraw the wallet.
      const charged = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} - ${cost}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.coins, cost),
          ),
        )
        .returning({ coins: schema.players.coins });
      const row = charged[0];
      if (!row) {
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return {
          ok: false,
          charged: 0,
          balance: fresh.coins,
          error: "Not enough coins for this round — play a free exercise or Level 1 to earn more.",
        };
      }
      ctx.invalidateQueries();
      return { ok: true, charged: cost, balance: row.coins, error: null };
    },
  }),

  recordExerciseResult: defineAction({
    description:
      "Records a finished brain-exercise round and awards its coins: memory match pays for efficient play, the coin-counting drill pays per correct answer, and a completed Money Words Crossword pays a flat 15. A match game where the player flipped the Bonus Coin card pays 5 more.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      exercise: z.enum([
        "memory-match",
        "memory-plus",
        "sequence-recall",
        "coin-count",
        "money-math-pro",
        "make-change",
        "crossword",
      ]),
      moves: z.number().int().min(0).max(500).optional(),
      pairs: z.number().int().min(4).max(12).optional(),
      // Money Match / Memory Plus only: the player flipped the board's
      // one Bonus Coin card during this game. Pays +5 with the rest of
      // the award, once per recorded (completed) game.
      bonusCard: z.boolean().optional(),
      correct: z.number().int().min(0).max(100).optional(),
      total: z.number().int().min(0).max(100).optional(),
      completed: z.boolean(),
    }),
    response: z.object({
      coinsAwarded: z.number(),
      balance: z.number(),
      memoryBestMoves: z.number().nullable(),
      coinDrillBest: z.number(),
      // Vonya's Book Wisdom: the tip pop-up owed for this finished
      // game (null when the recording wasn't a finished game). The
      // client shows it; its "Got it" tap calls claimWisdomBonus,
      // which pays the +2 exactly once for this tip index.
      wisdom: z
        .object({
          tipIndex: z.number(),
          text: z.string(),
          shopLine: z.boolean(),
        })
        .nullable(),
      // Repeat-play sponsor card: true when this finished game was
      // the player's 4th finished play of the SAME exercise — the
      // client shows the VJP sponsor card once, and the server has
      // already reset that game's counter to 0.
      sponsorDue: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      let awarded = 0;
      let memoryBestMoves = player.memoryBestMoves;
      let coinDrillBest = player.coinDrillBest;

      if (
        (args.exercise === "memory-match" || args.exercise === "memory-plus") &&
        args.completed &&
        args.moves != null
      ) {
        // Board size drives par/base: the friendly 8-pair board pays up to
        // 20; the bigger 12-pair board (Memory Plus, or Money Match on
        // Advanced) pays up to 30.
        const pairs = args.pairs ?? (args.exercise === "memory-match" ? 8 : 12);
        const par = pairs <= 8 ? 12 : 18;
        const base = pairs <= 8 ? 20 : 30;
        awarded = Math.max(5, base - Math.max(0, args.moves - par));
        // The board's one Bonus Coin card, flipped during the game:
        // +5 on top of the play award, paid once with this recording.
        if (args.bonusCard) awarded += 5;
        if (
          args.exercise === "memory-match" &&
          (memoryBestMoves == null || args.moves < memoryBestMoves)
        ) {
          memoryBestMoves = args.moves;
        }
      } else if (args.exercise === "sequence-recall" && args.completed) {
        awarded = 20;
      } else if (args.exercise === "crossword" && args.completed) {
        // Money Words Crossword: a finished puzzle pays a flat 15,
        // in line with the other free Brain Gym rewards.
        awarded = 15;
      } else if (
        (args.exercise === "coin-count" ||
          args.exercise === "money-math-pro" ||
          args.exercise === "make-change") &&
        args.correct != null
      ) {
        awarded = args.correct * 3;
        if (
          args.exercise === "coin-count" &&
          args.correct > coinDrillBest
        ) {
          coinDrillBest = args.correct;
        }
      }

      // Advanced difficulty: a finished Brain Gym round pays a +5 coin
      // bonus on top of its normal award, for taking on the harder version.
      if (player.difficulty === "advanced" && args.completed && awarded > 0) {
        awarded += 5;
      }

      // Atomic award: the balance moves by exactly `awarded` in one UPDATE.
      // Best-score columns use SQL min/max against the stored value, so a
      // concurrent result can't clobber them either.
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${awarded}`,
          memoryBestMoves:
            memoryBestMoves != null && memoryBestMoves !== player.memoryBestMoves
              ? memoryBestMoves
              : sql`${schema.players.memoryBestMoves}`,
          coinDrillBest: sql`max(${schema.players.coinDrillBest}, ${coinDrillBest})`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({
          coins: schema.players.coins,
          memoryBestMoves: schema.players.memoryBestMoves,
          coinDrillBest: schema.players.coinDrillBest,
        });
      const row = updated[0];
      if (!row) throw new Error("recordExerciseResult: update returned no rows");

      // Vonya's Book Wisdom: a FINISHED Brain Gym game owes the
      // player one tip pop-up. Issue the next tip in rotation and
      // park it as pending — the +2 is paid only by claimWisdomBonus
      // against that pending index, so the pop-up can never be
      // farmed by reopening screens. If an earlier tip is still
      // pending (its pop-up was never claimed), re-issue that same
      // tip instead of stacking a second debt.
      let wisdom: { tipIndex: number; text: string; shopLine: boolean } | null =
        null;
      if (args.completed) {
        if (player.wisdomPending == null) {
          const tipIndex = player.wisdomIndex % BOOK_WISDOM_TIPS.length;
          const shown = player.wisdomShown + 1;
          await db
            .update(schema.players)
            .set({
              wisdomPending: tipIndex,
              wisdomShown: shown,
              updatedAt: new Date(),
            })
            .where(eq(schema.players.playerKey, args.playerKey));
          wisdom = {
            tipIndex,
            text: BOOK_WISDOM_TIPS[tipIndex] ?? BOOK_WISDOM_TIPS[0],
            // Every 5th pop-up also points at the Brain Boost shelf.
            shopLine: shown % 5 === 0,
          };
        } else {
          const tipIndex = player.wisdomPending % BOOK_WISDOM_TIPS.length;
          wisdom = {
            tipIndex,
            text: BOOK_WISDOM_TIPS[tipIndex] ?? BOOK_WISDOM_TIPS[0],
            shopLine: player.wisdomShown % 5 === 0 && player.wisdomShown > 0,
          };
        }
      }

      // Repeat-play sponsor card: count finished plays per exercise
      // (persisted as a JSON map on the player). The 4th finished
      // play of the same game makes the sponsor card due and resets
      // that game's counter, so it shows once per 4 plays — never on
      // a schedule the player can farm by reopening screens, since
      // only a completed recording moves the count.
      let sponsorDue = false;
      if (args.completed) {
        let counts: Record<string, number> = {};
        try {
          const parsed: unknown = JSON.parse(player.brainPlayCounts || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            counts = parsed as Record<string, number>;
          }
        } catch {
          counts = {};
        }
        const next = (counts[args.exercise] ?? 0) + 1;
        if (next >= 4) {
          sponsorDue = true;
          counts[args.exercise] = 0;
        } else {
          counts[args.exercise] = next;
        }
        await db
          .update(schema.players)
          .set({
            brainPlayCounts: JSON.stringify(counts),
            updatedAt: new Date(),
          })
          .where(eq(schema.players.playerKey, args.playerKey));
      }
      ctx.invalidateQueries();
      return {
        coinsAwarded: awarded,
        balance: row.coins,
        memoryBestMoves: row.memoryBestMoves,
        coinDrillBest: row.coinDrillBest,
        wisdom,
        sponsorDue,
      };
    },
  }),

  claimWisdomBonus: defineAction({
    description:
      "Pays the +2 coin Book Wisdom bonus when the player taps \"Got it\" on the tip pop-up after a finished Brain Gym game. The credit lands only against the tip index the server has parked as pending for that player (issued by recordExerciseResult), and the same atomic update clears the pending flag and advances the rotation — so each finished game pays its +2 exactly once, and no screen-reopening can mint another.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      tipIndex: z.number().int().min(0).max(10000),
    }),
    response: z.object({
      ok: z.boolean(),
      awarded: z.number(),
      balance: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      // Atomic claim: the UPDATE lands only while this exact tip is
      // still pending for this player. A double-tap, a stale pop-up,
      // or a replayed request matches no row and pays nothing.
      const claimed = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + 2`,
          wisdomPending: null,
          wisdomIndex: args.tipIndex + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            eq(schema.players.wisdomPending, args.tipIndex),
          ),
        )
        .returning({ coins: schema.players.coins });
      const row = claimed[0];
      if (!row) {
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return { ok: false, awarded: 0, balance: fresh.coins };
      }
      ctx.invalidateQueries();
      return { ok: true, awarded: 2, balance: row.coins };
    },
  }),

  unlockBrainPack: defineAction({
    description:
      "Unlocks a Brain Exercise Pack with wallet coins. Fails cleanly when already unlocked or the balance is too low.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      packKey: z.enum(["memory-plus", "money-math-pro"]),
    }),
    response: z.object({
      ok: z.boolean(),
      balance: z.number(),
      unlockedPacks: z.array(z.string()),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const unlocked = await getUnlockKeys(db, args.playerKey);
      if (unlocked.includes(args.packKey)) {
        return { ok: true, balance: player.coins, unlockedPacks: unlocked, error: null };
      }
      const have = await ensureSettings(db);
      const cost = Math.max(
        0,
        Math.round(Number(have.get(`cost_${args.packKey.replace(/-/g, "_")}`)) || 0),
      );
      // Atomic conditional charge + unlock insert in one batch: the charge
      // only lands when the balance covers the cost.
      const charged = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} - ${cost}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.coins, cost),
          ),
        )
        .returning({ coins: schema.players.coins });
      const row = charged[0];
      if (!row) {
        return {
          ok: false,
          balance: player.coins,
          unlockedPacks: unlocked,
          error: `You need ${cost} coins to unlock this pack — you have ${player.coins}. Play Level 1 and the free exercises to earn more.`,
        };
      }
      await db
        .insert(schema.unlocks)
        .values({ playerKey: args.playerKey, packKey: args.packKey })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return {
        ok: true,
        balance: row.coins,
        unlockedPacks: [...unlocked, args.packKey],
        error: null,
      };
    },
  }),

  unlockBrainGymPack: defineAction({
    description:
      "Unlocks one of the Coin Shop's Pro+ Brain Gym packs (Money Math Pro+, Matching Pro, Timed Challenge) with VAULT coins at the catalog's fixed price — these packs are bought out of savings, and the spend is written to the Vault ledger. Permanent — the unlock lands in the same unlocks table as the original packs. Fails cleanly when already unlocked or the Vault balance is too low.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      packKey: z.enum(BRAIN_GYM_PACK_KEYS),
    }),
    response: z.object({
      ok: z.boolean(),
      balance: z.number(),
      unlockedPacks: z.array(z.string()),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const unlocked = await getUnlockKeys(db, args.playerKey);
      if (unlocked.includes(args.packKey)) {
        return { ok: true, balance: player.vaultCoins, unlockedPacks: unlocked, error: null };
      }
      const pack = BRAIN_GYM_PACKS.find((p) => p.key === args.packKey);
      const cost = pack?.cost ?? 0;
      // Atomic conditional charge on the VAULT balance: the UPDATE
      // only lands when the savings cover the cost.
      const charged = await db
        .update(schema.players)
        .set({
          vaultCoins: sql`${schema.players.vaultCoins} - ${cost}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.vaultCoins, cost),
          ),
        )
        .returning({ vaultCoins: schema.players.vaultCoins });
      const row = charged[0];
      if (!row) {
        return {
          ok: false,
          balance: player.vaultCoins,
          unlockedPacks: unlocked,
          error: `You need ${cost} coins in your Vault to unlock this pack — you have ${player.vaultCoins} saved. Move coins from your wallet in the Vault, or keep playing to earn more.`,
        };
      }
      await logVaultTransaction(db, args.playerKey, `Brain Gym pack: ${pack?.name ?? args.packKey}`, -cost);
      await db
        .insert(schema.unlocks)
        .values({ playerKey: args.playerKey, packKey: args.packKey })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return {
        ok: true,
        balance: row.vaultCoins,
        unlockedPacks: [...unlocked, args.packKey],
        error: null,
      };
    },
  }),

  buyPowerup: defineAction({
    description:
      "Buys one Vonya power-up (Coin Magnet, Fee Shield, Slow-Mo, Second Chance) with VAULT coins at the catalog price and adds it to the player's power-up inventory; the spend is written to the Vault ledger. Fails cleanly when the Vault balance is too low.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      powerupKey: z.enum(POWERUP_KEYS),
    }),
    response: z.object({
      ok: z.boolean(),
      balance: z.number(),
      quantity: z.number(),
      powerups: z.array(z.object({ key: z.string(), quantity: z.number() })),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const item = POWERUPS.find((p) => p.key === args.powerupKey);
      const cost = item?.cost ?? 0;
      // Atomic conditional charge on the VAULT balance: lands only
      // when the savings cover the price.
      const charged = await db
        .update(schema.players)
        .set({
          vaultCoins: sql`${schema.players.vaultCoins} - ${cost}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.vaultCoins, cost),
          ),
        )
        .returning({ vaultCoins: schema.players.vaultCoins });
      const row = charged[0];
      if (!row) {
        const powerups = await getPowerups(db, args.playerKey);
        return {
          ok: false,
          balance: player.vaultCoins,
          quantity: powerups.find((p) => p.key === args.powerupKey)?.quantity ?? 0,
          powerups,
          error: `You need ${cost} coins in your Vault for the ${item?.name ?? "power-up"} — you have ${player.vaultCoins} saved. Move coins from your wallet in the Vault, or keep playing to earn more.`,
        };
      }
      await logVaultTransaction(db, args.playerKey, `Power-up: ${item?.name ?? args.powerupKey}`, -cost);
      const now = new Date();
      await db
        .insert(schema.playerPowerups)
        .values({ playerKey: args.playerKey, powerupKey: args.powerupKey, quantity: 1 })
        .onConflictDoUpdate({
          target: [schema.playerPowerups.playerKey, schema.playerPowerups.powerupKey],
          set: {
            quantity: sql`${schema.playerPowerups.quantity} + 1`,
            updatedAt: now,
          },
        });
      const powerups = await getPowerups(db, args.playerKey);
      ctx.invalidateQueries();
      return {
        ok: true,
        balance: row.vaultCoins,
        quantity: powerups.find((p) => p.key === args.powerupKey)?.quantity ?? 0,
        powerups,
        error: null,
      };
    },
  }),

  activatePowerups: defineAction({
    description:
      "Arms the chosen power-ups for one level run: each chosen power-up's inventory count drops by 1 (the run consumes them whether the run is won or lost). Second Chance can't be armed — it's spent from the fail screen via useSecondChance. If any chosen power-up isn't in the inventory, nothing is consumed and the call fails cleanly.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      powerupKeys: z
        .array(z.enum(["coin-magnet", "fee-shield", "slow-mo"]))
        .min(1)
        .max(3),
    }),
    response: z.object({
      ok: z.boolean(),
      activated: z.array(z.string()),
      powerups: z.array(z.object({ key: z.string(), quantity: z.number() })),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      // De-dupe: arming the same power-up twice for one run is a no-op.
      const wanted = [...new Set(args.powerupKeys)];
      const spent: string[] = [];
      for (const key of wanted) {
        // Conditional decrement: lands only while a unit is in stock.
        const dec = await db
          .update(schema.playerPowerups)
          .set({
            quantity: sql`${schema.playerPowerups.quantity} - 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.playerPowerups.playerKey, args.playerKey),
              eq(schema.playerPowerups.powerupKey, key),
              gte(schema.playerPowerups.quantity, 1),
            ),
          )
          .returning({ quantity: schema.playerPowerups.quantity });
        if (!dec[0]) {
          // Out of stock on this one: put back everything this call
          // already spent, so a failed arming never eats a power-up.
          for (const back of spent) {
            await db
              .update(schema.playerPowerups)
              .set({
                quantity: sql`${schema.playerPowerups.quantity} + 1`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(schema.playerPowerups.playerKey, args.playerKey),
                  eq(schema.playerPowerups.powerupKey, back),
                ),
              );
          }
          const powerups = await getPowerups(db, args.playerKey);
          const item = POWERUPS.find((p) => p.key === key);
          return {
            ok: false,
            activated: [] as string[],
            powerups,
            error: `You're out of ${item?.name ?? "that power-up"} — buy more in the Coin Shop. Nothing was used.`,
          };
        }
        spent.push(key);
      }
      const powerups = await getPowerups(db, args.playerKey);
      ctx.invalidateQueries();
      return { ok: true, activated: spent, powerups, error: null };
    },
  }),

  useSecondChance: defineAction({
    description:
      "Spends one Second Chance power-up from the player's inventory so a level run that just ended in Game Over can be retried on the spot. Coins already banked by earlier runs are untouched — the server never claws back a recorded result. Fails cleanly when the player has none left.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
    }),
    response: z.object({
      ok: z.boolean(),
      remaining: z.number(),
      powerups: z.array(z.object({ key: z.string(), quantity: z.number() })),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const dec = await db
        .update(schema.playerPowerups)
        .set({
          quantity: sql`${schema.playerPowerups.quantity} - 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.playerPowerups.playerKey, args.playerKey),
            eq(schema.playerPowerups.powerupKey, "second-chance"),
            gte(schema.playerPowerups.quantity, 1),
          ),
        )
        .returning({ quantity: schema.playerPowerups.quantity });
      const powerups = await getPowerups(db, args.playerKey);
      const remaining =
        powerups.find((p) => p.key === "second-chance")?.quantity ?? 0;
      if (!dec[0]) {
        return {
          ok: false,
          remaining,
          powerups,
          error: "You don't have a Second Chance left — they're in the Coin Shop.",
        };
      }
      ctx.invalidateQueries();
      return { ok: true, remaining, powerups, error: null };
    },
  }),

  depositToVault: defineAction({
    description:
      "Moves coins from the player's spendable wallet into the Vault savings balance — no fees, no penalties — and awards any savings-goal milestone prizes the new balance earns.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      amount: z.union([z.number().int().min(1).max(1000000), z.literal("all")]),
    }),
    response: z.object({
      ok: z.boolean(),
      moved: z.number(),
      balance: z.number(),
      vaultCoins: z.number(),
      prizesEarned: z.array(z.string()),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const amount = args.amount === "all" ? player.coins : args.amount;
      if (amount <= 0) {
        return {
          ok: false,
          moved: 0,
          balance: player.coins,
          vaultCoins: player.vaultCoins,
          prizesEarned: [] as string[],
          error: "Your wallet is empty right now — play Level 1 or a Brain Gym round to earn coins first.",
        };
      }
      // Atomic conditional move: lands only when the wallet covers it.
      const moved = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} - ${amount}`,
          vaultCoins: sql`${schema.players.vaultCoins} + ${amount}`,
          vaultLastAccrual: player.vaultLastAccrual ?? new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.coins, amount),
          ),
        )
        .returning({ coins: schema.players.coins, vaultCoins: schema.players.vaultCoins });
      const row = moved[0];
      if (!row) {
        return {
          ok: false,
          moved: 0,
          balance: player.coins,
          vaultCoins: player.vaultCoins,
          prizesEarned: [] as string[],
          error: `You have ${player.coins} coins in your wallet — that's not enough for a ${amount}-coin deposit. No fee, no fuss: deposit what you have.`,
        };
      }
      await logVaultTransaction(db, args.playerKey, "Deposit from wallet", amount);
      const prizesEarned = await awardMilestones(db, args.playerKey);
      const fresh = await getOrCreatePlayer(db, args.playerKey);
      ctx.invalidateQueries();
      return {
        ok: true,
        moved: amount,
        balance: fresh.coins,
        vaultCoins: fresh.vaultCoins,
        prizesEarned,
        error: null,
      };
    },
  }),

  withdrawFromVault: defineAction({
    description:
      "Moves coins from the Vault back to the spendable wallet — any time, no fees and no penalties. Milestone prizes already earned stay earned.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      amount: z.union([z.number().int().min(1).max(1000000), z.literal("all")]),
    }),
    response: z.object({
      ok: z.boolean(),
      moved: z.number(),
      balance: z.number(),
      vaultCoins: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const amount = args.amount === "all" ? player.vaultCoins : args.amount;
      if (amount <= 0) {
        return {
          ok: false,
          moved: 0,
          balance: player.coins,
          vaultCoins: player.vaultCoins,
          error: "Your Vault is empty right now — deposit some coins and watch them grow.",
        };
      }
      const moved = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${amount}`,
          vaultCoins: sql`${schema.players.vaultCoins} - ${amount}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.vaultCoins, amount),
          ),
        )
        .returning({ coins: schema.players.coins, vaultCoins: schema.players.vaultCoins });
      const row = moved[0];
      if (!row) {
        return {
          ok: false,
          moved: 0,
          balance: player.coins,
          vaultCoins: player.vaultCoins,
          error: `Your Vault holds ${player.vaultCoins} coins — you can't withdraw ${amount}. Withdraw what you have, any time.`,
        };
      }
      await logVaultTransaction(db, args.playerKey, "Withdrawal to wallet", -amount);
      ctx.invalidateQueries();
      return {
        ok: true,
        moved: amount,
        balance: row.coins,
        vaultCoins: row.vaultCoins,
        error: null,
      };
    },
  }),

  buyAccessory: defineAction({
    description:
      "Buys a hero accessory with wallet coins (owned permanently). Every accessory carries a small gameplay perk that is active only while it is equipped (several worn perks stack, in every level): Sunglasses slow red fee bills in Coin Catch and impulse buys in Budget Maze and show one pitch's true cost up front in Car Lot Cruise, the Cap starts each run at +10 points, the Gold $ Necklace makes green bills and green value deals worth +5 points and smart declines on the car lot worth +5 points, the Sparkle Trail pays +1 coin per 10 coins caught, needs collected, or smart decisions at run end, the Crown adds +5 to win prizes, the Gold Star Shades (milestone-only, cannot be bought) add +5 to daily streak prizes, and the Money Bag (300 coins) gives a magnet, a once-per-run fee/impulse shield, a 50-point miss saver in Coin Catch, $5 of overspend forgiveness in Budget Maze, and in Car Lot Cruise one free add-on per run plus $500 of over-budget forgiveness. Fails cleanly when already owned or the balance is too low.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      accessoryKey: z.enum([
        "cool-sunglasses",
        "trendy-cap",
        "gold-necklace",
        "sparkle-trail",
        "golden-crown",
        "money-bag",
        "gold-star-shades",
      ]),
    }),
    response: z.object({
      ok: z.boolean(),
      balance: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      if (args.accessoryKey === "gold-star-shades") {
        return {
          ok: false,
          balance: player.coins,
          error: "The Gold Star Shades can't be bought — they're won by saving 500 coins in the Vault. You're building something money can't buy!",
        };
      }
      const owned = await getAccessories(db, args.playerKey);
      if (owned.some((a) => a.key === args.accessoryKey)) {
        return { ok: true, balance: player.coins, error: null };
      }
      const item = ACCESSORIES.find((a) => a.key === args.accessoryKey);
      const cost = item?.cost ?? 0;
      const charged = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} - ${cost}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.coins, cost),
          ),
        )
        .returning({ coins: schema.players.coins });
      const row = charged[0];
      if (!row) {
        return {
          ok: false,
          balance: player.coins,
          error: `You need ${cost} coins for the ${item?.name ?? "accessory"} — you have ${player.coins}. Play, earn, save: you'll get there.`,
        };
      }
      await db
        .insert(schema.playerAccessories)
        .values({ playerKey: args.playerKey, accessoryKey: args.accessoryKey, equipped: 1 })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { ok: true, balance: row.coins, error: null };
    },
  }),

  setAccessoryEquipped: defineAction({
    description:
      "Equips or unequips an owned hero accessory. Eyewear (sunglasses / star shades) and headwear (cap / crown) swap within their group; other accessories layer freely.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      accessoryKey: z.enum([
        "cool-sunglasses",
        "trendy-cap",
        "gold-necklace",
        "sparkle-trail",
        "golden-crown",
        "money-bag",
        "gold-star-shades",
      ]),
      equipped: z.boolean(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const owned = await getAccessories(db, args.playerKey);
      if (!owned.some((a) => a.key === args.accessoryKey)) {
        return { ok: false };
      }
      if (args.equipped) {
        const groups: string[][] = [
          ["cool-sunglasses", "gold-star-shades"],
          ["trendy-cap", "golden-crown"],
        ];
        const group = groups.find((g) => g.includes(args.accessoryKey));
        if (group) {
          for (const other of group) {
            if (other !== args.accessoryKey) {
              await db
                .update(schema.playerAccessories)
                .set({ equipped: 0 })
                .where(
                  and(
                    eq(schema.playerAccessories.playerKey, args.playerKey),
                    eq(schema.playerAccessories.accessoryKey, other),
                  ),
                );
            }
          }
        }
      }
      await db
        .update(schema.playerAccessories)
        .set({ equipped: args.equipped ? 1 : 0 })
        .where(
          and(
            eq(schema.playerAccessories.playerKey, args.playerKey),
            eq(schema.playerAccessories.accessoryKey, args.accessoryKey),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  claimVjpReward: defineAction({
    description:
      "Claims the player's one real-world VJP Reward: purchasing ANY coin package (even the $1.99 one — the player's recorded hasPurchased flag) unlocks ONE one-time code per player per tax season, for the player's choice of a tax-prep discount, a free consultation, $10 off bookkeeping services, or $10 off business formation at VJP Tax & Financial Services (the code expires April 15, 2027). The tax-prep discount is tiered by the largest pack purchased at claim time — $1.99 pack → $10 off, $4.99 → $15 off, $9.99 → $20 off — and the claimed code keeps that locked-in amount; the bookkeeping and business-formation choices are a flat $10 off at any tier. Claiming does NOT spend or remove any coins. A repeat claim returns the already-saved code, choice and discount instead of minting a second one.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      rewardKey: z.enum([
        "tax-10-off",
        "free-consultation",
        "bookkeeping-10-off",
        "business-formation-10-off",
      ]),
    }),
    response: z.object({
      ok: z.boolean(),
      reward: z
        .object({
          rewardKey: z.enum([
            "tax-10-off",
            "free-consultation",
            "bookkeeping-10-off",
            "business-formation-10-off",
          ]),
          discount: z.number().nullable(),
          code: z.string(),
          claimedAt: z.string(),
        })
        .nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const existing = await getVjpReward(db, args.playerKey);
      if (existing) {
        return { ok: true, reward: existing, error: null };
      }
      if (player.hasPurchased !== 1) {
        return {
          ok: false,
          reward: null,
          error:
            "Buy any coin package — even the $1.99 one — to earn your VJP Reward code.",
        };
      }
      // The discount locks in NOW, from the largest pack purchased
      // so far — buying a bigger pack later can't change a claimed
      // code. A free-consultation claim carries no discount amount;
      // the bookkeeping and business-formation choices are a flat
      // $10 off whatever tier the player is on.
      const discount =
        args.rewardKey === "tax-10-off"
          ? rewardDiscountFor(player.topPackKey)
          : args.rewardKey === "bookkeeping-10-off" ||
              args.rewardKey === "business-formation-10-off"
            ? 10
            : null;
      // Mint the code; the unique code index makes a (vanishingly
      // unlikely) collision fail the insert, so retry a few times
      // with fresh codes before giving up.
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newRewardCode();
        const inserted = await db
          .insert(schema.vjpRewards)
          .values({
            playerKey: args.playerKey,
            rewardKey: args.rewardKey,
            discount,
            code,
          })
          .onConflictDoNothing({ target: schema.vjpRewards.playerKey })
          .returning({ code: schema.vjpRewards.code });
        if (inserted[0]) {
          const reward = await getVjpReward(db, args.playerKey);
          ctx.invalidateQueries();
          return { ok: true, reward, error: null };
        }
        // Lost a race with a twin claim for this same player: the
        // saved row is the answer.
        const raced = await getVjpReward(db, args.playerKey);
        if (raced) return { ok: true, reward: raced, error: null };
        // Otherwise it was a code collision — loop and mint another.
      }
      return {
        ok: false,
        reward: null,
        error: "Your reward code couldn't be created just now — please try again.",
      };
    },
  }),

  creditCoinPack: defineAction({
    description:
      "Credits a purchased coin pack to the player's wallet — the manual-crediting step run after the player's Stripe payment is verified (there is no Stripe webhook; packs are credited by hand per the Purchase Terms promise). The player's FIRST-ever credited pack also pays +50 first-purchase bonus coins in the same credit and records the purchase (hasPurchased), so the bonus can never pay twice and the shop stops showing the first-purchase badge. Each credit also raises the player's recorded largest pack (topPackKey) when the pack is bigger than any before — that tier sets the VJP Rewards tax-prep discount ($10/$15/$20 off).",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      packKey: z.enum(["pack100", "pack550", "pack1200"]),
    }),
    response: z.object({
      ok: z.boolean(),
      balance: z.number(),
      packCoins: z.number(),
      bonusAwarded: z.number(),
      hasPurchased: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const pack = COIN_PACKS.find((p) => p.key === args.packKey);
      const packCoins = pack?.coins ?? 0;
      const bonusAwarded = player.hasPurchased === 1 ? 0 : 50;
      const credited = packCoins + bonusAwarded;
      // The largest pack ever credited sets the VJP Rewards discount
      // tier — it only ever steps up, never down.
      const topPackKey =
        packRank(args.packKey) > packRank(player.topPackKey)
          ? args.packKey
          : player.topPackKey;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${credited}`,
          hasPurchased: 1,
          topPackKey,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({ coins: schema.players.coins });
      const row = updated[0];
      if (!row) throw new Error("creditCoinPack: update returned no rows");
      ctx.invalidateQueries();
      return {
        ok: true,
        balance: row.coins,
        packCoins,
        bonusAwarded,
        hasPurchased: true,
      };
    },
  }),

  creditBrainBoostPack: defineAction({
    description:
      "Credits a coin pack bought through the Coin Shop's Brain Boost section: the base pack's coins PLUS a flat +50 Brain Boost bonus coins, in one credit. Run by the Stripe webhook when the checkout carries the Brain Boost marker (there is no client path to it). The purchase still records hasPurchased and raises the player's largest-pack tier exactly like a regular pack credit; the +50 boost bonus stands in for the first-purchase bonus rather than stacking with it, so the section's promise — the base pack plus 50 bonus coins (150 total on the default 100-coin link) — is exact for every buyer.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      packKey: z.enum(["pack100", "pack550", "pack1200"]),
    }),
    response: z.object({
      ok: z.boolean(),
      balance: z.number(),
      packCoins: z.number(),
      boostAwarded: z.number(),
      hasPurchased: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const pack = COIN_PACKS.find((p) => p.key === args.packKey);
      const packCoins = pack?.coins ?? 0;
      const boostAwarded = BRAIN_BOOST_BONUS_COINS;
      const credited = packCoins + boostAwarded;
      const topPackKey =
        packRank(args.packKey) > packRank(player.topPackKey)
          ? args.packKey
          : player.topPackKey;
      const updated = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${credited}`,
          hasPurchased: 1,
          topPackKey,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({ coins: schema.players.coins });
      const row = updated[0];
      if (!row) throw new Error("creditBrainBoostPack: update returned no rows");
      ctx.invalidateQueries();
      return {
        ok: true,
        balance: row.coins,
        packCoins,
        boostAwarded,
        hasPurchased: true,
      };
    },
  }),

  getSettings: defineAction({
    description:
      "Returns the owner-editable shop settings: Stripe payment links and pack prices/costs.",
    request: z.object({}),
    response: z.object({
      settings: z.array(z.object({ key: z.string(), value: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const have = await ensureSettings(db);
      return {
        settings: Object.keys(SETTING_DEFAULTS)
          .sort()
          .map((key) => ({ key, value: have.get(key) ?? "" })),
      };
    },
  }),

  updateSettings: defineAction({
    description:
      "Saves owner shop settings (Stripe payment links, prices, coin costs) so the shop can be reconfigured without a rebuild.",
    request: z.object({
      updates: z
        .array(z.object({ key: z.string().min(1).max(64), value: z.string().max(500) }))
        .min(1)
        .max(20),
    }),
    response: z.object({ saved: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await ensureSettings(db);
      const allowed = new Set(Object.keys(SETTING_DEFAULTS));
      const updates = args.updates.filter((u) => allowed.has(u.key));
      for (const u of updates) {
        await db
          .insert(schema.settings)
          .values({ key: u.key, value: u.value.trim() })
          .onConflictDoUpdate({
            target: schema.settings.key,
            set: { value: u.value.trim() },
          });
      }
      ctx.invalidateQueries();
      return { saved: updates.length };
    },
  }),

  getFriendsState: defineAction({
    description:
      "Loads the Friends area: the player's personal invite code (minted on first read), their linked friends, the coin gifts they have sent that are still waiting to be accepted, the preset cheers friends have sent them, and the cheer catalog. Cheers carry catalog text only — there is no free-text field anywhere in Friends.",
    request: z.object({ playerKey: z.string().min(8).max(64) }),
    response: z.object({
      inviteCode: z.string(),
      friends: z.array(
        z.object({
          playerKey: z.string(),
          displayName: z.string(),
          since: z.string(),
        }),
      ),
      sentPending: z.array(
        z.object({ giftCoins: z.number(), createdAt: z.string() }),
      ),
      sentPendingTotal: z.number(),
      cheersReceived: z.array(
        z.object({
          id: z.number(),
          fromName: z.string(),
          cheerKey: z.string(),
          text: z.string(),
          createdAt: z.string(),
        }),
      ),
      cheerOptions: z.array(z.object({ key: z.string(), text: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const inviteCode = await getOrMintInviteCode(db, args.playerKey);
      const friends = await getFriendsList(db, args.playerKey);
      // Loading the Friends area is what brings 30-day-old gifts
      // home: expired ones refund to the Vault before the pending
      // list is read, so they never show as still waiting.
      await expireStaleFriendGifts(db, args.playerKey);
      const pending = await getPendingGifts(db, args.playerKey);
      const cheersReceived = await getCheersReceived(db, args.playerKey);
      return {
        inviteCode,
        friends,
        sentPending: pending.map((g) => ({
          giftCoins: g.giftCoins,
          createdAt: g.createdAt.toISOString(),
        })),
        sentPendingTotal: pending.reduce((sum, g) => sum + g.giftCoins, 0),
        cheersReceived,
        cheerOptions: CHEERS.map((c) => ({ key: c.key as string, text: c.text as string })),
      };
    },
  }),

  sendInviteGift: defineAction({
    description:
      "Sends a coin gift to a future friend: the chosen amount (25, 50, or 100) leaves the sender's Vault right away and waits as a pending gift on their personal invite code. When a brand-new player opens the invite link and accepts, the pending gifts land in their wallet and the sender earns +25. A gift still unaccepted after 30 days expires and the held coins return to the sender's Vault.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      amount: z.union([z.literal(25), z.literal(50), z.literal(100)]),
    }),
    response: z.object({
      ok: z.boolean(),
      giftCoins: z.number(),
      vaultCoins: z.number(),
      pendingTotal: z.number(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Expire first (a no-op for a player with no stale gifts),
      // so the Vault balance and pending total this send reports
      // already include any 30-day refunds.
      await expireStaleFriendGifts(db, args.playerKey);
      const player = await getOrCreatePlayer(db, args.playerKey);
      await getOrMintInviteCode(db, args.playerKey);
      // Atomic conditional debit: the Vault only pays when it
      // actually holds the gift amount, so a double-tap or a stale
      // screen can never send the Vault negative.
      const debited = await db
        .update(schema.players)
        .set({
          vaultCoins: sql`${schema.players.vaultCoins} - ${args.amount}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.players.playerKey, args.playerKey),
            gte(schema.players.vaultCoins, args.amount),
          ),
        )
        .returning({ vaultCoins: schema.players.vaultCoins });
      const row = debited[0];
      if (!row) {
        const pending = await getPendingGifts(db, args.playerKey);
        return {
          ok: false,
          giftCoins: 0,
          vaultCoins: player.vaultCoins,
          pendingTotal: pending.reduce((sum, g) => sum + g.giftCoins, 0),
          error: `Your Vault holds ${player.vaultCoins} coins — that's not enough for a ${args.amount}-coin gift. Save a little more first. 💛`,
        };
      }
      await db.insert(schema.friendGifts).values({
        senderKey: args.playerKey,
        giftCoins: args.amount,
      });
      await logVaultTransaction(
        db,
        args.playerKey,
        "🎁 Gift for a friend (waiting)",
        -args.amount,
      );
      const pending = await getPendingGifts(db, args.playerKey);
      ctx.invalidateQueries();
      return {
        ok: true,
        giftCoins: args.amount,
        vaultCoins: row.vaultCoins,
        pendingTotal: pending.reduce((sum, g) => sum + g.giftCoins, 0),
        error: null,
      };
    },
  }),

  previewInvite: defineAction({
    description:
      "Looks at an invite code the way the friend opening the link sees it — without changing anything. Reports whether a gift is waiting for this viewer (available), whether the link is their own (own), whether they are already friends with the sender (friends), whether a gift is waiting but they are an existing player so it cannot pay out (already-playing), whether the sender has no gift waiting right now (no-gift), or whether the code is unknown (not-found).",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      code: z.string().min(4).max(32),
    }),
    response: z.object({
      state: z.enum([
        "available",
        "own",
        "friends",
        "already-playing",
        "no-gift",
        "not-found",
      ]),
      giftCoins: z.number(),
      senderName: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const resolved = await resolveInvite(db, args.playerKey, args.code.trim());
      return {
        state: resolved.state,
        giftCoins: resolved.giftCoins,
        senderName: resolved.sender ? resolved.sender.displayName : null,
      };
    },
  }),

  claimInvite: defineAction({
    description:
      "Accepts a friend's invite gift. Pays ONLY when the viewer is a brand-new player (fresh profile, no progress, never accepted before) and the sender has gift coins waiting: every pending gift from that sender flips to accepted in one atomic update, the summed coins land in the friend's wallet, the two players are linked as friends, and the sender earns the +25 acceptance bonus. Replays, self-invites, and existing players pay nothing — the atomic flip is what makes a second claim find nothing left to pay.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      code: z.string().min(4).max(32),
    }),
    response: z.object({
      ok: z.boolean(),
      state: z.enum([
        "accepted",
        "own",
        "friends",
        "already-playing",
        "no-gift",
        "not-found",
      ]),
      giftCoins: z.number(),
      bonusPaid: z.number(),
      senderName: z.string().nullable(),
      balance: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const viewer = await getOrCreatePlayer(db, args.playerKey);
      const resolved = await resolveInvite(db, args.playerKey, args.code.trim());
      const sender = resolved.sender;
      if (!sender || resolved.state !== "available") {
        return {
          ok: false,
          state: resolved.state === "available" ? "no-gift" : resolved.state,
          giftCoins: 0,
          bonusPaid: 0,
          senderName: sender ? sender.displayName : null,
          balance: viewer.coins,
        };
      }
      // Atomic flip: every pending gift from this sender becomes
      // this friend's, in one update. A replayed or racing claim
      // matches no pending rows and pays nothing.
      const flipped = await db
        .update(schema.friendGifts)
        .set({
          status: "accepted",
          friendKey: args.playerKey,
          acceptedAt: new Date(),
        })
        .where(
          and(
            eq(schema.friendGifts.senderKey, sender.playerKey),
            eq(schema.friendGifts.status, "pending"),
          ),
        )
        .returning({ giftCoins: schema.friendGifts.giftCoins });
      const giftCoins = flipped.reduce((sum, g) => sum + g.giftCoins, 0);
      if (giftCoins <= 0) {
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return {
          ok: false,
          state: "no-gift" as const,
          giftCoins: 0,
          bonusPaid: 0,
          senderName: sender.displayName,
          balance: fresh.coins,
        };
      }
      // The gift lands in the new friend's wallet…
      const credited = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${giftCoins}`,
          createdViaInvite: 1,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({ coins: schema.players.coins });
      // …the two players are linked as friends (the unique pair
      // makes a repeat link a no-op)…
      const [pa, pb] = friendPair(args.playerKey, sender.playerKey);
      await db
        .insert(schema.friendships)
        .values({ playerA: pa, playerB: pb })
        .onConflictDoNothing();
      // …and the sender earns the +25 acceptance bonus — only ever
      // here, on acceptance, never on sending.
      await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${FRIEND_ACCEPT_BONUS}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, sender.playerKey));
      ctx.invalidateQueries();
      return {
        ok: true,
        state: "accepted" as const,
        giftCoins,
        bonusPaid: FRIEND_ACCEPT_BONUS,
        senderName: sender.displayName,
        balance: credited[0]?.coins ?? viewer.coins + giftCoins,
      };
    },
  }),

  sendCheer: defineAction({
    description:
      "Sends a preset cheer to a linked friend. The request takes a cheer catalog key ONLY — there is no text field, so nothing a player types can ever be sent or shown; the words always come from the server's preset list. Only linked friends can cheer each other, and a simple hourly cap keeps it friendly.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      toPlayerKey: z.string().min(8).max(64),
      cheerKey: z.enum(CHEER_KEYS),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      if (args.toPlayerKey === args.playerKey) {
        return { ok: false, error: "That cheer is for a friend — pick one from your list. 💛" };
      }
      const friendship = await getFriendship(db, args.playerKey, args.toPlayerKey);
      if (!friendship) {
        return {
          ok: false,
          error: "Cheers are for friends — you two aren't linked yet.",
        };
      }
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const recent = await db
        .select()
        .from(schema.friendCheers)
        .where(
          and(
            eq(schema.friendCheers.fromKey, args.playerKey),
            gte(schema.friendCheers.createdAt, hourAgo),
          ),
        );
      if (recent.length >= CHEER_HOURLY_CAP) {
        return {
          ok: false,
          error: "Whoa — that's a lot of cheers! Take a breath and try again in a bit. 💛",
        };
      }
      await db.insert(schema.friendCheers).values({
        fromKey: args.playerKey,
        toKey: args.toPlayerKey,
        cheerKey: args.cheerKey,
      });
      ctx.invalidateQueries();
      return { ok: true, error: null };
    },
  }),

  submitFundraiserApplication: defineAction({
    description:
      "Submits a fundraiser application from the Vault's Fundraiser section. Organizations only — nonprofits, schools, and community organizations, never individuals — and the organization must have been in service for at least 3 years (Vonya, Dec 29, 2026): the applicant confirms that with a required checkbox, and a submission without the confirmation is refused. The organization's EIN is required (Vonya, Dec 29, 2026) — needed for approval and payout — and sole proprietorships and organizations with annual revenue over $1,000,000 are not eligible — except that schools and school districts are exempt from the revenue limit (Vonya, Dec 29, 2026): the applicant confirms the exclusions with a second required checkbox, enforced and stored the same way. Round limits (Vonya, Dec 29, 2026): each fundraiser runs a full 10 days with no extensions, and an organization may run at most 2 fundraisers per calendar year, at least 3 months apart — a submission that would break either rule is refused with the reason (and, for the gap, the earliest date a new round can start). The application waits as 'pending' until Vonya approves or declines it in the fundraiser admin view; nothing about it is public and no link exists until approval.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      orgName: z.string().trim().min(2).max(120),
      orgType: z.enum(["nonprofit", "school", "other"]),
      ein: z.string().trim().min(1).max(20),
      contactName: z.string().trim().min(2).max(80),
      email: z.string().trim().min(5).max(120),
      phone: z.string().trim().max(30).optional(),
      payoutMethod: z.enum(["bank", "check", "zelle"]),
      payoutDetail: z.string().trim().max(300).optional(),
      agreesTerms: z.boolean(),
      confirmsThreeYears: z.boolean(),
      confirmsEligibility: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      // The EIN is required (Vonya, Dec 29, 2026) — approval and
      // payout both depend on it. Light format sanity only: nine
      // digits, hyphen optional.
      if (args.ein.replace(/\D/g, "").length !== 9) {
        return {
          ok: false,
          error:
            "Please enter your organization's EIN — it's required for approval and payout.",
        };
      }
      if (!args.confirmsThreeYears) {
        return {
          ok: false,
          error:
            "Fundraisers are open to organizations that have been in service for at least 3 years — please check the box confirming your organization qualifies.",
        };
      }
      if (!args.confirmsEligibility) {
        return {
          ok: false,
          error:
            "Fundraisers are not open to sole proprietorships or to organizations with annual revenue over $1,000,000 (schools and school districts are exempt from the revenue limit) — please check the box confirming your organization qualifies.",
        };
      }
      if (!args.agreesTerms) {
        return {
          ok: false,
          error:
            "Please check the agreement box so we know the rules work for your organization.",
        };
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.email)) {
        return {
          ok: false,
          error: "That email doesn't look complete — please check it and try again.",
        };
      }
      // One live application per organization email at a time.
      // "Live" = a pending application (already being reviewed) or
      // an approved one whose 10 days haven't ended yet. An
      // approved round that has ENDED no longer blocks a new
      // application — the round limits below (2 per calendar year,
      // at least 3 months apart) decide whether the organization
      // may start another one.
      const existing = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.email, args.email));
      const nowMs = Date.now();
      const live = existing.find(
        (a) =>
          a.status === "pending" ||
          (a.status === "approved" &&
            fundraiserOrgStatus(a, nowMs) === "active"),
      );
      if (live) {
        return {
          ok: false,
          error:
            live.status === "approved"
              ? "This organization already has a fundraiser with us — check your email for your link, or call VJP Tax & Financial Services at 562-249-8046."
              : "This organization already has an application in — we're reviewing it. Please give us a little time, or call VJP Tax & Financial Services at 562-249-8046.",
        };
      }
      // Round limits (Vonya, Dec 29, 2026): at most 2 fundraisers
      // per calendar year, at least 3 months apart, keyed on the
      // organization's EIN (contact email as the fallback).
      const limit = await checkFundraiserRoundLimits(db, args.ein, args.email);
      if (!limit.ok && limit.reason === "cap") {
        return {
          ok: false,
          error:
            "Your organization has already run its 2 fundraisers for this year — organizations may run up to 2 fundraisers per calendar year. We'd love to welcome you back next year! Questions? Call VJP Tax & Financial Services at 562-249-8046.",
        };
      }
      if (!limit.ok && limit.reason === "gap" && limit.earliestStart) {
        const when = formatFundDate(limit.earliestStart);
        return {
          ok: false,
          error: `It hasn't been 3 months since your organization's last fundraiser — rounds must be at least 3 months apart, so the earliest a new round can start is ${when}. Please apply again on or after ${when} — we'd love to have you back then! Questions? Call VJP Tax & Financial Services at 562-249-8046.`,
        };
      }
      await db.insert(schema.fundraiserApplications).values({
        orgName: args.orgName,
        orgType: args.orgType,
        ein: args.ein,
        contactName: args.contactName,
        email: args.email,
        phone: args.phone ? args.phone : null,
        payoutMethod: args.payoutMethod,
        payoutDetail: args.payoutDetail ? args.payoutDetail : null,
        agreesTerms: 1,
        confirmsThreeYears: 1,
        confirmsEligibility: 1,
        status: "pending",
        applicantPlayerKey: args.playerKey,
      });
      ctx.invalidateQueries();
      return { ok: true, error: null };
    },
  }),

  getFundraiserAdmin: defineAction({
    description:
      "Owner-only: lists every fundraiser application (pending first) for Vonya's approval view, with the automated-email log per application (welcome / ended: sent, failed, or not attempted), whether each approved org's Form W-9 is on file (the payout-readiness flag), whether the signed Coins for a Cause agreement is back from the organization (approval refuses until it is — California's commercial co-venturer rule), whether Vonya has verified the organization is a charity in good standing in the IRS Tax Exempt Organization Search and the California Attorney General's charity registry (approval refuses until this is checked too), how many fundraisers that organization (by EIN, email fallback) has already run this calendar year — the round limit is 2 per year, at least 3 months apart — and whether email is configured at all. Requires the admin code she set in Owner settings; a wrong or unset code returns ok:false and no data.",
    request: z.object({ adminCode: z.string().min(1).max(64) }),
    response: z.object({
      ok: z.boolean(),
      emailConfigured: z.boolean(),
      applications: z.array(
        z.object({
          id: z.number(),
          orgName: z.string(),
          orgType: z.string(),
          ein: z.string().nullable(),
          contactName: z.string(),
          email: z.string(),
          phone: z.string().nullable(),
          payoutMethod: z.string(),
          payoutDetail: z.string().nullable(),
          w9OnFile: z.boolean(),
          agreementSigned: z.boolean(),
          verifiedGoodStanding: z.boolean(),
          roundsThisYear: z.number(),
          status: z.string(),
          slug: z.string().nullable(),
          dashboardToken: z.string().nullable(),
          activatedAt: z.string().nullable(),
          expiresAt: z.string().nullable(),
          createdAt: z.string(),
          emails: z.array(
            z.object({
              kind: z.string(),
              status: z.string(),
              recipient: z.string(),
              error: z.string().nullable(),
              createdAt: z.string(),
              sentAt: z.string().nullable(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const configured = emailConfigured();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, emailConfigured: configured, applications: [] };
      }
      return {
        ok: true,
        emailConfigured: configured,
        applications: await buildFundraiserApplicationList(db, {
          includeDashboardToken: true,
        }),
      };
    },
  }),

  reviewFundraiserApplication: defineAction({
    description:
      "Owner-only: approves or declines a fundraiser application. Approval mints the organization's unique link slug and private dashboard token and starts its 10-day window right away; declining simply closes the application. Approval first refuses until the signed Coins for a Cause agreement is on file (Vonya, Dec 29, 2026 — California's commercial co-venturer rule requires the written contract, signed by two of the organization's officers, before any public promotion; the W-9 does NOT gate approval, only payout), and until Vonya has verified the organization is a charity in good standing (IRS Tax Exempt Organization Search + the California Attorney General's charity registry). Approval also re-checks the round limits (Vonya, Dec 29, 2026 — at most 2 fundraisers per calendar year, at least 3 months apart) and refuses, with the reason, rather than minting a round that would break them. When email is configured (EMAIL_API_KEY + EMAIL_FROM), approval also emails the organization its welcome message with both links, and the send is logged. Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      applicationId: z.number().int().positive(),
      decision: z.enum(["approve", "decline"]),
    }),
    response: z.object({
      ok: z.boolean(),
      slug: z.string().nullable(),
      dashboardToken: z.string().nullable(),
      error: z.string().nullable(),
      emailConfigured: z.boolean(),
      emailSent: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const configured = emailConfigured();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, slug: null, dashboardToken: null, error: "That admin code didn't match.", emailConfigured: configured, emailSent: false };
      }
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      const app = rows[0];
      if (!app) {
        return { ok: false, slug: null, dashboardToken: null, error: "That application wasn't found.", emailConfigured: configured, emailSent: false };
      }
      if (args.decision === "decline") {
        await db
          .update(schema.fundraiserApplications)
          .set({ status: "declined", updatedAt: new Date() })
          .where(eq(schema.fundraiserApplications.id, app.id));
        ctx.invalidateQueries();
        return { ok: true, slug: null, dashboardToken: null, error: null, emailConfigured: configured, emailSent: false };
      }
      if (app.status === "approved" && app.slug) {
        return {
          ok: true,
          slug: app.slug,
          dashboardToken: app.dashboardToken,
          error: null,
          emailConfigured: configured,
          emailSent: false,
        };
      }
      // Agreement guardrail (Vonya, Dec 29, 2026): California's
      // commercial co-venturer rule requires the written contract —
      // signed by two officers of the organization — BEFORE any
      // public promotion, and approval is what makes the org's
      // page and link public. So approval refuses until the signed
      // agreement is back and Vonya has checked "Agreement signed"
      // in the admin panel. (The W-9 does not gate approval — it
      // only gates the payout.)
      if (app.agreementSigned !== 1) {
        return {
          ok: false,
          slug: null,
          dashboardToken: null,
          error: "Agreement not signed yet — email the Coins for a Cause agreement to the organization and check 'Agreement signed' when the signed copy comes back.",
          emailConfigured: configured,
          emailSent: false,
        };
      }
      // Good-standing guardrail (Vonya, Dec 29, 2026): before an
      // organization is promoted to the public, Vonya verifies it
      // is a real charity in good standing — the IRS Tax Exempt
      // Organization Search (EIN matches, exempt status not
      // revoked) and the California Attorney General's charity
      // registry (not on the "may not operate" list). Approval
      // refuses until she has checked "Verified in good standing"
      // in the admin panel.
      if (app.verifiedGoodStanding !== 1) {
        return {
          ok: false,
          slug: null,
          dashboardToken: null,
          error: "Not verified yet — check the organization in the IRS Tax Exempt Organization Search and the California Attorney General's charity registry, then check 'Verified in good standing'.",
          emailConfigured: configured,
          emailSent: false,
        };
      }
      // Round limits are re-checked at approval (Vonya, Dec 29,
      // 2026): approving mints a round, so it must not push the
      // organization past 2 rounds this calendar year or inside
      // the 3-month gap after its last round ended.
      const limit = await checkFundraiserRoundLimits(
        db,
        app.ein,
        app.email,
        app.id,
      );
      if (!limit.ok && limit.reason === "cap") {
        return {
          ok: false,
          slug: null,
          dashboardToken: null,
          error: `This organization has already run its ${FUND_MAX_ROUNDS_PER_YEAR} fundraisers for ${new Date().getFullYear()} — the limit is ${FUND_MAX_ROUNDS_PER_YEAR} per calendar year, so this application can't be approved. You can decline it, and they can apply again next year.`,
          emailConfigured: configured,
          emailSent: false,
        };
      }
      if (!limit.ok && limit.reason === "gap" && limit.earliestStart && limit.lastEnd) {
        return {
          ok: false,
          slug: null,
          dashboardToken: null,
          error: `This organization's last fundraiser ended ${formatFundDate(limit.lastEnd)} — rounds must be at least ${FUND_GAP_MONTHS} months apart, so a new round can't start until ${formatFundDate(limit.earliestStart)}. Approving now would break the gap rule.`,
          emailConfigured: configured,
          emailSent: false,
        };
      }
      // Mint a unique slug from the organization name.
      const base = fundraiserSlugBase(app.orgName);
      let slug = base;
      for (let n = 2; ; n++) {
        const clash = await getFundraiserOrgBySlug(db, slug);
        if (!clash || clash.id === app.id) break;
        slug = `${base}-${n}`;
      }
      const dashboardToken = newFundraiserToken("org_");
      const now = Date.now();
      await db
        .update(schema.fundraiserApplications)
        .set({
          status: "approved",
          slug,
          dashboardToken,
          activatedAt: now,
          expiresAt: now + FUND_WINDOW_MS,
          updatedAt: new Date(),
        })
        .where(eq(schema.fundraiserApplications.id, app.id));
      // The welcome email goes out on its own now (Vonya's ask:
      // "Less manual for me"). A send failure never blocks the
      // approval — the outcome is logged and reported back so the
      // admin panel can tell her to send the links by hand instead.
      let emailSent = false;
      if (configured) {
        const fresh = await db
          .select()
          .from(schema.fundraiserApplications)
          .where(eq(schema.fundraiserApplications.id, app.id))
          .limit(1);
        if (fresh[0]) {
          const outcome = await sendFundraiserWelcomeEmail(db, fresh[0]);
          emailSent = outcome.sent;
        }
      }
      ctx.invalidateQueries();
      return { ok: true, slug, dashboardToken, error: null, emailConfigured: configured, emailSent };
    },
  }),

  setFundraiserW9OnFile: defineAction({
    description:
      "Owner-only: records whether an approved organization's completed Form W-9 is on file with VJP. This fundraiser pays out real money, and the payout is released only once the W-9 is in — Vonya flips this in the admin panel when the signed form arrives (the welcome email asks the org to send it to info@vjptaxservices.com). Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      applicationId: z.number().int().positive(),
      w9OnFile: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      w9OnFile: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, w9OnFile: false, error: "That admin code didn't match." };
      }
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      const app = rows[0];
      if (!app) {
        return { ok: false, w9OnFile: false, error: "That application wasn't found." };
      }
      await db
        .update(schema.fundraiserApplications)
        .set({ w9OnFile: args.w9OnFile ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.fundraiserApplications.id, app.id));
      ctx.invalidateQueries();
      return { ok: true, w9OnFile: args.w9OnFile, error: null };
    },
  }),

  setFundraiserAgreementSigned: defineAction({
    description:
      "Owner-only: records whether the signed Coins for a Cause agreement is back from the organization. California's commercial co-venturer rule requires the written contract, signed by two officers of the organization, before any public promotion — so the approve action refuses until this is on. Vonya flips this in the admin panel when the signed copy arrives. Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      applicationId: z.number().int().positive(),
      agreementSigned: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      agreementSigned: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, agreementSigned: false, error: "That admin code didn't match." };
      }
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      const app = rows[0];
      if (!app) {
        return { ok: false, agreementSigned: false, error: "That application wasn't found." };
      }
      await db
        .update(schema.fundraiserApplications)
        .set({ agreementSigned: args.agreementSigned ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.fundraiserApplications.id, app.id));
      ctx.invalidateQueries();
      return { ok: true, agreementSigned: args.agreementSigned, error: null };
    },
  }),

  setFundraiserVerifiedGoodStanding: defineAction({
    description:
      "Owner-only: records whether Vonya has verified the organization is a real charity in good standing — checked in the IRS Tax Exempt Organization Search (EIN matches, exempt status not revoked) and the California Attorney General's charity registry (not on the 'may not operate' list). The approve action refuses until this is on, alongside the signed agreement. Vonya flips this in the admin panel once she has run both checks. Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      applicationId: z.number().int().positive(),
      verifiedGoodStanding: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      verifiedGoodStanding: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, verifiedGoodStanding: false, error: "That admin code didn't match." };
      }
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      const app = rows[0];
      if (!app) {
        return { ok: false, verifiedGoodStanding: false, error: "That application wasn't found." };
      }
      await db
        .update(schema.fundraiserApplications)
        .set({ verifiedGoodStanding: args.verifiedGoodStanding ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.fundraiserApplications.id, app.id));
      ctx.invalidateQueries();
      return { ok: true, verifiedGoodStanding: args.verifiedGoodStanding, error: null };
    },
  }),

  getFundraiserPayoutStatement: defineAction({
    description:
      "Owner-only: the data for one approved organization's printable payout statement — the written accounting Vonya sends with the payout (California Government Code § 12599.2(b)(3) requires a written accounting with each transfer). Returns the organization's legal name and EIN, the round's start/end dates, the itemized totals (each fundraiser pack's count and dollars, the Just Give count and total, gift purchases as a memo line — they are already inside the pack totals — the total collected, and the organization's 50% share), the payout method on file, and whether the W-9 is on file. Every money figure comes from getFundraiserTotals — the same totals the org's dashboard shows — so the statement can never disagree with the dashboard. Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      applicationId: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      statement: z
        .object({
          orgName: z.string(),
          ein: z.string().nullable(),
          contactName: z.string(),
          email: z.string(),
          payoutMethod: z.string(),
          payoutDetail: z.string().nullable(),
          w9OnFile: z.boolean(),
          status: z.string(),
          activatedAt: z.string().nullable(),
          expiresAt: z.string().nullable(),
          byPack: z.array(
            z.object({
              packKey: z.string(),
              coins: z.number(),
              priceCents: z.number(),
              count: z.number(),
              grossCents: z.number(),
            }),
          ),
          giveCount: z.number(),
          giveCents: z.number(),
          giftCount: z.number(),
          giftGrossCents: z.number(),
          purchaseCount: z.number(),
          grossCents: z.number(),
          earningsCents: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, error: "That admin code didn't match.", statement: null };
      }
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      const app = rows[0];
      if (!app) {
        return { ok: false, error: "That application wasn't found.", statement: null };
      }
      if (app.status !== "approved") {
        return {
          ok: false,
          error: "Payout statements are for approved fundraisers — this application hasn't been approved.",
          statement: null,
        };
      }
      // The money figures come from the one totals helper the
      // dashboard also uses — no second set of math to drift.
      return {
        ok: true,
        error: null,
        statement: await buildFundraiserPayoutStatement(db, app),
      };
    },
  }),

  createFundraiserStaffAccess: defineAction({
    description:
      "Owner-only: gives one helper a LIMITED staff role for fundraiser support (Vonya, Dec 29, 2026 — the first is for her intern Sofia). Vonya enters the staff email in the fundraiser admin panel; the action creates that person's personal staff access link (?staff=<token>, high-entropy, one per person, revocable) and emails the link to the address with the existing mailer, with a short explanation of what staff access is. Re-creating for an email that already has a live link returns that same link (and re-sends the invite) instead of minting a second one. The response carries the link so Vonya can also copy and send it herself. Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      email: z.string().trim().min(5).max(120),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      link: z.string().nullable(),
      alreadyExisted: z.boolean(),
      emailConfigured: z.boolean(),
      emailSent: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const configured = emailConfigured();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, error: "That admin code didn't match.", link: null, alreadyExisted: false, emailConfigured: configured, emailSent: false };
      }
      const email = args.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { ok: false, error: "That email doesn't look complete — please check it and try again.", link: null, alreadyExisted: false, emailConfigured: configured, emailSent: false };
      }
      const rows = await db.select().from(schema.staffAccess);
      const existing = rows.find(
        (r) => r.email.toLowerCase() === email && r.revokedAt == null,
      );
      let token: string;
      let alreadyExisted = false;
      if (existing) {
        token = existing.token;
        alreadyExisted = true;
      } else {
        token = newFundraiserToken("staff_");
        await db.insert(schema.staffAccess).values({
          email,
          token,
          role: "fundraiser_support",
        });
      }
      const outcome = await sendFundraiserStaffInviteEmail(email, token);
      ctx.invalidateQueries();
      return {
        ok: true,
        error: null,
        link: staffInviteUrl(token),
        alreadyExisted,
        emailConfigured: outcome.configured,
        emailSent: outcome.sent,
      };
    },
  }),

  listFundraiserStaffAccess: defineAction({
    description:
      "Owner-only: lists every staff access Vonya has created for fundraiser support — email, role, when created, when last used, whether revoked — with each live link so she can copy and re-send it herself. Requires the admin code.",
    request: z.object({ adminCode: z.string().min(1).max(64) }),
    response: z.object({
      ok: z.boolean(),
      staff: z.array(
        z.object({
          id: z.number(),
          email: z.string(),
          role: z.string(),
          link: z.string().nullable(),
          createdAt: z.string(),
          lastUsedAt: z.string().nullable(),
          revokedAt: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, staff: [] };
      }
      const rows = await db
        .select()
        .from(schema.staffAccess)
        .orderBy(desc(schema.staffAccess.id));
      return {
        ok: true,
        staff: rows.map((r) => ({
          id: r.id,
          email: r.email,
          role: r.role,
          link: r.revokedAt == null ? staffInviteUrl(r.token) : null,
          createdAt: r.createdAt.toISOString(),
          lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
          revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
        })),
      };
    },
  }),

  revokeFundraiserStaffAccess: defineAction({
    description:
      "Owner-only: revokes one staff access link. Revocation is immediate — the token stops resolving, so the person's staff panel closes with 'This staff link is no longer active.' Requires the admin code.",
    request: z.object({
      adminCode: z.string().min(1).max(64),
      staffId: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (!(await fundraiserAdminOk(db, args.adminCode))) {
        return { ok: false, error: "That admin code didn't match." };
      }
      const rows = await db
        .select()
        .from(schema.staffAccess)
        .where(eq(schema.staffAccess.id, args.staffId))
        .limit(1);
      if (!rows[0]) {
        return { ok: false, error: "That staff access wasn't found." };
      }
      if (rows[0].revokedAt == null) {
        await db
          .update(schema.staffAccess)
          .set({ revokedAt: new Date() })
          .where(eq(schema.staffAccess.id, args.staffId));
      }
      ctx.invalidateQueries();
      return { ok: true, error: null };
    },
  }),

  getFundraiserStaffPanel: defineAction({
    description:
      "Staff-only (personal staff link token): the LIMITED fundraiser support panel. Returns the applications list and approved organizations (read) — the same cards Vonya's admin panel shows, except the organizations' private dashboard tokens, which staff never receive. There is deliberately no staff approve/decline action: a pending application whose two approval gates are both checked is simply ready for Vonya. An unknown or revoked token returns ok:false with the plain 'no longer active' message.",
    request: z.object({ staffToken: z.string().min(1).max(80) }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      staffEmail: z.string().nullable(),
      applications: z.array(fundraiserApplicationShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const staff = await requireStaff(db, args.staffToken);
      if (!staff) {
        return { ok: false, error: STAFF_LINK_DEAD, staffEmail: null, applications: [] };
      }
      return {
        ok: true,
        error: null,
        staffEmail: staff.email,
        applications: await buildFundraiserApplicationList(db, {
          includeDashboardToken: false,
        }),
      };
    },
  }),

  staffSetFundraiserW9OnFile: defineAction({
    description:
      "Staff-only (personal staff link token): records whether an approved organization's completed Form W-9 is on file — one of the three paperwork checkboxes staff may flip while helping run Coins for a Cause. Staff cannot approve or decline; this only tracks the paperwork. An unknown or revoked token is refused.",
    request: z.object({
      staffToken: z.string().min(1).max(80),
      applicationId: z.number().int().positive(),
      w9OnFile: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      w9OnFile: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const staff = await requireStaff(db, args.staffToken);
      if (!staff) return { ok: false, w9OnFile: false, error: STAFF_LINK_DEAD };
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      if (!rows[0]) {
        return { ok: false, w9OnFile: false, error: "That application wasn't found." };
      }
      await db
        .update(schema.fundraiserApplications)
        .set({ w9OnFile: args.w9OnFile ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.fundraiserApplications.id, args.applicationId));
      ctx.invalidateQueries();
      return { ok: true, w9OnFile: args.w9OnFile, error: null };
    },
  }),

  staffSetFundraiserAgreementSigned: defineAction({
    description:
      "Staff-only (personal staff link token): records whether the signed Coins for a Cause agreement is back from the organization — one of the three paperwork checkboxes staff may flip. Flipping it does NOT approve anything: approval itself (and its guardrails) stays with Vonya's admin code. An unknown or revoked token is refused.",
    request: z.object({
      staffToken: z.string().min(1).max(80),
      applicationId: z.number().int().positive(),
      agreementSigned: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      agreementSigned: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const staff = await requireStaff(db, args.staffToken);
      if (!staff) return { ok: false, agreementSigned: false, error: STAFF_LINK_DEAD };
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      if (!rows[0]) {
        return { ok: false, agreementSigned: false, error: "That application wasn't found." };
      }
      await db
        .update(schema.fundraiserApplications)
        .set({ agreementSigned: args.agreementSigned ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.fundraiserApplications.id, args.applicationId));
      ctx.invalidateQueries();
      return { ok: true, agreementSigned: args.agreementSigned, error: null };
    },
  }),

  staffSetFundraiserVerifiedGoodStanding: defineAction({
    description:
      "Staff-only (personal staff link token): records whether the organization has been verified as a charity in good standing (IRS Tax Exempt Organization Search + the California Attorney General's charity registry) — one of the three paperwork checkboxes staff may flip. Approval itself stays with Vonya. An unknown or revoked token is refused.",
    request: z.object({
      staffToken: z.string().min(1).max(80),
      applicationId: z.number().int().positive(),
      verifiedGoodStanding: z.boolean(),
    }),
    response: z.object({
      ok: z.boolean(),
      verifiedGoodStanding: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const staff = await requireStaff(db, args.staffToken);
      if (!staff) {
        return { ok: false, verifiedGoodStanding: false, error: STAFF_LINK_DEAD };
      }
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      if (!rows[0]) {
        return { ok: false, verifiedGoodStanding: false, error: "That application wasn't found." };
      }
      await db
        .update(schema.fundraiserApplications)
        .set({ verifiedGoodStanding: args.verifiedGoodStanding ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.fundraiserApplications.id, args.applicationId));
      ctx.invalidateQueries();
      return { ok: true, verifiedGoodStanding: args.verifiedGoodStanding, error: null };
    },
  }),

  staffGetFundraiserPayoutStatement: defineAction({
    description:
      "Staff-only (personal staff link token): the same printable payout statement Vonya's admin panel produces — the written accounting that goes with each payout (California Government Code § 12599.2(b)(3)) — built by the one shared statement builder, from the same totals helper as the org dashboard, so staff printouts can never disagree with Vonya's. Approved organizations only. An unknown or revoked token is refused.",
    request: z.object({
      staffToken: z.string().min(1).max(80),
      applicationId: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      statement: fundraiserStatementShape.nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const staff = await requireStaff(db, args.staffToken);
      if (!staff) return { ok: false, error: STAFF_LINK_DEAD, statement: null };
      const rows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, args.applicationId))
        .limit(1);
      const app = rows[0];
      if (!app) {
        return { ok: false, error: "That application wasn't found.", statement: null };
      }
      if (app.status !== "approved") {
        return {
          ok: false,
          error: "Payout statements are for approved fundraisers — this application hasn't been approved.",
          statement: null,
        };
      }
      return {
        ok: true,
        error: null,
        statement: await buildFundraiserPayoutStatement(db, app),
      };
    },
  }),

  getFundraiserLeaderboard: defineAction({
    description:
      "The public Coins for a Cause season leaderboard shown in the Vault's Fundraiser section: organizations ranked by total raised in the current season (the current calendar quarter, labeled plainly, e.g. 'Jan–Mar'), with ranks so the client can medal the top three. Only organizations with at least one purchase inside the season appear. Recognition only — every organization still earns the same flat 50%.",
    request: z.object({}),
    response: z.object({
      seasonLabel: z.string(),
      entries: z.array(
        z.object({
          rank: z.number(),
          orgName: z.string(),
          totalRaisedCents: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const board = await getFundraiserLeaderboard(db, Date.now());
      return {
        seasonLabel: board.seasonLabel,
        entries: board.entries.map((e, i) => ({
          rank: i + 1,
          orgName: e.orgName,
          totalRaisedCents: e.totalRaisedCents,
        })),
      };
    },
  }),

  getFundraiserPage: defineAction({
    description:
      "Loads an organization's public fundraiser page by its link slug: the org's name, whether its 10-day window is active or ended, the fundraiser packs (and whether each one's Stripe checkout is wired up yet), the Just Give availability, the players-joined count, the recent supporter wall, and the org's top supporters (up to 5 named supporters ranked by total given — names only, never amounts). Opening the page while the fundraiser is active also records this player as joined through the link.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      slug: z.string().trim().min(1).max(60),
    }),
    response: z.object({
      found: z.boolean(),
      orgName: z.string().nullable(),
      orgType: z.string().nullable(),
      status: z.enum(["active", "ended", "unknown"]),
      daysLeft: z.number(),
      expiresAt: z.string().nullable(),
      packs: z.array(
        z.object({
          key: z.string(),
          coins: z.number(),
          priceCents: z.number(),
          hasLink: z.boolean(),
        }),
      ),
      giveHasLink: z.boolean(),
      playersJoined: z.number(),
      topSupporters: z.array(z.object({ name: z.string() })),
      supporters: z.array(
        z.object({
          name: z.string().nullable(),
          message: z.string().nullable(),
          kind: z.enum(["pack", "give"]),
          packKey: z.string().nullable(),
          coins: z.number(),
          amountCents: z.number(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const org = await getFundraiserOrgBySlug(db, args.slug);
      if (!org || org.status !== "approved") {
        return {
          found: false,
          orgName: null,
          orgType: null,
          status: "unknown" as const,
          daysLeft: 0,
          expiresAt: null,
          packs: [],
          giveHasLink: false,
          playersJoined: 0,
          topSupporters: [],
          supporters: [],
        };
      }
      const now = Date.now();
      const status = fundraiserOrgStatus(org, now);
      if (status === "active") {
        await recordFundraiserVisit(db, org.id, args.playerKey);
      }
      if (status === "ended") {
        await maybeSendFundraiserEndedEmail(db, org, now);
      }
      const have = await ensureSettings(db);
      const totals = await getFundraiserTotals(db, org.id);
      const supporters = await getFundraiserSupporters(db, org.id, 10);
      const topSupporters = await getFundraiserTopSupporters(db, org.id, 5);
      return {
        found: true,
        orgName: org.orgName,
        orgType: org.orgType,
        status: status === "active" ? ("active" as const) : ("ended" as const),
        daysLeft: fundraiserDaysLeft(org, now),
        expiresAt: org.expiresAt != null ? new Date(org.expiresAt).toISOString() : null,
        packs: FUND_PACKS.map((p) => ({
          key: p.key as string,
          coins: p.coins,
          priceCents: p.priceCents,
          hasLink: fundraiserLinkFor(have, p.key, "pack").length > 0,
        })),
        giveHasLink: fundraiserLinkFor(have, null, "give").length > 0,
        playersJoined: totals.playersJoined,
        topSupporters,
        supporters,
      };
    },
  }),

  recordFundraiserShare: defineAction({
    description:
      "Counts a pass-it-on share: a player who arrived through an organization's link shares that same link onward. The share is recorded against the player's visit row for the org, and purchases from the shared traffic still attribute to the organization.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      slug: z.string().trim().min(1).max(60),
    }),
    response: z.object({ ok: z.boolean(), shares: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const org = await getFundraiserOrgBySlug(db, args.slug);
      if (!org || org.status !== "approved") return { ok: false, shares: 0 };
      await recordFundraiserVisit(db, org.id, args.playerKey);
      const updated = await db
        .update(schema.fundraiserVisits)
        .set({ shareCount: sql`${schema.fundraiserVisits.shareCount} + 1` })
        .where(
          and(
            eq(schema.fundraiserVisits.orgId, org.id),
            eq(schema.fundraiserVisits.playerKey, args.playerKey),
          ),
        )
        .returning({ shareCount: schema.fundraiserVisits.shareCount });
      ctx.invalidateQueries();
      return { ok: true, shares: updated[0]?.shareCount ?? 0 };
    },
  }),

  createFundraiserCheckout: defineAction({
    description:
      "Starts a fundraiser checkout for a supporter on an organization's page: records their intent (pack or Just Give, gift or for themselves, and their optional name and message for the supporter wall) and returns the Stripe payment link carrying the attribution marker. If they chose to gift the coins, it also mints their gift link token — the gift itself only becomes claimable once the Stripe webhook confirms the payment. When Vonya hasn't created that Stripe link yet, stripeUrl comes back null and the page shows 'Checkout opening soon.'",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      slug: z.string().trim().min(1).max(60),
      kind: z.enum(["pack", "give"]),
      packKey: z.enum(FUND_PACK_KEYS).optional(),
      gift: z.boolean(),
      supporterName: z.string().max(60).optional(),
      message: z.string().max(200).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      stripeUrl: z.string().nullable(),
      giftToken: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const org = await getFundraiserOrgBySlug(db, args.slug);
      if (!org || org.status !== "approved") {
        return {
          ok: false,
          error: "That fundraiser link doesn't match an organization we know.",
          stripeUrl: null,
          giftToken: null,
        };
      }
      if (fundraiserOrgStatus(org, Date.now()) !== "active") {
        return {
          ok: false,
          error: "This fundraiser has ended — thank you for wanting to help!",
          stripeUrl: null,
          giftToken: null,
        };
      }
      if (args.kind === "pack" && !args.packKey) {
        return {
          ok: false,
          error: "Please pick a coin pack first.",
          stripeUrl: null,
          giftToken: null,
        };
      }
      if (args.kind === "give" && args.gift) {
        return {
          ok: false,
          error: "A Just Give contribution is a gift already — it doesn't carry coins to pass on.",
          stripeUrl: null,
          giftToken: null,
        };
      }
      await recordFundraiserVisit(db, org.id, args.playerKey);
      const token = newFundraiserToken("ck_");
      let giftToken: string | null = null;
      if (args.gift && args.kind === "pack" && args.packKey) {
        const pack = FUND_PACKS.find((p) => p.key === args.packKey);
        giftToken = newFundraiserToken("gift_");
        await db.insert(schema.fundraiserGifts).values({
          token: giftToken,
          orgId: org.id,
          buyerKey: args.playerKey,
          packKey: args.packKey,
          coins: pack?.coins ?? 0,
          status: "awaiting-payment",
          checkoutToken: token,
        });
      }
      await db.insert(schema.fundraiserCheckouts).values({
        token,
        orgId: org.id,
        playerKey: args.playerKey,
        kind: args.kind,
        packKey: args.kind === "pack" ? (args.packKey ?? null) : null,
        gift: args.gift ? 1 : 0,
        giftToken,
        supporterName: cleanSupporterText(args.supporterName, 40),
        message: cleanSupporterText(args.message, 140),
        status: "pending",
      });
      const have = await ensureSettings(db);
      const link = fundraiserLinkFor(
        have,
        args.kind === "pack" ? (args.packKey ?? null) : null,
        args.kind,
      );
      if (!link) {
        return { ok: true, error: null, stripeUrl: null, giftToken };
      }
      const ref = `${args.playerKey}:fund:${org.slug}:ck:${token}`;
      const stripeUrl = `${link}${link.includes("?") ? "&" : "?"}client_reference_id=${encodeURIComponent(ref)}`;
      ctx.invalidateQueries();
      return { ok: true, error: null, stripeUrl, giftToken };
    },
  }),

  getFundraiserDashboard: defineAction({
    description:
      "An organization's private fundraiser dashboard, opened by its unguessable token link (no password). Shows live totals — players joined through their link, purchases by pack, Just Give contributions, total raised, the organization's 50% earnings, pass-it-on shares, days left in the 10-day window — plus the recent supporter names and messages. After the window ends it reports the end-of-fundraiser summary: payout within 5–7 business days after the fundraiser ends and the org's W-9 is on file (counted from the W-9's arrival when that comes later), by the method the org chose. It also reports whether the org's Form W-9 is on file, so the dashboard can note that the payout goes out once the W-9 is in, and Vonya's Google review link (the google_review_link owner setting, blank when she has cleared it) so the ended state can carry the plain review ask. It also reports the org's standing on this season's Coins for a Cause leaderboard (rank + season total; rank null when the org has no purchase inside the current season).",
    request: z.object({ token: z.string().min(8).max(80) }),
    response: z.object({
      found: z.boolean(),
      orgName: z.string().nullable(),
      orgType: z.string().nullable(),
      slug: z.string().nullable(),
      status: z.enum(["active", "ended", "unknown"]),
      daysLeft: z.number(),
      activatedAt: z.string().nullable(),
      expiresAt: z.string().nullable(),
      payoutMethod: z.string().nullable(),
      w9OnFile: z.boolean(),
      reviewLink: z.string(),
      leaderboardRank: z.number().nullable(),
      leaderboardSeasonTotalCents: z.number(),
      leaderboardSeasonLabel: z.string(),
      playersJoined: z.number(),
      shares: z.number(),
      purchaseCount: z.number(),
      grossCents: z.number(),
      earningsCents: z.number(),
      giveCents: z.number(),
      byPack: z.array(
        z.object({
          packKey: z.string(),
          coins: z.number(),
          priceCents: z.number(),
          count: z.number(),
          grossCents: z.number(),
        }),
      ),
      supporters: z.array(
        z.object({
          name: z.string().nullable(),
          message: z.string().nullable(),
          kind: z.enum(["pack", "give"]),
          packKey: z.string().nullable(),
          coins: z.number(),
          amountCents: z.number(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const empty = {
        found: false,
        orgName: null,
        orgType: null,
        slug: null,
        status: "unknown" as const,
        daysLeft: 0,
        activatedAt: null,
        expiresAt: null,
        payoutMethod: null,
        w9OnFile: false,
        reviewLink: "",
        leaderboardRank: null,
        leaderboardSeasonTotalCents: 0,
        leaderboardSeasonLabel: "",
        playersJoined: 0,
        shares: 0,
        purchaseCount: 0,
        grossCents: 0,
        earningsCents: 0,
        giveCents: 0,
        byPack: [],
        supporters: [],
      };
      const org = await getFundraiserOrgByToken(db, args.token);
      if (!org || org.status !== "approved") return empty;
      const now = Date.now();
      const status = fundraiserOrgStatus(org, now);
      if (status === "ended") {
        await maybeSendFundraiserEndedEmail(db, org, now);
      }
      const totals = await getFundraiserTotals(db, org.id);
      const supporters = await getFundraiserSupporters(db, org.id, 25);
      const have = await ensureSettings(db);
      const board = await getFundraiserLeaderboard(db, now);
      const boardIdx = board.entries.findIndex((e) => e.orgId === org.id);
      return {
        found: true,
        orgName: org.orgName,
        orgType: org.orgType,
        slug: org.slug,
        status: status === "active" ? ("active" as const) : ("ended" as const),
        daysLeft: fundraiserDaysLeft(org, now),
        activatedAt:
          org.activatedAt != null ? new Date(org.activatedAt).toISOString() : null,
        expiresAt:
          org.expiresAt != null ? new Date(org.expiresAt).toISOString() : null,
        payoutMethod: org.payoutMethod,
        w9OnFile: org.w9OnFile === 1,
        reviewLink: (have.get("google_review_link") ?? "").trim(),
        leaderboardRank: boardIdx >= 0 ? boardIdx + 1 : null,
        leaderboardSeasonTotalCents:
          boardIdx >= 0 ? (board.entries[boardIdx]?.totalRaisedCents ?? 0) : 0,
        leaderboardSeasonLabel: board.seasonLabel,
        playersJoined: totals.playersJoined,
        shares: totals.shares,
        purchaseCount: totals.purchaseCount,
        grossCents: totals.grossCents,
        earningsCents: totals.earningsCents,
        giveCents: totals.giveCents,
        byPack: totals.byPack,
        supporters,
      };
    },
  }),

  previewFundraiserGift: defineAction({
    description:
      "Shows a fundraiser gift link the way the friend opening it sees it — without changing anything: whether the coins are ready to claim (claimable), the payment hasn't landed yet (awaiting-payment), the gift was already claimed (claimed), or the token is unknown (not-found).",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      token: z.string().min(8).max(80),
    }),
    response: z.object({
      state: z.enum(["claimable", "awaiting-payment", "claimed", "not-found"]),
      orgName: z.string().nullable(),
      coins: z.number(),
      isBuyer: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await getOrCreatePlayer(db, args.playerKey);
      const rows = await db
        .select()
        .from(schema.fundraiserGifts)
        .where(eq(schema.fundraiserGifts.token, args.token))
        .limit(1);
      const gift = rows[0];
      if (!gift) {
        return { state: "not-found" as const, orgName: null, coins: 0, isBuyer: false };
      }
      const orgRows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, gift.orgId))
        .limit(1);
      return {
        state: gift.status as "claimable" | "awaiting-payment" | "claimed",
        orgName: orgRows[0]?.orgName ?? null,
        coins: gift.coins,
        isBuyer: gift.buyerKey === args.playerKey,
      };
    },
  }),

  claimFundraiserGift: defineAction({
    description:
      "Claims a fundraiser gift: the friend who opens the gift link gets the pack's coins in their wallet. The flip from claimable to claimed is one atomic update, so a gift can only ever be claimed once, by whoever claims first. A gift whose payment hasn't landed yet can't be claimed.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      token: z.string().min(8).max(80),
    }),
    response: z.object({
      ok: z.boolean(),
      state: z.enum(["claimed", "awaiting-payment", "already-claimed", "not-found"]),
      coins: z.number(),
      balance: z.number(),
      orgName: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const player = await getOrCreatePlayer(db, args.playerKey);
      const rows = await db
        .select()
        .from(schema.fundraiserGifts)
        .where(eq(schema.fundraiserGifts.token, args.token))
        .limit(1);
      const gift = rows[0];
      if (!gift) {
        return {
          ok: false,
          state: "not-found" as const,
          coins: 0,
          balance: player.coins,
          orgName: null,
        };
      }
      const orgRows = await db
        .select()
        .from(schema.fundraiserApplications)
        .where(eq(schema.fundraiserApplications.id, gift.orgId))
        .limit(1);
      const orgName = orgRows[0]?.orgName ?? null;
      if (gift.status === "awaiting-payment") {
        return {
          ok: false,
          state: "awaiting-payment" as const,
          coins: gift.coins,
          balance: player.coins,
          orgName,
        };
      }
      if (gift.status === "claimed") {
        return {
          ok: false,
          state: "already-claimed" as const,
          coins: gift.coins,
          balance: player.coins,
          orgName,
        };
      }
      const flipped = await db
        .update(schema.fundraiserGifts)
        .set({
          status: "claimed",
          claimerKey: args.playerKey,
          claimedAt: new Date(),
        })
        .where(
          and(
            eq(schema.fundraiserGifts.token, args.token),
            eq(schema.fundraiserGifts.status, "claimable"),
          ),
        )
        .returning({ coins: schema.fundraiserGifts.coins });
      const coins = flipped[0]?.coins ?? 0;
      if (coins <= 0) {
        const fresh = await getOrCreatePlayer(db, args.playerKey);
        return {
          ok: false,
          state: "already-claimed" as const,
          coins: gift.coins,
          balance: fresh.coins,
          orgName,
        };
      }
      const credited = await db
        .update(schema.players)
        .set({
          coins: sql`${schema.players.coins} + ${coins}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.playerKey, args.playerKey))
        .returning({ coins: schema.players.coins });
      ctx.invalidateQueries();
      return {
        ok: true,
        state: "claimed" as const,
        coins,
        balance: credited[0]?.coins ?? player.coins + coins,
        orgName,
      };
    },
  }),

  recordFundraiserPurchase: defineAction({
    description:
      "Records a completed fundraiser payment — run ONLY by the Stripe webhook when a checkout carrying a fundraiser marker completes (there is no client path to it). Credits the buyer the pack's coins through the same rules as a regular pack credit (+50 first-purchase bonus on their first-ever credit, largest-pack tier raised), or — for a gift purchase — flips the gift to claimable instead of crediting the buyer. Just Give contributions credit no coins. Either way it records the purchase with the supporter's optional name and message and the organization's 50% earnings. A checkout token can only ever be recorded once.",
    request: z.object({
      playerKey: z.string().min(8).max(64),
      slug: z.string().min(1).max(60),
      checkoutToken: z.string().max(80).nullable(),
      amountCents: z.number().int().min(1).max(1000000),
      stripeEventId: z.string().max(120).nullable(),
    }),
    response: z.object({
      ok: z.boolean(),
      duplicate: z.boolean(),
      credited: z.number(),
      earningsCents: z.number(),
      giftActivated: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const org = await getFundraiserOrgBySlug(db, args.slug);
      if (!org) {
        return { ok: false, duplicate: false, credited: 0, earningsCents: 0, giftActivated: false };
      }
      // Resolve the checkout intent the game created for this
      // payment — it carries the kind, the pack, the gift choice,
      // and the supporter's name and message.
      let checkout: typeof schema.fundraiserCheckouts.$inferSelect | null = null;
      if (args.checkoutToken) {
        const rows = await db
          .select()
          .from(schema.fundraiserCheckouts)
          .where(eq(schema.fundraiserCheckouts.token, args.checkoutToken))
          .limit(1);
        checkout = rows[0] ?? null;
      }
      if (checkout && checkout.status === "completed") {
        return { ok: true, duplicate: true, credited: 0, earningsCents: 0, giftActivated: false };
      }
      let kind: "pack" | "give" = "give";
      let packKey: FundPackKey | null = null;
      let gift = false;
      let supporterName: string | null = null;
      let message: string | null = null;
      let buyerKey = args.playerKey;
      if (checkout) {
        kind = checkout.kind === "pack" ? "pack" : "give";
        packKey = (checkout.packKey as FundPackKey | null) ?? null;
        gift = checkout.gift === 1;
        supporterName = checkout.supporterName;
        message = checkout.message;
        buyerKey = checkout.playerKey;
      } else {
        // No intent row (e.g. the raw link was shared outside the
        // game): identify a pack by the amount; anything else is a
        // Just Give contribution.
        const byAmount = FUND_PACKS.find((p) => p.priceCents === args.amountCents);
        if (byAmount) {
          kind = "pack";
          packKey = byAmount.key;
        }
      }
      const pack = packKey ? FUND_PACKS.find((p) => p.key === packKey) : undefined;
      const earningsCents = Math.round(args.amountCents * FUND_ORG_SHARE);
      let credited = 0;
      let giftActivated = false;
      if (checkout) {
        await db
          .update(schema.fundraiserCheckouts)
          .set({ status: "completed", completedAt: new Date() })
          .where(eq(schema.fundraiserCheckouts.id, checkout.id));
      }
      if (kind === "pack" && pack && gift && checkout?.giftToken) {
        // Gift purchase: the coins wait on the gift link for the
        // friend — the buyer is not credited.
        const flipped = await db
          .update(schema.fundraiserGifts)
          .set({ status: "claimable" })
          .where(
            and(
              eq(schema.fundraiserGifts.token, checkout.giftToken),
              eq(schema.fundraiserGifts.status, "awaiting-payment"),
            ),
          )
          .returning({ id: schema.fundraiserGifts.id });
        giftActivated = flipped.length > 0;
      } else if (kind === "pack" && pack) {
        const player = await getOrCreatePlayer(db, buyerKey);
        const bonusAwarded = player.hasPurchased === 1 ? 0 : 50;
        credited = pack.coins + bonusAwarded;
        const topPackKey =
          packRank("pack1200") > packRank(player.topPackKey)
            ? "pack1200"
            : player.topPackKey;
        await db
          .update(schema.players)
          .set({
            coins: sql`${schema.players.coins} + ${credited}`,
            hasPurchased: 1,
            topPackKey,
            updatedAt: new Date(),
          })
          .where(eq(schema.players.playerKey, buyerKey));
      }
      await db
        .insert(schema.fundraiserPurchases)
        .values({
          orgId: org.id,
          playerKey: buyerKey,
          checkoutToken: checkout?.token ?? null,
          stripeEventId: args.stripeEventId,
          kind,
          packKey: packKey ?? null,
          coins: kind === "pack" && pack && !gift ? pack.coins : 0,
          amountCents: args.amountCents,
          orgEarningsCents: earningsCents,
          supporterName,
          message,
          giftToken: checkout?.giftToken ?? null,
        })
        .onConflictDoNothing({ target: schema.fundraiserPurchases.stripeEventId });
      ctx.invalidateQueries();
      return { ok: true, duplicate: false, credited, earningsCents, giftActivated };
    },
  }),
} satisfies ActionsModule;
