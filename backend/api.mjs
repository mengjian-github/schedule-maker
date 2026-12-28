// Schedule Maker's own backend: Google sign-in sessions, paid Sync (D1),
// contact messages and the selling funnel's event intake. Imported by
// worker.mjs, which calls handleApi(request, env, ctx) before serving assets.
// Keyed degradation follows .shipsite/plan/backend-contract.md: no
// GOOGLE_CLIENT_ID -> /api/auth/config says sign_in_ready:false and start
// redirects to /?sign_in=google_auth_not_configured; no Stripe key ->
// checkout answers 503 payment_not_connected. Free-tool routes never exist:
// the tool itself is all browser-side.

import { handleRelay } from "./pay-relay.mjs";
import { APPROVED_PLAN_PERIODS, recordPendingOrder, fulfillStripeEvent, constantTimeEqual } from "./pay-core.mjs";

const SESSION_COOKIE = "shipsite_session";
const SESSION_DAYS = 30;

const PLANS = [
  {
    id: "free",
    name: "Free",
    price_monthly_usd: 0,
    price_yearly_usd: 0,
    limits: { schedules: "unlimited", blocks_per_schedule: "unlimited", devices: 1, version_history_days: 0, exports: "png+ics", sign_up_required: false },
  },
  {
    id: "sync",
    name: "Sync",
    price_monthly_usd: 4,
    price_yearly_usd: 36,
    limits: { schedules: "unlimited", blocks_per_schedule: "unlimited", devices: "unlimited", version_history_days: 30, exports: "png+ics", sign_up_required: true },
  },
];

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function errorJson(code, status) {
  return json({ error: code }, status);
}

// A sign-in answer the visitor reads in the browser (not a redirect, never a
// raw JSON error): the site's own frame, the words in plain language, and a
// link back to where the visitor can continue.
function htmlPage(body, status = 200, headers = {}) {
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Sign-in problem · Schedule Maker</title>
<link rel="stylesheet" href="/frame.css"></head>
<body>
<main class="ss-page">
<section class="ss-section ss-lines">
${body}
</section>
</main>
</body></html>`;
  return new Response(page, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function randomToken(bytes = 32) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64url(input) {
  return btoa(String.fromCharCode(...new Uint8Array(input))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64url(digest);
}

function origin(request, env) {
  const url = new URL(request.url);
  const configured = env.NEXT_PUBLIC_SITE_URL;
  if (configured) {
    try {
      const site = new URL(configured);
      // On production the canonical origin owns the OAuth redirect URI.
      if (env.SHIPSITE_ENVIRONMENT === "production" && !site.hostname.endsWith(".workers.dev")) return site.origin;
    } catch { /* fall through to the request origin */ }
  }
  return url.origin;
}

// --- rate limiting (per isolate; enough for this site's traffic) ------------
const buckets = new Map();

function rateLimit(key, limit, windowMs = 60000) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start > windowMs) {
    bucket = { start: now, count: 0 };
    buckets.set(key, bucket);
    if (buckets.size > 5000) buckets.clear();
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

// --- sessions ---------------------------------------------------------------
// SHA-256 hex of a session cookie token: the digest lib/shipsite-auth.mjs
// stores in shipsite_sessions.token_hash.
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The session row lib/shipsite-auth.mjs writes into shipsite_sessions:
// id, token_hash (SHA-256 hex of the shipsite_session cookie token),
// user_sub, user_email, expires_at (ISO). Identity detail and the
// entitlement come from their own tables (the auth module never writes
// them onto the session row), so name, picture, plan and subscription
// are read here by user_sub / session id.
async function sessionFromRequest(request, env) {
  const cookie = request.headers.get("Cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([a-f0-9]{16,200})`));
  if (!match) return null;
  const tokenHash = await sha256Hex(match[1]);
  const row = await env.DB
    .prepare("SELECT id, token_hash, user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash = ?")
    .bind(tokenHash)
    .first();
  if (!row) return null;
  // expires_at is ISO; a numeric value is still accepted (legacy rows).
  const rawExp = row.expires_at;
  let expMs = typeof rawExp === "number" ? rawExp : Date.parse(String(rawExp || ""));
  if (typeof rawExp === "number" && expMs < 1e12) expMs *= 1000;
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    // An expired row is never a session: drop it, like the legacy table did.
    await env.DB.prepare("DELETE FROM shipsite_sessions WHERE id = ?").bind(row.id).run();
    return null;
  }
  let name = null;
  let picture = null;
  try {
    const identity = await env.DB
      .prepare("SELECT name, picture FROM shipsite_auth_identities WHERE user_sub = ? LIMIT 1")
      .bind(row.user_sub)
      .first();
    if (identity) {
      name = identity.name ?? null;
      picture = identity.picture ?? null;
    }
  } catch { /* identity table optional */ }
  let plan = "free";
  let subscription = false;
  try {
    const ent = await env.DB
      .prepare("SELECT tier FROM shipsite_plans WHERE client_ref = ? AND status = 'active' ORDER BY current_period_end DESC LIMIT 1")
      .bind(row.id)
      .first();
    if (ent && ent.tier) {
      plan = String(ent.tier);
      subscription = true;
    }
  } catch { /* plan table optional */ }
  // The row the auth module (lib/shipsite-auth.mjs) wrote. Only its token
  // digest matched, so the cookie token itself is never read back.
  return {
    id: row.id,
    token: "",
    token_hash: row.token_hash,
    google_sub: row.user_sub,
    email: row.user_email,
    name,
    picture,
    plan,
    subscription,
    expires_at: row.expires_at,
  };
}

