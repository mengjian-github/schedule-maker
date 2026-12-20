"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addFixedBlock,
  addFlexibleBlock,
  daysOrder,
  findCollisions,
  fmtBlock,
  fmtClock,
  fmtRange,
  type Block,
  type BlockType,
  type FormValues,
} from "@/lib/schedule-engine";
import type { ScheduleToolStrings } from "@/lib/ui-strings";
import { Fields, Field, PrimaryAction, ToolFrame } from "@/components/Layout";
import { track } from "@/lib/shipsite-events";

// --- Tiny IndexedDB store for the local autosave -------------------------
const DB_NAME = "schedule-maker";
const STORE = "schedules";
const KEY = "current";

interface SavedSchedule {
  title: string;
  weekStart: string;
  paperSize: string;
  blocks: Block[];
  savedAt?: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    let blocked = false;
    req.onblocked = () => {
      blocked = true;
      reject(new Error("Storage blocked"));
    };
    req.onsuccess = () => blocked ? req.result.close() : resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSaved(): Promise<SavedSchedule | null> {
  const db = await openDb();
  try {
    return await new Promise<SavedSchedule | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(KEY);
      tx.oncomplete = () => resolve((req.result as SavedSchedule) ?? null);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function saveSchedule(data: SavedSchedule): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(data, KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// --- PNG export: the grid drawn onto a canvas from the real block data ---
const CANVAS_BY_PAPER: Record<string, [number, number]> = { A4: [1240, 1754], Letter: [1275, 1650] };

function exportPng(data: SavedSchedule) {
  const [w, h] = CANVAS_BY_PAPER[data.paperSize] ?? CANVAS_BY_PAPER.A4;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const days = daysOrder(data.weekStart);
  const range = gridRange(data.blocks);
  const margin = 72;
  const headH = 120;
  const rowH = Math.max(28, Math.min(44, Math.floor((h - headH - margin * 2) / Math.max(1, (range.max - range.min) / 30))));
  const colW = (w - margin * 2 - 90) / days.length;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#17211B";
  ctx.font = "700 44px 'League Spartan', sans-serif";
  ctx.fillText(data.title || "My week", margin, margin + 30);
  // Day headers
  days.forEach((day, i) => {
    const x = margin + 90 + i * colW;
    ctx.fillStyle = "#075F52";
    ctx.fillRect(x, headH, colW - 6, 44);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 20px 'Public Sans', sans-serif";
    ctx.fillText(day.slice(0, 3), x + 10, headH + 29);
  });
  // Hour lines + labels
  ctx.font = "400 15px 'Public Sans', sans-serif";
  for (let t = range.min; t <= range.max; t += 30) {
    const y = headH + 56 + ((t - range.min) / 30) * rowH;
    ctx.strokeStyle = t % 60 === 0 ? "#B8C4BD" : "#E4EAE6";
    ctx.beginPath();
    ctx.moveTo(margin + 90, y);
    ctx.lineTo(w - margin, y);
    ctx.stroke();
    if (t % 60 === 0) {
      ctx.fillStyle = "#3E4B44";
      ctx.fillText(fmtClock(t), margin, y + 5);
    }
  }
  // Blocks
  const conflicts = conflictIds(data.blocks);
  const nextTop = days.map(() => headH + 56);
  [...data.blocks].sort((a, b) => a.start - b.start).forEach((b) => {
    const col = days.indexOf(b.day);
    if (col < 0) return;
    const x = margin + 90 + col * colW;
    const y = Math.max(nextTop[col], headH + 56 + ((b.start - range.min) / 30) * rowH);
    const bh = Math.max(36, headH + 56 + ((b.end - range.min) / 30) * rowH - y - 4);
    nextTop[col] = y + bh + 4;
    const hit = conflicts.has(b.id);
    ctx.fillStyle = hit ? "#FCE9E7" : "#DCEFE7";
    ctx.fillRect(x, y, colW - 6, bh);
    ctx.fillStyle = hit ? "#A32121" : "#075F52";
    ctx.fillRect(x, y, 5, bh);
    ctx.fillStyle = hit ? "#721B1B" : "#17211B";
    ctx.font = "700 14px 'Public Sans', sans-serif";
    ctx.fillText(b.title.slice(0, 18), x + 12, y + (bh < 38 ? 15 : 18), colW - 24);
    ctx.font = "400 12px 'Public Sans', sans-serif";
    ctx.fillText(fmtRange(b.start, b.end), x + 12, y + (bh < 38 ? 30 : 34), colW - 24);
  });
  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = `${(data.title || "my-week").replace(/[^\w-]+/g, "-").toLowerCase()}-weekly-schedule.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// --- Grid helpers --------------------------------------------------------
function gridRange(blocks: Block[]): { min: number; max: number } {
  if (!blocks.length) return { min: 8 * 60, max: 20 * 60 };
  const min = Math.floor(Math.min(...blocks.map((b) => b.start)) / 30) * 30;
  const max = Math.ceil(Math.max(...blocks.map((b) => b.end)) / 30) * 30;
  return { min: Math.min(min, 7 * 60), max: Math.max(max, 19 * 60) };
}

function conflictIds(blocks: Block[]): Set<string> {
  const days = new Set(blocks.map((b) => b.day));
  const ids = new Set<string>();
  for (const day of days) for (const c of findCollisions(blocks, day)) c.between.forEach((b) => ids.add(b.id));
  return ids;
}

// --- The tool ------------------------------------------------------------
export interface ScheduleToolProps {
  strings: ScheduleToolStrings;
}

type Status = { text: string; state: "ok" | "error" } | null;

function weekHours(start: number, end: number) {
  const from = fmtClock(start);
  const until = fmtClock(end);
  return (from.slice(-2) === until.slice(-2) ? from.slice(0, -3) : from) + "–" + until;
}

export default function ScheduleTool({ strings }: ScheduleToolProps) {
  const [title, setTitle] = useState("");
  const [weekStart, setWeekStart] = useState("Monday");
  const [paperSize, setPaperSize] = useState("A4");
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [form, setForm] = useState({
    blockTitle: "",
    day: "Any day",
    blockType: "fixed" as BlockType,
    start: "",
    end: "",
    durationMinutes: "60",
    windowStart: "09:00",
    windowEnd: "18:00",
    occurrences: "1",
    repeat: "every-week",
  });
  const [status, setStatus] = useState<Status>(null);
  const [toolState, setToolState] = useState<"idle" | "success" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [loaded, setLoaded] = useState(false);
  const readFailed = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [example, setExample] = useState<{ saved: SavedSchedule; draft: typeof form } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const reveal = useCallback(() => requestAnimationFrame(() => {
    const node = resultRef.current;
    if (node && node.getBoundingClientRect().top > window.innerHeight * .55) node.scrollIntoView({ block: "start" });
  }), []);

  // Load the autosaved schedule once.
  useEffect(() => {
    let alive = true;
    loadSaved().then((saved) => {
      if (!alive) return;
      if (!saved) {
        setLoaded(true);
        return;
      }
      setTitle(saved.title || "");
      setWeekStart(saved.weekStart || "Monday");
      setPaperSize(saved.paperSize || "A4");
      setBlocks(saved.blocks || []);
      setSaveState("saved");
      setToolState((saved.blocks?.length ?? 0) > 0 ? "success" : "idle");
      // A visitor coming back to a schedule saved before today reopens it.
      if ((saved.blocks?.length ?? 0) > 0 && typeof saved.savedAt === "number") {
        const midnight = new Date().setHours(0, 0, 0, 0);
        if (saved.savedAt < midnight) {
          const days = Math.floor((Date.now() - saved.savedAt) / 86400000);
          track("schedule_reopen", { schedule_bucket: days < 2 ? "1" : days <= 5 ? "2-5" : "6+" });
        }
      }
      setLoaded(true);
    }).catch(() => {
      // An unreadable schedule is different from an empty one. Leave
      // autosave off so a temporary read error cannot erase the saved week.
      if (!alive) return;
      readFailed.current = true;
      setSaveState("failed");
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Autosave (debounced).
  useEffect(() => {
    if (!loaded || example || readFailed.current) return;
    let active = true;
    setSaveState("saving");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveSchedule({ title, weekStart, paperSize, blocks, savedAt: Date.now() })
        .then(() => { if (active) setSaveState("saved"); })
        .catch(() => { if (active) setSaveState("failed"); });
    }, 400);
    return () => {
      active = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [title, weekStart, paperSize, blocks, loaded, example]);

  const days = useMemo(() => daysOrder(weekStart), [weekStart]);
  const conflicts = useMemo(() => conflictIds(blocks), [blocks]);
  const collisions = useMemo(() => {
    const out: string[] = [];
    for (const day of days) for (const c of findCollisions(blocks, day)) out.push(c.reason);
    return out;
  }, [blocks, days]);
  const ordered = useMemo(() => {
    const rank = new Map(days.map((d, i) => [d, i]));
    return [...blocks].sort((a, b) => (rank.get(a.day)! - rank.get(b.day)!) || a.start - b.start);
  }, [blocks, days]);

  const ready = form.blockTitle.trim().length > 0;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const value = e.target.value;
    setForm(f => ({ ...f, [key]: value }));
    if (toolState === "error") {
      setStatus(null);
      setToolState(blocks.length ? "success" : "idle");
      setErrorCode(undefined);
    }
  };

  const handleAdd = useCallback(() => {
    if (!loaded) return;
    if (!ready) {
      setToolState("error");
      setErrorCode("missing-name");
      setStatus(null);
      titleRef.current?.focus();
      return;
    }
    const values: FormValues = {
      blockTitle: form.blockTitle,
      day: form.day === "Any day" && form.blockType === "fixed" ? "Monday" : form.day,
      blockType: form.blockType,
      start: form.start,
      end: form.end,
      durationMinutes: Math.max(5, parseInt(form.durationMinutes, 10) || 60),
      windowStart: form.windowStart,
      windowEnd: form.windowEnd,
      occurrences: Math.max(1, parseInt(form.occurrences, 10) || 1),
      repeat: form.repeat as "every-week" | "this-week",
    };
    const result =
      values.blockType === "flexible" ? addFlexibleBlock(blocks, values) : addFixedBlock(blocks, values, weekStart);
    if (!result.ok) {
      setStatus({ text: result.message ?? strings.errBadTime, state: "error" });
      setErrorCode(result.errorCode ?? "bad-input");
      setToolState("error");
      return;
    }
    const next = [...blocks, result.block!];
    setBlocks(next);
    setErrorCode(undefined);
    setToolState("success");
    reveal();
    const day = result.block!.day;
    const dayCollisions = findCollisions(next, day).filter((c) => c.between.some((b) => b.id === result.block!.id));
    if (dayCollisions.length) {
      setStatus({ text: dayCollisions[0].reason, state: "error" });
    } else {
      setStatus({ text: result.message ?? strings.statusAdded.replace("{block}", fmtBlock(result.block!)), state: "ok" });
    }
  }, [ready, form, blocks, weekStart, strings, loaded, reveal]);

  const removeBlock = (id: string) => {
    setBlocks((b) => b.filter((x) => x.id !== id));
    setStatus(null);
    if (blocks.length <= 1) setToolState("idle");
  };

  const loadSample = () => {
    if (example) {
      const saved = example.saved;
      setTitle(saved.title);
      setWeekStart(saved.weekStart);
      setPaperSize(saved.paperSize);
      setBlocks(saved.blocks);
      setForm(example.draft);
      setToolState(saved.blocks.length ? "success" : "idle");
      setStatus(null);
      setErrorCode(undefined);
      setExample(null);
      return;
    }
    setExample({ saved: { title, weekStart, paperSize, blocks }, draft: form });
    track("template_load", { template_id: "sample-week", page: typeof location !== "undefined" ? location.pathname : "/" });
    setTitle("Sample week");
    const demo: Block[] = [
      { id: "demo-tue", title: "Lab", day: "Tuesday", type: "fixed", start: 600, end: 690 },
      { id: "demo-wed", title: "Study group", day: "Wednesday", type: "fixed", start: 840, end: 900 },
      { id: "demo-thu", title: "Practice", day: "Thursday", type: "fixed", start: 960, end: 1020 },
      { id: "demo-fri", title: "Seminar", day: "Friday", type: "fixed", start: 540, end: 615 },
      { id: "demo-sat", title: "Library", day: "Saturday", type: "fixed", start: 660, end: 780 },
    ];
    setBlocks(demo);
    setErrorCode(undefined);
    setToolState("success");
    setForm((f) => ({
      ...f,
      blockTitle: "Biology",
      day: "Monday",
      blockType: "fixed",
      start: "09:00",
      end: "10:15",
      durationMinutes: "60",
      windowStart: "09:00",
      windowEnd: "18:00",
      occurrences: "1",
      repeat: "every-week",
    }));
    setStatus({ text: "Sample week. Add Biology on Monday or edit the fields to try your own class.", state: "ok" });
    reveal();
  };

  const downloadIcs = () => {
    import("@/lib/schedule-engine").then(({ buildIcs }) => {
      const blob = new Blob([buildIcs(title || "My week", blocks)], { type: "text/calendar" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(title || "my-week").replace(/[^\w-]+/g, "-").toLowerCase()}.ics`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  };

  const scheduleForm = (
    <Fields className={"sm-main sm-" + form.blockType}>
      <Field className="sm-name" label={strings.blockTitle} htmlFor="sm-block-title">
        <input
          id="sm-block-title"
          data-tool-input="block-title" data-input="block_title"
          type="text"
          value={form.blockTitle}
          onChange={set("blockTitle")}
          placeholder={strings.blockTitleHint}
          ref={titleRef}
          autoComplete="off"
          aria-describedby={!ready ? "sm-name-help" : undefined}
          aria-invalid={errorCode === "missing-name" || undefined}
        />
        {!ready && <p id="sm-name-help" role={errorCode === "missing-name" ? "alert" : undefined}>
          {errorCode === "missing-name" ? strings.errEmptyName : strings.addBlockHint}
        </p>}
      </Field>
      <Field label={strings.day} htmlFor="sm-day">
          <span className="ss-field-select sm-grow">
            <select id="sm-day" data-tool-input="day" data-input="day" value={form.day} onChange={set("day")}>
              {["Any day", ...days].map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </span>
      </Field>

      {form.blockType === "fixed" ? (
        <>
          <Field label={strings.start} htmlFor="sm-start">
            <input id="sm-start" data-tool-input="start" data-input="start" type="text" inputMode="numeric" value={form.start}
              onChange={set("start")} placeholder={strings.timePlaceholder} />
          </Field>
          <Field label={strings.end} htmlFor="sm-end">
            <input id="sm-end" aria-label={strings.end} data-tool-input="end" data-input="end" type="text" inputMode="numeric" value={form.end}
              onChange={set("end")} placeholder="10:00" />
          </Field>
        </>
      ) : (
        <>
          <Field label={strings.duration} htmlFor="sm-duration">
            <input id="sm-duration" data-tool-input="duration-minutes" data-input="duration_minutes" type="number" min={5} step={5}
              value={form.durationMinutes} onChange={set("durationMinutes")} placeholder="60" />
          </Field>
          <Field label={strings.windowStart} htmlFor="sm-window-start">
              <input id="sm-window-start" data-tool-input="window-start" data-input="window_start" type="text" inputMode="numeric"
                value={form.windowStart} onChange={set("windowStart")} placeholder="08:00" />
          </Field>
          <Field label={strings.windowEnd} htmlFor="sm-window-end">
              <input id="sm-window-end" aria-label={strings.windowEnd} data-tool-input="window-end" data-input="window_end" type="text" inputMode="numeric"
                value={form.windowEnd} onChange={set("windowEnd")} placeholder="18:00" />
          </Field>
          <Field label={strings.occurrences} htmlFor="sm-occurrences">
            <input id="sm-occurrences" data-tool-input="occurrences" data-input="occurrences" type="number" min={1} max={7}
              value={form.occurrences} onChange={set("occurrences")} placeholder="1" />
          </Field>
        </>
      )}
      <details className="sm-timing">
        <summary>
          <strong>Timing &amp; repeat</strong>
          <span>{form.blockType === "fixed" ? strings.typeFixed : strings.typeFlexible} · {form.repeat === "this-week" ? strings.repeatThisWeek : strings.repeatEveryWeek}</span>
        </summary>
        <Fields>
          <Field className="sm-type" label={strings.blockType} htmlFor="sm-type">
              <span className="ss-field-select sm-grow">
                <select id="sm-type" data-tool-input="block-type" data-input="block_type" value={form.blockType} onChange={set("blockType")}>
                  <option value="fixed">{strings.typeFixed}</option>
                  <option value="flexible">{strings.typeFlexible}</option>
                </select>
              </span>
          </Field>
          <Field className="sm-repeat" label={strings.repeat} htmlFor="sm-repeat">
            <span className="ss-field-select sm-grow">
              <select id="sm-repeat" data-tool-input="repeat" data-input="repeat" value={form.repeat} onChange={set("repeat")}>
                <option value="every-week">{strings.repeatEveryWeek}</option>
                <option value="this-week">{strings.repeatThisWeek}</option>
              </select>
            </span>
          </Field>
        </Fields>
      </details>
      <div className="sm-main-actions">
        <PrimaryAction
          data-action="add-block"
          aria-disabled={!ready || !loaded}
          aria-describedby={!ready ? "sm-name-help" : undefined}
          onClick={handleAdd}
        >
          {strings.addBlock}
        </PrimaryAction>
        <button type="button" className="ss-quiet" data-action="load-sample" disabled={!loaded} onClick={loadSample}>
          {example ? "Exit sample week" : "Try a sample"}
        </button>
      </div>
    </Fields>
  );

  const options = (
    <Fields>
      <Field label={strings.scheduleName} htmlFor="sm-title">
        <input id="sm-title" data-tool-input="schedule-title" data-input="schedule-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. My week" title={strings.scheduleNameHint} />
      </Field>
      <Field label={strings.weekStart} htmlFor="sm-week-start">
        <span className="ss-field-select sm-grow">
          <select id="sm-week-start" data-tool-input="week-start" data-input="week-start" value={weekStart}
            onChange={(e) => setWeekStart(e.target.value)}>
            <option value="Monday">Monday</option>
            <option value="Sunday">Sunday</option>
          </select>
        </span>
      </Field>
      <Field label={strings.paperSize} htmlFor="sm-paper">
        <span className="ss-field-select sm-grow">
          <select id="sm-paper" data-tool-input="paper-size" data-input="paper-size" value={paperSize}
            onChange={(e) => setPaperSize(e.target.value)}>
            <option value="A4">{strings.paperA4}</option>
            <option value="Letter">{strings.paperLetter}</option>
          </select>
        </span>
      </Field>
    </Fields>
  );

  const result = blocks.length === 0 ? (
    status ? (
      <div data-tool-output>
        <p data-tool-status data-state={status.state} role="status" aria-live="polite">
          {status.text}
        </p>
      </div>
    ) : null
  ) : (
    <div data-tool-output ref={resultRef}>
      <p data-tool-status data-state={status?.state ?? "ok"} role="status" aria-live="polite" style={{ marginTop: 12, minHeight: 22 }}>
        {status?.text ?? ""}
      </p>
      {title.trim() && <h2 className="sm-print-name">{title}</h2>}
      {collisions.length > 0 ? (
        <section aria-labelledby="sm-overlaps-title" className={collisions.length === 1 && collisions[0] === status?.text ? "sm-announced" : undefined} style={{ marginTop: 8 }}>
          <h3 id="sm-overlaps-title">{strings.overlapsTitle}</h3>
          <ul className="sm-overlaps">
            {collisions.map((reason, i) => (
              <li key={i} data-overlap-reason="">{reason}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <div data-week-grid data-sparse={new Set(ordered.map(b => b.day)).size < 4 || undefined} role="group" aria-label={strings.gridLabel}>
        {days.map((day) => {
          const items = ordered.filter(b => b.day === day);
          return (
            <section className="sm-day" key={day} data-empty={items.length ? undefined : ""}>
              <h3>{day}</h3>
              {items.map(b => (
                <div key={b.id} data-schedule-block="" data-repeat={b.repeat ?? "every-week"} data-conflict={conflicts.has(b.id) ? "true" : undefined}
                  data-flex-placed={b.type === "flexible" ? "" : undefined}>
                  <strong>{b.title}</strong>
                  <span className="sm-hours" title={fmtRange(b.start,b.end)}>{weekHours(b.start,b.end)}</span>
                  <span className="sm-hours">{b.repeat === "this-week" ? strings.repeatThisWeek : strings.repeatEveryWeek}</span>
                  <button data-no-print="" type="button" className="sm-remove" aria-label={"Remove " + b.title}
                    onClick={() => removeBlock(b.id)}>Remove</button>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <details className="sm-agenda" data-no-print="">
        <summary>{strings.outputLabel}</summary>
        <ol className="sm-list">
          {ordered.map((b) => (
            <li key={b.id} data-repeat={b.repeat ?? "every-week"}>{fmtBlock(b)} · {b.repeat === "this-week" ? strings.repeatThisWeek : strings.repeatEveryWeek}</li>
          ))}
        </ol>
      </details>
    </div>
  );

  return (
    <div data-capability="weekly-schedule-builder" data-operation="weekly-schedule-builder" data-state={toolState} data-error={errorCode ?? undefined}>
      <ToolFrame
        id="tool"
      label={strings.toolLabel}
      input={scheduleForm}
      result={result}
      options={options}
      optionsLabel="More options"
      state={toolState}
      error={errorCode}
    >
      {blocks.length > 0 ? (
        <div className="sm-export" data-no-print="">
          <button type="button" className="ss-secondary" data-action="export-png" data-shipsite-export="png"
            onClick={() => exportPng({ title, weekStart, paperSize, blocks })}>
            {strings.exportPng}
          </button>
          <button type="button" className="ss-secondary" data-action="export-ics" data-shipsite-export="ics" onClick={downloadIcs}>
            {strings.exportIcs}
          </button>
          <button type="button" className="ss-secondary" data-action="print" onClick={() => window.print()}>
            {strings.print}
          </button>
        </div>
      ) : null}
      <div className="sm-side-actions" data-no-print="">
        <span className="sm-save" data-save-state="" data-state={example || saveState === "idle" ? undefined : saveState}>
          {example ? "Sample only · your week stays separate" : saveState === "failed" ?
            <span role="alert">Not saved. Browser storage is unavailable. Export or copy your schedule before leaving this page.</span>
            : saveState === "saving" ? strings.saveSaving : saveState === "saved" ? strings.saveSaved : strings.saveOffline}
        </span>
      </div>
    </ToolFrame>
    </div>
  );
}
