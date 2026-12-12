import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ContextMenu } from "./ContextMenu";

describe("ContextMenu", () => {
  it("opens leftward of the point in the mirrored interface", () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 200, height: 80 } as DOMRect);
    document.documentElement.dir = "rtl";
    try {
      const view = render(
        <ContextMenu
          label="Text"
          items={[{ label: "Copy", onSelect: vi.fn() }]}
          onClose={vi.fn()}
          position={{ x: 500, y: 10 }}
        />,
      );
      expect(screen.getByRole("menu")).toHaveStyle({ left: "300px" });
      view.unmount();
      document.documentElement.dir = "";
      render(
        <ContextMenu
          label="Text"
          items={[{ label: "Copy", onSelect: vi.fn() }]}
          onClose={vi.fn()}
          position={{ x: 500, y: 10 }}
        />,
      );
      expect(screen.getByRole("menu")).toHaveStyle({ left: "500px" });
    } finally {
      document.documentElement.dir = "";
      rect.mockRestore();
    }
  });

  it("takes Escape and the arrows before any other key handler", async () => {
    const user = userEvent.setup();
    // Registered first, as the Reader's own keys are.
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    const onClose = vi.fn();
    render(
      <ContextMenu
        label="Text"
        items={[
          { label: "Copy", onSelect: vi.fn() },
          { label: "Look up", onSelect: vi.fn() },
        ]}
        onClose={onClose}
        position={{ x: 10, y: 10 }}
      />,
    );
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Look up" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(behind).not.toHaveBeenCalled();
    document.removeEventListener("keydown", behind);
  });

  it("keeps its focus when its owner renders again, and returns focus as it closes", async () => {
    const user = userEvent.setup();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const items = [
      { label: "Copy", onSelect: vi.fn() },
      { label: "Look up", onSelect: vi.fn() },
    ];
    const first = vi.fn();
    const menu = (onClose: () => void) => (
      <ContextMenu label="Text" items={items} onClose={onClose} position={{ x: 10, y: 10 }} />
    );
    const view = render(menu(first));
    await user.keyboard("{ArrowDown}");
    const later = vi.fn();
    view.rerender(menu(later));
    expect(screen.getByRole("menuitem", { name: "Look up" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(later).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    view.rerender(<ContextMenu label="Text" items={items} onClose={later} position={null} />);
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("closes on Tab or when focus leaves it, and gives the page its keys back", async () => {
    const user = userEvent.setup();
    const opener = document.createElement("button");
    const after = document.createElement("button");
    document.body.append(opener, after);
    opener.focus();
    const onPage = vi.fn();
    document.addEventListener("keydown", onPage);
    const items = [
      { label: "Copy", onSelect: vi.fn() },
      { label: "Look up", onSelect: vi.fn() },
      { label: "Note", onSelect: vi.fn() },
    ];
    let open = true;
    const onClose = vi.fn(() => {
      open = false;
    });
    const menu = () => (
      <ContextMenu
        label="Text"
        items={items}
        onClose={onClose}
        position={open ? { x: 10, y: 10 } : null}
      />
    );
    const view = render(menu());
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "Note" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
    await user.keyboard("{Tab}");
    expect(onClose).toHaveBeenCalledOnce();
    view.rerender(menu());
    await user.keyboard("{ArrowDown}");
    expect(onPage).toHaveBeenCalledWith(expect.objectContaining({ key: "ArrowDown" }));

    open = true;
    onClose.mockClear();
    view.rerender(menu());
    after.focus();
    expect(onClose).toHaveBeenCalledOnce();
    document.removeEventListener("keydown", onPage);
    view.unmount();
    opener.remove();
    after.remove();
  });

  it("flips to the pointer's other side where the window has no room, instead of covering it", () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 200, height: 80 } as DOMRect);
    const place = (x: number, y: number) => {
      const view = render(
        <ContextMenu
          label="Text"
          items={[{ label: "Copy", onSelect: vi.fn() }]}
          onClose={vi.fn()}
          position={{ x, y }}
        />,
      );
      const { left, top } = screen.getByRole("menu").style;
      view.unmount();
      return [left, top];
    };
    try {
      // Near the right and bottom edges it opens left of and above the point.
      expect(place(window.innerWidth - 20, window.innerHeight - 10)).toEqual([
        `${window.innerWidth - 220}px`,
        `${window.innerHeight - 90}px`,
      ]);
      // Mirrored, it opens leftward; near the left edge it flips to the right of the point.
      document.documentElement.dir = "rtl";
      expect(place(30, 10)).toEqual(["30px", "10px"]);
      expect(place(500, 10)).toEqual(["300px", "10px"]);
    } finally {
      document.documentElement.dir = "";
      rect.mockRestore();
    }
  });
});
