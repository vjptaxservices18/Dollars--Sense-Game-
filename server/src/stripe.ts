// Stripe webhook: automatic coin crediting for the public game.
//
// Flow:
// 1. The shop's Buy buttons append ?client_reference_id=<playerKey> to
//    Vonya's existing Stripe payment links (a one-line client change).
//    Stripe stores that id on the checkout session. The Brain Boost
//    shelf's button appends ":bb" to the id instead — the marker that
//    routes the credit through creditBrainBoostPack (+50 bonus).
// 2. Stripe POSTs checkout.session.completed here. The signature is
//    verified against STRIPE_WEBHOOK_SECRET (environment only — no
//    secrets in code), the pack is identified from the amount paid
//    (100 coins $1.99 / 550 $4.99 / 1,200 $9.99, no tax), and the
//    game's OWN creditCoinPack action does the crediting — so the
//    +50 first-purchase bonus and the VJP Rewards pack tier behave
//    exactly as they do for a manual credit.
// 3. Every processed event is recorded in stripe_events. A redelivery
//    can never credit twice. A completed payment with no usable
//    client_reference_id is recorded as "unmatched" so the owner can
//    credit it by hand with scripts/credit.ts after checking the
//    Stripe receipt — the same manual flow the game launched with.

import { createHmac, timingSafeEqual } from "node:crypto";
import { Actions } from "./actions";
import { makeCtx } from "./ctx";
import { sqlite } from "./db";

const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";
// Optional: only used as a fallback to identify the pack from the
// session's line items when the amount alone is ambiguous.
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY ?? "";

export const PACK_BY_AMOUNT_CENTS: Record<number, string> = {
  199: "pack100",
  499: "pack550",
  999: "pack1200",
};

// Price ids from Vonya's Stripe account (see game-state.md) — used by
// the line-item fallback.
const PACK_BY_PRICE_ID: Record<string, string> = {
  price_1Ud9OnRYSeT9Uko1jeAOKsbO: "pack100",
  price_1Ud9apRYSeT9Uko13cQTu5te: "pack550",
  price_1Ud9eCRYSeT9Uko1rtDYE0tr: "pack1200",
};

export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  if (!header || !secret) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") timestamp = v ?? "";
    if (k === "v1" && v) signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expected);
  return signatures.some((sig) => {
    const buf = Buffer.from(sig);
    return buf.length === expectedBuf.length && timingSafeEqual(buf, expectedBuf);
  });
}

interface StripeSession {
  id?: string;
  client_reference_id?: string | null;
  payment_status?: string;
  amount_total?: number | null;
}

async function packFromLineItems(sessionId: string): Promise<string | null> {
  if (!STRIPE_SECRET_KEY) return null;
  try {
    const res = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${sessionId}/line_items?limit=10`,
      { headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}` } },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      data?: Array<{ price?: { id?: string } }>;
    };
    for (const item of body.data ?? []) {
      const pack = item.price?.id ? PACK_BY_PRICE_ID[item.price.id] : undefined;
      if (pack) return pack;
    }
    return null;
  } catch {
    return null;
  }
}

function eventAlreadyRecorded(eventId: string): boolean {
  const row = sqlite
    .query("SELECT status FROM stripe_events WHERE event_id = ?")
    .get(eventId) as { status: string } | null;
  return !!row && row.status !== "received";
}

function recordEvent(
  eventId: string,
  type: string,
  session: StripeSession,
  playerKey: string | null,
  packKey: string | null,
  status: string,
) {
  sqlite
    .query(
      `INSERT INTO stripe_events (event_id, type, session_id, player_key, pack_key, amount_total, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET status = excluded.status, player_key = excluded.player_key, pack_key = excluded.pack_key`,
    )
    .run(
      eventId,
      type,
      session.id ?? null,
      playerKey,
      packKey,
      session.amount_total ?? null,
      status,
      Date.now(),
    );
}

export interface WebhookOutcome {
  status: number;
  body: Record<string, unknown>;
}

