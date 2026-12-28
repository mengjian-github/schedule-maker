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
  kind?: "class" | "shift" | "routine" | "flexible"; // what the block is, for colour and labels
}

export const DAYS_MON = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function daysOrder(weekStart: string): string[] {
  return weekStart === "Sunday" ? [DAYS_MON[6], ...DAYS_MON.slice(0, 6)] : DAYS_MON;
}

export function parseTime(value: string): number | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i.exec(value.trim());
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ampm = m[3] ? m[3].toLowerCase().replace(/\./g, "") : null;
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
      if (s < o.end && s + duration > o.start) {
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

export function addFlexibleBlock(blocks: Block[], form: FormValues): AddResult {
  const title = form.blockTitle.trim() || "Untitled block";
  const day = form.day;
  const duration = form.durationMinutes;
  const windowStart = parseTime(form.windowStart);
  const windowEnd = parseTime(form.windowEnd);
  if (windowStart === null || windowEnd === null)
    return { ok: false, errorCode: "bad-time", message: "Enter the free window times like 9:00 AM." };
  if (windowEnd <= windowStart)
    return { ok: false, errorCode: "end-before-start", message: "End time must be after start time." };
  const fit = firstFit(blocks, { day, duration, windowStart, windowEnd, occurrences: form.occurrences });
  if (!fit.placed) return { ok: false, errorCode: "no-fit", message: fit.error };
  const last = fit.placed[fit.placed.length - 1];
  const block: Block = { id: uid(), title, day, type: "flexible", start: last.start, end: last.end, repeat: form.repeat };
  const gap = last.start - (windowStart === last.start ? windowStart : precedingEnd(blocks, day, last.start));
  return {
    ok: true,
    block,
    message:
      fit.placed.length > 1
        ? `Placed ${title} ${fit.placed.length} times, first at ${fmtRange(last.start, last.end)} on ${day}.`
        : `Placed ${title} after the ${gap}-minute gap — ${day} ${fmtRange(last.start, last.end)}.`,
  };
}

function precedingEnd(blocks: Block[], day: string, at: number): number {
  const ends = blocks.filter((b) => b.day === day && b.end <= at).map((b) => b.end);
  return ends.length ? Math.max(...ends) : at;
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
export function buildIcs(title: string, blocks: Block[]): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Schedule Maker//EN", "CALSCALE:GREGORIAN"];
  const base = new Date();
  const monday = new Date(base);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  for (const b of blocks) {
    const offset = DAYS_MON.indexOf(b.day);
    const day0 = new Date(monday);
    day0.setDate(monday.getDate() + offset);
    const s = new Date(day0);
    s.setHours(Math.floor(b.start / 60), b.start % 60, 0, 0);
    const e = new Date(day0);
    e.setHours(Math.floor(b.end / 60), b.end % 60, 0, 0);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${b.id}@schedule-maker`,
      `DTSTAMP:${icsStamp(base)}`,
      `DTSTART:${icsStamp(s)}`,
      `DTEND:${icsStamp(e)}`,
      ...(b.repeat !== "this-week" ? [`RRULE:FREQ=WEEKLY;BYDAY=${icsDay(b.day)}`] : []),
      `SUMMARY:${b.title.replace(/([,;\\])/g, "\\$1")}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
