import { invoke, isTauri } from "@tauri-apps/api/core";
import { describe, expect, it, vi } from "vitest";

import {
  AppearancePreferencesSaver,
  defaultAppearance,
  defaultAppearanceStore,
  type AppearancePreferences,
} from "./appearancePreferences";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const choice = (readerFontSize: number): AppearancePreferences => ({
  ...defaultAppearance,
  readerFontSize,
});

describe("appearance preferences saver", () => {
  it("keeps a failed choice pending, retries it on flush and reports the outcome", async () => {
    const save = vi
      .fn<(preferences: AppearancePreferences) => Promise<void>>()
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue(undefined);
    const saver = new AppearancePreferencesSaver({ load: async () => ({}), save });
    saver.save(choice(20));
    // A flush during a write that fails tries it once more, and reports when that fails too.
    await expect(saver.flush()).resolves.toBe(false);
    await expect(saver.flush()).resolves.toBe(true);
    expect(save.mock.calls.map(([preferences]) => preferences.readerFontSize)).toEqual([
      20, 20, 20,
    ]);
    await expect(saver.flush()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it("retries a write that fails while the window close waits for it", async () => {
    const save = vi
      .fn<(preferences: AppearancePreferences) => Promise<void>>()
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue(undefined);
    const saver = new AppearancePreferencesSaver({ load: async () => ({}), save });
    saver.save(choice(20));
    await expect(saver.flush()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("drops a pending choice when the saved record is replaced underneath it", async () => {
    const save = vi
      .fn<(preferences: AppearancePreferences) => Promise<void>>()
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue(undefined);
    const saver = new AppearancePreferencesSaver({ load: async () => ({}), save });
    saver.save(choice(20));
    await Promise.resolve();
    await Promise.resolve();
    saver.discard();
    await expect(saver.flush()).resolves.toBe(true);
    expect(save).toHaveBeenCalledOnce();
  });

  it("writes the newest choice after a failure without a retry loop", async () => {
    const save = vi
      .fn<(preferences: AppearancePreferences) => Promise<void>>()
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue(undefined);
    const saver = new AppearancePreferencesSaver({ load: async () => ({}), save });
    saver.save(choice(20));
    await Promise.resolve();
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
    saver.save(choice(22));
    await expect(saver.flush()).resolves.toBe(true);
    expect(save.mock.calls.map(([preferences]) => preferences.readerFontSize)).toEqual([20, 22]);
  });
});

it("treats a record native refuses as a failed write", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const store = defaultAppearanceStore()!;
  await expect(store.save(defaultAppearance)).rejects.toThrow();
  await expect(store.save(defaultAppearance)).resolves.toBeUndefined();
});
