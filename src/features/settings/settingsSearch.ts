import type { MessageKey } from "../../i18n/i18n";

/**
 * Every setting the Windows app's Settings page shows, by section and in the page's order, as
 * the label its row carries. The page's search reads it; its test checks it against the page, so
 * a setting added to a section is added here too.
 */
export const settingsIndex = {
  general: [
    "appearance.language",
    "appearance.appIcon",
    "appearance.theme",
    "folders.title",
    "librarySettings.cardSize",
    "librarySettings.seriesFromTitles",
    "startup.launchAtStartup",
    "startup.restoreLastBook",
    "startup.rememberWindowSize",
    "startup.minimizeToTray",
    "startup.startInTray",
    "startup.checkForUpdates",
    "autoscroll.label",
    "updates.title",
    "motion.enable",
    "motion.turns",
    "motion.books",
    "motion.drag",
    "motion.scrolling",
    "motion.pages",
    "motion.popup",
    "motion.cards",
    "motion.covers",
    "motion.statistics",
    "motion.themes",
    "motion.duration",
  ],
  storage: [
    "storage.title",
    "storage.library",
    "storage.dictionaries",
    "backup.title",
    "backup.automatic",
    "backup.frequency",
    "backup.keep",
    "backup.lastAutomatic",
    "backup.secondFolder",
    "backup.export",
    "backup.import",
    "backup.snapshot",
    "backup.snapshotsTitle",
  ],
  shortcuts: [
    "shortcuts.moveBooks",
    "shortcuts.selectBook",
    "shortcuts.bookActions",
    "shortcuts.leaveGroup",
    "shortcuts.selectAllBooks",
    "shortcuts.selectAllDictionaries",
    "shortcuts.removeSelected",
    "shortcuts.cancelSelection",
    "shortcuts.readBackForward",
    "shortcuts.scrollBackForward",
    "shortcuts.pageBackForward",
    "shortcuts.chapterStartNext",
    "shortcuts.wheel",
    "shortcuts.vnSpace",
    "shortcuts.returnToLibrary",
    "shortcuts.lookupSelection",
    "shortcuts.scanPointer",
    "shortcuts.lookupPointer",
    "shortcuts.nextExpression",
    "shortcuts.dismissLookup",
    "shortcuts.previousNextImage",
    "shortcuts.zoom",
    "shortcuts.zoomPointer",
    "shortcuts.rotate",
    "shortcuts.resetZoom",
    "shortcuts.closeViewer",
    "shortcuts.moveFocus",
    "shortcuts.activate",
    "shortcuts.selectText",
    "shortcuts.moveOptions",
    "shortcuts.moveDays",
    "shortcuts.openSelect",
    "shortcuts.closeMenu",
    "shortcuts.leaveSearch",
  ],
  popup: [
    "popupSettings.enable",
    "popupSettings.style",
    "popupSettings.names",
    "popupSettings.anki",
    "popupSettings.voice",
    "popupSettings.pitch",
    "popupSettings.frequency",
    "popupSettings.theme",
    "popupSettings.width",
    "popupSettings.height",
    "popupSettings.fontSize",
    "popupSettings.font",
    "popupSettings.lineHeight",
    "popupSettings.radius",
    "popupSettings.readingPosition",
    "popupSources.title",
    "popupSettings.triggers",
    "popupSettings.keyboard",
    "popupSettings.mouseSelection",
    "popupSettings.click",
    "popupSettings.hover",
    "popupSettings.shift",
    "popupSettings.shortcutPreset",
    "popupSettings.scanDelay",
    "popupSettings.mouseTrigger",
    "popupSettings.closeBehavior",
    "popupSettings.scanning",
    "popupSettings.cjkOnly",
    "popupSettings.scanLength",
    "popupSettings.maxResults",
    "popupSettings.childLevels",
  ],
  dictionary: [
    "dictionarySources.title",
    "popupSettings.lookupLanguage",
    "dictionarySources.installed",
    "wordAudio.title",
    "wordAudio.add",
  ],
  statistics: [
    "statisticsSettings.record",
    "statisticsSettings.sessionStart",
    "statisticsSettings.jumpLimit",
    "statisticsSettings.idleLimit",
    "statisticsSettings.deleteAll",
  ],
  anki: [
    "ankiSettings.connectionTitle",
    "ankiSettings.port",
    "ankiSettings.key",
    "ankiSettings.test",
    "ankiSettings.cardTitle",
    "ankiSettings.deck",
    "ankiSettings.newDeck",
    "ankiSettings.model",
    "ankiSettings.fieldContents",
    "ankiSettings.duplicates",
    "ankiSettings.duplicatePolicy",
    "ankiSettings.duplicateScope",
    "ankiSettings.children",
  ],
  discord: [
    "discord.enabled",
    "discord.showBookTitle",
    "discord.showBookProgress",
    "discord.showChapterProgress",
    "discord.showReadingSpeed",
  ],
  devices: ["devices.allow", "devices.address", "devices.port", "devices.code", "devices.paired"],
} as const satisfies Record<string, readonly MessageKey[]>;

