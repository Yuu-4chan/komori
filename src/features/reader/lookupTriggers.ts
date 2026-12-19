import { spacesWords, writesCjk, type LookupLanguage } from "../dictionary/lookupLanguage";
import { shortcutKey } from "../../app/shortcutKey";

/** Input preferences are separate from book presentation: changing them never reflows text. */
/** The lookup shortcut's presets, named as the Keyboard shortcuts page names their keys. */
export const shortcutPresets = [
  { value: "shift-enter", label: "shortcuts.keyShiftEnter" },
  { value: "alt-x", label: "shortcuts.keyAltX" },
  { value: "ctrl-space", label: "shortcuts.keyCtrlSpace" },
] as const;
export const mouseTriggers = [
  { value: "left", label: "popupSettings.mouseLeft" },
  { value: "double", label: "popupSettings.mouseDouble" },
  { value: "shift-right", label: "popupSettings.mouseShiftRight" },
  { value: "middle", label: "popupSettings.mouseMiddle" },
] as const;
export const readingPositions = [
  { value: "beside", label: "popupSettings.positionBeside" },
  { value: "above", label: "popupSettings.positionAbove" },
] as const;
/** Hover delay, scanned characters, listed results, and child popup levels; 0 means none. */
export const hoverDelayRange = { min: 0, max: 1200, step: 10 } as const;
export const scanLengthRange = { min: 1, max: 64, step: 1 } as const;
export const maxResultsRange = { min: 1, max: 64, step: 1 } as const;
export const childLevelsRange = { min: 0, max: 20, step: 1 } as const;
export const popupCloseBehaviors = [
  { value: "escape-outside", label: "popupSettings.closeEscapeOutside" },
  { value: "outside", label: "popupSettings.closeOutside" },
  { value: "persistent", label: "popupSettings.closePersistent" },
] as const;

export interface LookupTriggerPreferences {
  readerPopupEnabled: boolean;
  readerPopupMouseSelection: boolean;
  readerPopupShiftLookup: boolean;
  readerPopupKeyboardShortcut: boolean;
  readerPopupClickLookup: boolean;
  readerPopupHoverLookup: boolean;
  readerPopupCjkOnly: boolean;
  readerPopupShortcutPreset: (typeof shortcutPresets)[number]["value"];
  readerPopupMouseTrigger: (typeof mouseTriggers)[number]["value"];
  readerPopupCloseBehavior: (typeof popupCloseBehaviors)[number]["value"];
  readerPopupHoverDelay: number;
  readerPopupScanLength: number;
  readerPopupMaxResults: number;
  readerPopupChildLevels: number;
  readerPopupReadingPosition: (typeof readingPositions)[number]["value"];
  /** How scans read the text; Japanese when absent. */
  lookupLanguage?: LookupLanguage;
}

export type LookupTrigger =
  "pointer" | "keyboard" | "shift" | "shortcut" | "click" | "hover" | "menu" | "tap";
export const defaultLookupTriggers: LookupTriggerPreferences = {
  readerPopupEnabled: true,
  readerPopupMouseSelection: false,
  readerPopupShiftLookup: true,
  readerPopupKeyboardShortcut: true,
  readerPopupClickLookup: true,
  readerPopupHoverLookup: false,
  readerPopupCjkOnly: false,
  readerPopupShortcutPreset: "shift-enter",
  readerPopupMouseTrigger: "middle",
  readerPopupCloseBehavior: "escape-outside",
  readerPopupHoverDelay: 0,
  readerPopupScanLength: 16,
  readerPopupMaxResults: 5,
  readerPopupChildLevels: 5,
  readerPopupReadingPosition: "beside",
};

export function normalizeLookupTriggers(value: unknown): Partial<LookupTriggerPreferences> {
  if (!value || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(defaultLookupTriggers)) {
    const entry = record[key];
    if (typeof fallback === "boolean" && typeof entry === "boolean") result[key] = entry;
  }
  for (const [key, options] of [
    ["readerPopupShortcutPreset", shortcutPresets],
    ["readerPopupMouseTrigger", mouseTriggers],
    ["readerPopupCloseBehavior", popupCloseBehaviors],
    ["readerPopupReadingPosition", readingPositions],
  ] as const) {
    if (options.some(({ value }) => value === record[key])) result[key] = record[key];
  }
  for (const [key, range] of [
    ["readerPopupHoverDelay", hoverDelayRange],
    ["readerPopupScanLength", scanLengthRange],
    ["readerPopupMaxResults", maxResultsRange],
    ["readerPopupChildLevels", childLevelsRange],
  ] as const) {
    const value = record[key];
    if (Number.isInteger(value) && (value as number) >= range.min && (value as number) <= range.max)
      result[key] = value;
  }
  return result;
}

export function triggerEnabled(
  settings: LookupTriggerPreferences,
  trigger: LookupTrigger,
): boolean {
  if (!settings.readerPopupEnabled) return false;
  switch (trigger) {
    case "pointer":
      return settings.readerPopupMouseSelection;
    case "keyboard":
      return true; // Preserve keyboard-selection release lookup independently.
    case "shift":
      return settings.readerPopupShiftLookup;
    case "shortcut":
      return settings.readerPopupKeyboardShortcut;
    case "click":
      return settings.readerPopupClickLookup;
    case "hover":
      return settings.readerPopupHoverLookup;
    case "menu":
      return true; // Asked for by name from the text menu.
    case "tap":
      return true; // The phone's way to look up, with no setting of its own.
  }
}

const CJK_TEXT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_START = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Automatic Reader gestures in a language that spaces its words need text starting with a letter.
 * In Japanese, Chinese and Korean, CJK only also needs kana, Han (including extensions) or Hangul:
 * anywhere in the text, or in Korean, which spaces its words, in the word under the pointer.
 */
export function lookupTextAllowed(settings: LookupTriggerPreferences, text: string): boolean {
  const language = settings.lookupLanguage;
  const spaced = !!language && spacesWords(language);
  if (spaced && !/^\p{L}/u.test(text)) return false;
  // Only look up Japanese/CJK text applies to Japanese (no language is Japanese), Chinese and
  // Korean lookups, as Settings shows it only then: Thai and the others ignore a saved switch.
  if (!settings.readerPopupCjkOnly || (language && !writesCjk(language))) return true;
  return (spaced ? CJK_START : CJK_TEXT).test(text);
}

export function editableTarget(target: EventTarget | null): boolean {
  const element = target as Element | null;
  return !!element?.closest?.(
    "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']",
  );
}

export function matchesLookupShortcut(
  event: KeyboardEvent,
  preset: LookupTriggerPreferences["readerPopupShortcutPreset"],
): boolean {
  if (
    event.repeat ||
    event.isComposing ||
    event.defaultPrevented ||
    event.metaKey ||
    editableTarget(event.target)
  )
    return false;
  switch (preset) {
    case "shift-enter":
      return event.key === "Enter" && event.shiftKey && !event.altKey && !event.ctrlKey;
    case "alt-x":
      return shortcutKey(event) === "x" && event.altKey && !event.shiftKey && !event.ctrlKey;
    case "ctrl-space":
      return event.key === " " && event.ctrlKey && !event.shiftKey && !event.altKey;
  }
}
