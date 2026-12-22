// Schedule Maker's own backend: Google sign-in sessions, paid Sync (D1),
// contact messages and the selling funnel's event intake. Imported by
// worker.mjs, which calls handleApi(request, env, ctx) before serving assets.
// Keyed degradation follows .shipsite/plan/backend-contract.md: no
// GOOGLE_CLIENT_ID -> /api/auth/config says sign_in_ready:false and start
// redirects to /?sign_in=google_auth_not_configured; no Stripe key ->
// checkout answers 503 payment_not_connected. Free-tool routes never exist:
// the tool itself is all browser-side.

import { handleRelay } from "./pay-relay.mjs";
import { APPROVED_PLANS, APPROVED_PLAN_PERIODS, recordPendingOrder, handleWebhookEvent } from "./pay-core.mjs";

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

// Google OAuth state consumption (per isolate). KV has no get-and-delete, so
// each state is consumed first in this Set — synchronously, before any await
// of the token exchange — and then with a durable marker in KV, so a second
// callback for the same state is refused before the code is exchanged even
// from another isolate.
const consumedStates = new Set();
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
async function sessionFromRequest(request, env) {
  const cookie = request.headers.get("Cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([a-f0-9]{16,128})`));
  if (!match) return null;
  const row = await env.DB.prepare("SELECT token, google_sub, email, expires_at FROM sessions WHERE token = ?").bind(match[1]).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(match[1]).run();
    return null;
  }
  return row;
}

async function syncActive(env, accountId) {
  const row = await env.DB
    .prepare("SELECT tier, status FROM orders_plans WHERE account_id = ? AND status = 'active' AND tier != 'free' ORDER BY rowid DESC LIMIT 1")
    .bind(accountId)
    .first();
  return Boolean(row);
}

