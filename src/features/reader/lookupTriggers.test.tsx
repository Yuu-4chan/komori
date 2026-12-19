import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import {
  defaultAppearance,
  normalizeAppearancePreferences,
} from "../appearance/appearancePreferences";
import {
  defaultLookupTriggers,
  normalizeLookupTriggers,
  shortcutPresets,
  mouseTriggers,
  popupCloseBehaviors,
  readingPositions,
  lookupTextAllowed,
} from "./lookupTriggers";
import { ReaderPopupSettings } from "./ReaderPopupSettings";
import { ShortcutSettings } from "./ShortcutSettings";
import { translatorFor } from "../../i18n/i18n";
import { interfaceLanguages } from "../../i18n/languages";

describe("Lookup trigger preferences", () => {
  it("accepts Han extensions, both kana scripts and Hangul, ignoring Latin, punctuation and ruby readings", () => {
    const settings = { ...defaultLookupTriggers, readerPopupCjkOnly: true };
    for (const text of ["は", "カナ", "ｶﾅ", "𠮷", "한글", "English 日本"])
      expect(lookupTextAllowed(settings, text)).toBe(true);
    for (const text of ["English", "123", "。！？", " "])
      expect(lookupTextAllowed(settings, text)).toBe(false);
    expect(lookupTextAllowed(defaultLookupTriggers, "English")).toBe(true);
  });

  it("looks up English words starting with a letter, whatever CJK only says", () => {
    for (const readerPopupCjkOnly of [false, true]) {
      const settings = {
        ...defaultLookupTriggers,
        readerPopupCjkOnly,
        lookupLanguage: "en" as const,
      };
      for (const text of ["walked", "Éclair", "cat’s tail", "naïve"])
        expect(lookupTextAllowed(settings, text)).toBe(true);
      for (const text of ["1984 Go", "“Go”", " ", "。"])
        expect(lookupTextAllowed(settings, text)).toBe(false);
    }
    const japanese = {
      ...defaultLookupTriggers,
      readerPopupCjkOnly: true,
      lookupLanguage: "ja" as const,
    };
    expect(lookupTextAllowed(japanese, "walked")).toBe(false);
    expect(lookupTextAllowed(japanese, "日本")).toBe(true);
  });

  it("applies CJK only in Chinese and Korean as in Japanese, while Thai ignores a saved switch", () => {
    const settings = { ...defaultLookupTriggers, readerPopupCjkOnly: true };
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "th" }, "ภาษา")).toBe(true);
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "zh" }, "ABC 中文")).toBe(true);
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "zh" }, "iPhone")).toBe(false);
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "ko" }, "한국어 책")).toBe(true);
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "ko" }, "漢字")).toBe(true);
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "ko" }, "Seoul 서울")).toBe(false);
    expect(lookupTextAllowed({ ...settings, lookupLanguage: "ja" }, "walked")).toBe(false);
    // Off, Korean still needs a letter first, as every language that spaces its words.
    const off = { ...settings, readerPopupCjkOnly: false, lookupLanguage: "ko" as const };
    expect(lookupTextAllowed(off, "Seoul")).toBe(true);
    expect(lookupTextAllowed(off, "1984 서울")).toBe(false);
  });

  it("shows CJK only in Settings for Japanese, Chinese and Korean, not for Thai", async () => {
    const saved = { ...defaultAppearance, interfaceLanguage: "en" as const };
    const store = { load: async () => saved, save: vi.fn(async () => {}) };
    for (const [lookupLanguage, shown] of [
      ["ja", true],
      ["zh", true],
      ["ko", true],
      ["th", false],
    ] as const) {
      saved.lookupLanguage = lookupLanguage;
      render(
        <MemoryRouter>
          <AppearanceProvider store={store}>
            <ReaderPopupSettings />
          </AppearanceProvider>
        </MemoryRouter>,
      );
      await screen.findByText("Scanning and Results");
      expect(
        screen.queryByRole("switch", { name: "Only look up Japanese/CJK text" }) !== null,
      ).toBe(shown);
      cleanup();
    }
  });

  it("keeps legacy defaults and independently rejects invalid stored fields", () => {
    expect({ ...defaultLookupTriggers, ...normalizeLookupTriggers({}) }).toEqual(
      defaultLookupTriggers,
    );
    for (const [field, value] of Object.entries(defaultLookupTriggers)) {
      expect(normalizeLookupTriggers({ [field]: value })).toEqual({ [field]: value });
      for (const invalid of [null, [], {}, "unknown", -1, 1201, 420.5]) {
        expect(normalizeAppearancePreferences({ [field]: invalid, readerFontSize: 22 })).toEqual({
          readerFontSize: 22,
        });
      }
    }
    // Zero scans without waiting.
    for (const delay of [0, 150, 420, 1200])
      expect(normalizeLookupTriggers({ readerPopupHoverDelay: delay })).toEqual({
        readerPopupHoverDelay: delay,
      });
    for (const [field, valid, invalid] of [
      ["readerPopupScanLength", [1, 16, 64], [0, 65]],
      ["readerPopupMaxResults", [1, 32, 64], [0, 65]],
      ["readerPopupChildLevels", [0, 2, 5, 20], [-1, 21]],
    ] as const) {
      for (const value of valid)
        expect(normalizeLookupTriggers({ [field]: value })).toEqual({ [field]: value });
      for (const value of invalid) expect(normalizeLookupTriggers({ [field]: value })).toEqual({});
    }
    for (const [field, options] of [
      ["readerPopupShortcutPreset", shortcutPresets],
      ["readerPopupMouseTrigger", mouseTriggers],
      ["readerPopupCloseBehavior", popupCloseBehaviors],
      ["readerPopupReadingPosition", readingPositions],
    ] as const)
      for (const { value } of options)
        expect(normalizeLookupTriggers({ [field]: value })).toEqual({ [field]: value });
  });

  it("saves the complete trigger card and restores all choices after reopening", async () => {
    const saved = { ...defaultAppearance };
    const store = {
      load: async () => saved,
      save: vi.fn(async (next) => {
        Object.assign(saved, next);
      }),
    };
    const mount = () =>
      render(
        <MemoryRouter>
          <AppearanceProvider store={store}>
            <ReaderPopupSettings />
            {/* Reading position is a design choice, in Appearance. */}
          </AppearanceProvider>
        </MemoryRouter>,
      );
    const view = mount();
    await screen.findByRole("group", { name: "Lookup Triggers" });
    for (const label of [
      "Keyboard shortcut",
      "Mouse selection",
      "Click lookup",
      "Hover lookup",
      "Shift lookup",
      "Only look up Japanese/CJK text",
    ])
      fireEvent.click(screen.getByRole("switch", { name: label }));
    fireEvent.change(screen.getByLabelText("Shortcut preset"), { target: { value: "ctrl-space" } });
    fireEvent.change(screen.getByLabelText("Mouse trigger"), { target: { value: "shift-right" } });
    fireEvent.change(screen.getByLabelText("Popup close behavior"), {
      target: { value: "persistent" },
    });
    // Each stepper value is typed and applied with Enter; 0 ms scans without waiting.
    for (const [label, value] of [
      ["Scan delay", "0"],
      ["Scan length", "32"],
      ["Maximum results", "10"],
      ["Child popup levels", "0"],
    ]) {
      fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
      fireEvent.keyDown(screen.getByRole("textbox", { name: label }), { key: "Enter" });
    }
    fireEvent.change(screen.getByLabelText("Reading position"), { target: { value: "above" } });
    await waitFor(() => expect(saved.readerPopupReadingPosition).toBe("above"));
    expect(saved).toMatchObject({
      readerPopupHoverDelay: 0,
      readerPopupScanLength: 32,
      readerPopupMaxResults: 10,
      readerPopupChildLevels: 0,
    });
    expect(saved).toMatchObject({
      readerPopupKeyboardShortcut: false,
      readerPopupMouseSelection: true,
      readerPopupClickLookup: false,
      readerPopupHoverLookup: true,
      readerPopupShiftLookup: false,
      readerPopupCjkOnly: true,
      readerPopupShortcutPreset: "ctrl-space",
      readerPopupMouseTrigger: "shift-right",
      readerPopupCloseBehavior: "persistent",
    });
    view.unmount();
    mount();
    expect(await screen.findByRole("switch", { name: "Shift lookup" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByLabelText("Shortcut preset")).toHaveValue("ctrl-space");
    expect(screen.getByLabelText("Mouse trigger")).toHaveValue("shift-right");
    expect(screen.getByLabelText("Popup close behavior")).toHaveValue("persistent");
    expect(screen.getByRole("textbox", { name: "Scan delay" })).toHaveValue("0");
    expect(screen.getByRole("textbox", { name: "Scan length" })).toHaveValue("32");
    expect(screen.getByRole("textbox", { name: "Maximum results" })).toHaveValue("10");
    expect(screen.getByRole("textbox", { name: "Child popup levels" })).toHaveValue("Off");
    expect(screen.getByLabelText("Reading position")).toHaveValue("above");
    expect(screen.getByRole("switch", { name: "Only look up Japanese/CJK text" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("names the lookup shortcut's keys as the Keyboard shortcuts page does, in the interface language", async () => {
    const { t } = translatorFor("de");
    const saved = {
      ...defaultAppearance,
      interfaceLanguage: "de" as const,
      readerPopupShortcutPreset: "ctrl-space" as const,
    };
    const store = { load: async () => saved, save: vi.fn(async () => {}) };
    render(
      <MemoryRouter>
        <AppearanceProvider store={store}>
          <ReaderPopupSettings />
          <ShortcutSettings />
        </AppearanceProvider>
      </MemoryRouter>,
    );
    const preset = await screen.findByRole("combobox", { name: t("popupSettings.shortcutPreset") });
    expect([...(preset as HTMLSelectElement).options].map((option) => option.text)).toEqual([
      "Umschalt+Eingabe",
      "Alt+X",
      "Strg+Leertaste",
    ]);
    expect(screen.getByRole("cell", { name: "Strg+Leertaste" })).toBeInTheDocument();
  });

  it("follows the lookup language in every interface language: no picker, CJK only for CJK", async () => {
    for (const language of interfaceLanguages) {
      const { t } = translatorFor(language);
      const saved = { ...defaultAppearance, interfaceLanguage: language };
      const store = {
        load: async () => saved,
        save: vi.fn(async (next) => {
          Object.assign(saved, next);
        }),
      };
      const mount = () =>
        render(
          <MemoryRouter>
            <AppearanceProvider store={store}>
              <ReaderPopupSettings />
            </AppearanceProvider>
          </MemoryRouter>,
        );
      const view = mount();
      // Settings > Dictionary chooses the language; this card only follows it.
      expect(
        await screen.findByRole("switch", { name: t("popupSettings.cjkOnly") }),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText(t("popupSettings.lookupLanguage"))).toBeNull();
      view.unmount();
      saved.lookupLanguage = "en";
      mount();
      await screen.findByText(t("popupSettings.title"));
      expect(screen.queryByRole("button", { name: t("popupSettings.cjkOnly") })).toBeNull();
      cleanup();
    }
    // Mounts the card twice per interface language.
  }, 60_000);
});
