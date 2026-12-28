"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addFixedBlock,
  addFlexibleBlock,
  daysOrder,
  findCollisions,
  firstFit,
  fmtBlock,
  fmtClock,
  fmtRange,
  parseTime,
  uid,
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

function fmtDayRange(startMin: number, endMin: number, day: string): string {
  return `${day}, ${fmtRange(startMin, endMin)}`;
}

/** Grapheme clusters, so a long English word, a CJK character or an emoji is
 * never cut in half when a title wraps. */
function graphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/** Spaces (and only spaces) are legal break points: a long English word stays
 * whole on its own line, CJK and emoji break between grapheme clusters. */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/(\s+)/).filter((t) => t.length > 0);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const candidate = cur ? cur + word : word;
    // A token wider than the cell (a very long word, or an unbroken run of CJK
  // or emoji with no spaces) is split between whole grapheme clusters, so no
  // character is ever cut in half.
  if (!cur && ctx.measureText(word).width > maxW) {
    let part = "";
    for (const cluster of graphemes(word)) {
      const next = part + cluster;
      if (part && ctx.measureText(next).width > maxW) {
        lines.push(part.trimEnd());
        part = cluster;
      } else {
        part = next;
      }
    }
    cur = part;
    continue;
  }
  if (!cur || ctx.measureText(candidate.trimEnd()).width <= maxW) {
      cur = candidate;
      continue;
    }
    lines.push(cur.trimEnd());
    cur = word.replace(/^\s+/, "");
  }
  if (cur.trim()) lines.push(cur.trimEnd());
  return lines;
}

/** Wrap into at most `maxLines` lines. `fits` is false when the title does not
 * fit in full — the caller then falls back to a smaller font, then to a
 * numbered key with the complete title listed under the exported picture. */
function fitTitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  lineH: number,
  maxLines: number,
): { shown: string[]; fits: boolean } {
  if (maxLines <= 0) return { shown: [], fits: false };
  const lines = wrapLines(ctx, text, maxW);
  if (lines.length <= maxLines) return { shown: lines, fits: true };
  const shown = lines.slice(0, maxLines);
  const last = shown[shown.length - 1];
  // Ellipsis on a whole grapheme cluster, never mid-emoji or mid-character.
  const clusters = graphemes(last);
  while (clusters.length && ctx.measureText(clusters.join("") + "…").width > maxW) clusters.pop();
  shown[shown.length - 1] = clusters.join("").replace(/\s+$/, "") + "…";
  return { shown, fits: false };
}

/** Append `(n)` to the last drawn line when it fits; otherwise give it a line
 * of its own so the title text is never clipped by the key. */
function withKey(shown: string[], key: string, ctx: CanvasRenderingContext2D, maxW: number): string[] {
  if (!shown.length || !key) return shown;
  const out = [...shown];
  const last = out.length - 1;
  const tail = ` (${key})`;
  if (ctx.measureText(out[last] + tail).width <= maxW) {
    out[last] = out[last] + tail;
    return out;
  }
  if (ctx.measureText(tail.trim()).width <= maxW) out.push(tail.trim());
  return out;
}

