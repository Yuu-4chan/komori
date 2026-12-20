import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextToolbar } from "./ContextToolbar";

describe("ContextToolbar", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 200,
      height: 48,
    } as DOMRect);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 700 });
  });
  afterEach(() => vi.restoreAllMocks());

  const items = (copy = vi.fn(), note = vi.fn()) => [
    { label: "Copy", icon: <svg aria-hidden="true" />, onSelect: copy },
    { label: "Add note", icon: <svg aria-hidden="true" />, onSelect: note },
    { label: "Highlight", icon: <svg aria-hidden="true" />, onSelect: vi.fn() },
  ];

  it("shows a row of named icons just above the point, centred on it", () => {
    render(
      <ContextToolbar
        label="Text"
        items={items()}
        onClose={vi.fn()}
        position={{ x: 500, y: 300 }}
      />,
    );
    const toolbar = screen.getByRole("toolbar", { name: "Text" });
    expect(toolbar).toHaveStyle({ left: "400px", top: `${300 - 8 - 48}px` });
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Copy",
      "Add note",
      "Highlight",
    ]);
    // Icons only: the name is the tooltip.
    expect(buttons[0]).toHaveTextContent("");
    expect(buttons[0]).toHaveAttribute("title", "Copy");
  });

  it("goes below without room above, and stays inside the window", () => {
    const view = render(
      <ContextToolbar label="Text" items={items()} onClose={vi.fn()} position={{ x: 20, y: 30 }} />,
    );
    expect(screen.getByRole("toolbar")).toHaveStyle({ left: "8px", top: `${30 + 8}px` });
    view.unmount();
    // From the keyboard it goes below the selection's foot, not its start.
    const keyboard = render(
      <ContextToolbar
        label="Text"
        items={items()}
        onClose={vi.fn()}
        position={{ x: 990, y: 30, below: 52 }}
      />,
    );
    expect(screen.getByRole("toolbar")).toHaveStyle({ left: `${1000 - 200 - 8}px`, top: "60px" });
    keyboard.unmount();
    render(
      <ContextToolbar
        label="Text"
        items={items()}
        onClose={vi.fn()}
        position={{ x: 500, y: 40, below: 690 }}
      />,
    );
    expect(screen.getByRole("toolbar")).toHaveStyle({ top: `${700 - 48 - 8}px` });
  });

  it("moves between buttons with the arrows, acts once on Enter, and gives focus back", async () => {
    const user = userEvent.setup();
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const note = vi.fn();
    const close = vi.fn();
    const view = render(
      <ContextToolbar
        label="Text"
        items={items(vi.fn(), note)}
        onClose={close}
        position={{ x: 500, y: 300, keyboard: true }}
      />,
    );
    expect(screen.getByRole("button", { name: "Copy" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: "Add note" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("button", { name: "Highlight" })).toHaveFocus();
    await user.keyboard("{Home}{ArrowDown}");
    expect(screen.getByRole("button", { name: "Add note" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(close).toHaveBeenCalledOnce();
    expect(note).toHaveBeenCalledOnce();
    view.unmount();
    expect(before).toHaveFocus();
    before.remove();
  });

  it("opened by a right-click, focuses the row, so no button looks chosen", async () => {
    const user = userEvent.setup();
    const view = render(
      <ContextToolbar
        label="Text"
        items={items()}
        onClose={vi.fn()}
        position={{ x: 500, y: 300 }}
      />,
    );
    expect(screen.getByRole("toolbar", { name: "Text" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: "Copy" })).toHaveFocus();
    view.unmount();
    render(
      <ContextToolbar
        label="Text"
        items={items()}
        onClose={vi.fn()}
        position={{ x: 500, y: 300 }}
      />,
    );
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("button", { name: "Highlight" })).toHaveFocus();
  });

  it("closes on Escape, a press elsewhere and a wheel", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(
      <ContextToolbar label="Text" items={items()} onClose={close} position={{ x: 500, y: 300 }} />,
    );
    await user.keyboard("{Escape}");
    expect(close).toHaveBeenCalledTimes(1);
    await user.click(document.body);
    expect(close).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    expect(close).toHaveBeenCalledTimes(3);
  });
});
