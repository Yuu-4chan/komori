import { onBackButtonPress } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

const sides = ["top", "right", "bottom", "left"] as const;
type Sides = Partial<Record<(typeof sides)[number], number>>;
type Insets = Sides & { stable?: Sides };

/**
 * Keeps `--safe-area-top`, `-right`, `-bottom` and `-left` at the phone's status bar, display
 * cutout and gesture bar as they are now, and `--stable-area-*` at them as they are with the
 * bars shown, in CSS pixels, as Android reports them: once now and on every change.
 */
export function watchSafeArea(): () => void {
  const style = document.createElement("style");
  style.dataset.komoriSafeArea = "";
  document.head.append(style);
  const apply = (insets: Insets | null | undefined) => {
    const properties = (prefix: string, values: Sides | undefined) =>
      sides.flatMap((side) => {
        const value = values?.[side];
        return typeof value === "number" && Number.isFinite(value) && value >= 0
          ? [`--${prefix}-${side}: ${Math.round(value * 10) / 10}px;`]
          : [];
      });
    const shown = [
      ...properties("safe-area", insets ?? undefined),
      ...properties("stable-area", insets?.stable),
    ];
    // Doubled, so it outweighs the WebView's own insets that mobile.css starts from.
    if (shown.length) style.textContent = `:root:root { ${shown.join(" ")} }`;
  };
  const changed = (event: Event) => apply((event as CustomEvent<Insets>).detail);
  window.addEventListener("komori-insets", changed);
  void invoke<Insets>("window_insets").then(apply, () => {});
  return () => {
    window.removeEventListener("komori-insets", changed);
    style.remove();
  };
}

/**
 * Keeps `--keyboard-inset` at the height of Android's keyboard in CSS pixels, and
 * `data-keyboard` on the root while it is open. The keyboard covers the WebView instead of
 * shrinking it, so only the visual viewport shows how much of the page is left.
 */
export function watchKeyboard(): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  const root = document.documentElement;
  const apply = () => {
    const covered = Math.max(
      0,
      Math.round(window.innerHeight - viewport.height - viewport.offsetTop),
    );
    // A few pixels are the visual viewport's rounding, not a keyboard.
    const inset = covered > keyboardThreshold ? covered : 0;
    root.style.setProperty("--keyboard-inset", `${inset}px`);
    root.toggleAttribute("data-keyboard", inset > 0);
  };
  apply();
  viewport.addEventListener("resize", apply);
  return () => {
    viewport.removeEventListener("resize", apply);
    root.style.removeProperty("--keyboard-inset");
    root.removeAttribute("data-keyboard");
  };
}

/** Less of the page than this hidden, in CSS pixels, is not the keyboard. */
const keyboardThreshold = 48;

/** Shows or hides the status and navigation bars; the Reader hides them while reading. */
export function showSystemBars(shown: boolean) {
  void invoke("show_system_bars", { shown }).catch(() => {});
}

/** Draws the bars' icons `dark`, over a light page, or light, whatever Android's dark mode. */
export function systemBarIcons(dark: boolean) {
  void invoke("system_bar_icons", { dark }).catch(() => {});
}

let bookOwnsSelection = false;

/**
 * Whether a selection made now is the book's: over the book, Komori's toolbar replaces
 * Android's. The Reader says so as each touch starts.
 */
export function ownBookSelection(own: boolean) {
  if (own === bookOwnsSelection) return;
  bookOwnsSelection = own;
  void invoke("book_selection", { own }).catch(() => {});
}

/**
 * Moves the finger held on the page, for Android alone, by this many CSS pixels: its long press
 * then selects from there. Android ends the touch where it is and starts it again beside it.
 */
export function movePress({ x, y }: { x: number; y: number }) {
  const scale = window.devicePixelRatio;
  void invoke("move_press", { x: x * scale, y: y * scale }).catch(() => {});
}

/** A volume key: Android asks the page about each press before it changes the volume. */
export type VolumeKey = "up" | "down";

/**
 * While registered, `take` answers each volume key press: true takes it, and false lets it
 * change the volume. Android's activity calls `window.komoriVolumeKey` as the key goes down.
 */
export function onVolumeKey(take: (key: VolumeKey) => boolean): () => void {
  const page = window as Window & { komoriVolumeKey?: (key: unknown) => boolean };
  const answer = (key: unknown) => (key === "up" || key === "down") && take(key);
  page.komoriVolumeKey = answer;
  return () => {
    if (page.komoriVolumeKey === answer) delete page.komoriVolumeKey;
  };
}

/** Each closer, with the dialog that was on top as it opened: one it was opened from. */
const closers: { close: () => void; over: HTMLDialogElement | undefined }[] = [];

const topDialog = () => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);

/**
 * While `open`, Android's Back runs `close` before anything else, the latest opened first, as
 * it closes a sheet or menu before leaving the page.
 */
export function useBackCloser(open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const closer = { close: () => latest.current(), over: topDialog() };
    closers.push(closer);
    return () => {
      const index = closers.lastIndexOf(closer);
      if (index >= 0) closers.splice(index, 1);
    };
  }, [open]);
}

/**
 * Android's Back: it closes what opened last, a sheet, menu or dialog, then returns to the page
 * before, and from the Library or the setup sends Komori to the background as Android's own apps
 * do. A dialog opened over a sheet (a note's editor over the Notes sheet) closes before the
 * sheet, and a sheet or menu opened from a dialog (a calendar in a book's dialog) before the
 * dialog.
 */
export function useBackButton() {
  const navigate = useNavigate();
  // A group's page (`/library?group=…`) goes back to the Library, which then leaves.
  const { pathname, search } = useLocation();
  const path = useRef(pathname + search);
  path.current = pathname + search;
  useEffect(() => {
    let active = true;
    const listening = onBackButtonPress(() => {
      const dialog = topDialog();
      const closer = closers.at(-1);
      if (closer && (!dialog || closer.over === dialog)) return closer.close();
      if (dialog) {
        // A dialog that handles its own cancel closes itself; any other closes as Escape does.
        if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
        return;
      }
      if (["/library", "/", "/setup"].includes(path.current)) {
        void invoke("leave_app").catch(() => {});
        return;
      }
      const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      if (index > 0) navigate(-1);
      else navigate("/library", { replace: true });
    });
    void listening.then(
      (listener) => {
        if (!active) void listener.unregister();
      },
      () => {},
    );
    return () => {
      active = false;
      void listening.then((listener) => listener.unregister()).catch(() => {});
    };
  }, [navigate]);
}