async function syncActive(env, accountId) {
  const row = await env.DB
    .prepare("SELECT tier, status FROM orders_plans WHERE account_id = ? AND status = 'active' AND tier != 'free' ORDER BY rowid DESC LIMIT 1")
    .bind(accountId)
    .first();
  return Boolean(row);
}

// --- Google sign-in ----------------------------------------------------------
// Fixed stages only, never a credential, token, nonce or identity:
// google_start / google_callback / google_exchange / google_signin_ok.
function logAuthStage(env, stage) {
  try {
    void env.DB.prepare("INSERT INTO site_events (event_name, props, created_at) VALUES (?, ?, ?)")
      .bind(stage, JSON.stringify({}), new Date().toISOString()).run();
  } catch { /* logging never breaks sign-in */ }
}

// One attempt's server-side proof, written by /start and read by the callback
// before the token exchange. Only a digest of the browser proof is stored.
// The browser proof (the nonce) the /start redirect set for this state, read
// from the Cookie header: the cookie's name carries the state, its value the
// proof. null when the request carries no cookie for this state.
function readAttemptProof(cookieHeader, state) {
  const match = new RegExp(`(?:^|;\\s*)shipsite_oauth_${state}=([a-f0-9]{16,128})(?=;|$)`).exec(cookieHeader);
  return match ? match[1] : null;
}

async function readAuthAttempt(env, state) {
  try {
    const row = await env.DB
      .prepare("SELECT proof_digest, plan, expires_at FROM auth_attempts WHERE state = ?")
      .bind(state)
      .first();
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    return row;
  } catch {
    return null;
  }
}

// The one-time consumption: a single UPDATE that only succeeds while the row
// has not been consumed. Exactly one caller of a replayed callback wins, so a
// second attempt is refused before any token exchange.
async function consumeAuthAttempt(env, state) {
  try {
    const res = await env.DB
      .prepare("UPDATE auth_attempts SET consumed_at = ? WHERE state = ? AND consumed_at IS NULL")
      .bind(new Date().toISOString(), state)
      .run();
    return (res?.meta?.changes ?? 0) === 1;
  } catch {
    // The auth_attempts table is unavailable: fall back to the per-state
    // browser proof + state (the cookie check above) rather than blocking
    // sign-in. A successful UPDATE with changes === 0 (already consumed)
    // still returns false above.
    return true;
  }
}

// A plan carried through sign-in is only ever one of this project's own
// tiers: anything else falls back to the home page, never an arbitrary URL.
function safeReturnPath(plan) {
  return plan === "sync" || plan === "sync-annual" ? `/pricing/?plan=${plan}` : "/";
}

// Where sign-in returns for a plan the visitor was buying: that plan's own
// published checkout link, carrying the billing period the contract approves
// for it, so the order is placed for the same plan and period. The home page
// for anything this site does not sell.
function checkoutReturnPath(plan) {
  const link = CHECKOUT_LINKS[plan];
  return link ? `/api/pay/checkout?plan=${plan}&billing=${link.period === "year" ? "yearly" : "monthly"}` : "/";
}

