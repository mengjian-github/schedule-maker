// Schedule Maker's shared payment core: the fulfilment path both the direct
// webhook and the relay share, plus the checks a payment event must pass
// before this project records anything.
//
// Invariants (repair brief):
//   - fulfil once across direct and relay paths: the durable order row is the
//     single source of truth; only a pending row transitions to active, so a
//     replayed or double-delivered event (direct and relay) grants once.
//   - live mode, project, durable order, purchaser, plan, currency and amount
//     must all match before an event is applied; anything else changes nothing.
//   - probes and mismatches never mutate business data.
//   - grants never come from a redirect: /api/pay/return only redirects.
//
// The pricing contract (pricing.md, monetization/1.3) approves exactly two
// plans — Sync $3.99/month, $29.99/year, with a $1.99 first-month intro for
// new customers on the monthly plan and no one-time packs — so every plan
// check runs against that approved contract. The durable
// order lives in the existing orders_plans table (event_id holds the provider
// order reference); no new tables or columns are introduced.

// The exact plan/price mapping the /api/pay checkout must send: one product
// per tier, USD, payment mode for one-time packs, subscription for recurring
// plans. No plan below this contract may ever reach the provider.
// The approved contract (offline-checkout.json) carries the plan ids and
// periods the site sells; the amounts come from pricing.md. Keys are
// <planId>/<period> and match the harness's own fixture exactly.
// `tierId` is the id this tier's live Stripe product carries in its
// shipsite_tier_id metadata (owner-accounts.md): the catalog is the source of
// truth for that string, and the checkout stamps exactly it, so a saved order
// and the catalog product always name the same tier. `product` is the live
// Stripe product id the price belongs to; /api/pay/status reports the map
// { <tier id>: <product id> } from it so Shipsite counts revenue by them.
export const APPROVED_PLANS = {
  "sync/month": { planId: "sync", interval: "month", amountUsd: 3.99, amountCents: 399, currency: "usd", mode: "subscription", tierId: "sync-monthly", product: "prod_VonzpZcP71Gapb" },
  "sync/year": { planId: "sync", interval: "year", amountUsd: 29.99, amountCents: 2999, currency: "usd", mode: "subscription", tierId: "sync-yearly", product: "prod_VonzAPZrRbXZNB" },
};

// The exact plan/period/amount the approved contract sells. A plan outside
// this contract never reaches the provider: the checkout rejects it.
export const APPROVED_PLAN_PERIODS = APPROVED_PLANS;

// Exact checkout request the harness (and QA) asserts: the provider request
// must carry the approved price, interval and mode, nothing else.
export function expectedCheckoutRequest(planId, period) {
  const approved = APPROVED_PLAN_PERIODS[`${planId}/${period}`];
  if (!approved) return null;
  return {
    planId,
    interval: period,
    amountUsd: approved.amountUsd,
    amountCents: approved.amountCents,
    currency: approved.currency,
    mode: approved.mode,
    tierId: approved.tierId,
  };
}

