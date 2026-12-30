// Standalone HTTP server for the public Dollars & Sense game.
//
// Serves the game's real client bundle and its real action handlers
// (server/src/actions.ts, untouched) behind the exact wire protocol
// the game's client already speaks: POST /actions {action, args} ->
// {data} | {error}. Adds the public-launch surface around it:
//   POST /auth/register, POST /auth/login, GET /auth/me  (accounts)
//   POST /webhooks/stripe                                (auto coin crediting)
//   GET  /privacy, GET /terms                            (policy pages)
//   GET  /healthz
//
// Port comes from the environment (Render sets PORT). The database
// path comes from DATABASE_PATH (see db.ts).

import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { Actions, sweepFundraiserEndedEmails } from "./actions";
import { getAccountByPlayerKey, loginAccount, registerAccount, verifyToken } from "./auth";
import { makeCtx } from "./ctx";
import "./db"; // opens the DB, runs migrations, seeds the shop links
import { handleStripeWebhook } from "./stripe";

const packageRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const clientDist = join(packageRoot, "client", "dist");
const publicDir = join(packageRoot, "public");
const PORT = Number(process.env.PORT ?? 3000);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// ---- Tiny auth rate limit (per IP, sliding window) ------------------------
const authHits = new Map<string, number[]>();
function authRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const hits = (authHits.get(ip) ?? []).filter((t) => now - t < windowMs);
  hits.push(now);
  authHits.set(ip, hits);
  return hits.length > 30;
}

// ---- Action dispatch ------------------------------------------------------

interface ActionDef {
  request: { parse: (v: unknown) => unknown };
  handler: (ctx: unknown, args: never) => Promise<unknown>;
}

async function dispatchAction(action: string, args: unknown): Promise<Response> {
  const def = (Actions as Record<string, ActionDef>)[action];
  if (!def) return json({ error: `unknown action: ${action}` }, 404);
  let parsed: unknown;
  try {
    parsed = def.request.parse(args ?? {});
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "That request didn't look right.";
    return json({ error: message }, 400);
  }
  try {
    const data = await def.handler(makeCtx(), parsed as never);
    return json({ data });
  } catch (err) {
    console.error(`[actions] ${action} failed:`, err);
    const message =
      err instanceof Error ? err.message : "Something went wrong — please try again.";
    return json({ error: message }, 500);
  }
}

// ---- Static files ----------------------------------------------------------

async function serveFile(path: string): Promise<Response | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return new Response(file, {
    headers: { "content-type": MIME[extname(path)] ?? "application/octet-stream" },
  });
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === "/healthz") return json({ ok: true });

  // Clean outreach URL (Dec 29, 2026): /apply is the shareable
  // short link for the Coins for a Cause application. Redirect to
  // the canonical /?apply arrival so the client has exactly one
  // deep-link path to handle — the app's ?apply capture takes it
  // from there (Vault fundraiser section open, form in view).
  if ((path === "/apply" || path === "/apply/") && req.method === "GET") {
    const target = new URL(url);
    target.pathname = "/";
    target.searchParams.set("apply", "");
    return Response.redirect(target.toString(), 302);
  }

  if (path === "/actions" && req.method === "POST") {
    let body: { action?: unknown; args?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json({ error: "invalid json" }, 400);
    }
    if (typeof body.action !== "string") {
      return json({ error: "missing action" }, 400);
    }
    return dispatchAction(body.action, body.args);
  }

  if (path === "/webhooks/stripe" && req.method === "POST") {
    const raw = await req.text();
    const outcome = await handleStripeWebhook(raw, req.headers.get("stripe-signature"));
    return json(outcome.body, outcome.status);
  }

  if (path.startsWith("/auth/")) {
    const ip = server.requestIP(req)?.address ?? "unknown";
    if (authRateLimited(ip)) {
      return json({ ok: false, error: "Too many tries — please wait a few minutes." }, 429);
    }
    if (path === "/auth/register" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return json(await registerAccount(body.email, body.password, body.playerKey));
    }
    if (path === "/auth/login" && req.method === "POST") {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return json(await loginAccount(body.email, body.password));
    }
    if (path === "/auth/me" && req.method === "GET") {
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const playerKey = await verifyToken(token);
      if (!playerKey) return json({ ok: false, error: "not signed in" }, 401);
      const account = getAccountByPlayerKey(playerKey);
      if (!account) return json({ ok: false, error: "account not found" }, 404);
      return json({ ok: true, email: account.email, playerKey: account.player_key });
    }
    return json({ ok: false, error: "unknown auth route" }, 404);
  }

  if (path === "/privacy") {
    return (await serveFile(join(publicDir, "privacy.html"))) ?? json({ error: "not found" }, 404);
  }
  if (path === "/terms") {
    return (await serveFile(join(publicDir, "terms.html"))) ?? json({ error: "not found" }, 404);
  }

  if (req.method === "GET") {
    // Static asset, then SPA fallback to the game shell.
    const safe = normalize(path).replace(/^(\.\.[/\\])+/, "");
    const candidate = join(clientDist, safe);
    if (safe !== "/" && existsSync(candidate)) {
      const res = await serveFile(candidate);
      if (res) return res;
    }
    const index = await serveFile(join(clientDist, "index.html"));
    if (index) return index;
    return new Response("Game is building — please try again in a moment.", {
      status: 503,
    });
  }

  return json({ error: "not found" }, 404);
}

// ---- Fundraiser closing-email sweep ---------------------------------------
// Every 15 minutes (and once shortly after boot), any approved
// fundraiser whose 10 days have run out gets its closing summary
// email — even if nobody opens its page again. The send itself is
// claimed in the database before it goes out, so it happens exactly
// once per fundraiser; with email unconfigured this is a no-op.
function runFundraiserEmailSweep(): void {
  void sweepFundraiserEndedEmails(makeCtx().db()).catch((err) => {
    console.error("[fundraiser-email] sweep failed:", err);
  });
}
setTimeout(runFundraiserEmailSweep, 30_000);
setInterval(runFundraiserEmailSweep, 15 * 60 * 1000);

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  fetch: handle,
});

console.log(
  `[game] Dollars & Sense public server listening on http://localhost:${server.port}`,
);
