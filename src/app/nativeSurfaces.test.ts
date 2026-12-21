import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { invoke } from "@tauri-apps/api/core";

import {
  editableField,
  guardDocument,
  isBrowserShortcut,
  setSurfaceHost,
  type SurfaceHost,
} from "./nativeSurfaces";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => {}),
}));

const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

describe("browser surfaces", () => {
  let host: { [K in keyof SurfaceHost]: Mock<SurfaceHost[K]> };
  let cleanups: (() => void)[];

  beforeEach(() => {
    vi.useFakeTimers();
    host = {
      tooltip: vi.fn<SurfaceHost["tooltip"]>(),
      menu: vi.fn<SurfaceHost["menu"]>(),
      list: vi.fn<SurfaceHost["list"]>(),
    };
    cleanups = [setSurfaceHost(host), guardDocument(document)];
  });
  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("knows the browser's own shortcuts and leaves Komori's and editing keys alone", () => {
    for (const init of [
      { key: "p", ctrlKey: true },
      { key: "F", ctrlKey: true, shiftKey: true },
      { key: "r", ctrlKey: true },
      { key: "s", metaKey: true },
      { key: "u", ctrlKey: true },
      { key: "F5" },
      { key: "F7" },
      { key: "F3" },
    ])
      expect(isBrowserShortcut(key(init))).toBe(true);
    for (const init of [
      { key: "c", ctrlKey: true },
      { key: "v", ctrlKey: true },
      { key: "a", ctrlKey: true },
      { key: "b", ctrlKey: true },
      { key: "p" },
      { key: "p", ctrlKey: true, altKey: true },
      { key: "Escape" },
    ])
      expect(isBrowserShortcut(key(init))).toBe(false);
  });

  it("knows the browser's shortcuts by the key's place under a non-Latin layout", () => {
    // Russian: Ctrl+S gives "ы", Ctrl+R "к", Ctrl+P "з"; WebView2 matches the key itself.
    for (const init of [
      { key: "ы", code: "KeyS", ctrlKey: true },
      { key: "к", code: "KeyR", ctrlKey: true },
      { key: "з", code: "KeyP", ctrlKey: true },
      { key: "σ", code: "KeyS", ctrlKey: true },
    ])
      expect(isBrowserShortcut(key(init))).toBe(true);
    expect(isBrowserShortcut(key({ key: "с", code: "KeyC", ctrlKey: true }))).toBe(false);
    // Select all under a Russian layout must not select the app either.
    const selectAll = key({
      key: "ф",
      code: "KeyA",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(selectAll);
    expect(selectAll.defaultPrevented).toBe(true);
  });

  it("blocks browser shortcuts only after Komori's own handlers had their turn", () => {
    let seenPrevented: boolean | null = null;
    const own = (event: KeyboardEvent) => (seenPrevented = event.defaultPrevented);
    document.addEventListener("keydown", own);
    const print = key({ key: "p", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(print);
    expect(seenPrevented).toBe(false);
    expect(print.defaultPrevented).toBe(true);
    const copy = key({ key: "c", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(false);
    document.removeEventListener("keydown", own);
  });

  it("blocks page Select all while preserving text editing and ordinary selection", () => {
    document.body.innerHTML = `<p>Readable text</p><input /><input type="search" />
      <input type="number" /><input readonly /><textarea></textarea><input type="checkbox" />
      <select><option>Choice</option></select><div contenteditable="plaintext-only"><b>Edit</b>
      <span contenteditable="false">Fixed</span></div><div role="textbox"><b>Edit</b></div>`;
    const press = (target: Element, init: KeyboardEventInit = {}) => {
      const event = key({ key: "a", ctrlKey: true, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    for (const target of document.querySelectorAll(
      'input:not([type="checkbox"]), textarea, [contenteditable] > b, [role="textbox"] > b',
    ))
      expect(press(target)).toBe(false);
    for (const target of [
      document.body,
      ...document.querySelectorAll('p, input[type="checkbox"], select, [contenteditable="false"]'),
    ]) {
      expect(press(target)).toBe(true);
      expect(press(target, { ctrlKey: false, metaKey: true })).toBe(true);
      expect(press(target, { repeat: true })).toBe(true);
      expect(press(target, { shiftKey: true })).toBe(true);
    }
    expect(press(document.body, { ctrlKey: false })).toBe(false);
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("p")!);
    document.getSelection()!.addRange(range);
    expect(press(document.body)).toBe(true);
    expect(document.getSelection()!.toString()).toBe("Readable text");
  });

  it("shows a title as Komori's tooltip and gives the title back on leaving", () => {
    document.body.innerHTML = '<button title="Add books"><span>+</span></button><p>Away</p>';
    const button = document.querySelector("button")!;
    button.firstElementChild!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    expect(button).not.toHaveAttribute("title");
    expect(host.tooltip).not.toHaveBeenCalledWith(expect.objectContaining({ text: "Add books" }));
    vi.advanceTimersByTime(700);
    expect(host.tooltip).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Add books" }));
    button.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        relatedTarget: document.querySelector("p"),
      }),
    );
    expect(host.tooltip).toHaveBeenLastCalledWith(null);
    expect(button).toHaveAttribute("title", "Add books");
  });

  it("shows a title to a touch held as long, also a disabled control's, and keeps it a moment", () => {
    document.body.innerHTML =
      '<button disabled title="Add to Anki. The note type has no fields."><span>+</span></button>';
    const button = document.querySelector("button")!;
    const touch = (type: string) =>
      button.firstElementChild!.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerType: "touch" }),
      );
    // A tap shows nothing.
    touch("pointerover");
    touch("pointerdown");
    vi.advanceTimersByTime(200);
    touch("pointerup");
    touch("pointerout");
    vi.advanceTimersByTime(1_000);
    expect(host.tooltip).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.any(String) }),
    );
    expect(button).toHaveAttribute("title");

    // A press held, through Android's long press, shows it until a moment after lifting.
    touch("pointerover");
    touch("pointerdown");
    const longPress = new PointerEvent("contextmenu", { bubbles: true, pointerType: "touch" });
    button.dispatchEvent(longPress);
    vi.advanceTimersByTime(700);
    expect(host.tooltip).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Add to Anki. The note type has no fields." }),
    );
    touch("pointerup");
    touch("pointerout");
    vi.advanceTimersByTime(1_000);
    expect(host.tooltip).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Add to Anki. The note type has no fields." }),
    );
    vi.advanceTimersByTime(600);
    expect(host.tooltip).toHaveBeenLastCalledWith(null);
    expect(button).toHaveAttribute("title", "Add to Anki. The note type has no fields.");
  });

  it("answers a right-click with Komori's text menu, or with nothing", () => {
    document.body.innerHTML =
      '<input aria-label="Search" value="cats" /><input type="checkbox" /><div class="empty"></div>';
    const press = (target: Element, prevented = false) => {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 20,
        clientY: 30,
      });
      if (prevented)
        target.addEventListener("contextmenu", (e) => e.preventDefault(), { once: true });
      target.dispatchEvent(event);
      return event;
    };

    const field = document.querySelector("input")!;
    expect(press(field).defaultPrevented).toBe(true);
    expect(host.menu).toHaveBeenLastCalledWith({
      x: 20,
      y: 30,
      field,
      selection: "",
      target: field,
    });

    host.menu.mockClear();
    expect(press(document.querySelector(".empty")!).defaultPrevented).toBe(true);
    expect(press(document.querySelector('[type="checkbox"]')!).defaultPrevented).toBe(true);
    expect(host.menu).not.toHaveBeenCalled();

    // A card's own menu has already answered.
    press(document.querySelector(".empty")!, true);
    expect(host.menu).not.toHaveBeenCalled();
  });

  it("opens Komori's list for a select and for a field's suggestions", () => {
    document.body.innerHTML = `
      <select aria-label="Keep"><option value="1">1</option><option value="2">2</option></select>
      <input aria-label="Series name" list="names" />
      <datalist id="names"><option value="Cat Tales"></option><option value="Dog Days"></option></datalist>`;
    const select = document.querySelector("select")!;
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    select.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(host.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "select", element: select }),
    );

    const input = document.querySelector<HTMLInputElement>('[aria-label="Series name"]')!;
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(input).not.toHaveAttribute("list");
    expect(input).toHaveAttribute("role", "combobox");
    expect(host.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "suggestions", options: ["Cat Tales", "Dog Days"] }),
    );
    input.value = "cat";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(host.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "suggestions", options: ["Cat Tales"] }),
    );
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(host.list).toHaveBeenLastCalledWith(null);
  });

  it("keeps links and images in the window", () => {
    document.body.innerHTML = '<a href="/settings">Settings</a><img alt="" src="data:," />';
    const link = document.querySelector("a")!;
    for (const init of [{ ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      const click = new MouseEvent(init.button === 1 ? "auxclick" : "click", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
    }
    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    document.querySelector("img")!.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
    const middle = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
    document.body.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
  });

  it("opens a plain click on an outside link in the system browser, and leaves Komori's own links", () => {
    document.body.innerHTML = '<a href="https://example.com/x">Out</a><a href="/settings">In</a>';
    const [outside, inside] = document.querySelectorAll("a");
    const plain = () => new MouseEvent("click", { bubbles: true, cancelable: true });
    const out = plain();
    outside.dispatchEvent(out);
    expect(out.defaultPrevented).toBe(true);
    expect(invoke).toHaveBeenCalledWith("open_external_link", { url: "https://example.com/x" });
    vi.mocked(invoke).mockClear();
    inside.addEventListener("click", (event) => event.preventDefault());
    const own = plain();
    inside.dispatchEvent(own);
    expect(invoke).not.toHaveBeenCalledWith("open_external_link", expect.anything());
  });

  it("sends every outside link in the app's source through ExternalLink", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".tsx") && !name.endsWith(".test.tsx")) files.push(path);
      }
    };
    walk("src");
    const plain = files.filter((path) =>
      /<a\s[^>]*href=\{?["'`]https?:/.test(readFileSync(path, "utf8")),
    );
    expect(plain).toEqual([]);
  });

  it("edits only text fields", () => {
    document.body.innerHTML =
      '<input /><input type="search" /><input type="range" /><textarea></textarea><span></span>';
    const [text, search, range] = Array.from(document.querySelectorAll("input"));
    expect(editableField(text)).toBe(text);
    expect(editableField(search)).toBe(search);
    expect(editableField(range)).toBeNull();
    expect(editableField(document.querySelector("textarea"))).not.toBeNull();
    expect(editableField(document.querySelector("span"))).toBeNull();
  });

  it("prevents file, link and text drop navigation in the app and book frames while keeping own handlers and cleanup", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const book = frame.contentDocument!;
    const unguardBook = guardDocument(book);
    cleanups.push(unguardBook);
    const dispatch = (doc: Document, type: string, types: string[], target?: Element) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { types, dropEffect: "copy" } });
      (target ?? doc.body).dispatchEvent(event);
      return event;
    };
    for (const doc of [document, book]) {
      const own = vi.fn();
      doc.addEventListener("drop", own);
      expect(dispatch(doc, "dragover", ["Files"]).defaultPrevented).toBe(true);
      expect(dispatch(doc, "drop", ["Files"]).defaultPrevented).toBe(true);
      expect(own).toHaveBeenCalledOnce();
      // A link or text dragged from a browser is refused, except in a text field.
      const link = ["text/uri-list", "text/plain"];
      const over = dispatch(doc, "dragover", link);
      expect(over.defaultPrevented).toBe(true);
      expect((over as DragEvent).dataTransfer!.dropEffect).toBe("none");
      expect(dispatch(doc, "drop", link).defaultPrevented).toBe(true);
      expect(dispatch(doc, "drop", ["text/html"]).defaultPrevented).toBe(true);
      const field = doc.createElement("input");
      doc.body.append(field);
      expect(dispatch(doc, "dragover", link, field).defaultPrevented).toBe(false);
      expect(dispatch(doc, "drop", link, field).defaultPrevented).toBe(false);
      field.remove();
      doc.removeEventListener("drop", own);
    }
    cleanups[1]();
    unguardBook();
    expect(dispatch(document, "drop", ["Files"]).defaultPrevented).toBe(false);
    expect(dispatch(book, "drop", ["Files"]).defaultPrevented).toBe(false);
  });
});
