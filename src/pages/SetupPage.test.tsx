import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../features/appearance/AppearanceProvider";
import type { AppearancePreferences } from "../features/appearance/appearancePreferences";
import { useStarterDictionaries } from "../features/dictionary/useStarterDictionaries";
import { finishSetup } from "../features/startup/startupApi";
import { systemInterfaceLanguage } from "../i18n/languages";
import { SetupPage } from "./SetupPage";

vi.mock("../features/startup/startupApi", async (original) => ({
  ...(await original<typeof import("../features/startup/startupApi")>()),
  finishSetup: vi.fn(async () => {}),
}));
vi.mock("../features/library/libraryApi", async (original) => ({
  ...(await original<typeof import("../features/library/libraryApi")>()),
  listLibraryFolders: vi.fn(async () => []),
}));
vi.mock("../features/dictionary/dictionaryApi", async (original) => ({
  ...(await original<typeof import("../features/dictionary/dictionaryApi")>()),
  listDictionaries: vi.fn(async () => []),
}));
const download = vi.fn(async () => {});
vi.mock("../features/dictionary/useStarterDictionaries", async (original) => ({
  ...(await original<typeof import("../features/dictionary/useStarterDictionaries")>()),
  useStarterDictionaries: vi.fn(),
}));

const entry = (id: string, language: string, name: string) => ({
  id,
  language,
  definitions: "en",
  name,
  description: "",
  attribution: "",
  license: "CC",
  phase: "ready" as const,
  received: 0,
  total: null,
});

function Location() {
  return <output aria-label="Route">{useLocation().pathname}</output>;
}

function mount() {
  let saved: Partial<AppearancePreferences> = {};
  const store = {
    load: vi.fn(async () => saved),
    save: vi.fn(async (next: AppearancePreferences) => {
      saved = next;
    }),
  };
  render(
    <MemoryRouter initialEntries={["/setup"]}>
      <AppearanceProvider store={store}>
        <SetupPage />
        <Location />
      </AppearanceProvider>
    </MemoryRouter>,
  );
  return () => saved;
}

describe("a new installation's setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US"]);
    vi.mocked(useStarterDictionaries).mockReturnValue({
      snapshot: {
        revision: 1,
        started: false,
        dismissed: false,
        entries: [entry("jitendex", "ja", "Jitendex"), entry("other", "fr", "Lexique")],
      },
      error: false,
      retry: vi.fn(),
      download,
      dismiss: vi.fn(async () => {}),
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("saves each choice as it is made and ends in the Library", async () => {
    const saved = mount();
    expect(await screen.findByRole("heading", { name: "Welcome to Komori" })).toBeTruthy();
    expect(screen.getByText("Step 1 of 3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await userEvent.click(screen.getAllByRole("radio")[2]!);

    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("heading", { name: "Dictionary" })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "Jitendex" })).toBeTruthy();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Lookup language" }),
      "French",
    );
    expect(screen.queryByRole("heading", { name: "Jitendex" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Download Lexique" }));
    expect(download).toHaveBeenCalledWith("other");

    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("button", { name: "Add folder" })).toBeTruthy();
    expect(finishSetup).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(finishSetup).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByLabelText("Route")).toHaveTextContent("/library"));
    await waitFor(() => expect(saved()).toMatchObject({ lookupLanguage: "fr" }));
    expect(saved().theme).not.toBe("light");
  });

  it("offers no language or dictionary once lookups are off", async () => {
    const saved = mount();
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await userEvent.click(screen.getByRole("switch", { name: "Look up words while reading" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Jitendex" })).toBeNull();
    await waitFor(() => expect(saved()).toMatchObject({ readerPopupEnabled: false }));
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Welcome to Komori" })).toBeTruthy();
  });

  it("can be skipped, even when that cannot be saved", async () => {
    vi.mocked(finishSetup).mockRejectedValueOnce(Error("busy"));
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Skip setup" }));
    await waitFor(() => expect(screen.getByLabelText("Route")).toHaveTextContent("/library"));
  });

  it("opens in the system's language, which the reader can change", async () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-CA", "en"]);
    const saved = mount();
    expect(await screen.findByRole("heading", { name: "Bienvenue dans Komori" })).toBeTruthy();
    const list = screen.getByRole("combobox");
    await userEvent.selectOptions(list, within(list).getByRole("option", { name: "Deutsch" }));
    expect(screen.getByRole("heading", { name: "Willkommen bei Komori" })).toBeTruthy();
    await waitFor(() => expect(saved()).toMatchObject({ interfaceLanguage: "de" }));
  });
});

it("finds the interface language closest to the system's", () => {
  expect(systemInterfaceLanguage(["ja-JP"])).toBe("ja");
  expect(systemInterfaceLanguage(["zh-Hant-HK"])).toBe("zh-TW");
  expect(systemInterfaceLanguage(["zh-TW"])).toBe("zh-TW");
  expect(systemInterfaceLanguage(["zh"])).toBe("zh-CN");
  expect(systemInterfaceLanguage(["pt-PT"])).toBe("pt-BR");
  expect(systemInterfaceLanguage(["nn-NO"])).toBe("nb");
  expect(systemInterfaceLanguage(["cy", "de-AT"])).toBe("de");
  expect(systemInterfaceLanguage(["cy"])).toBeUndefined();
});
