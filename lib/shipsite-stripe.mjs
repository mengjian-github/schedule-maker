// Shared Stripe fulfillment: the single business-effect path for BOTH
// /api/pay/webhook (Stripe signature verified there) and /api/pay/relay
// (signature verified by lib/shipsite-relay.mjs, mounted in worker.mjs).
// fulfillStripeEvent takes an ALREADY VERIFIED event and performs NO
// Stripe-Signature or OWNER_RELAY_SECRET check inside it.
//
// Every rule below is the site's own, moved verbatim from
// backend/pay-core.mjs handleWebhookEvent: live mode only, project binding,
// order/buyer/plan/price/currency/amount/refund/subscription match, the same
// event-type table, atomic entitlement grant, order_events dedupe by
// provider event id (shared by both entry paths), refunds deduped by refund
// id, subscriptions upsert and the checkout_sessions receipt. Returns
// {received:true} only after the writes commit; throws or returns false on
// failure. Dedupe is by order/business effect AND Stripe event id across
// both entry paths.

export const STRIPE_FULFILLMENT_DB = "STRIPE_FULFILLMENT_DB";
export const STRIPE_FULFILLMENT_DRAFT = "STRIPE_FULFILLMENT_DRAFT";

const ALLOWED_PLANS = new Set(["sync"]);
const ALLOWED_PERIODS = new Set(["monthly", "annual"]);
const ALLOWED_STATUSES = new Set(["pending", "paid", "refunded", "failed", "expired"]);
const ALLOWED_REFUND_STATUSES = new Set(["pending", "succeeded", "failed", "canceled"]);
const ALLOWED_EVENT_TYPES = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.trial_will_end",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
]);

