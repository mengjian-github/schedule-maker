// Schedule Maker's offline checkout harness: a local test for the /api/pay
// price mapping with a mocked Stripe-like provider. No network, no
// credentials, no hosted checkout ever runs here (offline-checkout.json is
// the local contract: approved plans only).
//
// Run with: node --test tests/offline-checkout.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handlePay as handle } from "../backend/api.mjs";
import { handleRelay } from "../backend/pay-relay.mjs";
import { constantTimeEqual } from "../backend/pay-core.mjs";

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("../.shipsite/plan/offline-checkout.json", import.meta.url)), "utf8"));
const APPROVED = new Map(fixture.plans.map((p) => [p.planId, p]));

function fakeEnv(overrides = {}) {
  return {
    DB: null,
    SESSION: null,
    SHIPSITE_ENVIRONMENT: "test",
    SHIPSITE_PROJECT_ID: "prj_01cf601d-7b6",
    PAYMENT_SECRET_KEY: "sk_test_offline_fixture",
    ...overrides,
  };
}

test("every approved plan maps to the exact period and amount", () => {
  assert.ok(APPROVED.size > 0, "offline-checkout.json must list the approved plans");
  for (const [planId, plan] of APPROVED) {
    const period = plan.interval;
    const amountCents = Math.round(plan.amountUsd * 100);
    const expected = planId === "sync" ? (period === "month" ? 400 : 3600)
      : planId === "sync-annual" ? (period === "year" ? 3600 : null)
      : null;
    assert.equal(expected, amountCents, `${planId}/${period} must equal the pricing contract`);
  }
});

test("unknown plan, wrong period and missing price are rejected without any network", async () => {
  const calls = [];
  const env = fakeEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response("{}", { status: 500 }); };
  try {
    const mk = (plan, billing) => handle(
      new Request(`https://schedule-maker.com/api/pay/checkout?plan=${plan}&billing=${billing}`),
      env,
      "/api/pay/checkout",
      "GET",
    );
    // unknown plan
    assert.equal((await mk("nope", "monthly")).status, 404);
    // wrong period
    assert.equal((await mk("sync", "weekly")).status, 404);
    // missing price for an approved plan id that is not in the contract
    assert.equal((await mk("pack", "monthly")).status, 404);
    // free tier must never reach checkout
    assert.equal((await mk("free", "monthly")).status, 404);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 0, "rejections must not call the provider");
});

// --- Relay probe (no network, no business data) --------------------------

async function signedRelayRequest(env, body, secret = "test_relay_secret") {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  // Stripe signs with a hex HMAC, so the relay signs with a hex HMAC too.
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${raw}`));
  const b64 = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return new Request("https://schedule-maker.com/api/pay/relay", {
    method: "POST",
    headers: {
      "Stripe-Signature": `t=${ts},v1=${b64}`,
      "Content-Type": "application/json",
    },
    body: raw,
  });
}

function relayEnv(overrides = {}) {
  return fakeEnv({
    OWNER_RELAY_SECRET: "test_relay_secret",
    SHIPSITE_SITE_HOST: "schedule-maker.com",
    SHIPSITE_PROJECT_ID: "prj_01cf601d-7b6",
    SHIPSITE_ENVIRONMENT: "production",
    DB: null,
    ...overrides,
  });
}

test("relay probe: valid signature + matching project and host -> 204 with host header", async () => {
  const env = relayEnv();
  const req = await signedRelayRequest(env, { type: "shipsite.relay.probe", project: "prj_01cf601d-7b6", host: "schedule-maker.com" });
  const res = await handleRelay(req, env);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("X-Shipsite-Relay-Host"), "schedule-maker.com");
});

test("relay probe: project mismatch -> 403", async () => {
  const env = relayEnv();
  const req = await signedRelayRequest(env, { type: "shipsite.relay.probe", project: "prj_wrong", host: "schedule-maker.com" });
  const res = await handleRelay(req, env);
  assert.equal(res.status, 403);
});

test("relay probe: host mismatch -> 403", async () => {
  const env = relayEnv();
  const req = await signedRelayRequest(env, { type: "shipsite.relay.probe", project: "prj_01cf601d-7b6", host: "evil.example.com" });
  const res = await handleRelay(req, env);
  assert.equal(res.status, 403);
});

test("relay probe: missing OWNER_RELAY_SECRET fails closed (403)", async () => {
  const env = relayEnv({ OWNER_RELAY_SECRET: undefined });
  const req = await signedRelayRequest(env, { type: "shipsite.relay.probe", project: "prj_01cf601d-7b6", host: "schedule-maker.com" });
  const res = await handleRelay(req, env);
  assert.equal(res.status, 403);
});

test("relay probe: wrong signature -> 403", async () => {
  const env = relayEnv();
  const req = await signedRelayRequest(env, { type: "shipsite.relay.probe", project: "prj_01cf601d-7b6", host: "schedule-maker.com" }, "wrong_secret");
  const res = await handleRelay(req, env);
  assert.equal(res.status, 403);
});

test("relay probe: no Stripe-Signature header -> 403", async () => {
  const env = relayEnv();
  const req = new Request("https://schedule-maker.com/api/pay/relay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "shipsite.relay.probe", project: "prj_01cf601d-7b6", host: "schedule-maker.com" }),
  });
  const res = await handleRelay(req, env);
  assert.equal(res.status, 403);
});

test("relay probe: probes never mutate business data (DB stays null)", async () => {
  const env = relayEnv();
  const req = await signedRelayRequest(env, { type: "shipsite.relay.probe", project: "prj_01cf601d-7b6", host: "schedule-maker.com" });
  await handleRelay(req, env);
  assert.equal(env.DB, null, "probe must not require or touch the database");
});

test("constant-time signature comparison", () => {
  assert.ok(constantTimeEqual("abc123", "abc123"));
  assert.ok(!constantTimeEqual("abc123", "abc124"));
  assert.ok(!constantTimeEqual("abc123", "abc12"));
});
