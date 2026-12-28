// Schedule Maker's own words, by key. Client tools receive these as props
// (uiStringsFor(language)); a client component never writes its own labels.

export type ScheduleToolStrings = {
  toolLabel: string;
  blockName: string;
  blockNamePh: string;
  typeLabel: string;
  typeClass: string;
  typeShift: string;
  typeRoutine: string;
  daysLabel: string;
  dayNames: string[]; // Mon..Sun short
  dayFull: string[]; // Monday..Sunday
  modeLabel: string;
  modeFixed: string;
  modeFlexible: string;
  startLabel: string;
  endLabel: string;
  lengthLabel: string;
  moreOptions: string;
  scheduleTitle: string;
  scheduleTitlePh: string;
  paperLabel: string;
  paperLetter: string;
  paperA4: string;
  colourLabel: string;
  colourClass: string;
  colourShift: string;
  colourRoutine: string;
  colourMint: string;
  weekendLabel: string;
  weekendShown: string;
  weekendHidden: string;
  dayStartLabel: string;
  dayEndLabel: string;
  addFixed: string;
  addFlexible: string;
  notReadyName: string;
  notReadyDays: string;
  undo: string;
  removeBlock: string; // aria-label template {title} {day}
  sample: string;
  restore: string;
  statusIdle: string;
  statusSavedOnDevice: string;
  errEmptyName: string;
  errNoDays: string;
  errBadTime: string;
  loadingHint: string;
  saveSaving: string;
  saveSaved: string;
  saveFailed: string;
  saveOffline: string;
  exportPng: string;
  exportIcs: string;
  print: string;
  exportedPng: string;
  exportedIcs: string;
  undoDone: string;
  removedOne: string;
  restored: string;
  emptyHint: string;
  hoursLabel: string;
  errEndBeforeStart: string;
  kindClass: string;
  kindShift: string;
  kindRoutine: string;
  startsLabel: string;
  endsLabel: string;
  windowLabel: string;
  windowEndLabel: string;
  exitSample: string;
  sampleNote: string;
};

const en: ScheduleToolStrings = {
  toolLabel: "Weekly schedule grid",
  blockName: "What is it",
  blockNamePh: "Biology 101",
  typeLabel: "Type",
  typeClass: "Class",
  typeShift: "Shift",
  typeRoutine: "Routine",
  daysLabel: "Days",
  dayNames: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  dayFull: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  modeLabel: "Timing",
  modeFixed: "Fixed time",
  modeFlexible: "Find me a slot",
  startLabel: "Starts",
  endLabel: "Ends",
  lengthLabel: "Length (minutes)",
  moreOptions: "More options",
  scheduleTitle: "Schedule name",
  scheduleTitlePh: "My week",
  paperLabel: "Paper",
  paperLetter: "Letter",
  paperA4: "A4",
  colourLabel: "Highlight colour",
  colourClass: "Class amber",
  colourShift: "Shift blue",
  colourRoutine: "Routine pink",
  colourMint: "Mint",
  weekendLabel: "Weekend",
  weekendShown: "Shown",
  weekendHidden: "Hidden",
  dayStartLabel: "Day starts",
  dayEndLabel: "Day ends",
  addFixed: "Add to week",
  addFlexible: "Place it for me",
  notReadyName: "Name the block",
  notReadyDays: "Pick at least one day",
  undo: "Undo last add",
  removeBlock: "Remove {title} on {day}",
  sample: "Try a sample",
  restore: "Restore saved week",
  statusIdle: "Your week is empty — name a block, pick its days, press Add to week.",
  statusSavedOnDevice: "Saved on this device",
  errEmptyName: "Give the block a name first.",
  errNoDays: "Pick at least one day.",
  errBadTime: "The end time must come after the start time.",
  loadingHint: "Still loading your saved schedule — try again in a moment.",
  saveSaving: "Saving…",
  saveSaved: "Saved on this device",
  saveFailed: "Not saved. Browser storage is unavailable. Export or copy your schedule before leaving this page.",
  saveOffline: "Offline — changes stay on this device.",
  exportPng: "Download image",
  exportIcs: "Calendar file",
  print: "Print",
  exportedPng: "Image downloaded",
  exportedIcs: "Calendar file downloaded",
  undoDone: "Removed {names} — the grid is back to how it was.",
  removedOne: "Removed from the grid.",
  restored: "Your saved week is back on the grid.",
  emptyHint: "Nothing scheduled yet.",
  hoursLabel: "hours",
  errEndBeforeStart: "The end time must come after the start time.",
  kindClass: "Class",
  kindShift: "Shift",
  kindRoutine: "Routine",
  startsLabel: "Starts",
  endsLabel: "Ends",
  windowLabel: "Earliest start",
  windowEndLabel: "Latest end",
  exitSample: "Exit the sample",
  sampleNote: "Sample week for one nursing student — edit it or clear it and add your own blocks.",
};

export type UiStrings = { scheduleTool: ScheduleToolStrings };

export function uiStringsFor(language: string): UiStrings {
  // English is the site's only language today; the structure keeps later
  // locales a one-object addition.
  return { scheduleTool: en };
}
