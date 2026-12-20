import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, type CSSProperties } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";

import { readerPanelTokens } from "../../features/appearance/appThemes";
import { ConfirmDialog } from "./ConfirmDialog";
import { ContextMenu } from "./ContextMenu";
import { ContextToolbar } from "./ContextToolbar";
import { ThemeScope, themeScopeOf, useThemeScopeOwner } from "./themeScope";

const appWindow = vi.hoisted(() => ({
  close: vi.fn(async () => undefined),
  isMaximized: vi.fn(async () => false),
  minimize: vi.fn(async () => undefined),
  onResized: vi.fn(async () => () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
}));
const platform = vi.hoisted(() => ({ isAndroid: false }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => appWindow }));
vi.mock("../../app/platform", () => platform);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isTauri).mockReturnValue(true);
  platform.isAndroid = false;
});

function renderDialog(onCancel = vi.fn()) {
  render(
    <>
      <button type="button">Opener</button>
      <ConfirmDialog
        confirmLabel="Remove"
        description="Remove this book?"
        onCancel={onCancel}
        onConfirm={vi.fn()}
        open
        title="Remove"
      />
    </>,
  );
  return screen.getByRole("alertdialog");
}

it("keeps the window's title bar usable above an open dialog without changing its focus trap", async () => {
  const onCancel = vi.fn();
  const dialog = renderDialog(onCancel);
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(cancel).toHaveFocus();

  // The title bar is inside the dialog's top layer, where the page's own is inert.
  const caption = dialog.querySelector(".dialog-caption")!;
  expect(caption).toHaveAttribute("data-tauri-drag-region");
  const close = screen.getByRole("button", { name: "Close" });
  const minimize = screen.getByRole("button", { name: "Minimize" });
  expect(caption).toContainElement(close);
  expect(caption).toContainElement(minimize);
  expect(caption).toContainElement(screen.getByRole("button", { name: "Maximize" }));

  // Pressing a window control never takes focus from the dialog, and Tab skips them.
  expect(fireEvent.mouseDown(minimize)).toBe(false);
  await userEvent.click(minimize);
  expect(appWindow.minimize).toHaveBeenCalledOnce();
  await userEvent.click(close);
  expect(appWindow.close).toHaveBeenCalledOnce();
  expect(cancel).toHaveFocus();
  for (const control of caption.querySelectorAll("button")) expect(control.tabIndex).toBe(-1);

  // The strip is not the backdrop: pressing it does not cancel the dialog.
  await userEvent.click(caption);
  expect(onCancel).not.toHaveBeenCalled();
});

it("draws no title bar outside the desktop application", () => {
  vi.mocked(isTauri).mockReturnValue(false);
  const dialog = renderDialog();
  expect(dialog.querySelector(".dialog-caption")).toBeNull();
});

it("draws no title bar on the phone, whose window has none", () => {
  platform.isAndroid = true;
  const dialog = renderDialog();
  expect(dialog.querySelector(".dialog-caption")).toBeNull();
  expect(screen.queryByRole("button", { name: "Minimize" })).toBeNull();
});

it("closes on a backdrop click, not on a drag from inside released over the backdrop", async () => {
  const onCancel = vi.fn();
  const dialog = renderDialog(onCancel);
  const text = screen.getByText("Remove this book?");

  // Selecting text inside and letting go outside clicks the backdrop, where the press didn't start.
  const user = userEvent.setup();
  await user.pointer([
    { keys: "[MouseLeft>]", target: text },
    { target: dialog },
    { keys: "[/MouseLeft]" },
  ]);
  expect(onCancel).not.toHaveBeenCalled();

  await user.click(dialog);
  expect(onCancel).toHaveBeenCalledOnce();
});

it("reopens a busy dialog the browser closed itself, and cancels an idle one", () => {
  const onCancel = vi.fn();
  const { rerender } = render(
    <ConfirmDialog
      busy
      confirmLabel="Remove"
      onCancel={onCancel}
      onConfirm={vi.fn()}
      open
      title="Remove"
    />,
  );
  const dialog = screen.getByRole("alertdialog") as HTMLDialogElement;
  // As Chromium's close watcher does after repeated Escapes, whatever `cancel` asked.
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(dialog).toHaveAttribute("open");
  expect(onCancel).not.toHaveBeenCalled();

  rerender(
    <ConfirmDialog
      confirmLabel="Remove"
      onCancel={onCancel}
      onConfirm={vi.fn()}
      open
      title="Remove"
    />,
  );
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(onCancel).toHaveBeenCalledOnce();
});

it("wears the colors of the part of the app it opens from, outside it in the page", () => {
  const scope = readerPanelTokens({ background: "#1c1a14", text: "#d8b86a" });
  render(
    <ThemeScope.Provider value={scope}>
      <ConfirmDialog
        confirmLabel="Remove"
        description="Remove this note?"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        open
        title="Remove"
      />
      <ContextMenu
        items={[{ label: "Copy", onSelect: vi.fn() }]}
        label="Menu"
        onClose={vi.fn()}
        position={{ x: 10, y: 10 }}
      />
      <ContextToolbar
        items={[{ label: "Copy", onSelect: vi.fn() }]}
        label="Toolbar"
        onClose={vi.fn()}
        position={{ x: 10, y: 10 }}
      />
    </ThemeScope.Provider>,
  );
  for (const surface of [
    screen.getByRole("alertdialog"),
    screen.getByRole("menu", { hidden: true }),
    screen.getByRole("toolbar", { hidden: true }),
  ]) {
    expect(surface.parentElement).toBe(document.body);
    expect(surface.style.getPropertyValue("--accent-base")).toBe("#d8b86a");
    expect(surface.style.getPropertyValue("--surface-selected")).toBe(scope["--accent-soft"]);
    // The tooltips, lists and text menus drawn for an element inside it read them from it.
    expect(surface).toHaveAttribute("data-theme-scope");
    const inside = document.createElement("span");
    surface.append(inside);
    expect(themeScopeOf(inside)).toMatchObject({ "--accent-base": "#d8b86a" });
  }
  expect(themeScopeOf(document.body)).toBeUndefined();
});

it("gives what a scope's owner holds its colors without wearing them", () => {
  const scope = { "--accent-base": "#d8b86a" } as CSSProperties;
  function Owner() {
    const root = useRef<HTMLDivElement>(null);
    useThemeScopeOwner(root, scope);
    return (
      <div ref={root}>
        <p>
          <span>card text</span>
        </p>
      </div>
    );
  }
  const { unmount } = render(<Owner />);
  const text = screen.getByText("card text");
  // A menu or tooltip drawn for the Reader's Wikipedia card, say, wears the Reader's colors.
  expect(themeScopeOf(text)).toBe(scope);
  expect(text.closest("div")).not.toHaveAttribute("data-theme-scope");
  expect(text.closest("div")!.style.getPropertyValue("--accent-base")).toBe("");
  unmount();
  expect(themeScopeOf(text)).toBeUndefined();
});