function exportPng(data: SavedSchedule) {
  const [w, baseH] = CANVAS_BY_PAPER[data.paperSize] ?? CANVAS_BY_PAPER.A4;
  const days = daysOrder(data.weekStart);
  const range = gridRange(data.blocks);
  const margin = 72;
  const headH = 120;
  const rowH = Math.max(28, Math.min(44, Math.floor((baseH - headH - margin * 2) / Math.max(1, (range.max - range.min) / 30))));
  const colW = (w - margin * 2 - 90) / days.length;
  const overflow: { key: string; text: string; when: string }[] = [];

  // The grid is drawn from scratch whenever the canvas grows to hold the
  // numbered key list, so the picture is always complete. Both passes write
  // the same `overflow` rows, so a key already recorded is not added twice.
  const draw = (ctx: CanvasRenderingContext2D, h: number) => {
  const inOverflow = new Set(overflow.map((o) => o.key));
  overflow.length = 0;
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
  // Blocks, numbered in draw order across every column (top-to-bottom, Monday
  // first) so two entries side by side in time always carry distinct numbers.
  const conflicts = conflictIds(data.blocks);
  const sorted = [...data.blocks].sort(
    (a, b) => a.start - b.start || days.indexOf(a.day) - days.indexOf(b.day) || a.end - b.end,
  );
  sorted.forEach((b, idx) => {
    const key = String(idx + 1);
    const col = days.indexOf(b.day);
    if (col < 0) return;
    const x = margin + 90 + col * colW;
    // Placed on the real time axis: one 30-minute row is `rowH` pixels for the
    // grid, the hour labels and the colour blocks alike, so a 15-minute block
    // is exactly half a row and two back-to-back blocks touch without one
    // pushing the other off its slot.
    const y = headH + 56 + ((b.start - range.min) / 30) * rowH;
    const bh = (b.end - b.start) * (rowH / 30);
    const hit = conflicts.has(b.id);
    ctx.fillStyle = hit ? "#FCE9E7" : "#DCEFE7";
    ctx.fillRect(x, y, colW - 6, bh);
    const railW = 3;
    const padX = 7;
    const innerW = colW - 6 - padX * 2;

    const when = fmtDayRange(b.start, b.end, b.day);
    const timeText = fmtRange(b.start, b.end);

    // A short cell (a 15-minute slot is only a fraction of a 30-minute row)
    // holds one centred line: "[n] 9:15 AM–9:30 AM" — the unique number and
    // the complete time range, measured against the real cell width. The
    // number alone survives when even that does not fit; the full title is
    // always in the list below.
    const centeredLine = (px: number, prefix: string) => {
      ctx.font = `400 ${px}px 'Public Sans', sans-serif`;
      const numW = prefix.length ? ctx.measureText(prefix).width : 0;
      const full = `${prefix}${timeText}`;
      if (numW && ctx.measureText(full).width <= innerW) {
        return { line: full, fits: true };
      }
      if (numW && numW <= innerW) return { line: prefix.trimEnd(), fits: false };
      return { line: "", fits: false };
    };
    const startLine = centeredLine(12, `[${key}] `);
    const timeOneLineH = 18;
    const titleTop = y + 4;
    const titleBoxH = Math.max(0, bh - 8 - timeOneLineH);
    const titleLineH = 14;
    const maxTitleLines = Math.max(0, Math.floor(titleBoxH / titleLineH));

    // Fit the title by measuring the real font, not by slicing characters.
    let titleFontPx = 14;
    const fit = (px: number) => {
      ctx.font = `700 ${px}px 'Public Sans', sans-serif`;
      return fitTitle(ctx, b.title, innerW, px + 2, maxTitleLines);
    };
    let lines = fit(titleFontPx);
    while (!lines.fits && titleFontPx > 10 && maxTitleLines > 0) {
      titleFontPx -= 1;
      lines = fit(titleFontPx);
    }

    // The title does not fit even at the smallest font (or the cell is too
    // short for any title line): it is listed in full under the picture, keyed
    // by the number drawn on the block — a zero-title-line cell still draws
    // its unique number.
    if (!lines.fits && !inOverflow.has(key)) {
      overflow.push({ key, text: b.title, when });
    }
    if (!lines.fits) lines = { shown: [], fits: false };

    // The title takes the whole cell when it fits; otherwise the cell holds one
    // centred line (the unique number and the complete time range) and the
    // title is listed in full below. Nothing is ever pushed down or truncated
    // into the next slot.
    if (lines.shown.length) {
      ctx.fillStyle = hit ? "#721B1B" : "#17211B";
      ctx.font = `700 ${titleFontPx}px 'Public Sans', sans-serif`;
      lines.shown.forEach((line, i) => ctx.fillText(line, x + padX, titleTop + titleLineH * (i + 1) - 3));
      // The complete time still gets its own line in the bottom allowance
      // (timeOneLineH) so a full title never hides the start and end times.
      ctx.fillStyle = hit ? "#721B1B" : "#3E4B44";
      ctx.font = "400 12px 'Public Sans', sans-serif";
      ctx.fillText(timeText, x + padX, y + bh - 5, innerW);
    } else {
      // Number + complete time range, vertically centred in the cell.
      ctx.fillStyle = hit ? "#721B1B" : "#3E4B44";
      ctx.font = "400 12px 'Public Sans', sans-serif";
      if (startLine.line) {
        const lineW = ctx.measureText(startLine.line).width;
        ctx.fillText(startLine.line, x + padX + Math.max(0, (innerW - lineW) / 2), y + bh / 2 + 4);
      }
    }

    // The conflict rail last, so it never sits under a letter.
    ctx.fillStyle = hit ? "#A32121" : "#075F52";
    ctx.fillRect(x, y, railW, bh);
  });
  };

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = baseH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  // The grid is drawn from scratch each time the canvas grows (the numbered
  // list can push it past the page size), so a pass that clears the page must
  // still leave the day header band intact.
  const drawH = (height: number) => draw(ctx, height);
  drawH(baseH);

  // Every numbered block that could not carry its full title is listed below
  // the picture with its number, weekday, times and complete title; the list
  // wraps to the measured page width and the canvas grows to fit all of it.
  if (overflow.length) {
    const footTop = headH + 56 + ((range.max - range.min) / 30) * rowH + 30;
    const footLineH = 22;
    const listW = w - margin * 2;
    ctx.font = "400 14px 'Public Sans', sans-serif";
    const listLines: string[] = [];
    overflow.forEach((item) => {
      const full = `${item.key}. ${item.when} · ${item.text}`;
      const words = full.split(" ");
      let line = "";
      words.forEach((word) => {
        const next = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(next).width > listW) {
          listLines.push(line);
          line = word;
        } else {
          line = next;
        }
      });
      if (line) listLines.push(line);
    });
    const need = footTop + 44 + listLines.length * footLineH + 40;
    if (need > baseH) {
      canvas.height = Math.ceil(need);
      drawH(canvas.height);
    }
    ctx.fillStyle = "#075F52";
    ctx.font = "700 16px 'Public Sans', sans-serif";
    ctx.fillText("Full titles for the numbered blocks", margin, footTop + 16);
    ctx.fillStyle = "#17211B";
    ctx.font = "400 14px 'Public Sans', sans-serif";
    listLines.forEach((line, i) => ctx.fillText(line, margin, footTop + 44 + i * footLineH));
  }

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
  /** The block the sample week starts with; the tool never prefills it
   * without the visitor pressing Try a sample. */
  sampleBlock?: Block;
  /** Plain-language summary of the sample week's output. */
  sampleReport?: { title: string; line1: string; line2: string };
}