// --- Google sign-in ----------------------------------------------------------
// Reads the stored proof for one OAuth attempt and marks it seen, so the
// callback can prove the state belongs to a real attempt even before any
// cookie round trip has completed.
async function readOAuthState(env, state) {
  const raw = await env.SESSION.get(`google_state:${state}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== state || Date.now() - parsed.t > 600000) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function handleAuth(request, env, pathname) {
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
    const plan = PLANS.some((p) => p.id === planParam) ? planParam : "";
    const state = randomToken(32);
    // The browser proof is its own secret, independent of the state token: the
    // /start redirect sets it as a cookie and stores it with this attempt's
    // server-side proof, so a second /start can neither overwrite the first
    // attempt's state nor forge its proof, and the callback proves both.
    const nonce = randomToken(16);
    await env.SESSION.put(`google_state:${state}`, JSON.stringify({ t: Date.now(), v: state, n: nonce, p: plan }), { expirationTtl: 600 });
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
    const cookies = request.headers.get("Cookie") ?? "";
    const stateMatch = state ? cookies.match(new RegExp(`(?:^|;\\s*)shipsite_oauth_${state}=([a-f0-9]{16,128})`)) : null;
    if (!code || !state) {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    // Each attempt carries its own browser proof: the cookie set by the /start
    // redirect must match this callback's state (the 302 response's Set-Cookie is
    // always sent back by the browser on the redirect chain, so a missing or
    // mismatched cookie is another attempt's callback, not ours). The stored
    // proof for this exact state confirms the attempt was really started here,
    // and its nonce must equal the cookie's second half: the proof the browser
    // holds is independent of the state token, so neither alone passes.
    const proof = await readOAuthState(env, state);
    if (!proof) {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    if (!stateMatch || stateMatch[1] !== proof.n) {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    // A marker from an earlier consume of this state (another isolate, or a
    // replay after the per-isolate Set was evicted) refuses before exchange.
    if (await env.SESSION.get(`google_used:${state}`)) {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    // The cookie's browser proof and the stored proof must agree before the
    // exchange, and one atomic consume refuses a second callback for the same
    // state, which also stops a replayed authorization code from being
    // exchanged twice. KV has no get-and-delete and delete() answers undefined,
    // so the consume is two-step: a per-isolate Set checked and added
    // synchronously before any await of the exchange, then a durable
    // google_used marker in KV, then the state key deleted and verified gone —
    // any second callback for the same state is refused before the exchange.
    if (consumedStates.has(state)) {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    consumedStates.add(state);
    await env.SESSION.put(`google_used:${state}`, "1", { expirationTtl: 600 });
    await env.SESSION.delete(`google_state:${state}`);
    if (await readOAuthState(env, state)) {
      consumedStates.delete(state);
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    if (!rateLimit(`google-callback:${clientIp(request)}`, 30)) return errorJson("rate_limited", 429);
    let sub = null;
    let email = null;
    try {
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
      // The id_token is a JWT: split off the signature and base64url-decode its
      // payload (the claims), rather than trusting any token endpoint echo.
      const claims = JSON.parse(atob((tokenBody.id_token ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      sub = claims.sub;
      email = claims.email;
    } catch {
      return Response.redirect(`${origin(request, env)}/?sign_in=google_sign_in_failed`, 302);
    }
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
    await env.DB.prepare("DELETE FROM sessions WHERE google_sub = ? AND expires_at < ?").bind(sub, new Date().toISOString()).run();
    await env.DB.prepare("INSERT INTO sessions (token, google_sub, email, expires_at) VALUES (?, ?, ?, ?)").bind(token, sub, email, expiresAt).run();
    const headers = new Headers({ Location: `${origin(request, env)}/?signed_in=1`, "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
    headers.append("Set-Cookie", `shipsite_oauth_${state}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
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

// --- payments -----------------------------------------------------------------
function stripeKey(env) {
  return env.SHIPSITE_ENVIRONMENT === "preview" ? env.PAYMENT_TEST_SECRET_KEY : env.PAYMENT_SECRET_KEY;
}

async function handlePay(request, env, pathname, method) {
  if (pathname === "/api/pay/plan" && method === "GET") {
    return json({ project: env.SHIPSITE_PROJECT_ID ?? "", plans: PLANS });
  }
  if (pathname === "/api/pay/status" && method === "GET") {
    const key = stripeKey(env) ?? "";
    return json({
      keysBound: /^((sk|rk)_(live|test)_)/.test(key),
      mode: key.startsWith("sk_live_") || key.startsWith("rk_live_") ? "live" : "test",
      project: env.SHIPSITE_PROJECT_ID ?? "",
      products: ["sync-monthly", "sync-yearly"],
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
    const billing = url.searchParams.get("billing") === "yearly" ? "yearly" : "monthly";
    const period = billing === "yearly" ? "year" : "month";
    const approved = APPROVED_PLAN_PERIODS[`${plan}/${period}`];
    if (!approved) return errorJson("unknown_plan", 404);
    if (approved.priceId == null) return errorJson("missing_price", 404);
    if (approved.interval !== period) return errorJson("wrong_interval", 404);
    const session = await sessionFromRequest(request, env);
    if (!session) return errorJson("unauthorized", 401);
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
      "metadata[shipsite_plan]": plan,
      "metadata[shipsite_billing]": billing,
      "metadata[shipsite_moment]": clean(url.searchParams.get("moment")),
      "metadata[shipsite_offer]": clean(url.searchParams.get("offer")),
      "metadata[shipsite_variant]": clean(url.searchParams.get("variant")),
    });
    if (mode === "subscription") {
      body.set("line_items[0][price_data][recurring][interval]", approved.interval);
      body.set("subscription_data[metadata][shipsite_project_id]", env.SHIPSITE_PROJECT_ID ?? "");
      body.set("subscription_data[metadata][shipsite_tier_id]", approved.tierId);
      body.set("subscription_data[metadata][shipsite_plan]", plan);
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
          planId: plan,
          period: billing === "yearly" ? "year" : "month",
          accountId: session.google_sub || "",
        }).catch(() => null);
      }
    } catch {
      return errorJson("checkout_failed", 502);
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
    if (!key) return errorJson("payment_not_connected", 503);
    const session = await sessionFromRequest(request, env);
    if (!session) return errorJson("unauthorized", 401);
    const order = await env.DB
      .prepare("SELECT stripe_customer_id FROM orders_plans WHERE account_id = ? AND stripe_customer_id IS NOT NULL ORDER BY rowid DESC LIMIT 1")
      .bind(session.google_sub)
      .first();
    if (!order?.stripe_customer_id) return errorJson("no_subscription", 404);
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
    if (base64url(mac) !== expected.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")) return errorJson("invalid_signature", 400);
    let event;
    try { event = JSON.parse(raw); } catch { return errorJson("invalid_signature", 400); }
    const applied = await handleWebhookEvent(event, env, raw);
    return json({ received: true, applied: applied.fulfilled });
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
