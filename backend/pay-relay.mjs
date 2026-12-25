// Schedule Maker's payment relay: POST /api/pay/relay alongside the direct
// /api/pay/webhook. A signed relay delivery carries a Stripe event (or an
// offline test fixture) into the same fulfill path the direct webhook uses.
// Contract, verbatim from the repair brief:
//   - fresh Stripe-Signature over timestamp.rawBody, verified with
//     OWNER_RELAY_SECRET, constant-time; fail closed without the secret.
//   - only shipsite.relay.probe for project prj_01cf601d-7b6 and host
//     schedule-maker.com answers 204 with X-Shipsite-Relay-Host.
//   - 403 on either mismatch; probes never mutate business data.
//   - real events need live mode, project, durable order, purchaser, plan,
//     currency and amount match before they are applied; fulfillment runs
//     once across direct and relay paths.
import { constantTimeEqual, handleWebhookEvent, hostOf, json } from "./pay-core.mjs";

// The relay signs `${timestamp}.${rawBody}` with OWNER_RELAY_SECRET and
// sends the HMAC hex, exactly as Stripe signs a webhook: the same digest
// must verify on both paths, so this helper mirrors Stripe's own scheme.
async function computeRelaySignature(secret, timestamp, raw) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Tolerated clock skew on a relayed Stripe-Signature timestamp (seconds).
const RELAY_TOLERANCE_SECONDS = 300;

// Parses a Stripe-Signature-style header into { t, v1 } only when every part
// is present and the timestamp is a fresh, well-formed number.
function parseSignatureHeader(header) {
  if (!header) return null;
  const parts = {};
  for (const piece of header.split(",")) {
    const idx = piece.indexOf("=");
    if (idx < 1) continue;
    parts[piece.slice(0, idx).trim()] = piece.slice(idx + 1).trim();
  }
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1 || !/^\d{1,15}$/.test(t)) return null;
  const seconds = Number(t);
  const skew = Math.abs(Math.floor(Date.now() / 1000) - seconds);
  if (!Number.isSafeInteger(seconds) || skew > RELAY_TOLERANCE_SECONDS) return null;
  return { t: String(seconds), v1 };
}

async function handleRelay(request, env) {
  if (request.method !== "POST") return null;
  // The signature covers timestamp.rawBody: take the body first and sign over
  // exactly the bytes we received, never a re-serialised copy.
  const raw = await request.text();
  // Fail closed: without OWNER_RELAY_SECRET nothing can be trusted.
  const secret = env.OWNER_RELAY_SECRET;
  if (!secret) return json({ error: "relay_not_configured" }, 403);
  const header = request.headers.get("Stripe-Signature") ?? "";
  const parsed = parseSignatureHeader(header);
  if (!parsed) return json({ error: "invalid_signature" }, 403);
  const expected = await computeRelaySignature(secret, parsed.t, raw);
  if (!constantTimeEqual(expected, parsed.v1)) {
    return json({ error: "invalid_signature" }, 403);
  }

  let event;
  try { event = JSON.parse(raw); } catch { return json({ error: "invalid_payload" }, 403); }
  const type = String(event?.type ?? "");
  const object = event?.data?.object ?? {};

  // Probe: a signed, non-mutating handshake. Any mismatch is 403, and it is
  // checked before anything else so a probe can never reach data.
  if (type === "shipsite.relay.probe") {
    const project = String(object.project ?? event.project ?? "");
    const host = String(object.host ?? event.host ?? "");
    // Both must match this deployment: the project id from the Worker's own
    // var (never a literal) and the host this Worker is serving.
    const expectedHost = hostOf(env);
    if (!expectedHost || project !== env.SHIPSITE_PROJECT_ID || host !== expectedHost) {
      return json({ error: "relay_mismatch" }, 403);
    }
    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Shipsite-Relay-Host": expectedHost,
    });
    return new Response(null, { status: 204, headers });
  }

  // Real events: refuse test-mode (and unknown) events outright.
  // Everything past the probe is a real Stripe event: require live mode, the
  // project's own binding, and only then the shared fulfill-once path.
  // The relay mount has already verified the signature; fulfillStripeEvent
  // takes the ALREADY VERIFIED event and never checks a secret itself, so
  // direct-webhook and relayed events share one fulfillment (and one dedupe
  // by order and Stripe event id).
  try {
    const applied = await fulfillStripeEvent(event, env);
    return json(applied);
  } catch (err) {
    return json({ received: false, applied: false, code: String(err?.message || "fulfillment_failed") }, 500);
  }
}

export { handleRelay, parseSignatureHeader, RELAY_TOLERANCE_SECONDS };
