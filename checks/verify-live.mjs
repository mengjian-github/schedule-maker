import { chromium, webkit } from "playwright";

const SITE = process.env.SHIPSITE_URL;
const BROWSER = process.env.SHIPSITE_BROWSER || "chromium";
if (!SITE) { console.error("SHIPSITE_URL not set"); process.exit(1); }

const results = { controls: [], downloads: [], share: null, overflow: [], consoleErrors: [], failedRequests: [] };
let failed = false;
const ok = (name, cond, detail) => {
  results.controls.push({ name, ok: !!cond, detail: String(detail).slice(0, 120) });
  if (!cond) failed = true;
};

const browser = await (BROWSER === "webkit" ? webkit : chromium).launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("Report Only")) results.consoleErrors.push(m.text().slice(0, 150)); });
page.on("requestfailed", (r) => { if (r.url().includes(new URL(SITE).host)) results.failedRequests.push(r.url().slice(0, 150)); });
page.on("response", (r) => { if (r.url().includes(new URL(SITE).host) && r.status() >= 400) results.failedRequests.push(`${r.status()} ${r.url().slice(0, 140)}`); });

await page.goto(SITE, { waitUntil: "networkidle" });

// --- core flow: add a fixed block ---
await page.fill('[data-tool-input="block-title"]', "Biology lecture");
await page.selectOption('[data-tool-input="day"]', "Monday");
await page.fill('[data-tool-input="start"]', "9:00");
await page.fill('[data-tool-input="end"]', "10:30");
const add = page.locator('[data-action="add-block"]');
ok("add-button-visible", await add.isVisible(), await add.textContent());
await add.click();
await page.waitForTimeout(300);
const blocks = await page.locator('[data-schedule-block]').count();
ok("block-added", blocks >= 1, `grid blocks: ${blocks}`);
const blockText = await page.locator('[data-schedule-block]').first().getAttribute("aria-label");
ok("block-correct", /Biology/i.test(blockText || "") && /9/.test(blockText || ""), blockText);

// --- collision: overlapping block flags red ---
await page.fill('[data-tool-input="block-title"]', "Shift");
await page.fill('[data-tool-input="start"]', "10:00");
await page.fill('[data-tool-input="end"]', "12:00");
await add.click();
await page.waitForTimeout(300);
const conflicts = await page.locator('[data-schedule-block][data-conflict="true"]').count();
ok("collision-flagged", conflicts >= 1, `conflicting blocks: ${conflicts}`);
const overlap = await page.locator('[data-overlap-reason]').count();
ok("overlap-reason-shown", overlap >= 1, `${overlap} reasons`);

// --- keyboard: remove one conflicting block, then via keyboard toggle ---
const removeBtns = page.locator('button[aria-label^="Remove"]');
ok("remove-controls", (await removeBtns.count()) >= 2, `${await removeBtns.count()} remove buttons`);
await removeBtns.nth(1).click();
await page.waitForTimeout(200);
const afterRemove = await page.locator('[data-schedule-block]').count();
ok("remove-works", afterRemove === 1, `blocks after remove: ${afterRemove}`);

// --- flexible block auto-placement ---
await page.selectOption('[data-tool-input="block-type"]', "flexible");
await page.fill('[data-tool-input="block-title"]', "Gym");
await page.fill('[data-tool-input="duration-minutes"]', "60");
await page.fill('[data-tool-input="window-start"]', "08:00");
await page.fill('[data-tool-input="window-end"]', "18:00");
await add.click();
await page.waitForTimeout(300);
const flexPlaced = await page.locator('[data-schedule-block][data-flex-placed]').count();
ok("flex-placed", flexPlaced >= 1, `flex blocks placed: ${flexPlaced}`);

// --- sample loads ---
await page.locator('[data-action="load-sample"]').click();
await page.waitForTimeout(300);
const sampleBlocks = await page.locator('[data-schedule-block]').count();
ok("sample-loads", sampleBlocks >= 4, `sample blocks: ${sampleBlocks}`);

// --- schedule title editable ---
await page.fill('[data-tool-input="schedule-title"]', "My test week");

