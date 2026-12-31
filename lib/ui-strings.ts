// Schedule Maker's own words, by key. Client tools receive these as props
// (uiStringsFor(language)); a client component never writes its own labels.

export type ScheduleToolStrings = {
  toolLabel: string;
  scheduleName: string;
  scheduleNameHint: string;
  blockTitle: string;
  blockTitleHint: string;
  day: string;
  blockType: string;
  typeFixed: string;
  typeFlexible: string;
  start: string;
  end: string;
  duration: string;
  windowStart: string;
  windowEnd: string;
  occurrences: string;
  repeat: string;
  repeatEveryWeek: string;
  repeatThisWeek: string;
  weekStart: string;
  paperSize: string;
  paperA4: string;
  paperLetter: string;
  addBlock: string;
  addBlockWaiting: string;
  addBlockHint: string;
  ready: string;
  outputLabel: string;
  gridLabel: string;
  blocksEmpty: string;
  overlapsTitle: string;
  saveSaving: string;
  saveSaved: string;
  saveOffline: string;
  exportPng: string;
  exportIcs: string;
  print: string;
  statusAdded: string;
  statusOverlap: string;
  statusPlacedSingle: string;
  statusPlacedMany: string;
  statusPlacedGap: string;
  errBadTime: string;
  errEndBeforeStart: string;
  errNoFit: string;
  errEmptyName: string;
  loadingHint: string;
  timePlaceholder: string;
  timeFormatHint: string;
  errBadTimeField: string;
};

const en: ScheduleToolStrings = {
  toolLabel: "Weekly schedule builder",
  scheduleName: "Schedule name",
  scheduleNameHint: "Shown at the top of the printed schedule.",
  blockTitle: "Class, shift or routine",
  blockTitleHint: "e.g. Chemistry",
  day: "Day",
  blockType: "Time type",
  typeFixed: "Fixed time",
  typeFlexible: "Flexible — find a slot",
  start: "Start time",
  end: "End time",
  duration: "Duration in minutes",
  windowStart: "Earliest start",
  windowEnd: "Latest end",
  occurrences: "Times per week",
  repeat: "Repeats",
  repeatEveryWeek: "Every week",
  repeatThisWeek: "This week only",
  weekStart: "Week starts on",
  paperSize: "Paper size",
  paperA4: "A4",
  paperLetter: "US Letter",
  addBlock: "Add to schedule",
  addBlockWaiting: "Add to schedule",
  addBlockHint: "Name the class, shift or routine first.",
  ready: "Ready for your first block.",
  outputLabel: "Your weekly schedule",
  gridLabel: "Weekly schedule grid",
  blocksEmpty: "Your week is empty. Add the first class, shift or routine above.",
  overlapsTitle: "Overlaps",
  saveSaving: "Saving…",
  saveSaved: "Saved on this device",
  saveOffline: "Works offline after the first load",
  exportPng: "Download PNG",
  exportIcs: "Add to calendar (.ics)",
  print: "Print",
  statusAdded: "Added {block}.",
  statusOverlap: "{reason}",
  statusPlacedSingle: "Placed {block}.",
  statusPlacedMany: "Placed {block} {times} times.",
  statusPlacedGap: "Placed {block} after the {gap}-minute gap — {placed}.",
  errBadTime: "Enter a time like 9:00 AM.",
  errEndBeforeStart: "End time must be after start time.",
  errNoFit: "{message}",
  errEmptyName: "Give the block a name first.",
  loadingHint: "Still loading your saved schedule — try again in a moment.",
  timePlaceholder: "09:00",
  timeFormatHint: "Use a time like 9:00 AM, 21:00 or 0900.",
  errBadTimeField: "Check the {field} — use a time like 9:00 AM, 21:00 or 0900.",
};

export type UiStrings = { scheduleTool: ScheduleToolStrings };

export function uiStringsFor(language: string): UiStrings {
  // English is the site's only language today; the structure keeps later
  // locales a one-object addition.
  return { scheduleTool: en };
}