export type SettingsSectionId = keyof typeof settingsIndex;

export interface SettingsMatch {
  section: SettingsSectionId;
  /** The setting's label, or null for the section itself. */
  setting: MessageKey | null;
}

/** Letters no normalization takes apart, which a reader may well type plainly. */
const plainLetters: Record<string, string> = { đ: "d", ø: "o", ł: "l", ı: "i", ß: "ss" };

/** Text as the search compares it: without case, width or the marks over Latin letters. */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đøłıß]/g, (letter) => plainLetters[letter])
    .normalize("NFC");
}

/**
 * The settings and sections a search names, in the page's order, those starting with it first.
 * Every word has to be in the setting's label or its section's name, and one of them in the
 * label, so "popup width" finds the width and "popup" does not list the whole section.
 */
export function searchSettings(
  query: string,
  sections: readonly { id: SettingsSectionId; label: MessageKey }[],
  text: (key: MessageKey) => string,
): SettingsMatch[] {
  const whole = foldText(query).trim().replace(/\s+/g, " ");
  if (!whole) return [];
  const words = whole.split(" ");
  const found: { match: SettingsMatch; first: boolean }[] = [];
  for (const { id, label } of sections) {
    const name = foldText(text(label));
    if (words.every((word) => name.includes(word)))
      found.push({ match: { section: id, setting: null }, first: name.startsWith(whole) });
    for (const setting of settingsIndex[id]) {
      const row = foldText(text(setting));
      if (
        words.some((word) => row.includes(word)) &&
        words.every((word) => row.includes(word) || name.includes(word))
      )
        found.push({ match: { section: id, setting }, first: row.startsWith(whole) });
    }
  }
  return [...found.filter(({ first }) => first), ...found.filter(({ first }) => !first)].map(
    ({ match }) => match,
  );
}

/** A setting's row, or its card's heading: what is scrolled to and marked. */
const rowSelector = [
  ".settings-list > *",
  ".settings-field",
  ".toggle-setting",
  ".settings-row",
  ".settings-rows > li",
  "tr",
  ".settings-card__heading",
].join(", ");

/** The switch marked in place of a setting whose row shows only while that switch is on. */
export function switchOf(setting: MessageKey): MessageKey | null {
  return setting.startsWith("motion.") ? "motion.enable" : null;
}

/** The row in `content` carrying `label`, once its section shows it. */
export function settingRow(content: HTMLElement, label: string): HTMLElement | null {
  for (const element of content.querySelectorAll<HTMLElement>(
    "strong, h2, h3, h4, label, legend, span, td, button, [role=radiogroup], [role=group]",
  )) {
    if (
      element.textContent?.trim() !== label &&
      element.getAttribute("aria-label")?.trim() !== label
    )
      continue;
    return element.closest<HTMLElement>(rowSelector) ?? element;
  }
  return null;
}
