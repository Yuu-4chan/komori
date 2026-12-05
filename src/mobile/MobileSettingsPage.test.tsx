import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../features/appearance/AppearanceProvider";

vi.mock("../app/platform", () => ({ isAndroid: true }));
vi.mock("../features/dictionary/dictionaryApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/dictionary/dictionaryApi")>()),
  openExternalLink: vi.fn(async () => {}),
}));
vi.mock("../features/startup/startupApi", async (importOriginal) => {
  const original = await importOriginal<typeof import("../features/startup/startupApi")>();
  let saved = { ...original.defaultStartupPreferences };
  return {
    ...original,
    getStartupPreferences: vi.fn(async () => saved),
    saveStartupPreferences: vi.fn(async (changes: Partial<typeof saved>) => {
      saved = { ...saved, ...changes };
      return saved;
    }),
  };
});

vi.mock("../features/library/libraryApi", async (importOriginal) => {
  const original = await importOriginal<typeof import("../features/library/libraryApi")>();
  const folders: import("../features/library/libraryApi").LibraryFolder[] = [];
  return {
    ...original,
    listLibraryFolders: vi.fn(async () => [...folders]),
    addLibraryFolder: vi.fn(async () => {
      folders.push({ id: 1, path: "Books/Light novels", availability: "available", books: 2 });
      return {
        status: "added" as const,
        message: null,
        results: [
          { fileName: "one.epub", status: "imported" as const, message: null },
          { fileName: "two.epub", status: "imported" as const, message: null },
        ],
      };
    }),
  };
});

const { MobileSettingsPage } = await import("./MobileSettingsPage");
const { getStartupPreferences, saveStartupPreferences } =
  await import("../features/startup/startupApi");
const { openExternalLink } = await import("../features/dictionary/dictionaryApi");
const { UpdatesProvider } = await import("../features/updates/updates");