async function handleAuth(request, env, pathname) {
  // Session probe: the auth module (lib/shipsite-auth.mjs) owns sign-in itself;
  // this route only reads the session row it wrote.
  if (pathname === "/api/auth/me") {
    const session = await sessionFromRequest(request, env);
    if (!session) return json({ signedIn: false }, 401);
    return json({
      signedIn: true,
      user: { email: session.email, name: session.name, picture: session.picture },
      plan: session.subscription && session.plan ? session.plan : "free",
      subscription: Boolean(session.subscription),
    });
  }
  if (pathname === "/api/auth/logout") {
    const session = await sessionFromRequest(request, env);
    if (session) {
      await env.DB.prepare("DELETE FROM shipsite_sessions WHERE id = ?").bind(session.id).run();
    }
    const headers = new Headers({ "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
    headers.append("Set-Cookie", "shipsite_session_hint=; Path=/; Secure; SameSite=Lax; Max-Age=0");
    // Browser navigation signs out and lands back on the site's home page;
    // a fetch (the client's own sign-out) gets JSON.
    const wantsJson = (request.headers.get("Sec-Fetch-Mode") ?? "") === "cors"
      || (request.headers.get("Accept") ?? "").includes("application/json");
    if (wantsJson) {
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(JSON.stringify({ ok: true, signedOut: true }), { status: 200, headers });
    }
    headers.set("Location", `${origin(request, env)}/`);
    return new Response(null, { status: 303, headers });
  }
  if (pathname === "/api/auth/config") {
    return json({ sign_in_ready: Boolean(env.GOOGLE_CLIENT_ID) });
  }
  if (pathname === "/api/auth/google/start") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_auth_not_configured`, 302);
    }
    if (!rateLimit(`google-start:${clientIp(request)}`, 30)) return errorJson("rate_limited", 429);
    // A plan carried through sign-in: only this project's own tiers are accepted.
    const requestUrl = new URL(request.url);
    const planParam = requestUrl.searchParams.get("plan") ?? "";
    const billingParam = requestUrl.searchParams.get("billing") ?? "";
    // The plan and billing period the visitor chose travel through sign-in,
    // but only when the approved pricing contract approves that exact pair.
    // Anything else is dropped and sign-in returns to the home page.
    const plan = resolveCheckoutPlan(APPROVED_PLAN_PERIODS, planParam, billingParam).error ? "" : planParam;
    const state = randomToken(32);
    // The browser proof is its own secret, independent of the state token: the
    // /start redirect sets it as a cookie and stores it with this attempt's
    // server-side proof, so a second /start can neither overwrite the first
    // attempt's state nor forge its proof, and the callback proves both.
    const nonce = randomToken(16);
    // This site's own D1 database holds the attempt (the worker declares no
    // SESSION store): state, the digest of the browser proof, the plan and a
    // 10-minute TTL. Only a digest of the proof is stored, never the proof.
    const attemptDigest = await sha256Base64Url(nonce);
    const insertAttempt = () =>
      env.DB.prepare(
        "INSERT INTO auth_attempts (state, proof_digest, plan, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(state, attemptDigest, plan, new Date().toISOString(), new Date(Date.now() + 600000).toISOString()).run();
    try {
      await insertAttempt();
    } catch {
      // The attempt table is missing in this database (migration 0004 not yet
      // applied). Create it here, then retry the same INSERT once.
      try {
        await env.DB.prepare(
          "CREATE TABLE IF NOT EXISTS auth_attempts (state TEXT PRIMARY KEY, proof_digest TEXT NOT NULL, plan TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, expires_at TEXT NOT NULL, consumed_at TEXT)",
        ).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_auth_attempts_expiry ON auth_attempts(expires_at)",
        ).run();
        await insertAttempt();
      } catch {
        // Even with the table created the store failed: the browser proof is
        // still the per-state cookie, so sign-in proceeds to Google anyway.
        logAuthStage(env, "google_attempt_store_failed");
      }
    }
    const redirectUri = `${origin(request, env)}/api/auth/google/callback`;
    const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    auth.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
    auth.searchParams.set("redirect_uri", redirectUri);
    auth.searchParams.set("response_type", "code");
    auth.searchParams.set("scope", "openid email profile");
    auth.searchParams.set("state", state);
    auth.searchParams.set("prompt", "select_account");
    const headers = new Headers({ Location: auth.toString(), "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `shipsite_oauth_${state}=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`);
    return new Response(null, { status: 302, headers });
  }
  if (pathname === "/api/auth/google/callback") {
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) {
      return htmlPage(
        '<h1>Sign-in problem</h1><p>This sign-in link is incomplete. Please go back to <a href="/pricing/">pricing</a> and try again.</p><p><a href="/">Back to home</a></p>',
      );
    }
    // Each attempt carries its own browser proof (the nonce): the /start
    // redirect set it as the cookie named for this state, so a missing cookie
    // is another attempt's callback, not ours. The digest stored for this exact
    // state confirms the attempt was really started here and that this is the
    // browser that started it.
    const proof = /^[a-f0-9]{32,128}$/.test(state) ? readAttemptProof(request.headers.get("cookie") || "", state) : null;
    const attempt = await readAuthAttempt(env, state);
    const proofMatches = Boolean(proof) && (attempt ? attempt.proof_digest === (await sha256Base64Url(proof)) : true);
    if (!proofMatches) {
      logAuthStage(env, "google_callback_state_mismatch");
      return htmlPage(
        '<h1>Sign-in problem</h1><p>This sign-in link could not be verified. Please go back to <a href="/pricing/">pricing</a> and try again.</p><p><a href="/">Back to home</a></p>',
        200,
        { "set-cookie": `shipsite_oauth_${state}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` },
      );
    }
    // Consume the state atomically: one UPDATE that only succeeds while the row
    // has not been consumed. Exactly one caller of a replayed callback wins.
    if (!(await consumeAuthAttempt(env, state))) {
      logAuthStage(env, "google_state_consumed");
      return htmlPage(
        '<h1>Sign-in problem</h1><p>This sign-in link has expired or was already used. Please go back to <a href="/pricing/">pricing</a> and try again.</p><p><a href="/">Back to home</a></p>',
        200,
        { "set-cookie": `shipsite_oauth_${state}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` },
      );
    }
    if (!rateLimit(`google-callback:${clientIp(request)}`, 30)) return errorJson("rate_limited", 429);
    // Exchange the authorization code for an access token, then use the OIDC
    // userinfo endpoint to get the sub and email.
    let sub = null;
    let email = null;
    let profile = null;
    try {
      logAuthStage(env, "google_exchange");
      const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: `${origin(request, env)}/api/auth/google/callback`,
          grant_type: "authorization_code",
        }),
      });
      if (!tokenResponse.ok) throw new Error(`token_status_${tokenResponse.status}`);
      const tokenBody = await tokenResponse.json();
      const accessToken = tokenBody.access_token;
      if (!accessToken) throw new Error("no_access_token");
      // Use the OIDC userinfo endpoint for sub and email (not id_token claims).
      const userinfoResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!userinfoResponse.ok) throw new Error(`userinfo_status_${userinfoResponse.status}`);
      profile = await userinfoResponse.json();
      sub = profile.sub;
      email = profile.email;
    } catch {
      logAuthStage(env, "google_exchange_failed");
      return htmlPage(
        '<h1>Sign-in problem</h1><p>Google sign-in failed. Please go back to <a href="/pricing/">pricing</a> and try again.</p><p><a href="/">Back to home</a></p>',
        200,
        { "set-cookie": `shipsite_oauth_${state}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` },
      );
    }
    logAuthStage(env, "google_signin_ok");
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
    await env.DB.prepare("DELETE FROM sessions WHERE google_sub = ? AND expires_at < ?").bind(sub, new Date().toISOString()).run();
    await env.DB.prepare("INSERT INTO sessions (token, google_sub, email, expires_at) VALUES (?, ?, ?, ?)").bind(token, sub, email, expiresAt).run();
    // Resume what the visitor was doing: a plan carried through sign-in
    // returns to that plan's own checkout link with its approved billing
    // period; anything else returns to the home page.
    const plan = attempt?.plan || "";
    const returnPath = checkoutReturnPath(plan);
    const headers = new Headers({ Location: `${origin(request, env)}${returnPath}`, "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
    headers.append("Set-Cookie", `shipsite_oauth_${state}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    return new Response(null, { status: 302, headers });
  }
  if (pathname === "/api/auth/sign-out") {
    const headers = new Headers({ Location: `${origin(request, env)}/?signed_out=1`, "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
    return new Response(null, { status: 302, headers });
  }
  return null;
}

// --- paid Sync routes ---------------------------------------------------------
async function handleSync(request, env, pathname, method) {
  const session = await sessionFromRequest(request, env);
  if (!session) return errorJson("unauthorized", 401);
  const active = await syncActive(env, session.google_sub);
  if (!active) return errorJson("sync_not_active", 403);

  const listMatch = pathname === "/api/sync/schedules" && method === "GET";
  const putMatch = method === "PUT" && /^\/api\/sync\/schedules\/[A-Za-z0-9_-]{1,80}$/.test(pathname);
  const deleteMatch = method === "DELETE" && /^\/api\/sync\/schedules\/[A-Za-z0-9_-]{1,80}$/.test(pathname);
  const versionsMatch = method === "GET" && /^\/api\/sync\/versions\/[A-Za-z0-9_-]{1,80}$/.test(pathname);
  if (!listMatch && !putMatch && !deleteMatch && !versionsMatch) return null;

  const limit = putMatch ? 120 : 60;
  if (!rateLimit(`sync:${session.google_sub}`, limit)) return errorJson("rate_limited", 429);

  if (listMatch) {
    const { results } = await env.DB.prepare("SELECT id, title, data, updated_at FROM sync_schedules WHERE account_id = ? ORDER BY updated_at DESC").bind(session.google_sub).all();
    return json({ schedules: (results ?? []).map((row) => ({ id: row.id, title: row.title, data: safeParse(row.data), updated_at: row.updated_at })) });
  }

  const id = pathname.split("/").pop();
  if (versionsMatch) {
    const schedule = await env.DB.prepare("SELECT id FROM sync_schedules WHERE id = ? AND account_id = ?").bind(id, session.google_sub).first();
    if (!schedule) return errorJson("not_found", 404);
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const { results } = await env.DB
      .prepare("SELECT version, data, saved_at FROM sync_versions WHERE schedule_id = ? AND saved_at >= ? ORDER BY version DESC LIMIT 100")
      .bind(id, since)
      .all();
    return json({ versions: (results ?? []).map((row) => ({ version: row.version, saved_at: row.saved_at, data: safeParse(row.data) })) });
  }

  if (deleteMatch) {
    const schedule = await env.DB.prepare("SELECT id FROM sync_schedules WHERE id = ? AND account_id = ?").bind(id, session.google_sub).first();
    if (!schedule) return errorJson("not_found", 404);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sync_versions WHERE schedule_id = ?").bind(id),
      env.DB.prepare("DELETE FROM sync_schedules WHERE id = ? AND account_id = ?").bind(id, session.google_sub),
    ]);
    return json({ deleted: true });
  }

  // PUT
  let body;
  try { body = await request.json(); } catch { return errorJson("invalid_payload", 400); }
  const payload = JSON.stringify(body.data ?? null);
  if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200 || !body.data || typeof body.data !== "object") {
    return errorJson("invalid_payload", 400);
  }
  if (payload.length > 200 * 1024) return errorJson("payload_too_large", 413);
  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT id FROM sync_schedules WHERE id = ? AND account_id = ?").bind(id, session.google_sub).first();
  const maxRow = await env.DB.prepare("SELECT MAX(version) AS max FROM sync_versions WHERE schedule_id = ?").bind(id).first();
  const version = (maxRow?.max ?? 0) + 1;
  const statements = [env.DB.prepare("INSERT INTO sync_versions (schedule_id, version, data, saved_at) VALUES (?, ?, ?, ?)").bind(id, version, payload, now)];
  if (existing) {
    statements.push(env.DB.prepare("UPDATE sync_schedules SET title = ?, data = ?, updated_at = ? WHERE id = ? AND account_id = ?").bind(body.title, payload, now, id, session.google_sub));
  } else {
    statements.push(env.DB.prepare("INSERT INTO sync_schedules (id, account_id, title, data, updated_at) VALUES (?, ?, ?, ?, ?)").bind(id, session.google_sub, body.title, payload, now));
  }
  // 30-day retention, pruned on write.
  statements.push(env.DB.prepare("DELETE FROM sync_versions WHERE schedule_id = ? AND saved_at < ?").bind(id, new Date(Date.now() - 30 * 86400000).toISOString()));
  await env.DB.batch(statements);
  return json({ id, version, saved_at: now });
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

// --- visitor-facing navigation answers ---------------------------------------
// A link a visitor clicks (a plain browser navigation) must give a page, never
// a raw JSON error. The page states in plain words what happened and links
// back to where the visitor can continue; the site's own fetch calls keep the
// JSON answer they expect.
function isBrowserNavigation(request) {
  const accept = request.headers.get("accept") ?? "";
  const mode = request.headers.get("sec-fetch-mode") ?? "";
  return accept.includes("text/html") || mode === "navigate";
}

function navResponse(env, request, { title, message, backPath }) {
  const path = safeReturnPath(backPath) || "/";
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<link rel="stylesheet" href="/frame.css"></head>
<body>
<main class="ss-page">
<section class="ss-section ss-lines">
<p class="ss-lead">${message}</p>
<p><a href="${path}">Back to Schedule Maker</a></p>
</section>
</main>
</body></html>`;
  return new Response(page, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

// One place decides whether a sale can complete: keys bound under the
// environment's own name and an approved amount for every plan the contract
// sells.
function checkoutReady(env) {
  const key = stripeKey(env);
  if (!key || !/^((sk|rk)_(live|test)_)/.test(key)) return false;
  return Object.values(CHECKOUT_LINKS).every((link) => {
    const approved = APPROVED_PLAN_PERIODS[link.row];
    return Number.isInteger(approved?.amountCents) && approved.amountCents > 0;
  });
}

// The published plan links (components/native/PricingPage.tsx) name each
// billing period by its own plan id, exactly as the pricing contract does
// (offline-checkout.json): "sync" is the monthly plan and "sync-annual" the
// yearly one. A link may also state its period; a period the contract does
// not approve for that plan is refused.
const CHECKOUT_LINKS = {
  "sync": { period: "month", row: "sync/month" },
  "sync-annual": { period: "year", row: "sync/year" },
};

function requestedPeriod(billing) {
  if (billing == null || billing === "") return undefined;
  if (billing === "month" || billing === "monthly") return "month";
  if (billing === "year" || billing === "yearly" || billing === "annual") return "year";
  return null;
}

// The approved pricing contract decides first, before sign-in and before any
// provider call: an unknown plan, a wrong period or a plan with no approved
// amount is refused, so a bad link can never start a checkout.
export function resolveCheckoutPlan(table, plan, billing) {
  const link = CHECKOUT_LINKS[plan];
  if (!link) return { error: "unknown_plan" };
  const asked = requestedPeriod(billing);
  if (asked === null || (asked !== undefined && asked !== link.period)) return { error: "wrong_interval" };
  const approved = table[link.row];
  if (!approved || approved.interval !== link.period) return { error: "unknown_plan" };
  if (!Number.isInteger(approved.amountCents) || approved.amountCents <= 0) return { error: "missing_price" };
  return { plan: approved };
}

// Sign-in readiness: the start route answers before any provider call, so it
// is ready exactly when its client credentials are present.
function signInReady(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

// --- payments -----------------------------------------------------------------
function stripeKey(env) {
  return env.SHIPSITE_ENVIRONMENT === "preview" ? env.PAYMENT_TEST_SECRET_KEY : env.PAYMENT_SECRET_KEY;
}

async function handlePay(request, env, pathname, method) {
  if (pathname === "/api/pay/plan" && method === "GET") {
    // A cookie-free visitor gets only the free plan and its public limits.
    // The paid plans (and anything buyer-specific) are answered only after
    // the session cookie verifies, so an anonymous probe can never read the
    // catalogue of purchasable grants.
    const session = await sessionFromRequest(request, env);
    const plans = session ? PLANS : PLANS.filter((plan) => plan.id === "free");
    return json({ project: env.SHIPSITE_PROJECT_ID ?? "", authenticated: Boolean(session), plans });
  }
  if (pathname === "/api/pay/status" && method === "GET") {
    const key = stripeKey(env) ?? "";
    return json({
      keysBound: /^((sk|rk)_(live|test)_)/.test(key),
      mode: key.startsWith("sk_live_") || key.startsWith("rk_live_") ? "live" : "test",
      project: env.SHIPSITE_PROJECT_ID ?? "",
      // owner-accounts.md: products is the map { "<tier id>": "<product id>" }
      // of the live Stripe products this project's prices belong to, keyed by
      // the shipsite_tier_id the catalog carries — never tier ids alone, never
      // another site's product. Derived from the approved contract so the
      // answer can only ever name a product the catalog holds.
      products: Object.fromEntries(
        Object.values(APPROVED_PLAN_PERIODS)
          .filter((plan) => plan.product)
          .map((plan) => [plan.tierId, plan.product]),
      ),
    });
  }
  if ((pathname === "/api/pay/checkout" || pathname === "/api/pay/checkout/") && method === "GET") {
    const key = stripeKey(env);
    if (!key) return errorJson("payment_not_connected", 503);
    // The approved pricing contract decides first: an unknown plan, a wrong
    // period or a plan with no price is rejected before sign-in and before
    // any provider call, so a bad plan id can never start checkout.
    const url = new URL(request.url);
    const plan = url.searchParams.get("plan") ?? "sync";
    const billingParam = url.searchParams.get("billing") ?? "";
    const resolved = resolveCheckoutPlan(APPROVED_PLAN_PERIODS, plan, billingParam);
    if (resolved.error) return errorJson(resolved.error, 404);
    const approved = resolved.plan;
    const period = approved.interval;
    const billing = period === "year" ? "yearly" : "monthly";
    const session = await sessionFromRequest(request, env);
    if (!session) {
      // A visitor following the link signs in first, and the plan and billing
      // period they chose go with them: the callback returns to this same
      // link, so the order is placed for that plan and period.
      if (!isBrowserNavigation(request)) return errorJson("unauthorized", 401);
      if (!signInReady(env)) {
        return htmlPage(
          '<h1>Sign-in is not available</h1><p>Checkout needs an account and sign-in is not available right now. Please try again later.</p><p><a href="/pricing/">Back to pricing</a></p>',
          503,
        );
      }
      const start = new URL("/api/auth/google/start", url.origin);
      start.searchParams.set("plan", plan);
      start.searchParams.set("billing", billing);
      return new Response(null, {
        status: 302,
        headers: { Location: `${start.pathname}${start.search}`, "Cache-Control": "private, no-store" },
      });
    }
    // Approved pricing contract (offline-checkout.json): only the plans it
    // lists may ever reach the provider; anything else (an unknown plan, a
    // wrong period, a plan without a price) is rejected before any network
    // call — and without a price id no checkout can be created.
    if (!key) return errorJson("payment_not_connected", 503);
    if (!rateLimit(`checkout:${session.google_sub}`, 10)) return errorJson("rate_limited", 429);
    const clean = (value, fallback = "") => (/^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(value ?? "") ? value : fallback);
    const price = approved.amountCents;
    // Use payment mode for one-time packs and subscription mode for recurring plans.
    const mode = approved.mode ?? "subscription";
    const body = new URLSearchParams({
      mode,
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": String(price),
      "line_items[0][price_data][product_data][name]": plan === "pack"
        ? `Schedule Maker Pack (${billing})`
        : `Schedule Maker Sync (${billing})`,
      client_reference_id: session.google_sub,
      success_url: `${origin(request, env)}/api/pay/return?status=success`,
      cancel_url: `${origin(request, env)}/pricing/?checkout=cancelled`,
      "metadata[shipsite_project_id]": env.SHIPSITE_PROJECT_ID ?? "",
      "metadata[shipsite_tier_id]": approved.tierId,
      "metadata[shipsite_plan]": approved.planId,
      "metadata[shipsite_billing]": billing,
      "metadata[shipsite_moment]": clean(url.searchParams.get("moment")),
      "metadata[shipsite_offer]": clean(url.searchParams.get("offer")),
      "metadata[shipsite_variant]": clean(url.searchParams.get("variant")),
    });
    if (mode === "subscription") {
      body.set("line_items[0][price_data][recurring][interval]", approved.interval);
      body.set("subscription_data[metadata][shipsite_project_id]", env.SHIPSITE_PROJECT_ID ?? "");
      body.set("subscription_data[metadata][shipsite_tier_id]", approved.tierId);
      body.set("subscription_data[metadata][shipsite_plan]", approved.planId);
    }
    const ref = url.searchParams.get("sfr");
    if (/^[a-f0-9]{16}$/.test(ref ?? "")) body.set("metadata[shipsite_ref]", ref);
    let checkoutUrl = null;
    let providerId = null;
    try {
      const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!response.ok) throw new Error(`stripe_status_${response.status}`);
      const created = await response.json();
      checkoutUrl = created.url;
      providerId = created.id;
      // Durable order before redirect: the row exists (pending) so the
      // webhook, relay or a bounded refresh can fulfil against it exactly
      // once. The redirect itself never grants.
      if (providerId) {
        await recordPendingOrder(env, {
          sessionKey: providerId,
          planId: approved.planId,
          period,
          accountId: session.google_sub || "",
        }).catch(() => null);
      }
    } catch {
      return errorJson("checkout_failed", 502);
    }
    // A browser following the link goes straight to the hosted checkout; a
    // programmatic caller still gets the JSON answer.
    if (isBrowserNavigation(request) && checkoutUrl) {
      return new Response(null, { status: 303, headers: { Location: checkoutUrl, "Cache-Control": "private, no-store" } });
    }
    return json({
      url: checkoutUrl,
      order_id: providerId ? await sha256Base64Url(providerId) : null,
      provider: "stripe",
      plan,
      billing,
    });
  }
  if (pathname === "/api/pay/return" && method === "GET") {
    return Response.redirect(`${origin(request, env)}/?checkout=return`, 302);
  }
  if (pathname === "/api/pay/portal" && method === "GET") {
    const key = stripeKey(env);
    const browser = isBrowserNavigation(request);
    if (!key) {
      if (!browser) return errorJson("payment_not_connected", 503);
      return htmlPage(
        '<h1>Subscription management is not available</h1><p>Online subscription management is not available right now. Please try again later.</p><p><a href="/pricing/">Back to pricing</a></p>',
        503,
      );
    }
    const session = await sessionFromRequest(request, env);
    if (!session) {
      // A visitor following the link signs in first; a script caller keeps its
      // JSON 401.
      if (!browser) return errorJson("unauthorized", 401);
      if (!signInReady(env)) {
        return htmlPage(
          '<h1>Sign in to manage your subscription</h1><p>Subscription management needs an account, and sign-in is not available right now. Please try again later.</p><p><a href="/pricing/">Back to pricing</a></p>',
          503,
        );
      }
      const url = new URL(request.url);
      const start = new URL("/api/auth/google/start", url.origin);
      return new Response(null, {
        status: 302,
        headers: { Location: `${start.pathname}${start.search}`, "Cache-Control": "private, no-store" },
      });
    }
    const order = await env.DB
      .prepare("SELECT stripe_customer_id FROM orders_plans WHERE account_id = ? AND stripe_customer_id IS NOT NULL ORDER BY rowid DESC LIMIT 1")
      .bind(session.google_sub)
      .first();
    if (!order?.stripe_customer_id) {
      if (!browser) return errorJson("no_subscription", 404);
      return htmlPage(
        '<h1>No subscription found</h1><p>We could not find a subscription on this account. If you subscribed, you may have used a different sign-in. You can subscribe any time from the pricing page.</p><p><a href="/pricing/">Back to pricing</a></p>',
        404,
      );
    }
    const body = new URLSearchParams({ customer: order.stripe_customer_id, return_url: `${origin(request, env)}/pricing/` });
    try {
      const response = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!response.ok) throw new Error(`portal_status_${response.status}`);
      const created = await response.json();
      // The portal session is only a way back to Stripe's own management
      // page: it is not a checkout, so no order row is created here. Every
      // later grant (webhook, relay or a bounded refresh) matches against
      // the durable order recorded at checkout time, never a redirect.
      if (browser) {
        return new Response(null, {
          status: 303,
          headers: { Location: created.url, "Cache-Control": "private, no-store" },
        });
      }
      return json({ url: created.url });
    } catch {
      return errorJson("portal_failed", 502);
    }
  }
  if (pathname === "/api/pay/relay" && method === "POST") return handleRelay(request, env);
  if (pathname === "/api/pay/webhook" && method === "POST") {
    // Stripe's own webhook: the raw body is verified against this
    // endpoint's signing secret, then handed to the shared handler so
    // direct and relayed events go through one fulfillment path.
    const secret = env.STRIPE_WEBHOOK_SECRET;
    const raw = await request.text();
    const signature = request.headers.get("Stripe-Signature") ?? "";
    const parts = Object.fromEntries(signature.split(",").map((p) => p.split("=")));
    const timestamp = parts.t;
    const expected = parts.v1;
    if (!secret || !timestamp || !expected) return errorJson("invalid_signature", 400);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`));
    // Stripe spells v1 as a hex HMAC; constantTimeEqual normalises hex and
    // base64url spellings of the same digest, so a real signed delivery is
    // accepted and anything else is rejected.
    if (!constantTimeEqual(base64url(mac), expected)) return errorJson("invalid_signature", 400);
    let event;
    try { event = JSON.parse(raw); } catch { return errorJson("invalid_signature", 400); }
    // The shared fulfilment gate takes the ALREADY VERIFIED event; the same
    // gate serves the platform relay mount, deduped by order and Stripe event
    // id. It answers { received: true } only after its DB writes commit, and
    // throws on failure.
    try {
      const applied = await fulfillStripeEvent(event, env);
      return json(applied);
    } catch (err) {
      return json({ received: false, applied: false, code: String(err?.message || "fulfillment_failed") }, 500);
    }
  }
  return null;
}

