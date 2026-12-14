import { render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { BookEditDialog } from "../../features/library/BookEditDialog";
import type { LibraryBook } from "../../features/library/libraryApi";
import { DeleteConfirm } from "../../features/reader/DeleteConfirm";
import { ConfirmDialog } from "./ConfirmDialog";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
  invoke: vi.fn(),
  isTauri: () => false,
}));

// The browser's dialog: `close()` queues its `close` event as a task, as Chromium does.
const original = {
  close: HTMLDialogElement.prototype.close,
  showModal: HTMLDialogElement.prototype.showModal,
};
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.open) return;
    this.removeAttribute("open");
    setTimeout(() => this.dispatchEvent(new Event("close")));
  };
});
afterEach(() => {
  HTMLDialogElement.prototype.close = original.close;
  HTMLDialogElement.prototype.showModal = original.showModal;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// In dev, StrictMode mounts each component, unmounts it and mounts it again: the close the
// first cleanup makes must not cancel a dialog that opens already shown.
it("keeps a dialog that mounts open shown under StrictMode, and still cancels on a real close", async () => {
  const onCancel = vi.fn();
  render(
    <StrictMode>
      <ConfirmDialog
        confirmLabel="Remove"
        onCancel={onCancel}
        onConfirm={vi.fn()}
        open
        title="Remove"
      />
    </StrictMode>,
  );
  await settle();
  const dialog = screen.getByRole("alertdialog") as HTMLDialogElement;
  expect(dialog.open).toBe(true);
  expect(onCancel).not.toHaveBeenCalled();

  // A close the browser makes (its close watcher) still cancels.
  dialog.close();
  await settle();
  expect(onCancel).toHaveBeenCalledOnce();
});

it("keeps the Reader's delete confirmation open under StrictMode", async () => {
  const onCancel = vi.fn();
  render(
    <StrictMode>
      <DeleteConfirm onCancel={onCancel} onConfirm={vi.fn()} title="Delete note" />
    </StrictMode>,
  );
  await settle();
  expect((screen.getByRole("alertdialog") as HTMLDialogElement).open).toBe(true);
  expect(onCancel).not.toHaveBeenCalled();
});

it("keeps the Library's Edit dialog open under StrictMode, for one book and for several", async () => {
  const onCancel = vi.fn();
  const book = (id: string) =>
    ({ id, title: `Book ${id}`, author: "Author", fileName: `${id}.epub` }) as LibraryBook;
  const { rerender } = render(
    <StrictMode>
      <BookEditDialog
        books={[book("a")]}
        busy={false}
        error={null}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />
    </StrictMode>,
  );
  await settle();
  expect((screen.getByRole("dialog") as HTMLDialogElement).open).toBe(true);

  // Each opening is keyed to its books, so it mounts anew.
  rerender(
    <StrictMode>
      <BookEditDialog
        books={null}
        busy={false}
        error={null}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />
    </StrictMode>,
  );
  rerender(
    <StrictMode>
      <BookEditDialog
        books={[book("a"), book("b")]}
        busy={false}
        error={null}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />
    </StrictMode>,
  );
  await settle();
  expect((screen.getByRole("dialog") as HTMLDialogElement).open).toBe(true);
  expect(onCancel).not.toHaveBeenCalled();
});
