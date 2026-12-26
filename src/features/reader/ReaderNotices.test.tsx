import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../appearance/AppearanceProvider";
import type { AppearancePreferences } from "../appearance/appearancePreferences";
import {
  declineBookCompletion,
  getCompletionOffer,
  markBooksCompleted,
} from "../library/libraryApi";
import { endReaderHint, getReaderHintPending } from "../startup/startupApi";
import type { ReaderIdentity } from "./readerIdentity";
import { isNearEnd } from "./ReaderNotices";
import { ReaderShell } from "./ReaderShell";
import type { ReaderBookProgress, ReaderRendererFactory } from "./renderer";

vi.mock("../library/libraryApi", async (original) => ({
  ...(await original<typeof import("../library/libraryApi")>()),
  getCompletionOffer: vi.fn(),
  declineBookCompletion: vi.fn(),
  markBooksCompleted: vi.fn(),
}));
vi.mock("../startup/startupApi", async (original) => ({
  ...(await original<typeof import("../startup/startupApi")>()),
  getReaderHintPending: vi.fn(),
  endReaderHint: vi.fn(),
}));

const book = {
  id: "book-1",
  title: "Quiet Hours",
  author: "A Reader",
  availability: "available" as const,
  hasCover: false,
};
const ask = "Finished this book?";
const shiftHint = "Hold Shift over a word to look it up.";
const menuHint = "Move the pointer to the left edge to open the menu.";

const at = (current: number, total = 100_000): ReaderBookProgress => ({
  unit: "characters",
  current,
  total,
  chapter: { current: 0, total: 10 },
});

async function open({
  opened,
  saved = {},
}: { opened?: true; saved?: Partial<AppearancePreferences> } = {}) {
  let publish!: (progress: ReaderBookProgress) => void;
  const factory: ReaderRendererFactory = () => ({
    mount: async (_host, _signal, _turns, _document, _contents, _position, onProgress) => {
      publish = onProgress!;
      return "ready" as const;
    },
    advancePage: vi.fn(async () => {}),
    retreatPage: vi.fn(async () => {}),
    dispose: vi.fn(),
  });
  const identity = {
    status: "book",
    book: { ...book, series: null },
    cover: null,
    ...(opened ? { opened } : {}),
  } as ReaderIdentity;
  const store = { load: async () => saved, save: vi.fn() };
  render(
    <MemoryRouter>
      <AppearanceProvider store={store}>
        <ReaderShell rendererFactory={factory} identity={identity} />
      </AppearanceProvider>
    </MemoryRouter>,
  );
  await screen.findByText("Reader ready");
  return async (progress: ReaderBookProgress) => {
    await act(async () => publish(progress));
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCompletionOffer).mockResolvedValue(true);
  vi.mocked(declineBookCompletion).mockResolvedValue();
  vi.mocked(markBooksCompleted).mockResolvedValue([book.id]);
  vi.mocked(getReaderHintPending).mockResolvedValue(false);
  vi.mocked(endReaderHint).mockResolvedValue();
});

describe("the question at the end of a book", () => {
  it("counts the last page or so as the end, also of a short book", () => {
    expect(isNearEnd(at(99_499))).toBe(false);
    expect(isNearEnd(at(99_500))).toBe(true);
    expect(isNearEnd(at(100_000))).toBe(true);
    expect(isNearEnd({ unit: "words", current: 9_700, total: 10_000 })).toBe(false);
    expect(isNearEnd({ unit: "words", current: 9_750, total: 10_000 })).toBe(true);
    // The first page of a story of 400 characters is not its end.
    expect(isNearEnd(at(0, 400))).toBe(false);
    expect(isNearEnd(at(400, 400))).toBe(true);
    expect(isNearEnd(at(0, 0))).toBe(false);
  });

  it("asks only there, and marks the book on a yes", async () => {
    const user = userEvent.setup();
    const go = await open();
    await go(at(50_000));
    expect(getCompletionOffer).not.toHaveBeenCalled();
    await go(at(99_600));
    expect(await screen.findByText(ask)).toBeInTheDocument();
    expect(markBooksCompleted).not.toHaveBeenCalled();
    // Turning back puts it away; coming back asks again.
    await go(at(90_000));
    expect(screen.queryByText(ask)).not.toBeInTheDocument();
    await go(at(100_000));
    await screen.findByText(ask);
    await user.click(screen.getByRole("button", { name: "Mark as completed" }));
    expect(await screen.findByText("Marked as completed.")).toBeInTheDocument();
    expect(markBooksCompleted).toHaveBeenCalledExactlyOnceWith([book.id]);
    expect(screen.queryByText(ask)).not.toBeInTheDocument();
    expect(declineBookCompletion).not.toHaveBeenCalled();
  });

  it("keeps a no with the book", async () => {
    const user = userEvent.setup();
    const go = await open();
    await go(at(99_600));
    await screen.findByText(ask);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(ask)).not.toBeInTheDocument();
    expect(declineBookCompletion).toHaveBeenCalledExactlyOnceWith(book.id);
    expect(markBooksCompleted).not.toHaveBeenCalled();
  });

  it("stays, saying so, when the book could not be marked", async () => {
    vi.mocked(markBooksCompleted).mockRejectedValue(new Error("private detail"));
    const user = userEvent.setup();
    const go = await open();
    await go(at(99_600));
    await screen.findByText(ask);
    await user.click(screen.getByRole("button", { name: "Mark as completed" }));
    expect(await screen.findByText("The change could not be saved.")).toBeInTheDocument();
    expect(screen.getByText(ask)).toBeInTheDocument();
    expect(screen.queryByText(/private detail/)).not.toBeInTheDocument();
  });

  it("never asks about a completed or declined book, nor one outside the Library", async () => {
    vi.mocked(getCompletionOffer).mockResolvedValue(false);
    const go = await open();
    await go(at(100_000));
    await waitFor(() => expect(getCompletionOffer).toHaveBeenCalledWith(book.id));
    expect(screen.queryByText(ask)).not.toBeInTheDocument();
  });

  it("never asks about a book opened from a folder", async () => {
    const go = await open({ opened: true });
    await go(at(100_000));
    expect(getCompletionOffer).not.toHaveBeenCalled();
    expect(screen.queryByText(ask)).not.toBeInTheDocument();
  });
});

describe("the hint in a new reader's first book", () => {
  it("tells how to look a word up and open the menu, once", async () => {
    vi.mocked(getReaderHintPending).mockResolvedValue(true);
    const user = userEvent.setup();
    const go = await open({ saved: { readerSidebarPinned: false } });
    expect(await screen.findByText(menuHint)).toBeInTheDocument();
    expect(screen.getByText(shiftHint)).toBeInTheDocument();
    // One notice at a time.
    await go(at(100_000));
    expect(screen.queryByText(ask)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText(menuHint)).not.toBeInTheDocument();
    expect(endReaderHint).toHaveBeenCalledOnce();
    expect(await screen.findByText(ask)).toBeInTheDocument();
  });

  it("leaves lookups out where they are off", async () => {
    vi.mocked(getReaderHintPending).mockResolvedValue(true);
    await open({ saved: { readerSidebarPinned: false, readerPopupEnabled: false } });
    expect(await screen.findByText(menuHint)).toBeInTheDocument();
    expect(screen.queryByText(shiftHint)).not.toBeInTheDocument();
  });

  it("is not shown to someone who had Komori before", async () => {
    await open({ saved: { readerSidebarPinned: false } });
    await waitFor(() => expect(getReaderHintPending).toHaveBeenCalled());
    expect(screen.queryByText(menuHint)).not.toBeInTheDocument();
  });
});