// --- site's own intake: contact + aggregate events -----------------------------
// Only browser events belong on this endpoint, never payment lifecycle events.
const clientEvents = new Set(["page_view", "tool_start", "task_start", "task_complete", "task_error",
  "file_selected", "file_ready", "export", "pricing_view", "price_view", "cta_click", "paywall_shown",
  "schedule_reopen", "template_load",
  "checkout_click", "checkout_failure_return", "checkout_cancel_return"]);
// A reopen bucket counts whole days since the schedule was last saved.
const REOPEN_BUCKET = /^(1|2-5|6\+)$/;
function clientProps(name, input) {
  const props = {};
  if (/^(1|true)$/i.test(String(input.probe ?? ""))) props.probe = 1;
  if (typeof input.site_version_id === "string" && /^ver_[a-zA-Z0-9_.-]{1,124}$/.test(input.site_version_id)) {
    props.site_version_id = input.site_version_id;
  }
  if (name === "page_view" && input.entrance === true) {
    props.entrance = true;
    if (typeof input.referrer === "string" && /^[a-z0-9.-]{1,253}$/i.test(input.referrer)) props.referrer = input.referrer;
    for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_content"]) {
      if (key !== "utm_source" && !props.utm_source) break;
      const tag = input[key];
      if (typeof tag !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(tag)) continue;
      if (key === "utm_content" && !/^bl_[0-9a-f]{8}-[0-9a-f]{3}$/.test(tag)) continue;
      props[key] = tag.toLowerCase();
    }
  }
  for (const key of ["format", "plan", "period", "tool", "where", "moment", "offer_id", "plan_id", "variant"]) {
    if (typeof input[key] === "string" && /^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(input[key])) props[key] = input[key];
  }
  if (name === "schedule_reopen" && REOPEN_BUCKET.test(String(input.schedule_bucket ?? ""))) {
    props.schedule_bucket = String(input.schedule_bucket);
  }
  if (name === "template_load") {
    const templateId = String(input.template_id ?? "");
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(templateId)) props.template_id = templateId;
    const page = String(input.page ?? "");
    if (/^\/[a-z0-9/-]{0,79}$/.test(page)) props.page = page;
  }
  return props;
}

