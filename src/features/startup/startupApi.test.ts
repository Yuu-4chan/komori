import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPendingWrites } from "../../app/windowLifecycle";
import { defaultStartupPreferences, saveStartupPreferences } from "./startupApi";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

describe("Start-up choices", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("a choice being saved holds the window close until native answers", async () => {
    let answer!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const saving = saveStartupPreferences({ launchAtStartup: true });
    let closed = false;
    const closing = flushPendingWrites().then((saved) => {
      closed = true;
      return saved;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toBe(false);
    answer({ ...defaultStartupPreferences, launchAtStartup: true });
    await expect(closing).resolves.toBe(true);
    await expect(saving).resolves.toMatchObject({ launchAtStartup: true });
    // Nothing of it is left for a later close.
    await expect(flushPendingWrites()).resolves.toBe(true);
  });

  it("a choice that fails to save reports the close as not saved", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(Error("locked"));
    const saving = saveStartupPreferences({ startInTray: true });
    const closing = flushPendingWrites();
    await expect(saving).rejects.toThrow("locked");
    await expect(closing).resolves.toBe(false);
  });
});
