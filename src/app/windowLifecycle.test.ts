import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  installWindowLifecycle,
  registerWindowFlush,
  watchWindowVisibility,
} from "./windowLifecycle";
import { waitUntil } from "../test/wait";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn(async () => true) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
const windowShown = vi.hoisted(() => ({ value: true }));
const platform = vi.hoisted(() => ({ isAndroid: false }));
vi.mock("./platform", () => platform);
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isVisible: async () => windowShown.value }),
}));

describe("Native close handshake", () => {
  beforeEach(() => vi.clearAllMocks());
  it("pauses hidden time and waits for every pending write before acknowledging close; showing resumes", async () => {
    const stop = installWindowLifecycle();
    const calls = vi.mocked(listen).mock.calls;
    const closing = calls.find(([event]) => event === "komori-window-closing")![1];
    const shown = calls.find(([event]) => event === "komori-window-visible")![1];
    const visibility = vi.fn();
    const stopVisibility = watchWindowVisibility(visibility);
    let finish!: () => void;
    let flushedAt = 0;
    const stopFlush = registerWindowFlush(() =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }).then(() => {
        flushedAt = performance.now();
        // Recorded where the flush resolves, so the acknowledgment's order can be checked.
        flushOrder.push("flushed");
      }),
    );
    const stopFailed = registerWindowFlush(async () => {
      throw Error("failed write");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stopUnsaved = registerWindowFlush(async () => false);
    const flushOrder: string[] = [];
    vi.mocked(invoke).mockImplementation(async () => {
      flushOrder.push("acknowledged");
      return true;
    });
    const pending = closing({ payload: "native-token" } as never);
    // Every microtask and timer queued so far runs: only the pending write holds the close.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(visibility).toHaveBeenLastCalledWith(false);
    expect(invoke).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(invoke).toHaveBeenCalledWith("finish_window_close", { token: "native-token" });
    expect(flushOrder).toEqual(["flushed", "acknowledged"]);
    expect(flushedAt).toBeGreaterThan(0);
    // A failed flush is logged without details; the window still closes.
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]).toEqual([
      "Komori could not save every change before the window closed.",
    ]);
    stopUnsaved();
    stopFailed();
    stopFlush();
    warn.mockClear();
    await closing({ payload: "saved-token" } as never);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    shown({ payload: true } as never);
    expect(visibility).toHaveBeenLastCalledWith(true);
    stopVisibility();
    stop();
    vi.mocked(invoke).mockClear();
    await closing({ payload: "after-dispose" } as never);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("starts hidden when Komori starts in the tray, until the tray shows the window", async () => {
    windowShown.value = false;
    const stop = installWindowLifecycle();
    const shown = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === "komori-window-visible")![1];
    const visibility = vi.fn();
    const stopVisibility = watchWindowVisibility(visibility);
    await waitUntil(() => expect(visibility).toHaveBeenLastCalledWith(false));
    shown({ payload: true } as never);
    expect(visibility).toHaveBeenLastCalledWith(true);
    stopVisibility();
    stop();
    windowShown.value = true;
  });

  it("never starts hidden on the phone, where Android reports no visible window", async () => {
    windowShown.value = false;
    platform.isAndroid = true;
    const stop = installWindowLifecycle();
    const visibility = vi.fn();
    const stopVisibility = watchWindowVisibility(visibility);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(visibility).toHaveBeenLastCalledWith(true);
    stopVisibility();
    stop();
    platform.isAndroid = false;
    windowShown.value = true;
  });
});