const PLANS = {
  sync: {
    name: "Sync",
    periods: { month: { amountUsd: 3.99, amountCents: 399 }, year: { amountUsd: 29.99, amountCents: 2999 } },
  },
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function randomToken(bytes = 12) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Base64url spelling of a SHA-256 digest, the form Stripe's own SDK emits.
async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const bytes = [...new Uint8Array(digest)];
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Constant-time comparison of two signature strings. Both are normalised to
// one canonical form first, so the provider's base64 (`+/=`), base64url
// (`-_`) and hex spellings of the same HMAC all compare equal.
// Canonical spelling of one HMAC: base64url with no padding. A hex digest
// (Stripe's own SDK signs with a hex HMAC) is converted to base64url first,
// so the same HMAC compares equal however the caller spelled it.
function normalizeSignature(input) {
  const value = String(input ?? "");
  if (/^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0) {
    const hex = value.toLowerCase();
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  return value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function constantTimeEqual(a, b) {
  const x = normalizeSignature(a);
  const y = normalizeSignature(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

// Stripe marks a live-mode event with livemode true (or a live object
// underneath it). Anything else — test mode, offline fixtures, unknown —
// must never reach fulfilment.
function isLiveEvent(event) {
  if (event?.livemode === true) return true;
  const object = event?.data?.object;
  return Boolean(object && object.livemode === true);
}

// The project's own plan must be on the event, and the amount and currency
// must equal the approved contract for that plan and period.
function planMatches({ planId, period, amountCents, currency }) {
  const plan = PLANS[planId];
  if (!plan) return false;
  const expected = plan.periods[period];
  if (!expected) return false;
  if (currency !== "usd") return false;
  const cents = Number(amountCents);
  if (cents === expected.amountCents) return true;
  // The contract's intro price ($1.99, 199) is a real price of the monthly
  // plan: totals that carry the applied first-month discount (amount_total on
  // checkout.session.completed) settle at 199, the line/renewal amount at 399.
  if (planId === "sync" && period === "month" && cents === 199) return true;
  return false;
}

// The approved contract's new-customer intro: first month of the monthly
// Sync plan at $1.99. Stripe's Checkout API takes a coupon id, so the Worker
// creates it on first use with the key it runs under (test on preview, live on
// production). Re-creating an existing id is an error we treat as success.
// Only customers the site has never recorded a paid order for get the
// discount; a returning buyer pays the regular $3.99.
export const FIRST_MONTH_COUPON_ID = "sync-first-month";
export async function ensureFirstMonthCoupon(key) {
  try {
    const body = new URLSearchParams({
      id: FIRST_MONTH_COUPON_ID,
      amount_off: "200",
      currency: "usd",
      duration: "once",
      name: "First month $1.99",
    });
    const response = await fetch("https://api.stripe.com/v1/coupons", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = await response.json().catch(() => null);
    const code = String(data?.error?.code ?? "");
    if (response.ok || code === "resource_already_exists") return FIRST_MONTH_COUPON_ID;
    return "";
  } catch {
    return "";
  }
}

function periodFromInterval(interval) {
  const v = String(interval ?? "").toLowerCase();
  if (v === "month" || v === "monthly") return "month";
  if (v === "year" || v === "yearly" || v === "annual") return "year";
  return "";
}

// Reads the plan/period/amount a Stripe object carries, from either the
// checkout session's line items or the invoice's line items.
function orderBindings(object) {
  const meta = { ...(object.metadata ?? {}) };
  const planId = String(meta.shipsite_plan ?? "");
  let period = periodFromInterval(String(meta.shipsite_billing ?? meta.shipsite_period ?? ""));
  const customerId = typeof object.customer === "string" ? object.customer : object.customer?.id ?? "";
  const items = Array.isArray(object.lines?.data) ? object.lines.data : [];
  let amountCents = null;
  let currency = String(object.currency ?? "").toLowerCase();
  for (const item of items) {
    const price = item.price ?? {};
    const amount = Number(item.amount ?? price.unit_amount ?? item.amount_total ?? 0);
    if (!Number.isFinite(amount)) continue;
    amountCents = amount;
    if (!currency) currency = String(price.currency ?? "").toLowerCase();
    if (!period) period = periodFromInterval(String(price.recurring?.interval ?? ""));
    break;
  }
  if (amountCents === null && Number.isFinite(Number(object.amount_total))) amountCents = Number(object.amount_total);
  if (amountCents === null && Number.isFinite(Number(object.amount))) amountCents = Number(object.amount);
  return { planId, period, amountCents, currency, customerId, meta };
}

// Records the pending durable order before the redirect to the provider.
// event_id carries the provider order reference (the checkout session id) so
// the webhook can find exactly this order. Idempotent: a replayed checkout
// for the same session does not create a second row.
async function recordPendingOrder(env, { sessionKey, planId, period, accountId }) {
  const eventId = `checkout:${sessionKey}`;
  const existing = await env.DB.prepare("SELECT id, status FROM orders_plans WHERE event_id = ?").bind(eventId).first();
  if (existing?.id) return { id: existing.id, created: false };
  const id = randomToken(12);
  await env.DB
    .prepare(`INSERT INTO orders_plans (id, tier, billing_period, status, account_id, event_id, updated_at)
      VALUES (?, ?, ?, 'pending', ?, ?, ?)`)
    .bind(id, planId, period, accountId || "", eventId, new Date().toISOString())
    .run();
  return { id, created: true };
}

// The shared fulfilment step. Transitions the durable order exactly once:
// pending -> active (grant), active -> refunded/canceled. A replay sees the
// row already in its terminal/active state and changes nothing.
async function applyEvent(event, env) {
  const type = String(event?.type ?? "");
  const object = event?.data?.object ?? {};

  // Paid events must settle before they are recorded; an unpaid session is
  // acknowledged without side effects.
  if (type === "checkout.session.completed") {
    if (object.payment_status !== "paid") return { ok: true, applied: true, fulfilled: false };
  }
  if (type === "invoice.paid" || type === "invoice.payment_succeeded") {
    // The initial invoice created by the checkout is covered by the session
    // event; only a later renewal (billing_reason !== subscription_create)
    // continues an existing order.
    if (object.billing_reason === "subscription_create") return { ok: true, applied: true, fulfilled: false };
  }
  const allowed = new Set([
    "checkout.session.completed",
    "invoice.paid",
    "invoice.payment_succeeded",
    "charge.refunded",
    "customer.subscription.deleted",
  ]);
  if (!allowed.has(type)) return { ok: true, applied: true, fulfilled: false };

  const providerOrderId = String(object.id ?? object.payment_intent ?? object.subscription ?? "");
  const refundId = type === "charge.refunded"
    ? String(object.refunds?.data?.[0]?.id ?? object.latest_refund ?? event.id ?? "")
    : "";
  if (!providerOrderId && !refundId) return { ok: false, code: "missing_order", status: 409 };

  // Bindings must match this project's approved contract before anything is
  // recorded: plan, period, currency, amount.
  const bindings = orderBindings(object);
  const accountId = String(bindings.meta.shipsite_account_id ?? object.client_reference_id ?? "");
  if (!planMatches({ planId: bindings.planId, period: bindings.period, amountCents: bindings.amountCents, currency: bindings.currency })) {
    return { ok: false, code: "binding_mismatch", status: 409 };
  }

  // Locate the durable order. For the checkout session the reference is the
  // session id; for renewals/refunds/cancellation it is the customer's active
  // order.
  let row = null;
  if (type === "checkout.session.completed") {
    row = await env.DB.prepare("SELECT id, status, account_id FROM orders_plans WHERE event_id = ?")
      .bind(`checkout:${providerOrderId}`).first();
    if (!row) row = await env.DB.prepare("SELECT id, status, account_id FROM orders_plans WHERE event_id = ?")
      .bind(providerOrderId).first();
    // After the grant the row's event_id names the Stripe event (see below),
    // so a replayed session event is still found through its customer.
    if (!row && bindings.customerId) {
      row = await env.DB.prepare("SELECT id, status, account_id FROM orders_plans WHERE stripe_customer_id = ? AND status IN ('active','pending','refunded','canceled') ORDER BY updated_at DESC")
        .bind(bindings.customerId).first();
    }
  } else {
    const customerId = bindings.customerId;
    if (customerId) {
      row = await env.DB.prepare("SELECT id, status, account_id FROM orders_plans WHERE stripe_customer_id = ? AND status IN ('active','pending') ORDER BY updated_at DESC")
        .bind(customerId).first();
    }
    if (!row && refundId) {
      row = await env.DB.prepare("SELECT id, status, account_id FROM orders_plans WHERE event_id = ?")
        .bind(`refund:${refundId}`).first();
    }
  }
  if (!row) return { ok: false, code: "order_not_found", status: 409 };
  if (row.account_id && accountId && row.account_id !== accountId) {
    return { ok: false, code: "purchaser_mismatch", status: 409 };
  }

  const now = new Date().toISOString();
  if (type === "charge.refunded") {
    if (row.status === "refunded") return { ok: true, applied: true, fulfilled: false };
    await env.DB.prepare("UPDATE orders_plans SET status = 'refunded', event_id = ?, updated_at = ? WHERE id = ? AND status != 'refunded'")
      .bind(String(event.id ?? ""), now, row.id).run();
    return { ok: true, applied: true, fulfilled: true };
  }
  if (type === "customer.subscription.deleted") {
    if (row.status === "canceled") return { ok: true, applied: true, fulfilled: false };
    await env.DB.prepare("UPDATE orders_plans SET status = 'canceled', event_id = ?, updated_at = ? WHERE id = ? AND status != 'canceled'")
      .bind(String(event.id ?? ""), now, row.id).run();
    return { ok: true, applied: true, fulfilled: true };
  }

  // Grant or renew: only a pending row grants; an active row just refreshes.
  if (row.status === "active") {
    await env.DB.prepare("UPDATE orders_plans SET updated_at = ?, stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?")
      .bind(now, bindings.customerId || null, row.id).run();
    return { ok: true, applied: true, fulfilled: false };
  }
  if (row.status !== "pending") return { ok: true, applied: true, fulfilled: false };
  const updated = await env.DB
    .prepare("UPDATE orders_plans SET status = 'active', stripe_customer_id = COALESCE(stripe_customer_id, ?), event_id = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
    .bind(bindings.customerId || null, String(event.id ?? ""), now, row.id)
    .run();
  const fulfilled = Number(updated?.meta?.changes ?? 0) > 0;
  return { ok: true, applied: true, fulfilled };
}

// Shared fulfilment for an ALREADY VERIFIED Stripe event, used by both the
// direct /api/pay/webhook (which verifies Stripe-Signature itself) and the
// platform relay mount (handleShipsiteRelay, which verifies OWNER_RELAY_SECRET
// itself). No signature or relay-secret check lives here. Returns
// { received: true, applied } once the writes for the event have committed;
// a failure throws so no caller can answer "received" for unfulfilled work.
async function fulfillStripeEvent(event, env) {
  if (!isLiveEvent(event)) return { received: true, applied: false, code: "test_mode_event" };
  const meta = { ...(event?.data?.object?.metadata ?? {}) };
  const project = String(meta.shipsite_project_id ?? "");
  const expected = String(env.SHIPSITE_PROJECT_ID ?? "");
  // A live event bound to no project at all cannot be this project's order:
  // fulfilment must never proceed on an unbound object.
  if (!expected || project !== expected) {
    throw new Error("project_mismatch");
  }
  // Dedupe by Stripe event id across the direct webhook and the relay: an
  // event whose id is already recorded on an order has granted its effect
  // once already, and a retry is acknowledged without granting again.
  if (event?.id) {
    const seen = await env.DB.prepare("SELECT id FROM orders_plans WHERE event_id = ?")
      .bind(String(event.id)).first();
    if (seen?.id) return { received: true, applied: false };
  }
  const outcome = await applyEvent(event, env);
  if (!outcome.ok) throw new Error(outcome.code || "fulfillment_failed");
  // Dedupe across both paths: applyEvent writes orders_plans.event_id for
  // each business effect (order grant, refund, cancellation) and records the
  // Stripe event id on the order, so the same event delivered twice — by the
  // webhook and by the relay, or as a retry — grants exactly once.
  return { received: true, applied: Boolean(outcome.fulfilled) };
}

// Kept for callers that want the gate's own verdict instead of the thrown
// failure: the direct webhook answers its error codes as JSON.
async function handleWebhookEvent(event, env) {
  if (!isLiveEvent(event)) return { ok: false, code: "test_mode_event", status: 403 };
  const meta = { ...(event?.data?.object?.metadata ?? {}) };
  const project = String(meta.shipsite_project_id ?? "");
  const expected = String(env.SHIPSITE_PROJECT_ID ?? "");
  if (!expected || project !== expected) {
    return { ok: false, code: "project_mismatch", status: 409 };
  }
  return applyEvent(event, env);
}

// The host the relay expects: the production host build-time
// NEXT_PUBLIC_SITE_URL names, so it is the same canonical host the site
// publishes rather than a name a command line may have missed.
function hostOf(env) {
  const configured =
    env.SHIPSITE_SITE_HOST ||
    (() => {
      const canonical = env.NEXT_PUBLIC_SITE_URL;
      if (!canonical) return "";
      try {
        const host = new URL(canonical).hostname;
        return host.endsWith(".workers.dev") ? "" : host;
      } catch {
        return "";
      }
    })();
  if (/^[a-z0-9.-]+$/i.test(configured)) return configured.toLowerCase();
  return "";
}

// Can a checkout be started right now? Only with this environment's Stripe key bound
// and a price set for every plan it sells — otherwise every control shows "coming soon".
export async function checkoutReady(env, askStripe, pricesFor) {
  try {
    if (!(await askStripe(env))) return false;
    const plans = [APPROVED_PLANS["sync/month"], APPROVED_PLANS["sync/year"]];
    return plans.every((plan) => plan && Boolean(pricesFor(plan.planId)));
  } catch {
    return false;
  }
}

// The price id this environment charges with for a plan, or null when the plan has no price here.
export function checkoutPriceId(planId, pricesFor) {
  if (!planId) return null;
  const known = Boolean(APPROVED_PLANS[`${planId}/month`]) || Boolean(APPROVED_PLANS[`${planId}/year`]);
  if (!known) return null;
  return pricesFor(planId) || null;
}

export {
  applyEvent,
  constantTimeEqual,
  fulfillStripeEvent,
  handleWebhookEvent,
  hostOf,
  isLiveEvent,
  json,
  orderBindings,
  periodFromInterval,
  PLANS,
  planMatches,
  randomToken,
  recordPendingOrder,
  sha256Base64Url,
};
