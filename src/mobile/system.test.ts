import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { watchKeyboard, watchSafeArea } from "./system";
import { waitUntil } from "../test/wait";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

/** A visual viewport the test resizes, as Android's keyboard does when it opens and closes. */
function fakeViewport(height: number) {
  const target = new EventTarget();
  const viewport = Object.assign(target, { height, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  return (next: number) => {
    viewport.height = next;
    target.dispatchEvent(new Event("resize"));
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the phone's keyboard", () => {
  it("gives the page the height the keyboard covers while it is open", () => {
    const root = document.documentElement;
    const resize = fakeViewport(window.innerHeight);
    const stop = watchKeyboard();
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("0px");
    expect(root.hasAttribute("data-keyboard")).toBe(false);

    resize(window.innerHeight - 349);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("349px");
    expect(root.hasAttribute("data-keyboard")).toBe(true);

    // A few pixels of rounding are not a keyboard.
    resize(window.innerHeight - 3);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("0px");
    expect(root.hasAttribute("data-keyboard")).toBe(false);

    resize(window.innerHeight - 300);
    stop();
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("");
    expect(root.hasAttribute("data-keyboard")).toBe(false);
    // Stopped, it no longer follows the keyboard.
    resize(window.innerHeight - 349);
    expect(root.style.getPropertyValue("--keyboard-inset")).toBe("");
    expect(root.hasAttribute("data-keyboard")).toBe(false);
  });
});

describe("the phone's safe area", () => {
  const rule = () =>
    document.head.querySelector<HTMLStyleElement>("style[data-komori-safe-area]")?.textContent;
  const insets = (detail: unknown) =>
    window.dispatchEvent(new CustomEvent("komori-insets", { detail }));

  it("follows Android's insets, keeping the last good ones, until stopped", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      top: 24.25,
      bottom: 48,
      left: 0,
      right: 0,
      stable: { top: 24.25, bottom: 48 },
    });
    const stop = watchSafeArea();
    await waitUntil(() =>
      expect(rule()).toBe(
        ":root:root { --safe-area-top: 24.3px; --safe-area-right: 0px; --safe-area-bottom: 48px; " +
          "--safe-area-left: 0px; --stable-area-top: 24.3px; --stable-area-bottom: 48px; }",
      ),
    );
    expect(invoke).toHaveBeenCalledWith("window_insets");

    // The bars hidden: the safe area shrinks, the stable area stays as it was with them shown.
    insets({ top: 0, bottom: 0, stable: { top: 24, bottom: 48 } });
    expect(rule()).toBe(
      ":root:root { --safe-area-top: 0px; --safe-area-bottom: 0px; " +
        "--stable-area-top: 24px; --stable-area-bottom: 48px; }",
    );
    // Negative or non-finite values are dropped; an event with none keeps the last good ones.
    insets({ top: -5, bottom: Number.NaN, left: 12 });
    expect(rule()).toBe(":root:root { --safe-area-left: 12px; }");
    insets({ top: -1 });
    insets(null);
    expect(rule()).toBe(":root:root { --safe-area-left: 12px; }");

    stop();
    expect(rule()).toBeUndefined();
    insets({ top: 30 });
    expect(rule()).toBeUndefined();
  });

  it("starts from the WebView's own insets when Android does not answer", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("no window"));
    const stop = watchSafeArea();
    await Promise.resolve();
    await Promise.resolve();
    expect(rule()).toBe("");
    stop();
  });
});