type Status = { text: string; state: "ok" | "error" } | null;

// The example a visitor can try before giving their own input. It is a real
// block of the engine, so Try a sample shows the same output the tool returns
// for their own blocks — and it is never prefilled: it loads only on the press.
const SAMPLE_BLOCK: Block = {
  id: "sample-week",
  title: "Biology",
  day: "Monday",
  type: "fixed",
  start: 540, // 9:00 AM
  end: 615, // 10:15 AM
  repeat: "every-week",
};
const SAMPLE_REPORT = {
  title: "Sample week",
  line1: "Biology · Monday · 9:00–10:15 AM · Every week",
  line2: "1 block in the sample week — a fixed class placed in its own labelled row, outside your schedule.",
};

const HOUR_PX = 56;
const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type DayKey = (typeof DAY_KEYS)[number];
const DAY_NAMES: Record<DayKey, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday",
  fri: "Friday", sat: "Saturday", sun: "Sunday",
};

export default function ScheduleTool({
  strings,
  sampleBlock = SAMPLE_BLOCK,
  sampleReport = SAMPLE_REPORT,
}: ScheduleToolProps) {
  const [title, setTitle] = useState("");
  const [paperSize, setPaperSize] = useState("Letter");
  const [palette, setPalette] = useState("class");
  const [weekend, setWeekend] = useState("shown");
  const [dayStart, setDayStart] = useState("7");
  const [dayEnd, setDayEnd] = useState("22");
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [form, setForm] = useState({
    name: "",
    kindType: "class",
    mode: "fixed",
    start: "9:00 AM",
    end: "10:30 AM",
    length: "60",
  });
  const [selectedDays, setSelectedDays] = useState<DayKey[]>([]);
  const [history, setHistory] = useState<Block[][]>([]);
  const [status, setStatus] = useState<Status>(null);
  const [toolState, setToolState] = useState<"idle" | "working" | "success" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [savedExists, setSavedExists] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [sampleOpen, setSampleOpen] = useState(false);
  const [example, setExample] = useState<{
    saved: { title: string; paperSize: string; blocks: Block[] };
    form: typeof form;
    days: DayKey[];
  } | null>(null);
  const [narrow, setNarrow] = useState(false);
  const readFailed = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const savedRef = useRef<SavedSchedule | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const reveal = useCallback(() => requestAnimationFrame(() => {
    const node = resultRef.current;
    if (node && node.getBoundingClientRect().top > window.innerHeight * .55) node.scrollIntoView({ block: "start" });
  }), []);

  // The grid compresses on a phone: hour labels fold, blocks shrink.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 720px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // Load the autosaved week once. The sample never comes back from storage.
  useEffect(() => {
    let alive = true;
    loadSaved().then((saved) => {
      if (!alive) return;
      if (!saved) { setLoaded(true); return; }
      savedRef.current = saved;
      setTitle(saved.title || "");
      setPaperSize(saved.paperSize || "Letter");
      const own = (saved.blocks || []).filter((b) => b.id !== SAMPLE_BLOCK.id);
      setSavedExists(own.length > 0);
      setBlocks(own);
      if (own.length > 0) setSaveState("saved");
      setToolState(own.length > 0 ? "success" : "idle");
      setLoaded(true);
    }).catch(() => {
      if (!alive) return;
      // A read error is not an empty schedule: autosave stays off so a
      // temporary failure cannot erase the saved week.
      readFailed.current = true;
      setSaveState("failed");
      setLoaded(true);
    });
    return () => { alive = false; };
  }, []);

  // Autosave (debounced), paused while the sample is on the grid.
  useEffect(() => {
    if (!loaded || sampleOpen || readFailed.current) return;
    let active = true;
    setSaveState("saving");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveSchedule({ title, weekStart: "Monday", paperSize, blocks, savedAt: Date.now() })
        .then(() => { if (active) setSaveState("saved"); })
        .catch(() => { if (active) setSaveState("failed"); });
    }, 400);
    return () => {
      active = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [title, paperSize, blocks, loaded, sampleOpen]);

  const conflicts = useMemo(() => conflictIds(blocks), [blocks]);
  const visibleDays = useMemo(
    () => DAY_KEYS.filter((k) => weekend === "shown" || (k !== "sat" && k !== "sun")),
    [weekend],
  );
  const startH = parseInt(dayStart, 10) || 7;
  const endH = parseInt(dayEnd, 10) || 22;
  const hours = Math.max(1, endH - startH);
  const gridH = hours * HOUR_PX;

  const hasName = form.name.trim().length > 0;
  const ready = hasName && selectedDays.length > 0;
  const primaryLabel = !hasName
    ? strings.notReadyName
    : !selectedDays.length
      ? strings.notReadyDays
      : form.mode === "flexible" ? strings.addFlexible : strings.addFixed;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (toolState === "error") {
      setStatus(null);
      setToolState(blocks.length ? "success" : "idle");
      setErrorCode(undefined);
    }
  };

  // A day chip never deselects the last selected day: the form never wakes up
  // with nowhere to put the block.
  const toggleDay = (k: DayKey) =>
    setSelectedDays((sel) =>
      sel.includes(k) ? (sel.length > 1 ? sel.filter((x) => x !== k) : sel) : [...sel, k]);

  const fail = (text: string, code: string) => {
    setStatus({ text, state: "error" });
    setErrorCode(code);
    window.setTimeout(() => setToolState("error"), 0);
  };

  const commit = (next: Block[], batch: Block[], text: string, state: "ok" | "error") => {
    setBlocks(next);
    setHistory((h) => [...h, batch]);
    setStatus({ text, state });
    setErrorCode(undefined);
    window.setTimeout(() => setToolState("success"), 0);
    reveal();
  };

  const handleAdd = useCallback(() => {
    if (!loaded) {
      fail(strings.loadingHint, "loading");
      return;
    }
    if (!hasName) {
      fail(strings.errEmptyName, "missing-name");
      nameRef.current?.focus();
      return;
    }
    if (!selectedDays.length) {
      fail(strings.errNoDays, "missing-days");
      return;
    }
    setToolState("working");
    const name = form.name.trim();
    const ordered = DAY_KEYS.filter((k) => selectedDays.includes(k));
    const dayList = ordered.map((k) => DAY_NAMES[k].slice(0, 3)).join(", ");

    if (form.mode === "fixed") {
      const s = parseTime(form.start);
      const e = parseTime(form.end);
      if (s === null || e === null) { fail(strings.errBadTime, "bad-time"); return; }
      if (e <= s) { fail(strings.errEndBeforeStart, "end-before-start"); return; }
      const batch: Block[] = ordered.map((k) => ({
        id: uid(), title: name, day: DAY_NAMES[k], type: "fixed",
        start: s, end: e, repeat: "every-week",
        kind: form.kindType as Block["kind"],
      }));
      const next = [...blocks, ...batch];
      const clash = findCollisions(next, batch[0].day)
        .filter((c) => c.between.some((b) => b.id === batch[0].id))
        .map((c) => c.reason)[0];
      commit(next, batch, clash ?? `${name} added ${fmtRange(s, e)} on ${dayList} · Saved on this device`, clash ? "error" : "ok");
      return;
    }

    // Flexible: find the earliest slot that fits, on each selected day.
    const len = Math.min(480, Math.max(5, parseInt(form.length, 10) || 60));
    const ws = parseTime(form.start);
    const we = parseTime(form.end);
    if (ws === null || we === null) { fail(strings.errBadTime, "bad-time"); return; }
    if (we <= ws) { fail(strings.errEndBeforeStart, "end-before-start"); return; }
    const batch: Block[] = [];
    let occupied = blocks;
    for (const k of ordered) {
      const fit = firstFit(occupied, { day: DAY_NAMES[k], duration: len, windowStart: ws, windowEnd: we, occurrences: 1 });
      if (fit.placed && fit.placed.length) {
        const p = fit.placed[0];
        const block: Block = {
          id: uid(), title: name, day: DAY_NAMES[k], type: "flexible",
          start: p.start, end: p.end, repeat: "every-week", kind: "flexible",
        };
        batch.push(block);
        occupied = [...occupied, block];
      }
    }
    if (!batch.length) {
      const day = DAY_NAMES[ordered[0]];
      fail(`No free ${len}-min slot between ${fmtClock(ws)} and ${fmtClock(we)} on ${day} — widen the window or shorten the item`, "no-fit");
      return;
    }
    const first = batch[0];
    const text = batch.length > 1
      ? `${name} placed on ${dayList}: ${batch.map((b) => `${b.day.slice(0, 3)} ${fmtRange(b.start, b.end)}`).join(", ")} · Saved on this device`
      : `${name} placed ${first.day} ${fmtRange(first.start, first.end)} · Saved on this device`;
    commit([...blocks, ...batch], batch, text, "ok");
  }, [ready, hasName, form, blocks, selectedDays, strings, loaded, reveal]);

  const undo = () => {
    if (!history.length) return;
    const last = history[history.length - 1];
    const ids = new Set(last.map((b) => b.id));
    setBlocks((b) => b.filter((x) => !ids.has(x.id)));
    setHistory((h) => h.slice(0, -1));
    if (sampleOpen && last.some((b) => b.id === sampleBlock.id)) setSampleOpen(false);
    setStatus({ text: strings.undoDone.replace("{names}", last.map((b) => b.title).join(", ")), state: "ok" });
    if (blocks.length - last.length === 0) setToolState("idle");
  };

  const removeBlock = (id: string) => {
    setBlocks((b) => b.filter((x) => x.id !== id));
    setStatus({ text: strings.removedOne, state: "ok" });
    if (blocks.length <= 1) setToolState("idle");
  };

  const restoreSaved = () => {
    const saved = savedRef.current;
    if (!saved) return;
    const own = (saved.blocks || []).filter((b) => b.id !== SAMPLE_BLOCK.id);
    setTitle(saved.title || "");
    setPaperSize(saved.paperSize || "Letter");
    setBlocks(own);
    setSavedExists(false);
    setToolState(own.length ? "success" : "idle");
    setStatus({ text: strings.restored, state: "ok" });
  };

  // Idempotent: pressing Try a sample again keeps the sample and re-shows
  // what it shows; it never wipes the visitor's own week.
  const loadSample = () => {
    if (sampleOpen) {
      setStatus({ text: sampleReport.line1, state: "ok" });
      setToolState("success");
      reveal();
      return;
    }
    setExample({
      saved: { title, paperSize, blocks: blocks.filter((b) => b.id !== SAMPLE_BLOCK.id) },
      form,
      days: selectedDays,
    });
    track("template_load", { template_id: "sample-week", page: typeof location !== "undefined" ? location.pathname : "/" });
    setTitle("Sample week");
    setBlocks((b) => b.filter((x) => x.id !== SAMPLE_BLOCK.id).concat(sampleBlock));
    setSampleOpen(true);
    setErrorCode(undefined);
    setToolState("success");
    setForm((f) => ({ ...f, name: "Biology", kindType: "class", mode: "fixed", start: "9:00 AM", end: "10:15 AM", length: "60" }));
    setSelectedDays(["mon"]);
    setStatus({ text: sampleReport.line1, state: "ok" });
    reveal();
  };

  const exitSample = () => {
    if (!example) return;
    const saved = example.saved;
    setTitle(saved.title);
    setPaperSize(saved.paperSize);
    setBlocks(saved.blocks);
    setForm(example.form);
    setSelectedDays(example.days);
    setToolState(saved.blocks.length ? "success" : "idle");
    setStatus(null);
    setErrorCode(undefined);
    setExample(null);
    setSampleOpen(false);
  };

  const doPng = () => {
    exportPng({ title, weekStart: "Monday", paperSize, blocks });
    setStatus({ text: strings.exportedPng, state: "ok" });
  };

  const doIcs = () => {
    import("@/lib/schedule-engine").then(({ buildIcs }) => {
      const blob = new Blob([buildIcs(title || "My week", blocks)], { type: "text/calendar" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(title || "my-week").replace(/[^\w-]+/g, "-").toLowerCase()}.ics`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setStatus({ text: strings.exportedIcs, state: "ok" });
    });
  };

  const input = (
    <>
      <Fields className="wk-form" columns={3}>
        <Field className="wk-name" label={strings.blockName} htmlFor="block_name">
          <input
            id="block_name" name="block-name" data-tool-input="block-name" ref={nameRef}
            value={form.name} onChange={set("name")} placeholder={strings.blockNamePh} autoComplete="off"
          />
        </Field>
        <Field label={strings.typeLabel} htmlFor="block_type">
          <select id="block_type" data-tool-input="block-type" value={form.kindType} onChange={set("kindType")}>
            <option value="class">{strings.kindClass}</option>
            <option value="shift">{strings.kindShift}</option>
            <option value="routine">{strings.kindRoutine}</option>
          </select>
        </Field>
        <Field label={strings.modeLabel} htmlFor="block_mode">
          <select id="block_mode" data-tool-input="block-mode" value={form.mode} onChange={set("mode")}>
            <option value="fixed">{strings.modeFixed}</option>
            <option value="flexible">{strings.modeFlexible}</option>
          </select>
        </Field>
      </Fields>
      <Fields className="wk-daysrow">
        <Field label={strings.daysLabel}>
          <div className="wk-days" role="group" aria-label={strings.daysLabel} data-tool-input="block-days">
            {DAY_KEYS.map((k) => (
              <button
                type="button" key={k} className="wk-day" data-day={k}
                aria-pressed={selectedDays.includes(k)}
                onClick={() => toggleDay(k)}
              >
                {DAY_NAMES[k].slice(0, 3)}
              </button>
            ))}
          </div>
        </Field>
        <Field label={form.mode === "fixed" ? strings.startsLabel : strings.windowLabel} htmlFor="start_time">
          <input
            id="start_time" name="start-time" data-tool-input="start-time" className="wk-time"
            value={form.start} onChange={set("start")} placeholder="9:00 AM" autoComplete="off"
          />
        </Field>
        <Field label={form.mode === "fixed" ? strings.endsLabel : strings.windowEndLabel} htmlFor="end_time">
          <input
            id="end_time" name="end-time" data-tool-input="end-time" className="wk-time"
            value={form.end} onChange={set("end")} placeholder="10:30 AM" autoComplete="off"
          />
        </Field>
        <Field label={strings.lengthLabel} htmlFor="flexible_length" className="wk-len">
          <input
            id="flexible_length" name="flexible-length" data-tool-input="flexible-length"
            type="number" min={5} max={480} step={5} value={form.length}
            onChange={set("length")} inputMode="numeric"
          />
        </Field>
      </Fields>
      <PrimaryAction
        className="wk-go"
        data-primary=""
        data-action="add-block"
        aria-disabled={!ready || undefined}
        onClick={handleAdd}
      >
        {primaryLabel}
      </PrimaryAction>
    </>
  );

  const result = (
    <div className="wk-results" ref={resultRef}>
      <div className="wk-scroll" data-short={narrow ? "true" : undefined} tabIndex={0} role="region" aria-label="Weekly schedule grid">
        <div
          className="wk-grid"
          data-blocks={blocks.length}
          style={{ gridTemplateColumns: `3.5rem repeat(${visibleDays.length}, minmax(0, 1fr))` }}
        >
          <div className="wk-axishead" aria-hidden="true" />
          {visibleDays.map((k) => (
            <div className="wk-dayhead" key={k} data-day-head={k}>{DAY_NAMES[k].slice(0, 3)}</div>
          ))}
          <div className="wk-axis" style={{ height: gridH }} aria-hidden="true">
            {Array.from({ length: hours + 1 }, (_, i) => (
              <span key={i} className="wk-hour" style={{ top: i * HOUR_PX }}>{fmtClock((startH + i) * 60)}</span>
            ))}
          </div>
          {visibleDays.map((k) => (
            <div className="wk-col" key={k} data-col={k} style={{ height: gridH }}>
              {blocks.filter((b) => b.day === DAY_NAMES[k]).map((b) => {
                const flag = conflicts.has(b.id);
                const top = ((b.start - startH * 60) / 60) * HOUR_PX;
                const h = Math.max(22, ((b.end - b.start) / 60) * HOUR_PX - 2);
                return (
                  <div
                    className="wk-block" key={b.id}
                    data-block="" data-kind={(b as { kind?: string }).kind ?? "routine"}
                    data-day={b.day} data-slot={fmtRange(b.start, b.end)}
                    {...(flag ? { "data-flag": "overlap" } : {})}
                    style={{ top, height: h }}
                  >
                    <span className="wk-bt">{b.title}</span>
                    <span className="wk-bw">{fmtRange(b.start, b.end)}</span>
                    <button
                      type="button" className="wk-bx" data-action="remove-block"
                      aria-label={`${strings.removeBlock}: ${b.title}, ${b.day}`}
                      onClick={() => removeBlock(b.id)}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {blocks.length === 0 ? (
          <p className="wk-empty" data-state="empty">{strings.emptyHint}</p>
        ) : null}
      </div>
      <p
        className="wk-status" data-tool-status=""
        role="status" aria-live="polite"
        data-state={status ? status.state : "idle"}
      >
        {status ? status.text : strings.statusIdle}
      </p>
      <div className="wk-line" data-no-print="">
        <button type="button" className="ss-secondary" data-action="undo" onClick={undo} disabled={history.length === 0}>
          {strings.undo}
        </button>
        {sampleOpen ? (
          <button type="button" className="ss-secondary" data-action="exit-sample" onClick={exitSample}>
            {strings.exitSample}
          </button>
        ) : !example && savedExists && blocks.length === 0 ? (
          <button type="button" className="ss-secondary" data-action="restore" onClick={restoreSaved}>
            {strings.restore}
          </button>
        ) : null}
        {!sampleOpen ? (
          <button type="button" className="ss-secondary ss-linkish" data-shipsite-sample="" data-shipsite-example="" onClick={loadSample}>
            {strings.sample}
          </button>
        ) : null}
      </div>
      {blocks.length > 0 ? (
        <div className="wk-exportwrap" data-no-print="">
          <button type="button" className="ss-secondary" data-action="export-png" data-export="png" data-shipsite-export="png" onClick={doPng}>
            {strings.exportPng}
          </button>
          <button type="button" className="ss-secondary" data-action="export-ics" data-export="ics" data-shipsite-export="ics" onClick={doIcs}>
            {strings.exportIcs}
          </button>
          <button type="button" className="ss-secondary" data-action="print" onClick={() => window.print()}>
            {strings.print}
          </button>
          <span className="wk-save" data-save-state={sampleOpen ? "" : saveState}>
            {sampleOpen
              ? strings.sampleNote
              : saveState === "failed"
                ? <span role="alert">{strings.saveFailed}</span>
                : saveState === "saving" ? strings.saveSaving : strings.saveSaved}
          </span>
        </div>
      ) : null}
    </div>
  );

  const options = (
    <Fields className="wk-more">
      <Field label={strings.scheduleTitle} htmlFor="schedule_title">
        <input id="schedule_title" data-tool-input="schedule-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={strings.scheduleTitlePh} />
      </Field>
      <Field label={strings.paperLabel} htmlFor="paper">
        <select id="paper" data-tool-input="paper" value={paperSize} onChange={(e) => setPaperSize(e.target.value)}>
          <option value="Letter">{strings.paperLetter}</option>
          <option value="A4">{strings.paperA4}</option>
        </select>
      </Field>
      <Field label={strings.colourLabel} htmlFor="color">
        <select id="color" data-tool-input="color" value={palette} onChange={(e) => setPalette(e.target.value)}>
          <option value="class">{strings.colourClass}</option>
          <option value="shift">{strings.colourShift}</option>
          <option value="routine">{strings.colourRoutine}</option>
          <option value="mint">{strings.colourMint}</option>
        </select>
      </Field>
      <Field label={strings.weekendLabel} htmlFor="weekend">
        <select id="weekend" data-tool-input="weekend" value={weekend} onChange={(e) => setWeekend(e.target.value)}>
          <option value="shown">{strings.weekendShown}</option>
          <option value="hidden">{strings.weekendHidden}</option>
        </select>
      </Field>
      <Field label={strings.dayStartLabel} htmlFor="day-start">
        <select id="day-start" data-tool-input="day-start" value={dayStart} onChange={(e) => setDayStart(e.target.value)}>
          {[5, 6, 7, 8, 9].map((h) => <option key={h} value={String(h)}>{fmtClock(h * 60)}</option>)}
        </select>
      </Field>
      <Field label={strings.dayEndLabel} htmlFor="day-end">
        <select id="day-end" data-tool-input="day-end" value={dayEnd} onChange={(e) => setDayEnd(e.target.value)}>
          {[17, 18, 20, 22, 23].map((h) => <option key={h} value={String(h)}>{fmtClock(h * 60)}</option>)}
        </select>
      </Field>
    </Fields>
  );

  return (
    <div
      data-capability="weekly-grid"
      data-operation="build-week"
      data-state={toolState}
      data-error={errorCode ?? undefined}
      data-palette={palette}
    >
      <ToolFrame
        id="tool"
        label={strings.toolLabel}
        input={input}
        result={result}
        options={options}
        optionsLabel={strings.moreOptions}
        state={toolState}
        error={errorCode}
      />
    </div>
  );
}
