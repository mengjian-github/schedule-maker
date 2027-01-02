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
  parseTime,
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

function weekHours(start: number, end: number) {
  const from = fmtClock(start);
  const until = fmtClock(end);
  return (from.slice(-2) === until.slice(-2) ? from.slice(0, -3) : from) + "–" + until;
}

export default function ScheduleTool({
  strings,
  sampleBlock = SAMPLE_BLOCK,
  sampleReport = SAMPLE_REPORT,
}: ScheduleToolProps) {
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
  const [toolState, setToolState] = useState<"idle" | "working" | "success" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [loaded, setLoaded] = useState(false);
  const readFailed = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const startRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const windowStartRef = useRef<HTMLInputElement>(null);
  const windowEndRef = useRef<HTMLInputElement>(null);
  const timeRefs = { start: startRef, end: endRef, windowStart: windowStartRef, windowEnd: windowEndRef };
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [example, setExample] = useState<{ saved: SavedSchedule; draft: typeof form } | null>(null);
  const [sampleOpen, setSampleOpen] = useState(false);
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
      // A saved week is the visitor's own, never the sample: drop the
      // example row a previous visit may have stored, so the grid that
      // opens is always the one they saved.
      setBlocks((saved.blocks || []).filter((b) => b.id !== sampleBlock.id));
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
    if (!loaded) {
      // Autosave is still loading. Never swallow the click: say so.
      setToolState("error");
      setErrorCode("loading");
      setStatus({ text: strings.loadingHint, state: "error" });
      return;
    }
    if (!ready) {
      setToolState("error");
      setErrorCode("missing-name");
      // The status line carries the message too: on mobile the helper under
      // the title field is the only cue otherwise, and a state change with no
      // words reads as a broken tap.
      setStatus({ text: strings.errEmptyName, state: "error" });
      titleRef.current?.focus();
      return;
    }
    // Check the time boxes the current time type uses before any run starts,
    // so an entry a phone keyboard produced (9.00, 0900, 9) is accepted and a
    // time that is not one is refused with the name of the box to fix.
    const timeFields = form.blockType === "fixed" ? (["start", "end"] as const) : (["windowStart", "windowEnd"] as const);
    for (const key of timeFields) {
      if (parseTime(form[key]) === null) {
        setToolState("error");
        setErrorCode("bad-time");
        setStatus({ text: strings.errBadTimeField.replace("{field}", strings[key]), state: "error" });
        timeRefs[key].current?.focus();
        return;
      }
    }
    // The measurement kit reads a run off the tool's data-state: it opens on
    // "working" and closes on the state the run settles in, so this local
    // calculation still reports the task it performed.
    setToolState("working");
    const values: FormValues = {
      blockTitle: form.blockTitle,
      day: form.day === "Any day" && form.blockType === "fixed" ? "Monday" : form.day,
      blockType: form.blockType,
      start: form.start,
      end: form.end,
      durationMinutes: Math.max(5, parseInt(form.durationMinutes, 10) || 60),
      windowStart: form.windowStart,
      windowEnd: form.windowEnd,
      occurrences: Number(form.occurrences),
      repeat: form.repeat as "every-week" | "this-week",
    };
    const result =
      values.blockType === "flexible" ? addFlexibleBlock(blocks, values, weekStart) : addFixedBlock(blocks, values, weekStart);
    if (!result.ok) {
      setStatus({ text: result.message ?? strings.errBadTime, state: "error" });
      setErrorCode(result.errorCode ?? "bad-input");
      window.setTimeout(() => setToolState("error"), 0);
      return;
    }
    const next = [...blocks, ...(result.additions ?? [result.block!])];
    setBlocks(next);
    setErrorCode(undefined);
    window.setTimeout(() => setToolState("success"), 0);
    reveal();
    const day = result.block!.day;
    const dayCollisions = findCollisions(next, day).filter((c) => c.between.some((b) => b.id === result.block!.id));
    if (dayCollisions.length) {
      setStatus({ text: dayCollisions[0].reason, state: "error" });
    } else {
      setStatus({ text: result.message ?? strings.statusAdded.replace("{block}", fmtBlock(result.block!)), state: "ok" });
    }
  }, [ready, form, blocks, weekStart, strings, loaded, reveal]);

  // The how-it-works copy says “Add Break on Monday from 10:30 to 11:00” and
  // visitors click that sentence expecting an action. This button gives them a
  // real control in the tool, reusing the same engine call and status flow as
  // the form's Add button — no separate implementation.
  const addBreakExample = useCallback(() => {
    if (!loaded) {
      setToolState("error");
      setErrorCode("loading");
      setStatus({ text: strings.loadingHint, state: "error" });
      return;
    }
    const values: FormValues = {
      blockTitle: "Break",
      day: "Monday",
      blockType: "fixed",
      start: "10:30",
      end: "11:00",
      durationMinutes: 30,
      windowStart: form.windowStart,
      windowEnd: form.windowEnd,
      occurrences: 1,
      repeat: "every-week",
    };
    setToolState("working");
    const result = addFixedBlock(blocks, values, weekStart);
    if (!result.ok) {
      setStatus({ text: result.message ?? strings.errBadTime, state: "error" });
      setErrorCode(result.errorCode ?? "bad-input");
      window.setTimeout(() => setToolState("error"), 0);
      return;
    }
    const next = [...blocks, result.block!];
    setBlocks(next);
    setErrorCode(undefined);
    window.setTimeout(() => setToolState("success"), 0);
    reveal();
    const dayCollisions = findCollisions(next, "Monday").filter((c) =>
      c.between.some((b) => b.id === result.block!.id),
    );
    setStatus(
      dayCollisions.length
        ? { text: dayCollisions[0].reason, state: "error" }
        : { text: result.message ?? strings.statusAdded.replace("{block}", fmtBlock(result.block!)), state: "ok" },
    );
  }, [blocks, weekStart, strings, loaded, reveal, form.windowStart, form.windowEnd]);

  const removeBlock = (id: string) => {
    setBlocks((b) => b.filter((x) => x.id !== id));
    setStatus(null);
    if (blocks.length <= 1) setToolState("idle");
  };

  const exitSample = () => {
    if (!example) return;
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
    setSampleOpen(false);
  };

  // Idempotent: clicking the sample button while the sample is already
  // loaded keeps it loaded (never toggles it off) and re-shows the report.
  const loadSample = () => {
    if (sampleOpen) {
      setStatus({ text: sampleReport.line1, state: "ok" });
      setToolState("success");
      reveal();
      return;
    }
    setExample({ saved: { title, weekStart, paperSize, blocks }, draft: form });
    track("template_load", { template_id: "sample-week", page: typeof location !== "undefined" ? location.pathname : "/" });
    setTitle("Sample week");
    // The example sits in its own row of the grid, labelled, next to the
    // week the visitor is building — never counted as one of their rows.
    setBlocks((b) => b.filter((x) => x.id !== sampleBlock.id).concat(sampleBlock));
    setSampleOpen(true);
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
    setStatus({ text: sampleReport.line1, state: "ok" });
    reveal();
  };

  const downloadIcs = () => {
    import("@/lib/schedule-engine").then(({ buildIcs }) => {
      const blob = new Blob([buildIcs(title || "My week", blocks, weekStart)], { type: "text/calendar" });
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
            <input id="sm-start" ref={startRef} data-tool-input="start" data-input="start" type="text" inputMode="numeric" value={form.start}
              onChange={set("start")} placeholder={strings.timePlaceholder} aria-describedby="sm-start-hint" />
            <p id="sm-start-hint" className="ss-hint">{strings.timeFormatHint}</p>
          </Field>
          <Field label={strings.end} htmlFor="sm-end">
            <input id="sm-end" ref={endRef} aria-label={strings.end} data-tool-input="end" data-input="end" type="text" inputMode="numeric" value={form.end}
              onChange={set("end")} placeholder="10:00" aria-describedby="sm-end-hint" />
            <p id="sm-end-hint" className="ss-hint">{strings.timeFormatHint}</p>
          </Field>
        </>
      ) : (
        <>
          <Field label={strings.duration} htmlFor="sm-duration">
            <input id="sm-duration" data-tool-input="duration-minutes" data-input="duration_minutes" type="number" min={5} step={5}
              value={form.durationMinutes} onChange={set("durationMinutes")} placeholder="60" />
          </Field>
          <Field label={strings.windowStart} htmlFor="sm-window-start">
              <input id="sm-window-start" ref={windowStartRef} data-tool-input="window-start" data-input="window_start" type="text" inputMode="numeric"
                value={form.windowStart} onChange={set("windowStart")} placeholder="08:00" aria-describedby="sm-window-start-hint" />
              <p id="sm-window-start-hint" className="ss-hint">{strings.timeFormatHint}</p>
          </Field>
          <Field label={strings.windowEnd} htmlFor="sm-window-end">
              <input id="sm-window-end" ref={windowEndRef} aria-label={strings.windowEnd} data-tool-input="window-end" data-input="window_end" type="text" inputMode="numeric"
                value={form.windowEnd} onChange={set("windowEnd")} placeholder="18:00" aria-describedby="sm-window-end-hint" />
              <p id="sm-window-end-hint" className="ss-hint">{strings.timeFormatHint}</p>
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
        <PrimaryAction data-action="add-block" onClick={handleAdd}>
          {strings.addBlock}
        </PrimaryAction>
        <button type="button" className="ss-secondary sm-sample-btn" data-action="load-sample" data-shipsite-sample
          aria-pressed={sampleOpen} onClick={loadSample}>
          {sampleOpen ? "Sample loaded · Reload" : "Try a sample"}
        </button>
        <button type="button" className="ss-secondary sm-quick-break" data-action="add-break"
          onClick={addBreakExample}>
          Add Break on Monday, 10:30–11:00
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

  const unassigned = blocks.filter((block) => !days.includes(block.day));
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
      {sampleOpen ? (
        <div className="sm-sample-report" data-sample-output="week" data-shipsite-sample>
          <h3>{sampleReport.title}</h3>
          <p>{sampleReport.line1}</p>
          <p>{sampleReport.line2}</p>
        </div>
      ) : null}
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
      {unassigned.length > 0 && (
        <section aria-label="Unscheduled blocks" data-no-print="">
          <p>Choose a day for each saved block before exporting your week.</p>
          {unassigned.map((block) => (
            <div key={block.id} className="sm-recover">
              <label>{block.title} · {fmtRange(block.start, block.end)}
                <select value="" onChange={(e) => {
                  const day = e.currentTarget.value;
                  if (days.includes(day)) setBlocks((prev) => prev.map((b) => b.id === block.id ? { ...b, day } : b));
                }}>
                  <option value="" disabled>Choose a day</option>
                  {days.map((day) => <option key={day} value={day}>{day}</option>)}
                </select>
              </label>
              <button type="button" className="ss-secondary" onClick={() => removeBlock(block.id)}>Remove</button>
            </div>
          ))}
        </section>
      )}
      <div data-week-grid data-sparse={new Set(ordered.map(b => b.day)).size < 4 || undefined} role="group" aria-label={strings.gridLabel}>
        {days.map((day) => {
          const items = ordered.filter(b => b.day === day);
          // The example lives outside the visitor's week: it is not ordered,
          // not counted and never saved with it.
          const hasSample = items.some((b) => b.id === sampleBlock.id);
          const sampleIsOnly = hasSample && items.length === 1;
          const dayItems = items.filter((b) => b.id !== sampleBlock.id);
          return (
            <section className="sm-day" key={day} data-empty={items.length === 0 ? "" : undefined}>
              <h3>{day}</h3>
              {dayItems.map((b, blockIndex) => (
                <div key={b.id} data-schedule-block="" data-repeat={b.repeat ?? "every-week"} data-conflict={conflicts.has(b.id) ? "true" : undefined}
                  data-flex-placed={b.type === "flexible" ? "" : undefined}>
                  <strong>{b.title}</strong>
                  <span className="sm-hours" title={fmtRange(b.start,b.end)}>{weekHours(b.start,b.end)}</span>
                  <span className="sm-hours">{b.repeat === "this-week" ? strings.repeatThisWeek : strings.repeatEveryWeek}</span>
                  {b.id === sampleBlock.id && (
                    <span className="sm-sample-tag">Example</span>
                  )}
                  {/* First of the day: placed below the day's h3 on the grid, so a
                      double-click on the fresh card's slot never lands on Remove. */}
                  <button data-no-print="" type="button" className="sm-remove" data-block-index={blockIndex}
                    aria-label={"Remove " + b.title}
                    onClick={() => removeBlock(b.id)}>Remove</button>
                </div>
              ))}
              {hasSample && (
                <div className="sm-sample-chip" data-schedule-block="" data-shipsite-sample data-empty={dayItems.length ? undefined : ""}>
                  <strong className="sm-sample-tag">{sampleBlock.title}</strong>
                  <span className="sm-hours" title={fmtRange(sampleBlock.start, sampleBlock.end)}>
                    {weekHours(sampleBlock.start, sampleBlock.end)} · {sampleBlock.repeat === "this-week" ? strings.repeatThisWeek : strings.repeatEveryWeek}
                  </span>
                  <button type="button" className="sm-exit-sample" onClick={exitSample}>Exit sample</button>
                </div>
              )}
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
          {ordered.filter((b) => b.id === sampleBlock.id).map((b) => (
            <li key={b.id} data-shipsite-sample>{fmtBlock(b)} · {b.repeat === "this-week" ? strings.repeatThisWeek : strings.repeatEveryWeek} · Example</li>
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
      {blocks.length > 0 && !unassigned.length ? (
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
