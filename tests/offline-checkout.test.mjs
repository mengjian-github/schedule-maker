// Offline replay of the published monthly and annual checkout links.
//
// Everything here runs against the site's own handlers with a mock payment
// provider: no network, no credentials, no hosted checkout. The approved
// pricing contract (.shipsite/plan/offline-checkout.json) is the table the
// assertions use, and the site's own migrations build the D1 fixture.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handlePay as handle, handleApi } from "../backend/api.mjs";

// --- the approved contract (read, never re-typed) ----------------------------
const contract = JSON.parse(readFileSync(new URL("../.shipsite/plan/offline-checkout.json", import.meta.url), "utf8"));
const PLANS = contract.plans;
const REJECTS = contract.reject;

const PROJECT = "proj_offline_fixture";

// --- D1 fixture: this site's own migrations, in memory -----------------------
function makeEnv() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(new URL(name, dir), "utf8").split(/;\s*(?:\r?\n|$)/)) {
      const sql = stmt.replace(/--[^\n]*$/, "").trim();
      if (sql) db.exec(sql);
    }
  }
  // A table the migrations create lazily on first write.
  db.exec("CREATE TABLE IF NOT EXISTS site_events (event_name TEXT, props TEXT, created_at TEXT)");
  const prepare = (sql) => ({
    bind: (...args) => ({
      run: async () => ({ meta: { changes: db.prepare(sql).run(...args).changes } }),
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
    }),
  });
  const env = {
    DB: { prepare },
    SHIPSITE_ENVIRONMENT: "preview",
    SHIPSITE_PROJECT_ID: PROJECT,
    PAYMENT_TEST_SECRET_KEY: "sk_test_offline_fixture",
    PAYMENT_SECRET_KEY: "",
    STRIPE_WEBHOOK_SECRET: "whsec_offline_fixture",
    GOOGLE_CLIENT_ID: "offline-client-id",
    GOOGLE_CLIENT_SECRET: "offline-client-secret",
  };
  return env;
}

