import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn(), flush: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));
vi.mock("../../app/windowLifecycle", () => ({ flushPendingWrites: native.flush }));

import { checkForUpdate, installUpdate } from "./updatesApi";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("updates API", () => {
  beforeEach(() => {
    native.invoke.mockReset().mockResolvedValue(undefined);
    native.flush.mockReset();
  });

  it("saves pending changes before the installer starts", async () => {
    let saved!: (value: boolean) => void;
    native.flush.mockReturnValue(new Promise<boolean>((resolve) => (saved = resolve)));
    const installing = installUpdate();
    await tick();
    expect(native.flush).toHaveBeenCalledOnce();
    expect(native.invoke).not.toHaveBeenCalled();
    saved(true);
    await installing;
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith("install_update");
  });

  it("reports a change it could not save, and still installs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    native.flush.mockResolvedValue(false);
    await installUpdate();
    expect(warn).toHaveBeenCalledWith(
      "Komori could not save every change before installing the update.",
    );
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith("install_update");
    warn.mockRestore();
  });

  it("reads a native undefined as no update", async () => {
    native.invoke.mockResolvedValue(undefined);
    await expect(checkForUpdate()).resolves.toBeNull();
    expect(native.invoke).toHaveBeenCalledWith("check_for_update");
  });
});
