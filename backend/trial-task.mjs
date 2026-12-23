// Schedule Maker's server-only trial_task settlement.
//
// One row per logical job goes into the existing shipsite_events table at
// final task settlement, idempotent by deterministic id:
//   id = "evs_" + first 16 lowercase hex of SHA-256 of
//        UTF-8 JSON array ["trial_task", projectId, stableJobId]
//   (INSERT OR IGNORE — a replayed settlement changes nothing.)
//
// Facts only. access comes from the entitlement actually reserved (packs
// included), outcome is ok only for a usable delivery, cost_micros is the
// actual total USD millionths including retries, allowance is the free
// limit per 30 days, hit is 1 once per account reaching it, covered_from is
// an ISO stamp only since continuous complete measurement under this
// policy. Anything the server does not know is null — never inferred from
// the lane, page claims, price or the current plan.
//
// This module is imported by the Worker only; there is no public route that
// accepts trial_task from a browser (backend/api.mjs's client intake drops
// the name explicitly). Callers pass settled facts; this file invents none.

// The project this site settles for, read from the Worker var — never a
// literal here and never an empty fallback.
export function projectIdFrom(env) {
  const id = String(env?.SHIPSITE_PROJECT_ID ?? "");
  return /^prj_[a-z0-9-]{6,64}$/.test(id) ? id : "";
}

// evs_ + first 16 lowercase hex of SHA-256 over the UTF-8 JSON array.
export async function trialTaskId(projectId, stableJobId) {
  const payload = JSON.stringify(["trial_task", String(projectId), String(stableJobId)]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `evs_${hex.slice(0, 16)}`;
}

// Isolated check helper: the exact bytes hashed, for fixture tests.
export function trialTaskPayload(projectId, stableJobId) {
  return JSON.stringify(["trial_task", String(projectId), String(stableJobId)]);
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function isoOrNull(value) {
  return typeof value === "string" && ISO.test(value) ? value : null;
}

// Settle one logical job. `facts` carries only what the server actually
// knows at settlement time:
//   stableJobId  (required) the job's stable id
//   access       "free" | "paid" — from the entitlement actually reserved,
//                packs included; anything else is stored as null
//   outcome      "ok" only for a usable delivery; anything else ("error",
//                an unusable delivery) is stored as given, never as ok
//   costMicros   actual total USD millionths including retries; a
//                non-integer or negative value is stored as null
//   allowance    the free limit per 30 days (integer) or null
//   hit          1 once per account reaching the allowance, else 0
//   coveredFrom  ISO stamp only since continuous complete measurement
//                under this policy, else null
// Returns { ok, written, id } — written is false when the row already
// existed (replay) or storage failed; the caller decides what that means.
export async function settleTrialTask(env, facts) {
  const projectId = projectIdFrom(env);
  const stableJobId = typeof facts?.stableJobId === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(facts.stableJobId)
    ? facts.stableJobId
    : "";
  if (!projectId || !stableJobId || !env?.DB) return { ok: false, written: false, id: null, code: !projectId ? "project_missing" : !stableJobId ? "job_missing" : "storage_missing" };

  const access = facts.access === "free" || facts.access === "paid" ? facts.access : null;
  const outcome = facts.outcome === "ok" || facts.outcome === "error" ? facts.outcome : null;
  const cost = Number(facts.costMicros);
  const costMicros = Number.isSafeInteger(cost) && cost >= 0 ? cost : null;
  const allowance = Number.isSafeInteger(Number(facts.allowance)) && Number(facts.allowance) >= 0
    ? Number(facts.allowance)
    : null;
  const hit = facts.hit === 1 || facts.hit === true ? 1 : 0;
  const coveredFrom = isoOrNull(facts.coveredFrom);

  const id = await trialTaskId(projectId, stableJobId);
  const props = {
    project_id: projectId,
    job_id: stableJobId,
    access,
    outcome,
    cost_micros: costMicros,
    allowance,
    hit,
    covered_from: coveredFrom,
  };
  try {
    await env.DB
      .prepare("INSERT OR IGNORE INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, "trial_task", "", JSON.stringify(props), new Date().toISOString(), "")
      .run();
    return { ok: true, written: true, id };
  } catch {
    return { ok: false, written: false, id, code: "storage_failed" };
  }
}

// Server evidence only: true when the request cannot be a browser event.
// The public events intake (backend/api.mjs) drops the trial_task name from
// browser payloads entirely; this guard is for any future internal caller.
export function fromBrowser(request) {
  return request?.headers?.get?.("sec-fetch-mode") === "navigate"
    || request?.headers?.get?.("sec-fetch-site")?.length > 0;
}
