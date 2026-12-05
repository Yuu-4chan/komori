import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { BrowserRouter, MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "../components/ui/ConfirmDialog";

const back = vi.hoisted(() => ({
  handler: null as null | (() => void),
  unregister: vi.fn(async () => undefined),
  /** Holds the registration until the test resolves it, when set. */
  hold: null as null | Promise<void>,
}));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (handler: () => void) => {
    back.handler = handler;
    if (back.hold) await back.hold;
    return { unregister: back.unregister };
  }),
}));
const invoke = vi.hoisted(() =>
  vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => undefined),
);
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));

const { useBackButton, useBackCloser } = await import("./system");

/** Presses Android's Back once the page listens for it. */
async function pressBack() {
  await waitFor(() => expect(back.handler).not.toBeNull());
  act(() => back.handler?.());
}

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function BackButton() {
  useBackButton();
  return <Where />;
}

function Closer({ name, onClose }: { name: string; onClose: (name: string) => void }) {
  useBackCloser(true, () => onClose(name));
  return null;
}

const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  // The previous test's page unregisters as it unmounts, after its own afterEach.
  vi.clearAllMocks();
  back.handler = null;
  back.hold = null;
  // jsdom's dialog has no close(); the browser's removes `open`.
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});

describe("Android's Back", () => {
  it("runs only the latest open closer, then the one opened before it", async () => {
    const closed = vi.fn();
    const { rerender } = render(
      <MemoryRouter initialEntries={["/reader/1"]}>
        <BackButton />
        <Closer name="sheet" onClose={closed} />
        <Closer name="menu" onClose={closed} />
      </MemoryRouter>,
    );
    await pressBack();
    expect(closed.mock.calls).toEqual([["menu"]]);
    expect(where()).toBe("/reader/1");
    expect(invoke).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter initialEntries={["/reader/1"]}>
        <BackButton />
        <Closer name="sheet" onClose={closed} />
      </MemoryRouter>,
    );
    act(() => back.handler?.());
    expect(closed.mock.calls).toEqual([["menu"], ["sheet"]]);
    expect(where()).toBe("/reader/1");
  });

  it("cancels an open confirmation, which stays open while it is busy", async () => {
    const cancel = vi.fn();
    function Confirm({ busy }: { busy: boolean }) {
      return (
        <ConfirmDialog
          busy={busy}
          confirmLabel="Remove"
          onCancel={cancel}
          onConfirm={() => {}}
          open
          title="Remove this book?"
        />
      );
    }
    const { rerender } = render(
      <MemoryRouter initialEntries={["/library"]}>
        <BackButton />
        <Confirm busy />
      </MemoryRouter>,
    );
    await pressBack();
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog").hasAttribute("open")).toBe(true);
    expect(invoke).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter initialEntries={["/library"]}>
        <BackButton />
        <Confirm busy={false} />
      </MemoryRouter>,
    );
    act(() => back.handler?.());
    expect(cancel).toHaveBeenCalledTimes(1);
    // The confirmation's owner closes it; Back does not leave the app instead.
    expect(invoke).not.toHaveBeenCalled();
  });

  it("closes a dialog opened from a sheet before the sheet", async () => {
    const closed = vi.fn();
    const cancel = vi.fn();
    render(
      <MemoryRouter initialEntries={["/reader/1"]}>
        <BackButton />
        <Closer name="notes" onClose={closed} />
        <ConfirmDialog
          confirmLabel="Save"
          dialogRole="dialog"
          onCancel={cancel}
          onConfirm={() => {}}
          open
          title="Edit note"
        />
      </MemoryRouter>,
    );
    await pressBack();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
  });

  it("closes a menu opened from a dialog before the dialog, and once it is closed, the menu", async () => {
    const closed = vi.fn();
    const cancel = vi.fn();
    function Page({ menu, dialog }: { menu: boolean; dialog: boolean }) {
      return (
        <MemoryRouter initialEntries={["/statistics"]}>
          <BackButton />
          <ConfirmDialog
            confirmLabel="Save"
            dialogRole="dialog"
            onCancel={cancel}
            onConfirm={() => {}}
            open={dialog}
            title="Finished"
          />
          {menu && <Closer name="calendar" onClose={closed} />}
        </MemoryRouter>
      );
    }
    const { rerender } = render(<Page dialog menu={false} />);
    rerender(<Page dialog menu />);
    await pressBack();
    expect(closed.mock.calls).toEqual([["calendar"]]);
    expect(cancel).not.toHaveBeenCalled();
    // The dialog closed some other way: the menu it opened still closes on Back.
    rerender(<Page dialog={false} menu />);
    act(() => back.handler?.());
    expect(closed).toHaveBeenCalledTimes(2);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("closes any other open dialog as Escape does", async () => {
    render(
      <MemoryRouter initialEntries={["/library"]}>
        <BackButton />
        <dialog open aria-label="Plain">
          Plain
        </dialog>
      </MemoryRouter>,
    );
    await pressBack();
    expect(screen.getByRole("dialog", { hidden: true }).hasAttribute("open")).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("leaves the app from the Library, and returns to it from a group", async () => {
    render(
      <MemoryRouter initialEntries={["/library?group=x"]}>
        <BackButton />
      </MemoryRouter>,
    );
    await pressBack();
    expect(where()).toBe("/library");
    expect(invoke).not.toHaveBeenCalled();

    act(() => back.handler?.());
    expect(invoke).toHaveBeenCalledWith("leave_app");
    expect(where()).toBe("/library");
  });

  it("returns to the page before, and from a first page to the Library", async () => {
    let go: ReturnType<typeof useNavigate> = () => {};
    function Navigator() {
      go = useNavigate();
      return null;
    }
    window.history.replaceState(null, "", "/reader/1");
    render(
      <BrowserRouter>
        <BackButton />
        <Navigator />
      </BrowserRouter>,
    );
    expect(window.history.state?.idx).toBe(0);
    act(() => go("/statistics"));
    expect(where()).toBe("/statistics");
    expect(window.history.state?.idx).toBe(1);

    await pressBack();
    await waitFor(() => expect(where()).toBe("/reader/1"));
    expect(window.history.state?.idx).toBe(0);
    const length = window.history.length;

    // Nothing before it: the Library replaces this page.
    act(() => back.handler?.());
    await waitFor(() => expect(where()).toBe("/library"));
    expect(window.history.length).toBe(length);
    expect(window.history.state?.idx).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("stops listening when the page closes before Android registers it", async () => {
    let registered = () => {};
    back.hold = new Promise<void>((resolve) => (registered = resolve));
    function Toggle() {
      const [shown, setShown] = useState(true);
      return (
        <>
          {shown && <BackButton />}
          <button type="button" onClick={() => setShown(false)}>
            Hide
          </button>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={["/reader/1"]}>
        <Toggle />
      </MemoryRouter>,
    );
    await waitFor(() => expect(back.handler).not.toBeNull());
    act(() => screen.getByRole("button", { name: "Hide" }).click());
    expect(back.unregister).not.toHaveBeenCalled();

    await act(async () => registered());
    await waitFor(() => expect(back.unregister).toHaveBeenCalled());
  });
});
