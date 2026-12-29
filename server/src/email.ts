// Automated fundraiser email (Dec 28, 2026) — Vonya asked for the
// organization's links to go out by themselves: "Less manual for
// me." Two emails exist:
//   * "welcome" — sent the moment she approves an application, with
//     the org's fundraiser link and private dashboard link, plus the
//     W-9 step (real money: payout waits until a completed Form W-9
//     is on file — the email links the official IRS form and asks
//     the org to email it back to info@vjptaxservices.com).
//   * "ended" — sent once when the org's 10 days run out, with the
//     final summary and payout timing, plus a plain thank-you ask
//     for a Google review (no incentive — just the ask and Vonya's
//     review link from the `google_review_link` owner setting).
//
// Sending goes through a transactional email HTTP API configured
// PURELY by environment variables (Resend-compatible):
//   EMAIL_API_KEY  the provider API key (required)
//   EMAIL_FROM     the sender address, e.g. "hello@vjptaxservices.com"
//                  (a full "Name <address>" value is used as-is)
//   EMAIL_API_URL  optional — defaults to https://api.resend.com/emails
//   EMAIL_FROM_NAME optional — defaults to "VJP Tax & Financial Services"
//   PUBLIC_BASE_URL optional — the game's public address used to
//                  build the links in the emails; defaults to
//                  https://play.vjptaxservices.com
//
// With no key/from configured the feature is simply OFF: nothing is
// sent, nothing is logged, and the game behaves exactly as it did
// before (Vonya sends the links by hand from the admin panel).
//
// Every attempt is logged in fundraiser_emails. The UNIQUE
// (org_id, kind) row is claimed BEFORE the provider is called, so
// the welcome and ended emails each go out at most once per
// fundraiser — no matter how many lazy checks or sweeps notice the
// expiry. A failed send stays "failed" in the log for Vonya to see;
// it is not retried automatically.

import { eq } from "drizzle-orm";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";

type Db = ReturnType<Ctx["db"]>;
type FundraiserApplicationRow = typeof schema.fundraiserApplications.$inferSelect;

export type FundraiserEmailKind = "welcome" | "ended";

export interface FundraiserTotalsLike {
  grossCents: number;
  earningsCents: number;
  purchaseCount: number;
  playersJoined: number;
}

export interface FundraiserEmailOutcome {
  /** True when EMAIL_API_KEY + EMAIL_FROM are both set. */
  configured: boolean;
  /** True when this call actually sent the email. */
  sent: boolean;
  /** True when a log row already existed (sent, failed, or in flight). */
  alreadyLogged: boolean;
}

const NOT_CONFIGURED: FundraiserEmailOutcome = {
  configured: false,
  sent: false,
  alreadyLogged: false,
};

// ---- Configuration ---------------------------------------------------------

function emailApiKey(): string {
  return (process.env.EMAIL_API_KEY ?? "").trim();
}

function emailFromRaw(): string {
  return (process.env.EMAIL_FROM ?? "").trim();
}

export function emailConfigured(): boolean {
  return emailApiKey().length > 0 && emailFromRaw().length > 0;
}

function emailApiUrl(): string {
  return (process.env.EMAIL_API_URL ?? "").trim() || "https://api.resend.com/emails";
}

function emailFromHeader(): string {
  const raw = emailFromRaw();
  if (raw.includes("<")) return raw; // already "Name <address>"
  const name = (process.env.EMAIL_FROM_NAME ?? "").trim() || "VJP Tax & Financial Services";
  return `${name} <${raw}>`;
}

function publicBaseUrl(): string {
  const raw = (process.env.PUBLIC_BASE_URL ?? "").trim() || "https://play.vjptaxservices.com";
  return raw.replace(/\/+$/, "");
}

// Vonya's official Google review link (Dec 29, 2026). It is the
// DEFAULT for the owner-editable `google_review_link` setting (see
// SETTING_DEFAULTS in actions.ts, which seeds from this constant):
// the review asks work out of the box, Vonya can replace the link
// in Owner settings any time, and clearing the setting hides every
// review ask gracefully.
export const GOOGLE_REVIEW_LINK_DEFAULT =
  "https://g.page/r/CQiIHZzRLUDMEBM/review";