function settings(section?: string) {
  render(
    <MemoryRouter initialEntries={[section ? `/settings?section=${section}` : "/settings"]}>
      <AppearanceProvider store={null}>
        <UpdatesProvider>
          <MobileSettingsPage />
        </UpdatesProvider>
      </AppearanceProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe("Settings on the phone", () => {
  it("lists the phone's sections, each opening as its own page", async () => {
    settings();
    const nav = screen.getByRole("navigation", { name: "Settings categories" });
    expect(
      within(nav)
        .getAllByRole("button")
        .map((row) => row.textContent),
    ).toEqual([
      "General",
      "Library",
      "Reader popup",
      "Dictionary",
      "AnkiAnkiDroid",
      "StatisticsAuto",
      "SyncNot paired",
      "About",
    ]);
    await userEvent.click(within(nav).getByRole("button", { name: "Dictionary" }));
    expect(screen.getByRole("heading", { level: 1, name: "Dictionary" })).toBeTruthy();
  });

  it("opens on the last book read by choice, the native startup choice", async () => {
    settings("general");
    const restore = screen.getByRole("button", { name: "Restore last book" });
    await waitFor(() => expect(restore.getAttribute("aria-pressed")).toBe("true"));
    await userEvent.click(restore);
    expect(saveStartupPreferences).toHaveBeenCalledWith({ restoreLastBook: false });
    await waitFor(() => expect(restore.getAttribute("aria-pressed")).toBe("false"));
    cleanup();
    const reads = vi.mocked(getStartupPreferences).mock.calls.length;
    settings("general");
    // Off until the saved choice is read too, so wait for it to be read.
    const again = screen.getByRole("button", { name: "Restore last book" }) as HTMLButtonElement;
    await waitFor(() => expect(getStartupPreferences).toHaveBeenCalledTimes(reads + 1));
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(again.getAttribute("aria-pressed")).toBe("false");
  });

  it("says when a startup choice cannot be read or saved, with Try again", async () => {
    const read = vi.mocked(getStartupPreferences);
    const working = read.getMockImplementation()!;
    read.mockImplementation(async () => {
      throw new Error("unreadable");
    });
    settings("general");
    expect(await screen.findByText("Could not read this choice.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restore last book" })).toBeNull();
    read.mockImplementation(working);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    const restore = await screen.findByRole("button", { name: "Restore last book" });
    await waitFor(() => expect((restore as HTMLButtonElement).disabled).toBe(false));
    const before = restore.getAttribute("aria-pressed");
    expect(screen.queryByText("Could not read this choice.")).toBeNull();

    vi.mocked(saveStartupPreferences).mockRejectedValueOnce(new Error("unwritable"));
    await userEvent.click(restore);
    await waitFor(() => expect(restore.getAttribute("aria-pressed")).toBe(before));
    expect(restore.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Could not save this choice. Try again.")).toBeTruthy();
    await userEvent.click(restore);
    await waitFor(() => expect(restore.getAttribute("aria-pressed")).not.toBe(before));
    expect(screen.queryByText("Could not save this choice. Try again.")).toBeNull();
  });

  it("adds book folders as the PC does, whose new books Komori imports", async () => {
    settings("library");
    expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeTruthy();
    expect(await screen.findByText("No book folders yet.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
    expect(await screen.findByText("Books/Light novels")).toBeTruthy();
    expect(screen.getByText("2 books added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Books/Light novels" })).toBeTruthy();
  });

  it("makes series automatically by choice, as the PC does", async () => {
    settings("library");
    const series = screen.getByRole("button", { name: /Automatic series/ });
    expect(series.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(series);
    expect(series.getAttribute("aria-pressed")).toBe("false");
  });

  it("records statistics as chosen, without the PC's recorded statistics to delete", async () => {
    settings("statistics");
    expect(screen.getByRole("heading", { level: 1, name: "Statistics" })).toBeTruthy();
    const session = screen.getByRole("combobox", { name: "Session start" });
    expect(screen.getByText("Jump limit")).toBeTruthy();
    expect(screen.getByText("Stop counting after")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    await userEvent.selectOptions(session, "manual");
    expect((session as HTMLSelectElement).value).toBe("manual");
    const record = screen.getByRole("button", { name: /Record reading statistics/ });
    await userEvent.click(record);
    expect(record.getAttribute("aria-pressed")).toBe("false");
  });

  it("shows the popup settings that apply to a lookup by touch", () => {
    settings("popup");
    expect(screen.getByRole("heading", { name: "Lookup appearance" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Scanning and results" })).toBeTruthy();
    expect(screen.getByText("Scan length")).toBeTruthy();
    expect(screen.getByText("Font size")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Lookup triggers" })).toBeNull();
    expect(screen.getByText("Popup width")).toBeTruthy();
    expect(screen.getByText("Popup height")).toBeTruthy();
    expect(screen.getByText("Rounded corners")).toBeTruthy();
    expect(screen.getByText("Add to Anki action")).toBeTruthy();
    // The phone has no preview popup.
    expect(document.querySelector(".reader-lookup")).toBeNull();
  });

  it("looks up a tapped word by choice", async () => {
    settings("popup");
    const tapLookup = screen.getByRole("button", { name: "Tap a word to look it up" });
    expect(tapLookup.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(tapLookup);
    expect(tapLookup.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("combobox", { name: "Show lookups in" })).toBeNull();
  });

  it("shows the dictionaries, their language and word audio", () => {
    settings("dictionary");
    expect(screen.getByRole("combobox", { name: "Lookup language" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add dictionaries" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Word audio" })).toBeTruthy();
    expect(screen.queryByText(/Alt\+/)).toBeNull();
  });
  it("shows the version, its updates and the project's page in About", async () => {
    vi.stubEnv("VITE_RELEASE_DATE", "2026-11-09");
    settings("about");
    expect(document.querySelector(".mobile-about__version")?.textContent).toMatch(
      /^Komori \d+\.\d+\.\d+$/,
    );
    expect(screen.getByText("Released November 9, 2026")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeTruthy();
    const automatic = screen.getByRole("button", { name: "Check for updates automatically" });
    await waitFor(() => expect(automatic.getAttribute("aria-pressed")).toBe("true"));
    await userEvent.click(automatic);
    expect(saveStartupPreferences).toHaveBeenCalledWith({ checkForUpdates: false });
    await userEvent.click(screen.getByRole("button", { name: /GitHub/ }));
    expect(openExternalLink).toHaveBeenCalledWith("https://github.com/Yuu-4chan/komori");
    vi.unstubAllEnvs();
  });
});