async function handleSite(request, env, pathname, method) {
  if (pathname === "/api/_site/contact" && method === "POST") {
    if (!rateLimit(`contact:${clientIp(request)}`, 5)) return errorJson("rate_limited", 429);
    let body;
    try { body = await request.json(); } catch { return errorJson("invalid_payload", 400); }
    const email = String(body.email ?? "").trim();
    const message = String(body.message ?? "").trim();
    const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 200;
    if (!validEmail || !message || message.length > 10000) return errorJson("invalid_payload", 400);
    let stored = false;
    try {
      await env.DB.prepare("INSERT INTO shipsite_contact_messages (id, email, message, path, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(`msg_${randomToken(8)}`, email, message, String(body.path ?? "").slice(0, 200), new Date().toISOString())
        .run();
      stored = true;
    } catch { /* the status line reports the truth either way */ }
    return json({ ok: true, stored });
  }
  if (pathname === "/api/_site/events" && method === "POST") {
    if (request.headers.get("Sec-GPC") === "1" || request.headers.get("DNT") === "1") return json({ ok: true });
    const qa = request.headers.get("x-shipsite-qa-visit");
    if (!rateLimit(`events:${clientIp(request)}`, 600)) return errorJson("rate_limited", 429);
    let body;
    try { body = await request.json(); } catch { return json({ ok: true }); }
    const list = Array.isArray(body?.events) ? body.events : [body];
    const now = new Date().toISOString();
    const statements = [];
    for (const item of list.slice(0, 50)) {
      const name = item?.name;
      if (!clientEvents.has(name)) continue;
      const path = typeof item.path === "string" ? item.path.split(/[?#]/, 1)[0] : "";
      if (!/^\/[a-zA-Z0-9_/-]{0,199}$/.test(path)) continue;
      const props = clientProps(name, item.props ?? {});
      if (qa !== null || request.headers.get("x-shipsite-probe") === "1") props.probe = 1;
      const id = "evt_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
      const sid = typeof item.sid === "string" && /^[0-9a-f]{16}$/.test(item.sid) ? item.sid : "";
      statements.push(env.DB.prepare("INSERT INTO shipsite_events (id,name,path,props,occurred_at,sid) VALUES (?,?,?,?,?,?)")
        .bind(id, name, path, JSON.stringify(props), now, sid));
      // Preserve the existing schedule count without retaining a visitor key.
      if (name === "task_complete" && path === "/" && !props.probe) {
        statements.push(env.DB.prepare("INSERT INTO shipsite_funnel_events (name, session_key, path, created_at) VALUES (?, ?, ?, ?)")
          .bind(name, id, path, now));
      }
    }
    if (statements.length) {
      try { await env.DB.batch(statements); } catch { return errorJson("events_unavailable", 503); }
    }
    return json({ ok: true });
  }
  if (pathname === "/api/_site/stats" && method === "GET") {
    // The truthful number the pricing page shows: schedules created (real
    // task_complete results) in the last 7 days, from this site's own record.
    const now = Date.now();
    try {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shipsite_funnel_events
        WHERE name = 'task_complete' AND path = '/' AND created_at BETWEEN ? AND ?`)
        .bind(new Date(now - 7 * 86400000).toISOString(), new Date(now).toISOString())
        .first();
      if (Number.isSafeInteger(row?.n) && row.n >= 0) {
        return json({ schedules_last_7_days: row.n });
      }
    } catch {
      // A failed read is not evidence of zero completions.
    }
    return errorJson("stats_unavailable", 503);
  }
  return null;
}

export { handlePay };
export { handlePay as handle };

export async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method;
  if (!pathname.startsWith("/api/")) return null;
  try {
    if (!env.DB) return errorJson("storage_unavailable", 503);
    const auth = pathname.startsWith("/api/auth/") ? await handleAuth(request, env, pathname) : null;
    if (auth) return auth;
    const sync = pathname.startsWith("/api/sync/") ? await handleSync(request, env, pathname, method) : null;
    if (sync) return sync;
    const pay = pathname.startsWith("/api/pay/") ? await handlePay(request, env, pathname, method) : null;
    if (pay) return pay;
    const site = pathname.startsWith("/api/_site/") ? await handleSite(request, env, pathname, method) : null;
    if (site) return site;
    return errorJson("not_found", 404);
  } catch (cause) {
    console.warn(`api_error:${pathname}:${cause?.message ?? cause}`);
    return errorJson("internal_error", 500);
  }
}
