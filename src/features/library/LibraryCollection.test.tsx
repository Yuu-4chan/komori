import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LibraryBook } from "./libraryApi";
import type { ScrollPlace } from "./libraryCache";
import { LibraryCollection } from "./LibraryCollection";

const books = Array.from(
  { length: 1000 },
  (_, index) => ({ id: `book-${index}`, title: `Book ${index}` }) as LibraryBook,
);
const sections = [{ key: "all", title: null, books }];
const renderBook = (book: LibraryBook) => (
  <article className="library-book" data-catalog-id={book.id} key={book.id}>
    <button className="library-book__open" type="button">
      {book.title}
    </button>
  </article>
);

// jsdom has no layout: the probe reports `columns` tracks of 100 px, every row is as tall as the
// collection's estimate for them (246.5 px), and the list moves up as its container scrolls.
const rowHeight = (100 * 2.85) / 2 + 104;
let columns = 4;
let scroller: HTMLElement | null = null;
const observers: (() => void)[] = [];

beforeEach(() => {
  columns = 4;
  scroller = null;
  observers.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(() => callback([], this as unknown as ResizeObserver));
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = this.classList.contains("library-books--virtual") ? -(scroller?.scrollTop ?? 0) : 0;
    return { top, bottom: top, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
  });
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    if (!(element as HTMLElement).classList?.contains("library-books__probe"))
      return computed(element, pseudo);
    return {
      gridTemplateColumns: Array.from({ length: columns }, () => "100px").join(" "),
      rowGap: "0px",
    } as CSSStyleDeclaration;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderCollection(
  onScroll?: (place: ScrollPlace) => void,
  shown: { key: string; title: string | null; books: LibraryBook[] }[] = sections,
) {
  render(
    <MemoryRouter>
      <div style={{ overflowY: "auto" }}>
        <LibraryCollection
          groupLink={() => "/library"}
          onScroll={onScroll}
          renderBook={renderBook}
          sections={shown}
          view="grid"
        />
      </div>
    </MemoryRouter>,
  );
  scroller = document.querySelector<HTMLElement>("[style*=overflow]");
}

/** Scrolls until the card of `shown` is rendered. */
async function scrollTo(scrollTop: number, shown: string) {
  scroller!.scrollTop = scrollTop;
  fireEvent.scroll(scroller!);
  await screen.findByText(shown);
}

/** The window is resized to `next` columns. */
function relayout(next: number) {
  columns = next;
  act(() => observers.forEach((observe) => observe()));
}

describe("LibraryCollection", () => {
  it("keeps the book at the view's top through relayouts until the reader scrolls", async () => {
    const onScroll = vi.fn<(place: ScrollPlace) => void>();
    renderCollection(onScroll);
    await screen.findByText("Book 0");
    // Row 178 of four books, 30 px of it above the view: its first book is book 712.
    const place = 178 * rowHeight + 30;
    await scrollTo(place, "Book 712");
    await waitFor(() => expect(onScroll).toHaveBeenLastCalledWith(expect.anything()));
    expect(onScroll.mock.lastCall?.[0].anchor?.key).toBe("all#book-712");

    // At three columns book 712 is in the row starting at book 711; back at four it is in row
    // 178 again, not in row 177 where book 711 is.
    for (const next of [3, 4, 3, 4]) {
      relayout(next);
      await screen.findByText("Book 712");
    }
    await waitFor(() => expect(scroller!.scrollTop).toBeCloseTo(place, 0));
    expect(onScroll.mock.lastCall?.[0].anchor?.key).toBe("all#book-712");

    // Once the reader scrolls, the place follows the view's new top.
    fireEvent.wheel(scroller!);
    await scrollTo(100 * rowHeight + 10, "Book 400");
    await waitFor(() => expect(onScroll.mock.lastCall?.[0].anchor?.key).toBe("all#book-400"));
  });

  it("keeps keyboard focus in a group's carousel scrolled out of view", async () => {
    const reading = Array.from(
      { length: 6 },
      (_, index) => ({ id: `reading-${index}`, title: `Reading ${index}` }) as LibraryBook,
    );
    renderCollection(undefined, [
      { key: "reading", title: "Continue reading", books: reading },
      ...sections,
    ]);
    const card = await screen.findByRole("button", { name: "Reading 0" });
    card.focus();
    await scrollTo(178 * rowHeight, "Book 712");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reading 0" }));
  });

  it("keeps keyboard focus on a card scrolled out of view and through a relayout", async () => {
    renderCollection();
    const first = await screen.findByRole("button", { name: "Book 0" });
    first.focus();
    await scrollTo(178 * rowHeight, "Book 712");
    expect(screen.queryByText("Book 4")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Book 0" }));

    relayout(3);
    await screen.findByText("Book 711");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Book 0" }));

    // Focus moved away on purpose stays away.
    (document.activeElement as HTMLElement).blur();
    await act(async () => {});
    relayout(4);
    await screen.findByText("Book 712");
    expect(document.activeElement).toBe(document.body);
  });
});