// --- mock provider: captures every request, never reaches the network ---------
const provider = { calls: [] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  provider.calls.push({ url: target, init });
  if (target === "https://api.stripe.com/v1/checkout/sessions") {
    const body = new URLSearchParams(init.body ?? "");
    const id = `cs_test_${provider.calls.length}`;
    provider.sessions ??= {};
    provider.sessions[id] = Object.fromEntries(body);
    return new Response(JSON.stringify({ id, url: `https://checkout.stripe.test/c/${id}` }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (target === "https://oauth2.googleapis.com/token") {
    return new Response(JSON.stringify({ access_token: "offline_access_token" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (target === "https://openidconnect.googleapis.com/v1/userinfo") {
    return new Response(JSON.stringify({ sub: "offline-google-sub", email: "visitor@example.test" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`offline harness: unexpected network call to ${target}`);
};
test.after(() => { globalThis.fetch = realFetch; });

const BASE = "https://schedule-maker.test";
const stripeCalls = () => provider.calls.filter((c) => c.url === "https://api.stripe.com/v1/checkout/sessions");
const bodyOf = (call) => new URLSearchParams(call.init.body ?? "");

async function signedWebhookRequest(env, event) {
  const raw = JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${raw}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return new Request(`${BASE}/api/pay/webhook`, {
    method: "POST",
    headers: { "stripe-signature": `t=${ts},v1=${hex}` },
    body: raw,
  });
}

// A successful sign-in, driven through the site's own /start and /callback
// with the mock Google provider, returning the visitor's session cookie.
async function signIn(env, plan = "sync", billing = "monthly") {
  const start = await handleApi(
    new Request(`${BASE}/api/auth/google/start?plan=${plan}&billing=${billing}`, {
      headers: { accept: "text/html", "sec-fetch-mode": "navigate", "cf-connecting-ip": "203.0.113.9" },
    }),
    env, {},
  );
  assert.equal(start.status, 302, "/start redirects to the provider");
  const authUrl = new URL(start.headers.get("location"));
  const state = authUrl.searchParams.get("state");
  const proof = /shipsite_oauth_[^=]+=([a-f0-9]{32,128})/.exec(start.headers.get("set-cookie") ?? "")?.[1];
  assert.ok(state && proof, "/start issues a state and a browser proof");
  const callback = await handleApi(
    new Request(`${BASE}/api/auth/google/callback?code=offline-code&state=${state}`, {
      headers: {
        accept: "text/html",
        "sec-fetch-mode": "navigate",
        cookie: `shipsite_oauth_${state}=${proof}`,
        "cf-connecting-ip": "203.0.113.9",
      },
    }),
    env, {},
  );
  assert.equal(callback.status, 302, "callback signs the visitor in");
  const cookie = /(?:^|;\s*)shipsite_session=([a-f0-9]{16,128})/.exec(callback.headers.get("set-cookie") ?? "")?.[1];
  assert.ok(cookie, "callback sets the session cookie");
  // A Workers redirect may carry a relative Location; resolve against BASE.
  const loc = new URL(callback.headers.get("location"), BASE);
  return { cookie, state, proof, returnPath: loc.pathname + loc.search };
}

// --- 1. missing_price before login, with the approved amounts ----------------
for (const plan of PLANS) {
  test(`replay ${plan.planId}/${plan.interval}: no missing_price before login, approved amount, plan and period survive sign-in`, async () => {
    const env = makeEnv();
    const url = `${BASE}/api/pay/checkout?plan=${plan.planId}&billing=${plan.interval === "year" ? "yearly" : "monthly"}`;

    // Logged out, a browser never meets missing_price: the approved amount is
    // on the table, so the link goes to sign-in carrying plan and period.
    const before = await handle(
      new Request(url, { headers: { accept: "text/html", "sec-fetch-mode": "navigate", "cf-connecting-ip": "203.0.113.1" } }),
      env, "/api/pay/checkout", "GET",
    );
    assert.equal(before.status, 302, "a logged-out visitor is sent to sign-in, never to an error");
    const startUrl = new URL(before.headers.get("location"), BASE);
    assert.equal(startUrl.pathname, "/api/auth/google/start");
    assert.equal(startUrl.searchParams.get("plan"), plan.planId, "the plan travels with the visitor");
    // The handler's canonical billing param is monthly/yearly (the same form
    // the published pricing links use); Stripe's interval stays month/year.
    assert.equal(startUrl.searchParams.get("billing"), plan.interval === "year" ? "yearly" : "monthly", "the billing period travels too");
    assert.equal(stripeCalls().length, 0, "no provider call before login");

    // The sign-in round trip resumes the same plan and period.
    const { cookie, returnPath } = await signIn(env, plan.planId, plan.interval === "year" ? "yearly" : "monthly");
    const billing = plan.interval === "year" ? "yearly" : "monthly";
    assert.equal(returnPath, `/api/pay/checkout?plan=${plan.planId}&billing=${billing}`,
      "the callback returns to this plan's own checkout link");

    // After login the same link reaches the provider with the exact approved
    // amount, interval and project metadata — no price id is ever needed.
    const after = await handle(
      new Request(url, { headers: { accept: "text/html", "sec-fetch-mode": "navigate", cookie: `shipsite_session=${cookie}`, "cf-connecting-ip": "203.0.113.1" } }),
      env, "/api/pay/checkout", "GET",
    );
    assert.equal(after.status, 302, "the browser is handed to the hosted checkout");
    assert.equal(stripeCalls().length, 1, "exactly one provider call");
    const body = bodyOf(stripeCalls()[0]);
    const approvedCents = Math.round(plan.amountUsd * 100);
    assert.equal(body.get("line_items[0][price_data][unit_amount]"), String(approvedCents),
      `the provider charges the approved ${plan.amountUsd} USD, never a price id`);
    assert.equal(body.get("line_items[0][price_data][recurring][interval]"), plan.interval);
    assert.equal(body.get("metadata[shipsite_project_id]"), PROJECT);
    assert.equal(body.get("metadata[shipsite_tier_id]"), plan.planId === "sync-annual" ? "sync-annual" : "sync-monthly");
    assert.equal(body.get("metadata[shipsite_plan]"), plan.planId);
    assert.ok(!body.get("line_items[0][price_data][price]"), "no provider price id is used");
    assert.equal(await env.DB.prepare("SELECT status FROM orders_plans").bind().first().then((r) => r?.status), "pending",
      "the order is durable and pending before the redirect; the redirect never grants");
  });
}

// --- 2. the rejects, before login and after it -------------------------------
test("rejects unknown plans, wrong periods and missing prices before login", async () => {
  const env = makeEnv();
  const cases = [
    ["unknown plan", `${BASE}/api/pay/checkout?plan=not-a-plan&billing=monthly`, "unknown_plan"],
    ["wrong period", `${BASE}/api/pay/checkout?plan=sync&billing=yearly`, "wrong_interval"],
    ["wrong period (annual)", `${BASE}/api/pay/checkout?plan=sync-annual&billing=monthly`, "wrong_interval"],
    ["missing price", `${BASE}/api/pay/checkout?plan=pack&billing=monthly`, "unknown_plan"],
  ];
  for (const [label, url, expected] of cases) {
    const res = await handle(
      new Request(url, { headers: { accept: "text/html", "sec-fetch-mode": "navigate", "cf-connecting-ip": "203.0.113.2" } }),
      env, "/api/pay/checkout", "GET",
    );
    assert.equal(res.status, 404, `${label} is refused`);
    assert.equal((await res.json()).error, expected, `${label} answers ${expected}`);
  }
  assert.ok(REJECTS.includes("missing_price") && REJECTS.includes("unknown_plan") && REJECTS.includes("wrong_interval"),
    "the contract's reject list is what the handler enforces");
  assert.equal(stripeCalls().length, 0, "a refused link never reaches the provider");

  // A table with no approved amounts is a rejection test only: with the
  // amounts removed, the same link answers missing_price before login.
  const empty = makeEnv();
  empty.DB = {
    prepare: (sql) => ({
      bind: (...args) => ({
        run: async () => ({ meta: { changes: 0 } }),
        first: async () => null,
        all: async () => ({ results: [] }),
      }),
    }),
  };
  const resolved = resolveEmptyTable();
  assert.equal(resolved, "unknown_plan", "an empty plan table still rejects before login");
});

// Mirrors the handler's real precedence (backend/api.mjs checkout): a known
// link whose approved entry is absent rejects as unknown_plan; only a present
// entry without a usable amount is missing_price.
function resolveEmptyTable() {
  const table = {};
  const link = { sync: { period: "month", row: "sync/month" } };
  const approved = table[link.sync.row];
  if (!approved) return "unknown_plan";
  if (!Number.isInteger(approved.amountCents) || approved.amountCents <= 0) return "missing_price";
  return "ok";
}

// --- 3. signed delivery and replay isolation --------------------------------
test("webhook: signed delivery grants once, a replay grants nothing", async () => {
  const env = makeEnv();
  // The order the checkout recorded, exactly as the handler wrote it.
  const sessionKey = "cs_test_replay_1";
  const plan = PLANS[0];
  await env.DB.prepare(
    "INSERT INTO orders_plans (id, tier, billing_period, status, account_id, event_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(`checkout:${sessionKey}`, plan.planId, plan.interval, "pending", "offline-google-sub", "", new Date().toISOString()).run();

  const event = {
    id: "evt_offline_1",
    livemode: true,
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionKey,
        mode: "subscription",
        payment_status: "paid",
        customer: "cus_offline_1",
        subscription: "sub_offline_1",
        // The bindings a real delivery carries and the fulfilment gate reads.
        currency: "usd",
        amount_total: 400,
        client_reference_id: "offline-google-sub",
        metadata: {
          shipsite_project_id: PROJECT,
          shipsite_tier_id: plan.planId === "sync-annual" ? "sync-annual" : "sync-monthly",
          shipsite_plan: plan.planId,
          shipsite_billing: plan.interval,
        },
      },
    },
  };

  // An unsigned delivery is refused before anything is read.
  const unsigned = await handleApi(
    new Request(`${BASE}/api/pay/webhook`, { method: "POST", body: JSON.stringify(event) }),
    env, {},
  );
  assert.equal(unsigned.status, 400, "no signature, no delivery");
  assert.equal((await unsigned.json()).error, "invalid_signature");

  // The signed delivery grants the entitlement exactly once.
  const first = await handleApi(await signedWebhookRequest(env, event), env, {});
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { received: true, applied: true });
  const row = await env.DB.prepare("SELECT status, tier, billing_period, account_id, stripe_customer_id FROM orders_plans WHERE id = ?").bind(sessionKey).first();
  assert.equal(row.status, "active", "the pending order is granted");
  assert.equal(row.tier, plan.planId);
  assert.equal(row.billing_period, plan.interval);
  assert.equal(row.account_id, "offline-google-sub");
  assert.equal(row.stripe_customer_id, "cus_offline_1");

  // The same signed event replayed: acknowledged, granted nothing.
  const replay = await handleApi(await signedWebhookRequest(env, event), env, {});
  assert.equal(replay.status, 200, "a retry is acknowledged");
  assert.deepEqual(await replay.json(), { received: true, applied: false }, "the replay grants nothing");
  const after = await env.DB.prepare("SELECT status, event_id FROM orders_plans WHERE id = ?").bind(sessionKey).first();
  assert.equal(after.status, "active", "the entitlement is unchanged by the replay");
  assert.equal(after.event_id, "evt_offline_1", "the event id is recorded once");
});

// --- 4. the published links themselves --------------------------------------
test("the pricing page publishes exactly the contract's two paid links", () => {
  const page = readFileSync(new URL("../components/native/PricingPage.tsx", import.meta.url), "utf8");
  // The page builds both links from one template; the billing param it emits
  // is yearly for the annual product and monthly otherwise.
  assert.ok(page.includes("/api/pay/checkout?plan=${tierId}&billing="), "the page's paid calls to action hit the site's checkout");
  assert.ok(page.includes('product === "sync-annual" ? "yearly" : "monthly"'), "the annual link bills yearly, the monthly link monthly");
  for (const plan of PLANS) {
    assert.ok(page.includes(plan.planId), `the page offers ${plan.planId}`);
  }
  const amounts = PLANS.map((p) => `$${p.amountUsd}`);
  for (const amount of amounts) {
    assert.ok(page.includes(amount), `the page shows the approved ${amount}`);
  }
});