export async function handleStripeWebhook(
  rawBody: string,
  signatureHeader: string | null,
): Promise<WebhookOutcome> {
  if (!WEBHOOK_SECRET) {
    return { status: 503, body: { error: "webhook secret not configured" } };
  }
  if (!verifyStripeSignature(rawBody, signatureHeader, WEBHOOK_SECRET)) {
    return { status: 400, body: { error: "invalid signature" } };
  }
  let event: { id?: string; type?: string; data?: { object?: StripeSession } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "invalid json" } };
  }
  const eventId = event.id ?? "";
  const type = event.type ?? "";
  const session = event.data?.object ?? {};
  if (!eventId) return { status: 400, body: { error: "missing event id" } };
  if (eventAlreadyRecorded(eventId)) {
    return { status: 200, body: { received: true, duplicate: true } };
  }

  const isCompleted =
    type === "checkout.session.completed" ||
    type === "checkout.session.async_payment_succeeded";
  if (!isCompleted) {
    recordEvent(eventId, type, session, null, null, "ignored");
    return { status: 200, body: { received: true, ignored: type } };
  }
  if (type === "checkout.session.completed" && session.payment_status !== "paid") {
    // Delayed payment methods complete later via
    // checkout.session.async_payment_succeeded — nothing to credit yet.
    recordEvent(eventId, type, session, null, null, "ignored");
    return { status: 200, body: { received: true, awaitingPayment: true } };
  }

  const ref = session.client_reference_id;
  // Fundraiser checkouts (Dec 28, 2026) carry a structured marker:
  // "<playerKey>:fund:<orgSlug>:ck:<checkoutToken>", built by the
  // game's createFundraiserCheckout action and appended to the
  // fundraiser Stripe links exactly the way the shop appends the
  // bare player key. The token identifies the recorded intent (pack
  // or Just Give, gift or not, the supporter's optional name and
  // message); recordFundraiserPurchase does the crediting and the
  // 50% attribution. The amount actually collected comes from the
  // session, so Just Give's customer-set amounts work unchanged.
  const fundMatch =
    typeof ref === "string"
      ? ref.match(/^([^:]+):fund:([^:]+):ck:([^:]+)$/)
      : null;
  if (fundMatch) {
    const fundPlayerRaw = fundMatch[1] ?? "";
    const fundSlug = fundMatch[2] ?? "";
    const fundToken = fundMatch[3] ?? "";
    const fundPlayerKey =
      fundPlayerRaw.length >= 8 && fundPlayerRaw.length <= 64 ? fundPlayerRaw : null;
    const amount = session.amount_total ?? null;
    if (!fundPlayerKey || amount == null || amount <= 0) {
      recordEvent(eventId, type, session, fundPlayerKey, "fundraiser", "unmatched");
      console.warn(
        `[stripe] unmatched fundraiser payment: event=${eventId} session=${session.id} amount=${amount}`,
      );
      return { status: 200, body: { received: true, unmatched: true, fundraiser: true } };
    }
    const result = await Actions.recordFundraiserPurchase.handler(makeCtx(), {
      playerKey: fundPlayerKey,
      slug: fundSlug,
      checkoutToken: fundToken,
      amountCents: amount,
      stripeEventId: eventId,
    });
    if (!result.ok) {
      recordEvent(eventId, type, session, fundPlayerKey, "fundraiser", "unmatched");
      console.warn(
        `[stripe] fundraiser payment for unknown org: event=${eventId} session=${session.id} slug=${fundSlug}`,
      );
      return { status: 200, body: { received: true, unmatched: true, fundraiser: true } };
    }
    recordEvent(eventId, type, session, fundPlayerKey, "fundraiser", "credited");
    console.log(
      `[stripe] fundraiser payment recorded: org slug=${fundSlug} amount=${amount} credited=${result.credited} orgEarns=${result.earningsCents} gift=${result.giftActivated}`,
    );
    return {
      status: 200,
      body: { received: true, fundraiser: true, credited: result.credited },
    };
  }
  // Brain Boost checkouts are marked with a ":bb" suffix on the
  // reference id (appended by the shop's Brain Boost button, the same
  // client_reference_id approach the Pay It Forward section uses).
  // Strip the marker to recover the player key; the flag routes the
  // credit through creditBrainBoostPack so the +50 bonus lands too.
  const brainBoost = typeof ref === "string" && ref.endsWith(":bb");
  const bareRef = brainBoost && typeof ref === "string" ? ref.slice(0, -3) : ref;
  const playerKey =
    typeof bareRef === "string" && bareRef.length >= 8 && bareRef.length <= 64
      ? bareRef
      : null;
  let packKey =
    session.amount_total != null
      ? (PACK_BY_AMOUNT_CENTS[session.amount_total] ?? null)
      : null;
  if (!packKey && session.id) packKey = await packFromLineItems(session.id);

  if (!playerKey || !packKey) {
    recordEvent(eventId, type, session, playerKey, packKey, "unmatched");
    console.warn(
      `[stripe] unmatched payment: event=${eventId} session=${session.id} playerKey=${playerKey} pack=${packKey} amount=${session.amount_total}`,
    );
    return { status: 200, body: { received: true, unmatched: true } };
  }

  // Credit through the game's own actions so every rule (pack size,
  // first-purchase bonus, VJP Rewards tier) matches the manual flow
  // exactly. Brain Boost purchases go through creditBrainBoostPack,
  // which adds the section's +50 bonus coins to the same base pack.
  // If this throws, no event row is written and Stripe will redeliver
  // on our 500.
  const pack = packKey as "pack100" | "pack550" | "pack1200";
  if (brainBoost) {
    const result = await Actions.creditBrainBoostPack.handler(makeCtx(), {
      playerKey,
      packKey: pack,
    });
    recordEvent(eventId, type, session, playerKey, packKey, "credited");
    console.log(
      `[stripe] credited Brain Boost ${packKey} (+50 bonus) to player ${playerKey}: balance ${result.balance}`,
    );
    return { status: 200, body: { received: true, credited: packKey, brainBoost: true } };
  }
  const result = await Actions.creditCoinPack.handler(makeCtx(), {
    playerKey,
    packKey: pack,
  });
  recordEvent(eventId, type, session, playerKey, packKey, "credited");
  console.log(
    `[stripe] credited ${packKey} to player ${playerKey}: balance ${result.balance}`,
  );
  return { status: 200, body: { received: true, credited: packKey } };
}
