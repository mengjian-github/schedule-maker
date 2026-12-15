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

// --- Tiny IndexedDB store for the local autosave -------------------------
const DB_NAME = "schedule-maker";
const STORE = "schedules";
const KEY = "current";

interface SavedSchedule {
  title: string;
  weekStart: string;
  paperSize: string;
  blocks: Block[];
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSaved(): Promise<SavedSchedule | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as SavedSchedule) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function saveSchedule(data: SavedSchedule): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(data, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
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
  data.blocks.forEach((b) => {
    const col = days.indexOf(b.day);
    if (col < 0) return;
    const x = margin + 90 + col * colW;
    const y = headH + 56 + ((b.start - range.min) / 30) * rowH;
    const bh = Math.max(24, ((b.end - b.start) / 30) * rowH - 4);
    const hit = conflicts.has(b.id);
    ctx.fillStyle = hit ? "#FCE9E7" : "#DCEFE7";
    ctx.fillRect(x, y, colW - 6, bh);
    ctx.fillStyle = hit ? "#A32121" : "#075F52";
    ctx.fillRect(x, y, 5, bh);
    ctx.fillStyle = hit ? "#721B1B" : "#17211B";
    ctx.font = "700 14px 'Public Sans', sans-serif";
    ctx.fillText(b.title.slice(0, 18), x + 12, y + 18, colW - 24);
    ctx.font = "400 12px 'Public Sans', sans-serif";
    ctx.fillText(fmtRange(b.start, b.end), x + 12, y + 34, colW - 24);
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
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [loaded, setLoaded] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load the autosaved schedule once.
  useEffect(() => {
    let alive = true;
    loadSaved().then((saved) => {
      if (!alive || !saved) return;
      setTitle(saved.title || "");
      setWeekStart(saved.weekStart || "Monday");
      setPaperSize(saved.paperSize || "A4");
      setBlocks(saved.blocks || []);
      setSaveState("saved");
      setToolState((saved.blocks?.length ?? 0) > 0 ? "success" : "idle");
      setLoaded(true);
    });
    setLoaded(true);
    return () => {
      alive = false;
    };
  }, []);

  // Autosave (debounced).
  useEffect(() => {
    if (!loaded) return;
    setSaveState("saving");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveSchedule({ title, weekStart, paperSize, blocks })
        .then(() => setSaveState("saved"))
        .catch(() => setSaveState("saved"));
    }, 400);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [title, weekStart, paperSize, blocks, loaded]);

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
  const range = useMemo(() => gridRange(blocks), [blocks]);
  const ready = form.blockTitle.trim().length > 0;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const handleAdd = useCallback(() => {
    if (!ready) {
      setStatus({ text: strings.errEmptyName, state: "error" });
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
    const day = result.block!.day;
    const dayCollisions = findCollisions(next, day).filter((c) => c.between.some((b) => b.id === result.block!.id));
    if (dayCollisions.length) {
      setStatus({ text: dayCollisions[0].reason, state: "error" });
    } else {
      setStatus({ text: result.message ?? strings.statusAdded.replace("{block}", fmtBlock(result.block!)), state: "ok" });
    }
  }, [ready, form, blocks, weekStart, strings]);

  const removeBlock = (id: string) => {
    setBlocks((b) => b.filter((x) => x.id !== id));
    setStatus(null);
    if (blocks.length <= 1) setToolState("idle");
  };

  const loadSample = () => {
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
    titleRef.current?.focus();
    setStatus({ text: strings.ready, state: "ok" });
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
    <Fields>
      <Field label={strings.blockTitle} htmlFor="sm-block-title">
        <input
          id="sm-block-title"
          data-tool-input="block-title" data-input="block_title"
          type="text"
          value={form.blockTitle}
          onChange={set("blockTitle")}
          placeholder={strings.blockTitleHint}
          ref={titleRef}
          autoComplete="off"
        />
      </Field>
      <Field label={strings.day} htmlFor="sm-day">
        <div className="sm-pair">
          <span className="ss-field-select sm-grow">
            <select id="sm-day" data-tool-input="day" data-input="day" value={form.day} onChange={set("day")}>
              {["Any day", ...days].map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </span>
          <span className="ss-field-select sm-grow">
            <label className="sr-only" htmlFor="sm-type">{strings.blockType}</label>
            <select id="sm-type" data-tool-input="block-type" data-input="block_type" value={form.blockType} onChange={set("blockType")}>
              <option value="fixed">{strings.typeFixed}</option>
              <option value="flexible">{strings.typeFlexible}</option>
            </select>
          </span>
        </div>
      </Field>
      {form.blockType === "fixed" ? (
        <Field label={`${strings.start} – ${strings.end}`} htmlFor="sm-start">
          <div className="sm-pair">
            <input id="sm-start" data-tool-input="start" data-input="start" type="text" inputMode="numeric" value={form.start}
              onChange={set("start")} placeholder={strings.timePlaceholder} />
            <input aria-label={strings.end} data-tool-input="end" data-input="end" type="text" inputMode="numeric" value={form.end}
              onChange={set("end")} placeholder="10:00" />
          </div>
        </Field>
      ) : (
        <>
          <Field label={strings.duration} htmlFor="sm-duration">
            <input id="sm-duration" data-tool-input="duration-minutes" data-input="duration_minutes" type="number" min={5} step={5}
              value={form.durationMinutes} onChange={set("durationMinutes")} placeholder="60" />
          </Field>
          <Field label={`${strings.windowStart} – ${strings.windowEnd}`} htmlFor="sm-window-start">
            <div className="sm-pair">
              <input id="sm-window-start" data-tool-input="window-start" data-input="window_start" type="text" inputMode="numeric"
                value={form.windowStart} onChange={set("windowStart")} placeholder="08:00" />
              <input aria-label={strings.windowEnd} data-tool-input="window-end" data-input="window_end" type="text" inputMode="numeric"
                value={form.windowEnd} onChange={set("windowEnd")} placeholder="18:00" />
            </div>
          </Field>
          <Field label={strings.occurrences} htmlFor="sm-occurrences">
            <input id="sm-occurrences" data-tool-input="occurrences" data-input="occurrences" type="number" min={1} max={7}
              value={form.occurrences} onChange={set("occurrences")} placeholder="1" />
          </Field>
        </>
      )}
      <Field label={strings.repeat} htmlFor="sm-repeat">
        <span className="ss-field-select sm-grow">
          <select id="sm-repeat" data-tool-input="repeat" data-input="repeat" value={form.repeat} onChange={set("repeat")}>
            <option value="every-week">{strings.repeatEveryWeek}</option>
            <option value="this-week">{strings.repeatThisWeek}</option>
          </select>
        </span>
      </Field>
      <PrimaryAction
        data-action="add-block"
        aria-disabled={!ready}
        onClick={handleAdd}
        hint={strings.addBlockHint}
      >
        {strings.addBlock}
      </PrimaryAction>
    </Fields>
  );

  const options = (
    <Fields>
      <Field label={strings.scheduleName} htmlFor="sm-title">
        <input id="sm-title" data-tool-input="schedule-title" data-input="schedule-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder={strings.scheduleNameHint} />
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
    <div data-tool-output>
      <div
        data-week-grid
        role="img"
        aria-label={strings.gridLabel}
        style={{
          display: "grid",
          gridTemplateColumns: `72px repeat(${days.length}, 1fr)`,
          gridTemplateRows: `32px repeat(${(range.max - range.min) / 30}, 26px)`,
          overflowX: "auto",
        }}
      >
        <div />
        {days.map((day) => (
          <div key={day} role="columnheader" style={{ padding: "4px 6px", fontSize: 13, fontWeight: 700 }}>
            {day.slice(0, 3)}
          </div>
        ))}
        {Array.from({ length: (range.max - range.min) / 30 + 1 }, (_, i) => range.min + i * 30)
          .filter((t) => t % 60 === 0)
          .map((t) => (
            <div key={t} style={{ gridColumn: 1, gridRow: 1 + (t - range.min) / 30 + 1, fontSize: 11, color: "var(--text-muted)", paddingRight: 6, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
              {fmtClock(t)}
            </div>
          ))}
        {blocks.map((b) => {
          const col = days.indexOf(b.day);
          if (col < 0) return null;
          const rowStart = 2 + Math.round((b.start - range.min) / 30);
          const rowEnd = 2 + Math.round((b.end - range.min) / 30);
          const hit = conflicts.has(b.id);
          return (
            <div
              key={b.id}
              data-schedule-block=""
              data-conflict={hit ? "true" : undefined}
              data-flex-placed={b.type === "flexible" ? "" : undefined}
              role="img"
              aria-label={fmtBlock(b)}
              style={{
                gridColumn: col + 2,
                gridRow: `${rowStart} / ${Math.max(rowEnd, rowStart + 1)}`,
                margin: 1,
                padding: "3px 8px",
                fontSize: 12,
                lineHeight: 1.3,
                overflow: "hidden",
              }}
            >
              <strong>{b.title}</strong>
              <br />
              <span>{fmtRange(b.start, b.end)}</span>
              <button
                type="button"
                className="sm-remove"
                aria-label={`Remove ${b.title}`}
                onClick={() => removeBlock(b.id)}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <p data-tool-status data-state={status?.state ?? "ok"} role="status" aria-live="polite" style={{ marginTop: 12, minHeight: 22 }}>
        {status?.text ?? ""}
      </p>
      {collisions.length > 0 ? (
        <section aria-labelledby="sm-overlaps-title" style={{ marginTop: 8 }}>
          <h3 id="sm-overlaps-title">{strings.overlapsTitle}</h3>
          <ul className="sm-overlaps">
            {collisions.map((reason, i) => (
              <li key={i} data-overlap-reason="">{reason}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="sm-list-title" style={{ marginTop: 14 }}>
        <h3 id="sm-list-title">{strings.outputLabel}</h3>
        <ol className="sm-list">
          {ordered.map((b) => (
            <li key={b.id}>{fmtBlock(b)}</li>
          ))}
        </ol>
      </section>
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
      {result ? (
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
        <button type="button" className="ss-quiet" data-action="load-sample" onClick={loadSample}>
          Try a sample
        </button>
        <span className="sm-save" data-save-state="" data-state={saveState === "saved" ? "saved" : saveState === "saving" ? "saving" : undefined}>
          {saveState === "saving" ? strings.saveSaving : saveState === "saved" ? strings.saveSaved : strings.saveOffline}
        </span>
      </div>
    </ToolFrame>
    </div>
  );
}
