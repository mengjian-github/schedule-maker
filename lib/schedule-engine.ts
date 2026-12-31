// Schedule Maker engine: pure schedule logic, no DOM.
// Times are minutes since midnight. The tool speaks 12-hour clock, en dash between times.

export type BlockType = "fixed" | "flexible";
export type RepeatRule = "every-week" | "this-week";

export interface Block {
  id: string;
  title: string;
  day: string; // weekday name as the visitor chose it
  type: BlockType;
  start: number; // minutes since midnight
  end: number;
  repeat?: RepeatRule; // older saved schedules default to every week
}

export const DAYS_MON = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function daysOrder(weekStart: string): string[] {
  return weekStart === "Sunday" ? [DAYS_MON[6], ...DAYS_MON.slice(0, 6)] : DAYS_MON;
}

// Accepts what a phone keyboard tends to produce as well as the plain forms:
// 9:00 AM, 09:00, 21:00, 9am, 9 p.m., plus a colon, dot or space between the
// parts (9.00, 9 00, 09：00), four digits written together (0900, 2130) and an
// hour on its own (9, 9 am, 9 pm). Anything else is not a time.
export function parseTime(value: string): number | null {
  const text = value.trim().replace(/：/g, ":");
  const m = /^(\d{1,2})(?:\s*[:.\s]\s*(\d{2})|(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i.exec(text);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const minutes = m[2] ?? m[3];
  const min = minutes ? parseInt(minutes, 10) : 0;
  const ampm = m[4] ? m[4].toLowerCase().replace(/\./g, "") : null;
  if (ampm && (h < 1 || h > 12)) return null;
  if (ampm === "pm" && h < 12) h += 12;
  if (ampm === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function fmtClock(minutes: number): string {
  let h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h < 12 ? "AM" : "PM";
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function fmtRange(start: number, end: number): string {
  return `${fmtClock(start)}–${fmtClock(end)}`;
}

export function fmtBlock(block: Block): string {
  return `${block.title} — ${block.day} ${fmtRange(block.start, block.end)}`;
}

export interface Collision {
  reason: string;
  between: [Block, Block];
}

export function findCollisions(blocks: Block[], day: string): Collision[] {
  const onDay = blocks.filter((b) => b.day === day).sort((a, b) => a.start - b.start);
  const out: Collision[] = [];
  for (let i = 0; i < onDay.length; i++) {
    for (let j = i + 1; j < onDay.length; j++) {
      const a = onDay[i];
      const b = onDay[j];
      if (b.start < a.end) {
        const s = Math.max(a.start, b.start);
        const e = Math.min(a.end, b.end);
        out.push({
          reason: `${b.title} overlaps ${a.title} on ${day}, ${fmtRange(s, e)}.`,
          between: [a, b],
        });
      }
    }
  }
  return out;
}

// Flexible first fit: 15-minute grid, inside the window, skipping occupied time,
// leaving a 15-minute gap after any block it follows.
export function firstFit(
  blocks: Block[],
  opts: { day: string; duration: number; windowStart: number; windowEnd: number; occurrences: number }
): { placed: { start: number; end: number }[] | null; error?: string } {
  const { day, duration, windowStart, windowEnd, occurrences } = opts;
  const GRID = 15;
  const occupied = blocks.filter((b) => b.day === day).sort((a, b) => a.start - b.start);
  const placed: { start: number; end: number }[] = [];
  const starts: number[] = [];
  for (let s = windowStart; s + duration <= windowEnd; s += GRID) {
    let ok = true;
    for (const o of occupied) {
      if (s < o.end + GRID && s + duration > o.start) {
        ok = false;
        break;
      }
    }
    for (const p of placed) {
      if (s < p.end + GRID && s + duration > p.start) {
        ok = false;
        break;
      }
    }
    if (ok) {
      placed.push({ start: s, end: s + duration });
      starts.push(s);
      if (placed.length >= occurrences) return { placed };
    }
  }
  return {
    placed: null,
    error: `No free slot fits a ${duration}-minute block inside ${fmtRange(windowStart, windowEnd)}.`,
  };
}

export interface FormValues {
  blockTitle: string;
  day: string;
  blockType: BlockType;
  start: string;
  end: string;
  durationMinutes: number;
  windowStart: string;
  windowEnd: string;
  occurrences: number;
  repeat: RepeatRule;
}

export interface AddResult {
  ok: boolean;
  errorCode?: string;
  message?: string; // status line text
  block?: Block;
  additions?: Block[];
  collision?: string;
}

export function addFixedBlock(blocks: Block[], form: FormValues, weekStart: string): AddResult {
  const title = form.blockTitle.trim() || "Untitled block";
  const day = form.day;
  const start = parseTime(form.start);
  const end = parseTime(form.end);
  if (start === null || end === null) return { ok: false, errorCode: "bad-time", message: "Enter a time like 9:00 AM." };
  if (end <= start) return { ok: false, errorCode: "end-before-start", message: "End time must be after start time." };
  const block: Block = { id: uid(), title, day, type: "fixed", start, end, repeat: form.repeat };
  const next = [...blocks, block];
  const collision = findCollisions(next, day)
    .filter((c) => c.between.some((b) => b.id === block.id))
    .map((c) => c.reason)[0];
  return { ok: true, block, message: `Added ${fmtBlock(block)}.`, collision };
}

export function addFlexibleBlock(blocks: Block[], form: FormValues, weekStart = "Monday"): AddResult {
  const title = form.blockTitle.trim() || "Untitled block";
  const day = form.day;
  const duration = form.durationMinutes;
  const windowStart = parseTime(form.windowStart);
  const windowEnd = parseTime(form.windowEnd);
  if (windowStart === null || windowEnd === null)
    return { ok: false, errorCode: "bad-time", message: "Enter the free window times like 9:00 AM." };
  if (windowEnd <= windowStart)
    return { ok: false, errorCode: "end-before-start", message: "End time must be after start time." };
  if (!Number.isInteger(form.occurrences) || form.occurrences < 1 || form.occurrences > 7)
    return { ok: false, errorCode: "bad-input", message: "Enter a whole number from 1 to 7 for occurrences." };
  // Fill one slot per day before taking another on the same day.
  // Stage the whole request first so an unsuccessful fit inserts nothing.
  const days = day === "Any day" ? daysOrder(weekStart) : [day];
  const additions: Block[] = [];
  while (additions.length < form.occurrences) {
    const before = additions.length;
    for (const target of days) {
      const fit = firstFit([...blocks, ...additions], {
        day: target, duration, windowStart, windowEnd, occurrences: 1,
      });
      if (!fit.placed) continue;
      const { start, end } = fit.placed[0];
      additions.push({ id: uid(), title, day: target, type: "flexible", start, end, repeat: form.repeat });
      if (additions.length === form.occurrences) break;
    }
    if (additions.length === before) {
      return { ok: false, errorCode: "no-fit",
        message: `Cannot fit all requested sessions in ${fmtRange(windowStart, windowEnd)}. Nothing added. Try a wider window or fewer sessions.` };
    }
  }
  const first = additions[0];
  return {
    ok: true, block: first, additions,
    message: additions.length > 1
      ? `Placed ${title} ${additions.length} times, first at ${fmtRange(first.start, first.end)} on ${first.day}.`
      : `Placed ${fmtBlock(first)}.`,
  };
}

let seq = 0;
export function uid(): string {
  seq += 1;
  return `b${Date.now().toString(36)}${seq.toString(36)}`;
}

// --- ICS (RFC 5545) export, recurring weekly on the schedule's weekdays ---
function icsDay(day: string): string {
  const map: Record<string, string> = { Monday: "MO", Tuesday: "TU", Wednesday: "WE", Thursday: "TH", Friday: "FR", Saturday: "SA", Sunday: "SU" };
  return map[day] ?? "MO";
}
function icsStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
// Floating times preserve the weekday and wall clock shown on the weekly grid.
function localSlot(day: Date, minutes: number) {
  const two = (n: number) => String(n).padStart(2, "0");
  return ''+day.getFullYear()+two(day.getMonth()+1)+two(day.getDate())+"T"+two(Math.floor(minutes / 60))+two(minutes % 60)+"00";
}
export function buildIcs(title: string, blocks: Block[], weekStart = "Monday"): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Schedule Maker//EN", "CALSCALE:GREGORIAN"];
  const base = new Date();
  const days = daysOrder(weekStart);
  const first = new Date(base);
  first.setDate(base.getDate() - ((base.getDay() + (weekStart === "Sunday" ? 0 : 6)) % 7));
  for (const b of blocks) {
    const offset = days.indexOf(b.day);
    const day0 = new Date(first);
    day0.setDate(first.getDate() + offset);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${b.id}@schedule-maker`,
      `DTSTAMP:${icsStamp(base)}`,
      `DTSTART:${localSlot(day0, b.start)}`,
      `DTEND:${localSlot(day0, b.end)}`,
      ...(b.repeat !== "this-week" ? [`RRULE:FREQ=WEEKLY;BYDAY=${icsDay(b.day)}`] : []),
      `SUMMARY:${b.title.replace(/([,;\\])/g, "\\$1")}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
