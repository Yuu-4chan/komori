import { afterEach, describe, expect, it } from "vitest";

import { selectAllKey, selectionKeyTarget } from "./selectionKeyboard";

const key = (target: Element, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "target", { value: target });
  return event;
};

describe("selection keys", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("act in the collection and on the page, never while typing, in a control or under a modal", () => {
    document.body.innerHTML = `
      <main class="collection">
        <button id="card">Book</button>
        <input id="search" type="search" />
        <input id="check" type="checkbox" />
        <textarea id="note"></textarea>
        <select id="sort"><option>Title</option></select>
        <div role="listbox"><span id="option">A</span></div>
        <div role="combobox"><span id="combo">B</span></div>
        <div contenteditable="true"><span id="editable">C</span></div>
      </main>
      <aside><button id="outside">Other</button></aside>`;
    const at = (id: string) => document.getElementById(id)!;
    expect(selectionKeyTarget(key(at("card")), ".collection")).toBe(true);
    expect(selectionKeyTarget(key(at("check")), ".collection")).toBe(true);
    expect(selectionKeyTarget(key(document.body), ".collection")).toBe(true);
    for (const id of ["search", "note", "sort", "option", "combo", "editable", "outside"])
      expect(selectionKeyTarget(key(at(id)), ".collection"), id).toBe(false);
    // Repeats, IME composition, Shift and Alt, and keys already handled are left alone.
    for (const init of [
      { repeat: true },
      { isComposing: true },
      { shiftKey: true },
      { altKey: true },
    ])
      expect(selectionKeyTarget(key(at("card"), init), ".collection")).toBe(false);
    const handled = key(at("card"));
    handled.preventDefault();
    expect(selectionKeyTarget(handled, ".collection")).toBe(false);

    // Any open modal elsewhere on the page, a dialog or not, keeps the keys from the collection.
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    expect(selectionKeyTarget(key(at("card")), ".collection")).toBe(false);
    modal.remove();
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    expect(selectionKeyTarget(key(at("card")), ".collection")).toBe(false);
  });

  it("selects all with Ctrl+A or Cmd+A only", () => {
    const target = document.body;
    expect(selectAllKey(key(target, { key: "a", code: "KeyA", ctrlKey: true }))).toBe(true);
    expect(selectAllKey(key(target, { key: "a", code: "KeyA", metaKey: true }))).toBe(true);
    expect(selectAllKey(key(target, { key: "a", code: "KeyA" }))).toBe(false);
    expect(
      selectAllKey(key(target, { key: "a", code: "KeyA", ctrlKey: true, metaKey: true })),
    ).toBe(false);
  });
});
