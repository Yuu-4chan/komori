import { describe, expect, it } from "vitest";

import type { LibraryBook } from "./libraryApi";
import { libraryRows } from "./libraryRows";
import type { LibrarySection } from "./libraryView";

const books = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `b${index}` }) as LibraryBook);
const never = () => false;

describe("libraryRows", () => {
  it("finds the row of the book a place was left at under another column count", () => {
    const all: LibrarySection[] = [{ key: "all", title: null, books: books(5000) }];
    const before = libraryRows(all, 5, never);
    // Row 400 at five columns starts with book 2,000.
    const anchor = before.keyOf(400);
    expect(before.indexOf(anchor)).toBe(400);
    // Maximized to seven columns, book 2,000 is in row 285 (books 1,995-2,001).
    const wider = libraryRows(all, 7, never);
    expect(wider.indexOf(anchor)).toBe(285);
    expect(wider.rows[285]).toMatchObject({ kind: "books" });
    const row = wider.rows[285]!;
    expect(row.kind === "books" && row.books.map((book) => book.id)).toContain("b2000");
    // And back again.
    expect(libraryRows(all, 5, never).indexOf(wider.keyOf(285))).toBe(399);
  });

  it("names headings and carousels by their section, and books within their section", () => {
    const sections: LibrarySection[] = [
      { key: "series:A", title: "A", books: books(3) },
      { key: "series:B", title: "B", books: books(4) },
    ];
    const grid = libraryRows(sections, 2, (section) => section.key === "series:A");
    expect(grid.rows.map((row) => row.kind)).toEqual(["group", "heading", "books", "books"]);
    expect(grid.indexOf("series:A")).toBe(0);
    expect(grid.indexOf("series:B")).toBe(1);
    // The same book in another section is another place.
    expect(grid.indexOf("series:B#b3")).toBe(3);
    expect(grid.indexOf("series:A#b0")).toBe(-1);
    expect(grid.keyOf(3)).toBe("series:B#b2");
    expect(grid.indexOf("gone")).toBe(-1);
  });
});
