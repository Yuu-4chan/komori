import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPendingWrites } from "../../app/windowLifecycle";
import { defaultDiscordPreferences, saveDiscordPreferences } from "./discordApi";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

describe("Discord choices", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("a choice being saved holds the window close until native answers, then no longer", async () => {
    let answer!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const saving = saveDiscordPreferences({ enabled: true });
    expect(invoke).toHaveBeenCalledWith("save_discord_preferences", {
      changes: { enabled: true },
    });
    let flushed = false;
    const closing = flushPendingWrites().then((saved) => {
      flushed = saved;
      return saved;
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(flushed).toBe(false);
    // Native keeps the status off (its own result), which the choice shows.
    answer({ ...defaultDiscordPreferences, enabled: false });
    await expect(closing).resolves.toBe(true);
    await expect(saving).resolves.toEqual({ ...defaultDiscordPreferences, enabled: false });
    // Once saved, nothing of it is left for a later close.
    vi.mocked(invoke).mockClear();
    await expect(flushPendingWrites()).resolves.toBe(true);
  });

  it("a choice that fails to save reports the close as not saved", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(Error("locked"));
    const saving = saveDiscordPreferences({ showBookTitle: false });
    const closing = flushPendingWrites();
    await expect(saving).rejects.toThrow("locked");
    await expect(closing).resolves.toBe(false);
  });
});