export async function getGoogleReviewLink(db: Db): Promise<string> {
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, "google_review_link"));
  const row = rows[0];
  if (!row) return GOOGLE_REVIEW_LINK_DEFAULT;
  return row.value.trim();
}

export function fundraiserLinks(org: FundraiserApplicationRow): {
  fundUrl: string | null;
  dashboardUrl: string | null;
} {
  const base = publicBaseUrl();
  return {
    fundUrl: org.slug ? `${base}/?fund=${org.slug}` : null,
    dashboardUrl: org.dashboardToken ? `${base}/?org=${org.dashboardToken}` : null,
  };
}

// A staff member's personal access link (Vonya, Dec 29, 2026). The
// token in it is the whole credential for the LIMITED fundraiser
// support panel — see the staff actions in actions.ts.
export function staffInviteUrl(token: string): string {
  return `${publicBaseUrl()}/?staff=${token}`;
}

// ---- Provider call ---------------------------------------------------------

async function postEmail(args: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ ok: boolean; error: string | null }> {
  try {
    const res = await fetch(emailApiUrl(), {
      method: "POST",
      headers: {
        authorization: `Bearer ${emailApiKey()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: emailFromHeader(),
        to: [args.to],
        subject: args.subject,
        text: args.text,
        html: args.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, error: null };
    const body = (await res.text().catch(() => "")).slice(0, 300);
    return { ok: false, error: `Email provider answered ${res.status}${body ? `: ${body}` : ""}` };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message.slice(0, 300) : "Email provider unreachable.",
    };
  }
}

// ---- Log -------------------------------------------------------------------

export type FundraiserEmailLogRow = typeof schema.fundraiserEmails.$inferSelect;

export async function getFundraiserEmailLog(
  db: Db,
  orgId: number,
  kind: FundraiserEmailKind,
): Promise<FundraiserEmailLogRow | null> {
  const rows = await db
    .select()
    .from(schema.fundraiserEmails)
    .where(eq(schema.fundraiserEmails.orgId, orgId));
  return rows.find((r) => r.kind === kind) ?? null;
}

export async function listFundraiserEmails(
  db: Db,
  orgId: number,
): Promise<FundraiserEmailLogRow[]> {
  return db
    .select()
    .from(schema.fundraiserEmails)
    .where(eq(schema.fundraiserEmails.orgId, orgId));
}

// Claims the (org, kind) slot, sends, and records the outcome.
// The claim insert runs first; if a row already exists the email
// is never sent again.
async function claimAndSend(
  db: Db,
  org: FundraiserApplicationRow,
  kind: FundraiserEmailKind,
  subject: string,
  text: string,
  html: string,
): Promise<FundraiserEmailOutcome> {
  if (!emailConfigured()) return NOT_CONFIGURED;
  const existing = await getFundraiserEmailLog(db, org.id, kind);
  if (existing) return { configured: true, sent: false, alreadyLogged: true };
  try {
    await db.insert(schema.fundraiserEmails).values({
      orgId: org.id,
      kind,
      recipient: org.email,
      subject,
      status: "sending",
    });
  } catch {
    // The UNIQUE (org_id, kind) index stopped a racing duplicate.
    return { configured: true, sent: false, alreadyLogged: true };
  }
  const result = await postEmail({ to: org.email, subject, text, html });
  const rows = await db
    .select()
    .from(schema.fundraiserEmails)
    .where(eq(schema.fundraiserEmails.orgId, org.id));
  const row = rows.find((r) => r.kind === kind);
  if (row) {
    await db
      .update(schema.fundraiserEmails)
      .set({
        status: result.ok ? "sent" : "failed",
        error: result.ok ? null : result.error,
        sentAt: result.ok ? new Date() : null,
      })
      .where(eq(schema.fundraiserEmails.id, row.id));
  }
  if (!result.ok) {
    console.error(`[fundraiser-email] ${kind} email to ${org.email} failed: ${result.error}`);
  }
  return { configured: true, sent: result.ok, alreadyLogged: false };
}

// ---- Copy ------------------------------------------------------------------

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function niceDate(ms: number | null): string {
  if (ms == null) return "";
  return new Date(ms).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Los_Angeles",
  });
}

function payoutMethodLabel(method: string): string {
  if (method === "bank") return "bank transfer to the business account you gave us";
  if (method === "zelle") return "Zelle to the business account you gave us";
  return "a check by mail";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// A plain, friendly HTML twin of the text body: paragraphs and
// links, nothing fancy — it just needs to read well in any inbox.
function htmlFromParagraphs(paragraphs: string[]): string {
  const body = paragraphs
    .map((p) => {
      const withLinks = escapeHtml(p).replace(
        /(https:\/\/[^\s<]+)/g,
        '<a href="$1">$1</a>',
      );
      return `<p style="margin:0 0 14px;line-height:1.55;">${withLinks.replace(/\n/g, "<br>")}</p>`;
    })
    .join("\n");
  return `<div style="font-family:Georgia,'Times New Roman',serif;color:#1c2430;font-size:16px;max-width:560px;">${body}</div>`;
}

const SIGN_OFF = [
  "With gratitude,",
  "Vonya McCoy",
  "VJP Tax & Financial Services",
  "“Stress Less. Live More.”",
  "Long Beach, CA · 562-249-8046",
].join("\n");

// ---- Staff invite email ------------------------------------------------------
// Sent when Vonya creates a staff access link in the fundraiser
// admin panel (Vonya, Dec 29, 2026 — the first is for her intern
// Sofia). Unlike the two org emails this is NOT logged in
// fundraiser_emails (that log is per-organization); the outcome is
// reported straight back to the admin panel so Vonya knows whether
// it went out or she should copy the link herself. With email not
// configured, nothing is sent and the panel shows the link to copy.

export interface StaffInviteEmailOutcome {
  configured: boolean;
  sent: boolean;
  error: string | null;
}

export async function sendFundraiserStaffInviteEmail(
  toEmail: string,
  token: string,
): Promise<StaffInviteEmailOutcome> {
  if (!emailConfigured()) return { configured: false, sent: false, error: null };
  const link = staffInviteUrl(token);
  const subject = "Your staff access to Coins for a Cause fundraisers 🛠️";
  const paragraphs = [
    "Hello,",
    "Vonya McCoy has given you staff access to help run Coins for a Cause fundraisers in Dollars & Sense: The Game.",
    `Your personal staff link — open it any time to reach your support panel:\n${link}`,
    [
      "From your panel you can:",
      "• See the fundraiser applications and approved organizations.",
      "• Check off the paperwork boxes as they come in — W-9 on file, agreement signed, and verified in good standing.",
      "• Open and print an organization's payout statement.",
    ].join("\n"),
    "Approving and declining fundraisers stays with Vonya — when an application shows “Ready for Vonya to approve,” she takes it from there.",
    "Please keep this link private: it is your personal key to the support panel, and it works only for you. If it ever stops working, ask Vonya — she can send you a fresh one.",
    SIGN_OFF,
  ];
  const result = await postEmail({
    to: toEmail,
    subject,
    text: paragraphs.join("\n\n"),
    html: htmlFromParagraphs(paragraphs),
  });
  if (!result.ok) {
    console.error(`[staff-invite] email to ${toEmail} failed: ${result.error}`);
  }
  return { configured: true, sent: result.ok, error: result.error };
}

// ---- The two emails --------------------------------------------------------

export async function sendFundraiserWelcomeEmail(
  db: Db,
  org: FundraiserApplicationRow,
): Promise<FundraiserEmailOutcome> {
  if (!emailConfigured()) return NOT_CONFIGURED;
  const { fundUrl, dashboardUrl } = fundraiserLinks(org);
  if (!fundUrl || !dashboardUrl) {
    return { configured: true, sent: false, alreadyLogged: false };
  }
  const subject = `Welcome to your Dollars & Sense fundraiser, ${org.orgName}! 🎉`;
  const paragraphs = [
    `Hi ${org.contactName},`,
    `Wonderful news — ${org.orgName} is approved! Your Dollars & Sense fundraiser is live, starting today. 🎉 Welcome to Coins for a Cause!`,
    `🎮 Your fundraiser link — share this everywhere:\n${fundUrl}`,
    `📊 Your private dashboard — watch your totals grow any time:\n${dashboardUrl}`,
    [
      "How it works:",
      `• Your link is active for 10 days: ${niceDate(org.activatedAt)} through ${niceDate(org.expiresAt)}.`,
      "• You earn 50% of every coin purchase and “Just Give” contribution made through your link.",
      `• Once your fundraiser has ended and your W-9 is on file (the next step below), your payout goes out within 5–7 business days by ${payoutMethodLabel(org.payoutMethod)} — the method you chose on your application.`,
      "• One reminder: payout accounts must be business accounts in your organization's name — personal accounts can't be accepted.",
    ].join("\n"),
    [
      "One form we need from you — the W-9 📄:",
      "This fundraiser pays out real money, so before we can release your payout, we need a completed Form W-9 for your organization on file. You can download the official form from the IRS here:",
      "https://www.irs.gov/pub/irs-pdf/fw9.pdf",
      "Please fill it in, sign it, and email it back to us at info@vjptaxservices.com. Your payout is released within 5–7 business days after your fundraiser has ended and your W-9 is on file — if your W-9 arrives after your fundraiser ends, the 5–7 business days count from when we receive it.",
    ].join("\n"),
    "A good first step: send your link to at least 10 people, and ask every player to pass it on to 10 more. Every purchase teaches real money skills and helps fund free financial-literacy workshops in our community.",
    "One important note — please share the right way: share your link with people you know who support your community (your members, families, friends, and supporters). Please don't send it to strangers — messaging people you don't know can run into privacy and anti-spam laws. Text and email are fine, as long as you have the recipients' permission first.",
    "Questions? Just reply to this email, or call us at 562-249-8046.",
    "Thank you for helping your community learn money — the fun way.",
    SIGN_OFF,
  ];
  return claimAndSend(db, org, "welcome", subject, paragraphs.join("\n\n"), htmlFromParagraphs(paragraphs));
}

export async function sendFundraiserEndedEmail(
  db: Db,
  org: FundraiserApplicationRow,
  totals: FundraiserTotalsLike,
): Promise<FundraiserEmailOutcome> {
  if (!emailConfigured()) return NOT_CONFIGURED;
  const { dashboardUrl } = fundraiserLinks(org);
  const reviewLink = await getGoogleReviewLink(db);
  const subject = `Your fundraiser has ended — here's your summary, ${org.orgName} 🎉`;
  const paragraphs = [
    `Hi ${org.contactName},`,
    `Your 10-day Coins for a Cause fundraiser for ${org.orgName} has ended — thank you for running it with us! 🎉`,
    [
      "Your final summary:",
      `• Total raised through your link: ${money(totals.grossCents)}`,
      `• Your organization's share (50%): ${money(totals.earningsCents)}`,
      `• Purchases and gifts: ${totals.purchaseCount}`,
      `• Players who joined through your link: ${totals.playersJoined}`,
    ].join("\n"),
    org.w9OnFile === 1
      ? `Your payout of ${money(totals.earningsCents)} will be on its way within 5–7 business days by ${payoutMethodLabel(org.payoutMethod)} — the method you chose on your application. Your W-9 is already on file, so nothing is holding it up. One reminder: payout accounts must be business accounts in your organization's name.`
      : [
          `Your payout of ${money(totals.earningsCents)} will be on its way within 5–7 business days once your W-9 is on file, by ${payoutMethodLabel(org.payoutMethod)} — the method you chose on your application. The 5–7 business days count from when we receive your W-9.`,
          "If you haven't sent it yet: download the official IRS Form W-9 here — https://www.irs.gov/pub/irs-pdf/fw9.pdf — fill it in, sign it, and email it back to us at info@vjptaxservices.com. One reminder: payout accounts must be business accounts in your organization's name.",
        ].join("\n"),
    ...(reviewLink
      ? [
          [
            "Thank you for fundraising with us! 💛",
            "If Dollars & Sense was a blessing to your organization, would you leave VJP Tax & Financial Services a Google review — and share the link with your supporters who took part?",
            reviewLink,
          ].join("\n"),
        ]
      : []),
    ...(dashboardUrl
      ? [`You can see the full breakdown any time on your dashboard:\n${dashboardUrl}`]
      : []),
    "Thank you for helping your community build real money skills. We'd love to run another fundraiser with you any time — just reply to this email.",
    SIGN_OFF,
  ];
  return claimAndSend(db, org, "ended", subject, paragraphs.join("\n\n"), htmlFromParagraphs(paragraphs));
}
