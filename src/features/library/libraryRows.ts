import type { LibraryBook } from "./libraryApi";
import type { LibrarySection } from "./libraryView";

export type LibraryRow =
  | { kind: "heading"; section: LibrarySection }
  | { kind: "group"; section: LibrarySection }
  | { kind: "books"; key: string; section: LibrarySection; books: LibraryBook[] };

/**
 * The Library's rows at `columns` books a row: a carousel row for each named group shown as one,
 * else a heading for a titled section followed by its rows of books. Each row has an anchor key
 * that a remembered place names, and `indexOf` finds the row holding a key at any column count:
 * a row of books is named by its first book, which other column counts place in another row.
 */
export function libraryRows(
  sections: readonly LibrarySection[],
  columns: number,
  isCarousel: (section: LibrarySection) => boolean,
) {
  const rows: LibraryRow[] = [];
  const indexes = new Map<string, number>();
  for (const section of sections) {
    if (isCarousel(section)) {
      indexes.set(section.key, rows.length);
      rows.push({ kind: "group", section });
      continue;
    }
    if (section.title !== null) {
      indexes.set(section.key, rows.length);
      rows.push({ kind: "heading", section });
    }
    for (let start = 0; start < section.books.length; start += columns) {
      const books = section.books.slice(start, start + columns);
      for (const book of books) indexes.set(bookKey(section, book), rows.length);
      rows.push({ kind: "books", key: `${section.key}:${start}`, section, books });
    }
  }
  const keyOf = (index: number) => {
    const row = rows[index];
    if (!row) return "";
    return row.kind === "books" ? bookKey(row.section, row.books[0]!) : row.section.key;
  };
  return { rows, keyOf, indexOf: (key: string) => indexes.get(key) ?? -1 };
}

const bookKey = (section: LibrarySection, book: LibraryBook) => `${section.key}#${book.id}`;
