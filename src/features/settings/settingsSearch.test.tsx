import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { en } from "../../i18n/messages/en";
import type { MessageKey } from "../../i18n/i18n";
import { SettingsPage } from "../../pages/SettingsPage";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import {
  foldText,
  searchSettings,
  settingRow,
  settingsIndex,
  type SettingsSectionId,
} from "./settingsSearch";

// The devices section listens to the native side.
vi.mock("../devices/devicesApi", async (original) => ({
  ...(await original<typeof import("../devices/devicesApi")>()),
  onDevicesChanged: async () => () => {},
}));

const text = (key: MessageKey) => en[key] as string;
const names = {
  general: "settings.general",
  storage: "settings.storage",
  shortcuts: "settings.shortcuts",
  popup: "settings.popup",
  dictionary: "settings.dictionary",
  statistics: "settings.statistics",
  anki: "settings.anki",
  discord: "settings.discord",
  devices: "settings.devices",
} as const satisfies Record<SettingsSectionId, MessageKey>;
/** Rows shown only once the native side answers, which it does in the app alone. */
const nativeOnly = new Set<MessageKey>([
  ...settingsIndex.general.filter((key) => key.startsWith("startup.") || key === "updates.title"),
  ...settingsIndex.anki.filter((key) => key !== "ankiSettings.connectionTitle"),
  "backup.lastAutomatic",
  "backup.secondFolder",
]);
const sections = (Object.keys(names) as SettingsSectionId[]).map((id) => ({
  id,
  label: names[id],
}));
const found = (query: string) =>
  searchSettings(query, sections, text).map(({ section, setting }) =>
    setting ? text(setting) : `> ${text(names[section])}`,
  );

function renderSettings(section = "") {
  return render(
    <MemoryRouter initialEntries={[`/settings${section && `?section=${section}`}`]}>
      <AppearanceProvider store={null}>
        <SettingsPage />
      </AppearanceProvider>
    </MemoryRouter>,
  );
}

describe("settings search", () => {
  it("compares without case, width or marks, and keeps other scripts whole", () => {
    expect(foldText("Größe ÉCRAN Đường")).toBe("grosse ecran duong");
    expect(foldText("ＡＢＣ")).toBe("abc");
    expect(foldText("İçerik ışık")).toBe("icerik isik");
    // A voiced kana and a Hindi vowel are letters, not marks over one.
    expect(foldText("バックアップ")).toBe("バックアップ");
    expect(foldText("सेटिंग")).toBe("सेटिंग".normalize("NFC"));
  });

  it("finds settings by their words and by their section, best first", () => {
    expect(found("  ")).toEqual([]);
    expect(found("zzz")).toEqual([]);
    expect(found("storage")[0]).toBe("> Storage");
    expect(found("second backup")).toContain(text("backup.secondFolder"));
    // A section's name narrows, but does not list everything in it.
    expect(found("popup width")).toEqual([text("popupSettings.width")]);
    expect(found("anki")).not.toContain(text("ankiSettings.port"));
    expect(found("SHIFT")).toContain(text("popupSettings.shift"));
  });

  it.each(sections.map(({ id }) => id))(
    "finds every indexed setting in the %s section",
    async (id) => {
      const { container } = renderSettings(id);
      const content = container.querySelector<HTMLElement>(".settings-content")!;
      const missing = () => settingsIndex[id].filter((key) => !settingRow(content, text(key)));
      await waitFor(() => expect(missing().filter((key) => !nativeOnly.has(key))).toEqual([]));
    },
  );

  it("opens a setting from the field, in its section, and marks its row", async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();
    const field = screen.getByRole("searchbox", { name: "Search settings" });
    await user.type(field, "popup width");
    const results = screen.getByRole("list", { name: "Search settings" });
    expect(within(results).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText(text("appearance.appIcon"))).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(field).toHaveValue("");
    expect(screen.getByRole("heading", { name: "Reader Popup Settings" })).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector("[data-found]")).toBeInTheDocument());
    const row = container.querySelector<HTMLElement>("[data-found]")!;
    expect(row).toHaveTextContent(text("popupSettings.width"));
    expect(row).toContainElement(document.activeElement as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-found]")).not.toBeInTheDocument(), {
      timeout: 4000,
    });
  });

  it("marks the animations switch where an animation's row is hidden", async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();
    const enable = screen.getByRole("switch", { name: text("motion.enable") });
    await user.click(enable);
    expect(screen.queryByText(text("motion.turns"))).not.toBeInTheDocument();
    await user.type(
      screen.getByRole("searchbox", { name: "Search settings" }),
      "page turns{Enter}",
    );
    await waitFor(() =>
      expect(container.querySelector("[data-found]")).toHaveTextContent(text("motion.enable")),
    );
  });

  it("says when nothing matches, and Escape or a category puts the section back", async () => {
    const user = userEvent.setup();
    renderSettings("anki");
    const field = screen.getByRole("searchbox", { name: "Search settings" });
    await user.type(field, "zzz");
    expect(screen.getByText("No matches found.")).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(screen.getByText("No matches found.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("heading", { name: "Anki Settings" })).toBeInTheDocument();
    await user.type(field, "backup{ArrowDown}");
    expect(document.activeElement?.closest(".settings-results")).not.toBeNull();
    const nav = screen.getByRole("navigation", { name: "Settings categories" });
    await user.click(within(nav).getByRole("button", { name: "Shortcuts" }));
    expect(field).toHaveValue("");
    expect(screen.getByRole("heading", { name: "Shortcut Settings" })).toBeInTheDocument();
  });
});
