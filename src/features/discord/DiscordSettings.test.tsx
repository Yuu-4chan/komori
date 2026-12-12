import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { SettingsPage } from "../../pages/SettingsPage";
import { DiscordSettings } from "./DiscordSettings";
import {
  defaultDiscordPreferences,
  getDiscordPreferences,
  saveDiscordPreferences,
  type DiscordPreferences,
} from "./discordApi";

vi.mock("./discordApi", async (original) => ({
  ...(await original<typeof import("./discordApi")>()),
  getDiscordPreferences: vi.fn(),
  saveDiscordPreferences: vi.fn(),
}));

const parts = ["Book title", "Book progress", "Chapter progress", "Reading speed"];

describe("Discord settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDiscordPreferences).mockResolvedValue(defaultDiscordPreferences);
  });

  it("opens under Integrations, turns the status on and saves each part, reading the native result on reopen", async () => {
    const user = userEvent.setup();
    let saved: DiscordPreferences = { ...defaultDiscordPreferences };
    vi.mocked(getDiscordPreferences).mockImplementation(async () => saved);
    vi.mocked(saveDiscordPreferences).mockImplementation(async (patch) => {
      saved = { ...saved, ...patch };
      return saved;
    });
    const view = render(
      <MemoryRouter initialEntries={["/settings?section=discord"]}>
        <AppearanceProvider store={null}>
          <SettingsPage />
        </AppearanceProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Discord" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("group", { name: "Integrations" })).toContainElement(
      screen.getByRole("button", { name: "Discord" }),
    );
    const enabled = screen.getByRole("switch", { name: "Show reading status in Discord" });
    await waitFor(() => expect(enabled).not.toHaveAttribute("aria-disabled"));
    expect(enabled).toHaveAttribute("aria-checked", "false");
    expect(enabled).toHaveAccessibleDescription(
      "While a book is open. It clears after 60 minutes without reading.",
    );
    // The parts wait for the status to be on.
    for (const label of parts)
      expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-disabled", "true");

    enabled.focus();
    await user.keyboard(" ");
    await waitFor(() => expect(enabled).toHaveAttribute("aria-checked", "true"));
    expect(saveDiscordPreferences).toHaveBeenLastCalledWith({ enabled: true });
    for (const [key, label] of [
      ["showBookTitle", "Book title"],
      ["showBookProgress", "Book progress"],
      ["showChapterProgress", "Chapter progress"],
      ["showReadingSpeed", "Reading speed"],
    ] as const) {
      const toggle = screen.getByRole("switch", { name: label });
      await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
      expect(toggle).toHaveAttribute("aria-checked", "true");
      await user.click(toggle);
      await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
      expect(saveDiscordPreferences).toHaveBeenLastCalledWith({ [key]: false });
    }
    expect(screen.getByRole("switch", { name: "Reading speed" })).toHaveAccessibleDescription(
      "Shown while reading statistics are on, after a minute of reading.",
    );

    view.unmount();
    render(<DiscordSettings />);
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Show reading status in Discord" }),
      ).not.toHaveAttribute("aria-disabled"),
    );
    for (const label of parts)
      expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "false");
  });

  it("shows what native saved, not the value clicked", async () => {
    const user = userEvent.setup();
    // Native answers with the choice it kept: the status stays off.
    vi.mocked(saveDiscordPreferences).mockResolvedValue(defaultDiscordPreferences);
    render(<DiscordSettings />);
    const enabled = screen.getByRole("switch", { name: "Show reading status in Discord" });
    await waitFor(() => expect(enabled).not.toHaveAttribute("aria-disabled"));
    await user.click(enabled);
    expect(saveDiscordPreferences).toHaveBeenCalledWith({ enabled: true });
    await waitFor(() => expect(enabled).not.toHaveAttribute("aria-disabled"));
    expect(enabled).toHaveAttribute("aria-checked", "false");
    for (const label of parts)
      expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-disabled", "true");
  });

  it("reports read and save failures and retries a failed read", async () => {
    const user = userEvent.setup();
    vi.mocked(getDiscordPreferences).mockRejectedValueOnce(Error("unavailable"));
    render(<DiscordSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Komori could not read your Discord choices.",
    );
    // The card's list holds one row: the failure, with Try again on its right.
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.closest(".settings-list > .settings-row")).not.toBeNull();
    await user.click(retry);
    const enabled = screen.getByRole("switch", { name: "Show reading status in Discord" });
    await waitFor(() => expect(enabled).not.toHaveAttribute("aria-disabled"));

    vi.mocked(saveDiscordPreferences).mockRejectedValueOnce(Error("locked"));
    await user.click(enabled);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Komori could not save this choice.",
    );
    expect(enabled).toHaveAttribute("aria-checked", "false");
  });
});