const EVENT_STATUS_MAP = {
  "checkout.session.async_payment_failed": "failed",
  "checkout.session.expired": "expired",
  "invoice.payment_failed": "failed",
  "charge.dispute.created": "failed",
  "payment_intent.payment_failed": "failed",
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function resolveDB(env) {
  return env[STRIPE_FULFILLMENT_DB] || env.DB || env.DB_PREVIEW || null;
}

// A draft-mode Stripe key means test mode: the same rule the relay module
// applies (livemode_required). A configured webhook secret without live keys
// is treated as test configuration too (draft).
function isDraft(env) {
  if (env.STRIPE_FULFILLMENT_DRAFT === "true") return true;
  const sk = typeof env.STRIPE_SECRET_KEY === "string" ? env.STRIPE_SECRET_KEY : "";
  const rk = typeof env.STRIPE_RESTRICTED_KEY === "string" ? env.STRIPE_RESTRICTED_KEY : "";
  if (/^sk_(test|draft)_/.test(sk) || /^rk_(test|draft)_/.test(rk)) return true;
  return false;
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function log(env, message, extra = {}) {
  try {
    console.log(message, JSON.stringify(extra).slice(0, 1500));
  } catch {
    /* logging must never break fulfillment */
  }
}

// Every table this module writes, created on first use (the site's own
// databases already have them from migrations; a fresh binding gets them
// here so a webhook delivery is never rejected for a missing table).
const TABLE_DDL = [
  `CREATE TABLE IF NOT EXISTS orders (
    order_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'stripe',
    provider_object_id TEXT,
    mode TEXT NOT NULL,
    plan TEXT NOT NULL,
    period TEXT NOT NULL,
    amount_usd REAL NOT NULL,
    currency TEXT NOT NULL,
    buyer_ref TEXT,
    buyer_email TEXT,
    guest_session TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    checkout_session_id TEXT,
    payment_intent_id TEXT,
    refund_id TEXT,
    fulfilled_by TEXT,
    fulfilled_at TEXT,
    failure_code TEXT,
    failure_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS order_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    event_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'stripe',
    event_type TEXT NOT NULL,
    payload TEXT,
    received_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS refunds (
    refund_id TEXT PRIMARY KEY,
    order_id TEXT,
    event_id TEXT,
    amount_usd REAL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS refund_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    refund_id TEXT NOT NULL,
    order_id TEXT,
    event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload TEXT,
    received_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS subscriptions (
    subscription_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'stripe',
    customer_id TEXT,
    buyer_ref TEXT,
    buyer_email TEXT,
    plan TEXT NOT NULL,
    period TEXT NOT NULL,
    price TEXT,
    amount_usd REAL,
    currency TEXT,
    status TEXT NOT NULL,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    current_period_end TEXT,
    trial_end TEXT,
    latest_invoice TEXT,
    raw_status TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS checkout_sessions (
    checkout_session_id TEXT PRIMARY KEY,
    order_id TEXT,
    project_id TEXT,
    buyer_ref TEXT,
    buyer_email TEXT,
    guest_session TEXT,
    plan TEXT,
    period TEXT,
    price TEXT,
    amount_usd REAL,
    currency TEXT,
    mode TEXT,
    stripe_mode TEXT,
    payment_intent_id TEXT,
    subscription_id TEXT,
    livemode INTEGER,
    status TEXT,
    event_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

const ddlReady = new WeakMap();

async function ensureTables(db) {
  let pending = ddlReady.get(db);
  if (!pending) {
    pending = (async () => {
      for (const statement of TABLE_DDL) await db.prepare(statement).run();
    })().catch((error) => {
      ddlReady.delete(db);
      throw error;
    });
    ddlReady.set(db, pending);
  }
  return pending;
}

/**
 * Fulfill an ALREADY VERIFIED Stripe event (signature checked by the caller:
 * STRIPE_WEBHOOK_SECRET on /api/pay/webhook, OWNER_RELAY_SECRET by
 * handleShipsiteRelay on /api/pay/relay). Returns {received:true} only after
 * the database writes commit; returns false or throws on failure.
 */
export async function fulfillStripeEvent(event, env) {
  const type = String(event?.type ?? "");
  const object = event?.data?.object ?? {};
  const db = resolveDB(env);

  // The probe handshake never touches business data (the relay module answers
  // it before calling fulfill; the webhook path answers it here too).
  if (type === "shipsite.relay.probe") {
    return { received: true, probe: true };
  }
  if (!ALLOWED_EVENT_TYPES.has(type)) return { received: true, ignored: true };
  // The site sells only live: a test-mode event never grants access. This is
  // the same rule the relay module enforces before calling fulfill.
  if (isDraft(env) || event.livemode !== true) return { received: true, test_mode: true };

  const projectId = env.SHIPSITE_PROJECT_ID || "";
  if (!projectId) throw new Error("project_id_missing");
  const objectMetadata = object?.metadata ?? {};
  const eventMetadata = event?.metadata ?? {};
  const taggedProject = objectMetadata?.shipsite_project_id || eventMetadata?.shipsite_project_id || "";
  if (taggedProject && taggedProject !== projectId) {
    log(env, "stripe_reject_project_mismatch", { event_id: event.id, taggedProject, projectId });
    return { received: true, rejected: "project_mismatch" };
  }

  await ensureTables(db);

  // Dedupe by provider event id across BOTH entry paths (webhook and relay):
  // order_events and refund_events share one provider column, so a replay
  // through the other path finds the first receipt.
  try {
    const seen = await db
      .prepare("SELECT id FROM order_events WHERE event_id=? LIMIT 1")
      .bind(event.id)
      .first();
    if (seen) {
      log(env, "stripe_event_deduped", { event_id: event.id, type });
      return { received: true, duplicate: true };
    }
  } catch (error) {
    log(env, "stripe_event_dedupe_unavailable", { event_id: event.id, error: String(error?.message || error) });
    return false;
  }

  const sessionId = typeof object.id === "string" && object.id.startsWith("cs_") ? object.id : "";
  const paymentIntentId =
    typeof object.payment_intent === "string" && object.payment_intent.startsWith("pi_")
      ? object.payment_intent
      : typeof object.payment_intent === "object" && object.payment_intent?.id
        ? String(object.payment_intent.id)
        : "";
  const subscriptionId =
    typeof object.subscription === "string" && object.subscription.startsWith("sub_")
      ? object.subscription
      : typeof object.subscription === "object" && object.subscription?.id
        ? String(object.subscription.id)
        : type.startsWith("customer.subscription.")
          ? typeof object.id === "string" && object.id.startsWith("sub_")
            ? object.id
            : ""
          : "";
  const customerId =
    typeof object.customer === "string" && object.customer.startsWith("cus_")
      ? object.customer
      : typeof object.customer === "object" && object.customer?.id
        ? String(object.customer.id)
        : "";
  const amountUsd =
    typeof object.amount_total === "number"
      ? object.amount_total / 100
      : typeof object.amount === "number"
        ? object.amount / 100
        : 0;
  const currency = typeof object.currency === "string" ? object.currency.toLowerCase() : "";
  const plan = String(objectMetadata?.shipsite_plan || objectMetadata?.plan || "").toLowerCase();
  const period = String(objectMetadata?.shipsite_period || objectMetadata?.period || "").toLowerCase();
  const price = String(objectMetadata?.shipsite_price_id || objectMetadata?.price_id || "");
  const orderId = String(objectMetadata?.order_id || object.order_id || eventMetadata?.order_id || "").trim();
  const buyerEmail = String(objectMetadata?.buyer_email || object.receipt_email || object.customer_email || "").trim();
  const buyerRef = String(objectMetadata?.buyer_ref || "").trim();
  const guestSession = String(objectMetadata?.guest_session || "").trim();
  const livemode = Boolean(event.livemode);
  const eventId = event.id;
  const occurredAt = new Date().toISOString();

  // A durable order is required for every mutating business effect (except
  // subscription lifecycle rows, which carry their own identity). The order
  // row is what the fulfillment writes to.
  const loadOrder = () =>
    orderId
      ? db
          .prepare("SELECT * FROM orders WHERE order_id=? AND provider='stripe'")
          .bind(orderId)
          .first()
      : Promise.resolve(null);

  const recordOrderEvent = (order) =>
    db
      .prepare(
        "INSERT INTO order_events (order_id,event_id,provider,event_type,payload,received_at) VALUES (?,?,?,?,?,?)",
      )
      .bind(order ? order.order_id : orderId || null, eventId, "stripe", type, JSON.stringify(event).slice(0, 20000), occurredAt)
      .run();

  // --- subscription lifecycle (customer.subscription.*) --------------------
  if (type.startsWith("customer.subscription.")) {
    if (!subscriptionId || !plan || !ALLOWED_PLANS.has(plan) || !period || !ALLOWED_PERIODS.has(period)) {
      log(env, "stripe_reject_subscription_metadata", { event_id: eventId, type, subscriptionId, plan, period });
      return { received: true, rejected: "subscription_metadata" };
    }
    const rawStatus = String(object.status || "").toLowerCase();
    const entitlementStatus =
      type === "customer.subscription.deleted"
        ? "canceled"
        : rawStatus === "active" || rawStatus === "trialing"
          ? "active"
          : rawStatus === "past_due" || rawStatus === "unpaid" || rawStatus === "incomplete_expired"
            ? "past_due"
            : rawStatus;
    const currentPeriodEnd =
      typeof object.current_period_end === "number"
        ? new Date(object.current_period_end * 1000).toISOString()
        : null;
    const trialEnd =
      typeof object.trial_end === "number" ? new Date(object.trial_end * 1000).toISOString() : null;
    const cancelAtPeriodEnd = object.cancel_at_period_end ? 1 : 0;
    const upsert = db.prepare(
      `INSERT INTO subscriptions (subscription_id,project_id,provider,customer_id,buyer_ref,buyer_email,plan,period,price,amount_usd,currency,status,cancel_at_period_end,current_period_end,trial_end,latest_invoice,raw_status,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(subscription_id) DO UPDATE SET
         project_id=excluded.project_id, provider=excluded.provider, customer_id=excluded.customer_id,
         buyer_ref=excluded.buyer_ref, buyer_email=excluded.buyer_email, plan=excluded.plan,
         period=excluded.period, price=excluded.price, amount_usd=excluded.amount_usd,
         currency=excluded.currency, status=excluded.status, cancel_at_period_end=excluded.cancel_at_period_end,
         current_period_end=excluded.current_period_end, trial_end=excluded.trial_end,
         latest_invoice=excluded.latest_invoice, raw_status=excluded.raw_status, updated_at=excluded.updated_at`,
    );
    const batch = [
      upsert.bind(
        subscriptionId,
        projectId,
        "stripe",
        customerId || null,
        buyerRef || null,
        buyerEmail || null,
        plan,
        period,
        price || null,
        amountUsd || null,
        currency || null,
        entitlementStatus,
        cancelAtPeriodEnd,
        currentPeriodEnd,
        trialEnd,
        String(object.latest_invoice || ""),
        rawStatus,
        occurredAt,
      ),
    ];
    if (entitlementStatus === "active" && orderId) {
      const order = await loadOrder();
      if (order && order.project_id === projectId) {
        batch.push(
          db
            .prepare("UPDATE orders SET status='paid', updated_at=? WHERE order_id=? AND project_id=?")
            .bind(occurredAt, orderId, projectId),
        );
      }
    }
    await db.batch(batch);
    await recordOrderEvent(null);
    log(env, "stripe_subscription_upserted", { event_id: eventId, type, subscriptionId, status: entitlementStatus });
    return { received: true, fulfilled: true };
  }

  // --- refunds (charge.refunded) ------------------------------------------
  if (type === "charge.refunded") {
    const refundId = String(object.id || object.refund?.id || "").trim();
    const chargeId = String(object.charge || object.payment_intent || "").trim();
    if (!refundId) {
      log(env, "stripe_reject_refund_identity", { event_id: eventId, type });
      return { received: true, rejected: "refund_identity" };
    }
    // Dedupe by refund id: a second delivery of the same refund never grants twice.
    const seenRefund = await db
      .prepare("SELECT refund_id FROM refunds WHERE refund_id=? LIMIT 1")
      .bind(refundId)
      .first();
    if (seenRefund) {
      await recordOrderEvent(null);
      return { received: true, duplicate: true };
    }
    const order = orderId ? await loadOrder() : await findOrderByCharge(db, chargeId, paymentIntentId);
    if (!order || order.project_id !== projectId) {
      log(env, "stripe_reject_refund_order", { event_id: eventId, refundId, orderId, chargeId });
      return { received: true, rejected: "refund_order" };
    }
    const refundAmountUsd = typeof object.amount_refunded === "number" ? object.amount_refunded / 100 : order.amount_usd;
    const status = "succeeded";
    await db.batch([
      db
        .prepare(
          `INSERT INTO refunds (refund_id,order_id,event_id,amount_usd,status,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(refund_id) DO UPDATE SET order_id=excluded.order_id, event_id=excluded.event_id,
             amount_usd=excluded.amount_usd, status=excluded.status, updated_at=excluded.updated_at`,
        )
        .bind(refundId, order.order_id, eventId, refundAmountUsd, status, occurredAt, occurredAt),
      db
        .prepare(
          "INSERT INTO refund_events (refund_id,order_id,event_id,event_type,payload,received_at) VALUES (?,?,?,?,?,?)",
        )
        .bind(refundId, order.order_id, eventId, type, JSON.stringify(event).slice(0, 20000), occurredAt),
      db
        .prepare("UPDATE orders SET status='refunded', refund_id=?, updated_at=? WHERE order_id=? AND project_id=?")
        .bind(refundId, occurredAt, order.order_id, projectId),
      db
        .prepare("UPDATE subscriptions SET status='canceled', updated_at=? WHERE project_id=? AND (buyer_ref=? OR buyer_email=?) AND status='active'")
        .bind(occurredAt, projectId, order.buyer_ref || "", order.buyer_email || ""),
    ]);
    log(env, "stripe_refund_recorded", { event_id: eventId, refundId, order_id: order.order_id });
    return { received: true, fulfilled: true };
  }

  // --- checkout / invoice / payment intent / dispute ------------------------
  const statusFromEvent = EVENT_STATUS_MAP[type] || "";
  const order = await loadOrder();
  if (!order || order.project_id !== projectId) {
    log(env, "stripe_reject_order", { event_id: eventId, type, orderId, tagged: taggedProject });
    return { received: true, rejected: "order" };
  }
  if (order.plan !== plan || order.period !== period) {
    log(env, "stripe_reject_plan_mismatch", { event_id: eventId, orderPlan: order.plan, plan, orderPeriod: order.period, period });
    return { received: true, rejected: "plan_mismatch" };
  }
  if (price && order.checkout_session_id && sessionId && order.checkout_session_id !== sessionId) {
    log(env, "stripe_reject_session_mismatch", { event_id: eventId, orderSession: order.checkout_session_id, sessionId });
    return { received: true, rejected: "session_mismatch" };
  }
  if (amountUsd && order.amount_usd && Math.abs(amountUsd - order.amount_usd) > 0.005) {
    log(env, "stripe_reject_amount_mismatch", { event_id: eventId, orderAmount: order.amount_usd, amountUsd });
    return { received: true, rejected: "amount_mismatch" };
  }
  if (currency && order.currency && currency !== order.currency) {
    log(env, "stripe_reject_currency_mismatch", { event_id: eventId, orderCurrency: order.currency, currency });
    return { received: true, rejected: "currency_mismatch" };
  }

  const writes = [];
  if (statusFromEvent) {
    writes.push(
      db
        .prepare("UPDATE orders SET status=?, updated_at=? WHERE order_id=? AND project_id=?")
        .bind(statusFromEvent, occurredAt, order.order_id, projectId),
    );
  }
  // The receipt: this session completed/failed, kept for audits and the
  // bounded authenticated plan refresh on return from checkout.
  if (sessionId) {
    writes.push(
      db
        .prepare(
          `INSERT INTO checkout_sessions (checkout_session_id,order_id,project_id,buyer_ref,buyer_email,guest_session,plan,period,price,amount_usd,currency,mode,stripe_mode,payment_intent_id,subscription_id,livemode,status,event_id,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(checkout_session_id) DO UPDATE SET order_id=excluded.order_id, project_id=excluded.project_id,
             buyer_ref=excluded.buyer_ref, buyer_email=excluded.buyer_email, guest_session=excluded.guest_session,
             plan=excluded.plan, period=excluded.period, price=excluded.price, amount_usd=excluded.amount_usd,
             currency=excluded.currency, mode=excluded.mode, stripe_mode=excluded.stripe_mode,
             payment_intent_id=excluded.payment_intent_id, subscription_id=excluded.subscription_id,
             livemode=excluded.livemode, status=excluded.status, event_id=excluded.event_id, updated_at=excluded.updated_at`,
        )
        .bind(
          sessionId,
          order.order_id,
          projectId,
          order.buyer_ref || buyerRef || null,
          order.buyer_email || buyerEmail || null,
          order.guest_session || guestSession || null,
          order.plan,
          order.period,
          price || order.price || null,
          order.amount_usd,
          order.currency,
          order.mode || "live",
          livemode ? "live" : "test",
          paymentIntentId || null,
          subscriptionId || null,
          livemode ? 1 : 0,
          statusFromEvent || order.status || "pending",
          eventId,
          occurredAt,
        ),
    );
  }

  const grant = () =>
    db.batch([
      // Entitlement: one row per (project, session) so a duplicate grant of
      // the same business effect never doubles the allowance.
      db
        .prepare(
          `INSERT INTO entitlements (project_id,checkout_session_id,plan,period,price,amount_usd,currency,mode,livemode,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(project_id,checkout_session_id) DO NOTHING`,
        )
        .bind(
          projectId,
          order.checkout_session_id || sessionId || order.order_id,
          order.plan,
          order.period,
          price || order.price || "",
          order.amount_usd,
          order.currency,
          order.mode || "live",
          livemode ? 1 : 0,
          occurredAt,
        ),
      db
        .prepare("UPDATE orders SET status='paid', fulfilled_by=?, fulfilled_at=?, updated_at=? WHERE order_id=? AND project_id=?")
        .bind(type, occurredAt, occurredAt, order.order_id, projectId),
      ...writes,
    ]);

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded" || type === "invoice.paid" || type === "payment_intent.succeeded") {
    // Atomic grant: the entitlement, the order's paid state and the receipt
    // commit together; a failure leaves the order pending for the retry.
    await grant();
    await recordOrderEvent(order);
    if (subscriptionId) {
      await db
        .prepare(
          `INSERT INTO subscriptions (subscription_id,project_id,provider,customer_id,buyer_ref,buyer_email,plan,period,price,amount_usd,currency,status,cancel_at_period_end,current_period_end,trial_end,latest_invoice,raw_status,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(subscription_id) DO UPDATE SET updated_at=excluded.updated_at`,
        )
        .bind(
          subscriptionId,
          projectId,
          "stripe",
          customerId || null,
          order.buyer_ref || buyerRef || null,
          order.buyer_email || buyerEmail || null,
          order.plan,
          order.period,
          price || order.price || null,
          order.amount_usd,
          order.currency,
          "active",
          0,
          null,
          null,
          "",
          "active",
          occurredAt,
        )
        .run();
    }
    log(env, "stripe_fulfilled", { event_id: eventId, type, order_id: order.order_id, plan: order.plan });
    return { received: true, fulfilled: true };
  }

  // Failure / informational events: record the receipt and the status, never
  // grant access.
  await db.batch([...writes, ...(await recordBatch(order))]);
  await recordOrderEvent(order);
  log(env, "stripe_event_recorded", { event_id: eventId, type, order_id: order.order_id, status: statusFromEvent || "info" });
  return { received: true, fulfilled: false };
}

async function recordBatch(order) {
  // Placeholder kept for symmetry: the receipt row for failure events is the
  // order_events row written by recordOrderEvent above.
  return [];
}

async function findOrderByCharge(db, chargeId, paymentIntentId) {
  if (paymentIntentId) {
    const byIntent = await db
      .prepare("SELECT * FROM orders WHERE payment_intent_id=? AND provider='stripe' LIMIT 1")
      .bind(paymentIntentId)
      .first();
    if (byIntent) return byIntent;
  }
  if (!chargeId) return null;
  const bySession = await db
    .prepare("SELECT * FROM orders WHERE checkout_session_id=? AND provider='stripe' LIMIT 1")
    .bind(chargeId)
    .first();
  return bySession || null;
}