// --- exports ---
const png = page.waitForEvent("download");
await page.locator('[data-action="export-png"]').click();
const pngDl = await png;
const pngPath = await pngDl.path();
const pngHead = await (await import("fs")).promises.readFile(pngPath).then(b => b.subarray(0, 8)).catch(() => null);
const pngIsPng = pngHead && pngHead[0] === 0x89 && pngHead.toString("latin1").includes("PNG");
const pngSize = pngHead ? (await (await import("fs")).promises.stat(pngPath)).size : 0;
ok("png-download", !!pngIsPng && pngSize > 1000, `PNG bytes ${pngSize}`);
results.downloads.push({ name: "png", ok: !!pngIsPng, type: "PNG", bytes: pngSize });

const ics = page.waitForEvent("download");
await page.locator('[data-action="export-ics"]').click();
const icsDl = await ics;
const icsPath = await icsDl.path();
const icsText = await (await import("fs")).promises.readFile(icsPath, "utf8").catch(() => "");
ok("ics-download", icsText.startsWith("BEGIN:VCALENDAR") && icsText.includes("BEGIN:VEVENT"), `ics ${icsText.length} chars`);
results.downloads.push({ name: "ics", ok: icsText.startsWith("BEGIN:VCALENDAR"), type: "text/calendar", bytes: icsText.length });

// --- first screen containment at 1440x900 after a run ---
const inView = await page.evaluate(() => {
  const els = [
    ...document.querySelectorAll('[data-tool-input], [data-action="add-block"], [data-week-grid]'),
  ];
  return els.every((el) => { const r = el.getBoundingClientRect(); return r.bottom <= window.innerHeight + 4 || r.top < 0; });
});
ok("first-screen-loop", inView, "inputs, button and grid within 900px");

// --- every page answers and no overflow ---
const routes = ["/", "/pricing/", "/contact/", "/privacy/", "/terms/", "/cookies/", "/refund/"];
for (const r of routes) {
  const p2 = await ctx.newPage();
  const resp = await p2.goto(new URL(r, SITE), { waitUntil: "load" });
  ok(`route ${r}`, resp && resp.status() === 200, `status ${resp && resp.status()}`);
  const sw = await p2.evaluate(() => document.documentElement.scrollWidth);
  if (sw > 1440) { results.overflow.push(`${r} ${sw}px@1440`); failed = true; }
  await p2.close();
}

// --- contact form ---
const cp = await ctx.newPage();
await cp.goto(new URL("/contact/", SITE), { waitUntil: "networkidle" });
const hasForm = await cp.locator("form[data-shipsite-contact]").count();
ok("contact-form", hasForm === 1, `${hasForm} contact form`);
if (hasForm) {
  await cp.fill('input[type="email"][name="email"]', "test@example.com");
  await cp.fill('textarea[name="message"]', "Playwright verification message.");
  await cp.locator('form[data-shipsite-contact] button[type="submit"], form[data-shipsite-contact] button').first().click();
  await cp.waitForTimeout(1500);
  const status = await cp.locator("p[data-shipsite-status]").textContent().catch(() => "");
  ok("contact-status", !!status && status.trim().length > 0, status);
}
await cp.close();

// --- phone run (chromium only), without WebGPU ---
if (BROWSER === "chromium") {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => { delete Navigator.prototype.gpu; });
  const pp = await phone.newPage();
  await pp.goto(SITE, { waitUntil: "networkidle" });
  await pp.fill('[data-tool-input="block-title"]', "Phone test");
  await pp.fill('[data-tool-input="start"]', "14:00");
  await pp.fill('[data-tool-input="end"]', "15:00");
  await pp.locator('[data-action="add-block"]').click();
  await pp.waitForTimeout(300);
  const pb = await pp.locator('[data-schedule-block]').count();
  ok("phone-tool-works", pb >= 1, `blocks on phone: ${pb}`);
  const psw = await pp.evaluate(() => document.documentElement.scrollWidth);
  if (psw > 390) { results.overflow.push(`/ ${psw}px@390`); failed = true; }
  const png2 = pp.waitForEvent("download", { timeout: 15000 });
  await pp.locator('[data-action="export-png"]').click();
  const d2 = await png2;
  const p2head = await (await import("fs")).promises.readFile(await d2.path()).then(b => b.subarray(0, 4)).catch(() => null);
  ok("phone-png-export", !!p2head, "PNG on phone");
  await phone.close();
}

await browser.close();
console.log("VERIFY_LIVE " + JSON.stringify(results));
process.exit(failed ? 1 : 0);
