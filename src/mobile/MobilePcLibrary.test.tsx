import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../features/appearance/AppearanceProvider";
import { listLibrary, renameBookGroup, type LibraryBook } from "../features/library/libraryApi";
import { libraryCache } from "../features/library/libraryCache";
import { pcSession } from "./pcLibrarySession";
import * as api from "./pcLinkApi";

vi.mock("../features/library/libraryApi", () => ({
  importBooks: vi.fn(),
  importDroppedBooks: vi.fn(),
  listLibrary: vi.fn(),
  scanLibraryFolders: vi.fn(async () => []),
  getLibraryBook: vi.fn(async () => null),
  renameBookGroup: vi.fn(async () => {}),
  onLibraryDetailsUpdated: vi.fn(() => () => {}),
}));
vi.mock("./pcLinkApi", async (importOriginal) => {
  const usePcLink = vi.fn();
  return {
    ...(await importOriginal<typeof api>()),
    usePcLink,
    // The pairing reads at once, as `usePcLink` gives it.
    usePcLinkState: () => ({ link: usePcLink(), settled: true }),
    listPcLibrary: vi.fn(),
    cachedPcLibrary: vi.fn(async () => null),
    openPcBook: vi.fn(),
    keepPcBook: vi.fn(),
    removePcBook: vi.fn(async () => {}),
    changePcBooks: vi.fn(async (_change: string, ids: string[]) => ids),
    renamePcGroup: vi.fn(async (renames: { id: string }[]) => renames.map((each) => each.id)),
    onPcTransfer: vi.fn(async () => () => {}),
    syncPc: vi.fn(),
    autoSync: vi.fn(async () => null),
  };
});

const { MobileLibraryPage } = await import("./MobileLibraryPage");

const own: LibraryBook = {
  id: "phone-1",
  title: "羅生門",
  author: "芥川龍之介",
  fileName: "rashomon.epub",
  importedAt: "2026-09-21T00:00:00Z",
  availability: "available",
  hasCover: false,
};
const copied: LibraryBook = { ...own, id: "phone-2", title: "三四郎", fromPc: true };

const remote: api.PcBook = {
  id: "pc-1",
  title: "それから",
  author: "夏目漱石",
  fileName: "sorekara.epub",
  size: 1000,
  cover: null,
  coverUrl: null,
  progress: null,
  lastReadAt: null,
  series: null,
  seriesIndex: null,
  language: "ja",
  localId: null,
  onPhone: false,
  kept: false,
};
const kept: api.PcBook = {
  ...remote,
  id: "pc-2",
  title: "三四郎",
  progress: { unit: "characters", current: 1200, total: 10_000 },
  lastReadAt: "2026-11-02T00:00:00Z",
  localId: "phone-2",
  onPhone: true,
  kept: true,
};

function ReaderRoute() {
  return <p>Reading {useParams().id}</p>;
}

function SettingsRoute() {
  return <p>Settings {useLocation().search}</p>;
}

function page(entry = "/") {
  return render(
    <AppearanceProvider store={null}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<MobileLibraryPage />} path="/" />
          <Route element={<MobileLibraryPage />} path="/library" />
          <Route element={<ReaderRoute />} path="/reader/:id" />
          <Route element={<SettingsRoute />} path="/settings" />
        </Routes>
      </MemoryRouter>
    </AppearanceProvider>,
  );
}

function library(link: api.PcLink | null, books: LibraryBook[] = [own, copied]) {
  vi.mocked(api.usePcLink).mockReturnValue(link);
  vi.mocked(listLibrary).mockResolvedValue(books);
  vi.mocked(api.listPcLibrary).mockResolvedValue([remote, kept]);
  return page();
}

const paired: api.PcLink = {
  address: "192.168.0.10",
  port: 39_217,
  paired: true,
  pcName: "KOMORI-PC",
  syncOn: true,
  lastSynced: null,
};

const allBooks = () => screen.findByRole("region", { name: "All" });

/** A sync that neither sent, took nor moved anything, as on most starts and returns. */
const quietSync: api.PcSync = { ...paired, changed: false, sent: false, moved: [] };
const synced = (result: api.PcSync) =>
  act(() => void window.dispatchEvent(new CustomEvent(api.pcSynced, { detail: result })));

/** Chooses the place the Library shows from the Library view sheet, as a tap would. */
async function choosePlace(place: RegExp) {
  await userEvent.click(screen.getByRole("button", { name: "Library view" }));
  const sheet = screen.getByRole("dialog", { name: "Library view" });
  await userEvent.click(
    within(within(sheet).getByRole("region", { name: "Show" })).getByRole("button", {
      name: place,
    }),
  );
  fireEvent.click(document.querySelector(".mobile-sheet-layer")!);
}

function titles(region: HTMLElement) {
  return [...region.querySelectorAll(".mobile-tile__title")].map((each) => each.textContent);
}

function tile(region: HTMLElement, title: string) {
  return [...region.querySelectorAll(".mobile-tile__title")]
    .find((each) => each.textContent === title)!
    .closest<HTMLElement>("a, button")!;
}

beforeEach(() => {
  libraryCache.reset();
  pcSession.reset();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the Library on a phone paired with a PC", () => {
  it("lists the PC's books with the phone's own, each copy once, with a filter to choose", async () => {
    library(paired);
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toEqual(["それから", "三四郎", "羅生門"]));
    expect(within(books).getByRole("img", { name: "On this phone" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "KOMORI-PC" })).toBeNull();
    expect(screen.getByRole("searchbox").getAttribute("placeholder")).not.toContain("KOMORI-PC");

    await userEvent.click(within(books).getByRole("button", { name: "Library view" }));
    const choices = within(
      within(screen.getByRole("dialog")).getByRole("region", { name: "Show" }),
    ).getAllByRole("button");
    expect(choices.map((each) => [each.textContent, each.getAttribute("aria-pressed")])).toEqual([
      ["All3", "true"],
      ["On This Phone2", "false"],
      ["On PC2", "false"],
    ]);
    await userEvent.click(choices[2]!);
    expect(choices[2]!.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(document.querySelector(".mobile-sheet-layer")!);
    expect(books.querySelector("h2")!.textContent).toBe("On PC");
    expect(titles(books)).toEqual(["それから", "三四郎"]);
    await choosePlace(/^On This Phone/);
    expect(books.querySelector("h2")!.textContent).toBe("On This Phone");
    expect(titles(books)).toEqual(["三四郎", "羅生門"]);
    await choosePlace(/^All/);
    expect(titles(books)).toEqual(["それから", "三四郎", "羅生門"]);
  });

  it("counts the books of the chosen place beside its heading, without characters or words", async () => {
    vi.mocked(api.usePcLink).mockReturnValue(paired);
    vi.mocked(listLibrary).mockResolvedValue([{ ...own, characters: 500 }, copied]);
    vi.mocked(api.listPcLibrary).mockResolvedValue([
      { ...remote, characters: 1000 },
      { ...kept, characters: 2000 },
      { ...remote, id: "pc-3", title: "Kokoro", language: "en", words: 300 },
    ]);
    page();
    const counts = () =>
      [...document.querySelectorAll(".mobile-books-heading__text > *")].map(
        (each) => each.textContent,
      );
    await waitFor(() => expect(counts()).toEqual(["All", "4 books"]));
    expect(document.querySelector(".mobile-header .library-summary")).toBeNull();

    await choosePlace(/^On This Phone/);
    expect(counts()).toEqual(["On This Phone", "2 books"]);
    await choosePlace(/^On PC/);
    expect(counts()).toEqual(["On PC", "3 books"]);
    expect(document.querySelector(".mobile-books-heading")!.textContent).toBe("On PC3 books");
  });

  it("shows the saved listing at once, Disconnected until the PC answers, then Connected", async () => {
    const minutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    vi.mocked(api.cachedPcLibrary).mockResolvedValueOnce([remote, kept]);
    let answer: (books: api.PcBook[]) => void = () => {};
    library({ ...paired, lastSynced: minutesAgo });
    vi.mocked(api.listPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toEqual(["それから", "三四郎", "羅生門"]));
    expect(screen.queryByText("Connected")).toBeNull();
    const checking = screen.getByText("Disconnected").closest(".mobile-pc-status")!;
    expect(checking.textContent).toBe("Disconnected · Synced 5 minutes ago");
    expect(checking.querySelector(".mobile-sync__dot--disconnected")).toBeTruthy();
    expect(screen.queryByText("Connecting…")).toBeNull();

    await act(async () => answer([remote, kept, { ...remote, id: "pc-3", title: "門" }]));
    const status = await screen.findByText("Connected");
    expect(status.parentElement!.textContent).toBe("Connected · Synced 5 minutes ago");
    expect(titles(books)).toEqual(["それから", "三四郎", "羅生門", "門"]);
  });

  it("shows the phone's books only with the PC's saved ones, never one before the other", async () => {
    let saved: (books: api.PcBook[]) => void = () => {};
    vi.mocked(api.cachedPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        saved = resolve;
      }),
    );
    let answer: (books: api.PcBook[]) => void = () => {};
    library(paired);
    vi.mocked(api.listPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await waitFor(() => expect(listLibrary).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText("羅生門")).toBeNull();
    expect(screen.queryByRole("region", { name: "All" })).toBeNull();

    await act(async () => saved([remote, kept]));
    expect(titles(await allBooks())).toEqual(["それから", "三四郎", "羅生門"]);
    await act(async () => answer([remote, kept]));
  });

  it("shows the phone's books without waiting for the PC when no listing is saved yet", async () => {
    let answer: (books: api.PcBook[]) => void = () => {};
    library(paired);
    vi.mocked(api.listPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await waitFor(async () => expect(titles(await allBooks())).toEqual(["三四郎", "羅生門"]));
    await act(async () => answer([remote, kept]));
    expect(titles(await allBooks())).toEqual(["それから", "三四郎", "羅生門"]);
  });

  it("shows the books at once on returning, without listing the PC again", async () => {
    const first = library(paired);
    await waitFor(async () => expect(titles(await allBooks())).toHaveLength(3));
    first.unmount();

    page();
    // The first render already has every book: nothing loads on returning.
    expect(titles(screen.getByRole("region", { name: "All" }))).toHaveLength(3);
    expect(screen.getByText("Connected")).toBeTruthy();
    // Neither Library is listed again: the phone's keeps its listing until a sync or a pull.
    await new Promise((settle) => setTimeout(settle, 50));
    expect(listLibrary).toHaveBeenCalledTimes(1);
    expect(api.listPcLibrary).toHaveBeenCalledTimes(1);
  });

  it("keeps the books and shows Disconnected by a red dot when the PC does not answer", async () => {
    vi.mocked(api.cachedPcLibrary).mockResolvedValueOnce([remote, kept]);
    library(paired);
    vi.mocked(api.listPcLibrary).mockRejectedValueOnce(new Error("unreachable"));
    const books = await allBooks();
    await screen.findByRole("button", { name: "Try again" });
    expect(titles(books)).toEqual(["それから", "三四郎", "羅生門"]);
    const status = screen.getByText("Disconnected").closest(".mobile-pc-status")!;
    expect(status.querySelector(".mobile-sync__dot--disconnected")).not.toBeNull();
    expect(status.getAttribute("title")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Connected")).toBeTruthy();
  });

  it("opens Settings > Sync from the status once the PC has said why it does not answer", async () => {
    vi.mocked(api.cachedPcLibrary).mockResolvedValueOnce([remote, kept]);
    library(paired);
    vi.mocked(api.listPcLibrary).mockRejectedValueOnce("notPaired");
    await allBooks();
    const open = await screen.findByRole("button", { name: /^Disconnected/ });
    expect(open).toHaveAttribute("aria-description", expect.stringMatching(/pair again/i));
    await userEvent.click(open);
    expect(await screen.findByText("Settings ?section=sync")).toBeTruthy();
  });

  it("opens Settings > Sync from the status while connected too", async () => {
    library(paired);
    await allBooks();
    const open = await screen.findByRole("button", { name: /^Connected/ });
    expect(open).not.toHaveAttribute("aria-description");
    await userEvent.click(open);
    expect(await screen.findByText("Settings ?section=sync")).toBeTruthy();
  });

  it("lists the PC once on starting when the start's sync changed nothing, whichever ends first", async () => {
    // The sync ends while the saved listing is still being read…
    let saved: (books: api.PcBook[]) => void = () => {};
    vi.mocked(api.cachedPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        saved = resolve;
      }),
    );
    const first = library(paired);
    await waitFor(() => expect(api.cachedPcLibrary).toHaveBeenCalled());
    synced(quietSync);
    await act(async () => saved([remote, kept]));
    await screen.findByText("Connected");
    expect(api.listPcLibrary).toHaveBeenCalledTimes(1);
    first.unmount();

    // …or while the PC is being listed.
    pcSession.reset();
    vi.mocked(api.listPcLibrary).mockClear();
    let answer: (books: api.PcBook[]) => void = () => {};
    library(paired);
    vi.mocked(api.listPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await waitFor(() => expect(api.listPcLibrary).toHaveBeenCalledTimes(1));
    synced(quietSync);
    await act(async () => answer([remote, kept]));
    await screen.findByText("Connected");
    await act(async () => {});
    expect(api.listPcLibrary).toHaveBeenCalledTimes(1);
  });

  it("lists the PC again after a sync that sent it something, even while a listing runs", async () => {
    library(paired);
    await screen.findByText("Connected");
    let answer: (books: api.PcBook[]) => void = () => {};
    vi.mocked(api.listPcLibrary).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    synced({ ...quietSync, sent: true });
    expect(api.listPcLibrary).toHaveBeenCalledTimes(2);
    // The listing running may have started before the sync, so another follows it.
    synced({ ...quietSync, moved: ["phone-2"] });
    await act(async () => answer([remote, kept]));
    await waitFor(() => expect(api.listPcLibrary).toHaveBeenCalledTimes(3));
  });

  it("lists the PC after a sync that changed nothing only once the listing is old", async () => {
    library(paired);
    await screen.findByText("Connected");
    synced(quietSync);
    await act(async () => {});
    expect(api.listPcLibrary).toHaveBeenCalledTimes(1);

    const later = Date.now() + 2 * 60_000 + 1;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      synced(quietSync);
      await waitFor(() => expect(api.listPcLibrary).toHaveBeenCalledTimes(2));
    } finally {
      clock.mockRestore();
    }
  });

  it("syncs now, listing both Libraries again even when the sync changed nothing", async () => {
    const minutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    library({ ...paired, lastSynced: minutesAgo });
    vi.mocked(api.syncPc).mockImplementation(async () => {
      const result = { ...quietSync, lastSynced: minutesAgo };
      window.dispatchEvent(new CustomEvent(api.pcSynced, { detail: result }));
      return result;
    });
    await screen.findByText("Connected");
    expect(listLibrary).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(api.syncPc).toHaveBeenCalled();
    await waitFor(() => expect(api.listPcLibrary).toHaveBeenCalledTimes(2));
    expect(listLibrary).toHaveBeenCalledTimes(2);
  });

  it("continues every book in progress, read last first", async () => {
    const reading: LibraryBook = {
      ...own,
      progress: { unit: "characters", current: 100, total: 1000 },
      lastReadAt: "2026-11-03T00:00:00Z",
    };
    library(paired, [reading, copied]);
    const shelf = await screen.findByRole("region", { name: "Continue reading" });
    await waitFor(() =>
      expect([...shelf.querySelectorAll("strong")].map((each) => each.textContent)).toEqual([
        "羅生門",
        "三四郎",
      ]),
    );
    expect(within(shelf).getByText("2 books")).toBeTruthy();
    // Its heading opens the group's own page, as any group's.
    expect(shelf.querySelector(".mobile-group-heading__link")!.getAttribute("href")).toBe(
      "/library?group=reading",
    );
    // A carousel of the Library's tiles, as any group's, the PC's book among the phone's.
    expect(shelf.classList.contains("mobile-carousel")).toBe(true);
    expect(shelf.querySelectorAll(".mobile-carousel__track .mobile-tile")).toHaveLength(2);
    // The PC's book shows how much was read as the phone's own does.
    expect(
      [...shelf.querySelectorAll(".mobile-progress__count")].map((each) => each.textContent),
    ).toEqual(["100 / 1,000 Ch.", "1,200 / 10,000 Ch."]);
  });

  it("is only the phone's books unpaired or with Sync with PC off", async () => {
    library({ ...paired, syncOn: false });
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toEqual(["三四郎", "羅生門"]));
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
    expect(api.listPcLibrary).not.toHaveBeenCalled();
    cleanup();

    // Unpaired, a copy keeps only its record, for pairing the same PC again: it is not listed.
    library({ ...paired, paired: false, pcName: null });
    await waitFor(async () => expect(titles(await allBooks())).toEqual(["羅生門"]));
    expect(api.listPcLibrary).not.toHaveBeenCalled();
  });

  it("opens a book tapped once it is here, and keeps one from its badge", async () => {
    library(paired);
    vi.mocked(api.openPcBook).mockResolvedValue("phone-9");
    vi.mocked(api.keepPcBook).mockResolvedValue("phone-9");
    vi.mocked(api.cachedPcLibrary).mockResolvedValue([{ ...remote, localId: "phone-9" }, kept]);
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(3));

    await userEvent.click(within(books).getByRole("button", { name: "Keep on this phone" }));
    expect(api.keepPcBook).toHaveBeenCalledWith(remote);
    // The copies are read again from the phone, without asking the PC.
    await waitFor(() => expect(api.cachedPcLibrary).toHaveBeenCalled());
    expect(api.listPcLibrary).toHaveBeenCalledTimes(1);

    vi.mocked(api.autoSync).mockClear();
    await userEvent.click(tile(books, "それから"));
    expect(api.openPcBook).toHaveBeenCalled();
    expect(await screen.findByText("Reading phone-9")).toBeTruthy();
  });

  it("syncs a copy made just now before opening it", async () => {
    library(paired);
    vi.mocked(api.openPcBook).mockResolvedValue("phone-9");
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(3));
    await userEvent.click(tile(books, "それから"));
    expect(await screen.findByText("Reading phone-9")).toBeTruthy();
    expect(api.autoSync).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.autoSync).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(api.openPcBook).mock.invocationCallOrder[0],
    );
  });

  it("keeps a book whose download ends after another was opened, without opening it", async () => {
    library(paired);
    let done: (id: string) => void = () => {};
    vi.mocked(api.openPcBook).mockImplementationOnce(
      () => new Promise<string>((resolve) => (done = resolve)),
    );
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(3));
    await userEvent.click(tile(books, "それから"));
    // While it downloads, the reader opens the phone's own book.
    await userEvent.click(tile(books, "羅生門"));
    expect(await screen.findByText("Reading phone-1")).toBeTruthy();
    await act(async () => done("phone-9"));
    await waitFor(() => expect(api.autoSync).toHaveBeenCalled());
    expect(screen.getByText("Reading phone-1")).toBeTruthy();
    cleanup();

    // A second PC book tapped meanwhile is the one that opens, whichever arrives last.
    library(paired);
    let first: (id: string) => void = () => {};
    vi.mocked(api.openPcBook)
      .mockImplementationOnce(() => new Promise<string>((resolve) => (first = resolve)))
      .mockResolvedValueOnce("phone-2");
    const again = await allBooks();
    await waitFor(() => expect(titles(again)).toHaveLength(3));
    await userEvent.click(tile(again, "それから"));
    await userEvent.click(tile(again, "三四郎"));
    expect(await screen.findByText("Reading phone-2")).toBeTruthy();
    await act(async () => first("phone-9"));
    expect(screen.getByText("Reading phone-2")).toBeTruthy();
  });

  it("opens a PC book tapped again while it downloads", async () => {
    library(paired);
    let done: (id: string) => void = () => {};
    vi.mocked(api.openPcBook).mockImplementationOnce(
      () => new Promise<string>((resolve) => (done = resolve)),
    );
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(3));
    await userEvent.click(tile(books, "それから"));
    await userEvent.click(tile(books, "それから"));
    expect(api.openPcBook).toHaveBeenCalledTimes(1);
    await act(async () => done("phone-9"));
    expect(await screen.findByText("Reading phone-9")).toBeTruthy();
  });

  it("syncs once after keeping several of the PC's books", async () => {
    const other: api.PcBook = { ...remote, id: "pc-3", title: "門" };
    vi.mocked(api.usePcLink).mockReturnValue(paired);
    vi.mocked(listLibrary).mockResolvedValue([own, copied]);
    vi.mocked(api.listPcLibrary).mockResolvedValue([remote, kept, other]);
    vi.mocked(api.keepPcBook).mockResolvedValueOnce("phone-8").mockResolvedValueOnce("phone-9");
    page();
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(4));
    vi.mocked(api.autoSync).mockClear();
    fireEvent.contextMenu(tile(books, "それから"));
    fireEvent.click(tile(books, "それから"));
    await userEvent.click(tile(books, "門"));
    await userEvent.click(screen.getByRole("button", { name: "Keep on this phone" }));
    await waitFor(() => expect(api.keepPcBook).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.autoSync).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.autoSync).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(api.keepPcBook).mock.invocationCallOrder[1],
    );
  });

  it("renders only the books near the view of a large PC Library, following the scroll", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    // jsdom has no layout: the grid moves up as its scroll container scrolls.
    let scroller: HTMLElement | null = null;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const top = this.classList.contains("mobile-library__grid")
          ? -(scroller?.scrollTop ?? 0)
          : 0;
        return { top, bottom: top, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
      });
    try {
      vi.mocked(api.usePcLink).mockReturnValue(paired);
      vi.mocked(listLibrary).mockResolvedValue([own]);
      vi.mocked(api.listPcLibrary).mockResolvedValue(
        Array.from({ length: 600 }, (_, index) => ({
          ...remote,
          id: `pc-${index}`,
          title: `Book ${String(index).padStart(3, "0")}`,
        })),
      );
      render(
        <AppearanceProvider store={null}>
          <MemoryRouter>
            <div style={{ overflowY: "auto" }}>
              <MobileLibraryPage />
            </div>
          </MemoryRouter>
        </AppearanceProvider>,
      );
      const books = await allBooks();
      await waitFor(() =>
        expect(books.querySelector(".mobile-books-heading__count")!.textContent).toBe("601 books"),
      );
      await waitFor(() => expect(titles(books)[0]).toBe("Book 000"));
      expect(titles(books).length).toBeLessThan(60);
      expect(titles(books)).not.toContain("Book 599");

      scroller = books
        .querySelector<HTMLElement>(".mobile-library__grid")!
        .closest<HTMLElement>("[style*=overflow]")!;
      scroller.scrollTop = 58_000;
      fireEvent.scroll(scroller);
      await waitFor(() => expect(titles(books)).toContain("羅生門"));
      expect(titles(books)).not.toContain("Book 000");
      expect(titles(books).length).toBeLessThan(60);
    } finally {
      height.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("selects PC books on a long press, keeping them or removing their copies here or from the PC", async () => {
    library(paired);
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(3));
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    fireEvent.contextMenu(tile(books, "三四郎"));
    fireEvent.click(tile(books, "三四郎"));
    vi.spyOn(Date, "now").mockReturnValue(now + 1_000);
    expect(api.openPcBook).not.toHaveBeenCalled();
    const bar = () => within(screen.getByRole("toolbar", { name: "Library selection" }));
    const actions = () =>
      bar()
        .getAllByRole("button")
        .map((each) => each.getAttribute("aria-label"));
    expect(actions()).toEqual(["Information", "Mark as completed", "Mark as unread", "Remove"]);
    await userEvent.click(tile(books, "それから"));
    expect(actions()).toEqual([
      "Mark as completed",
      "Mark as unread",
      "Keep on this phone",
      "Remove",
    ]);
    await userEvent.click(tile(books, "羅生門"));
    expect(actions()).toEqual([
      "Series…",
      "Edit…",
      "Mark as completed",
      "Mark as unread",
      "Keep on this phone",
      "Remove",
    ]);
    await userEvent.click(tile(books, "羅生門"));
    await userEvent.click(tile(books, "それから"));

    // One Remove: a copy here leaves the phone, unless the Library is asked for too.
    await userEvent.click(bar().getByRole("button", { name: "Remove" }));
    let remove = screen.getByRole("alertdialog", { name: "Remove 1 book from this phone?" });
    expect(within(remove).getByText("The book stays on KOMORI-PC.")).toBeTruthy();
    await userEvent.click(within(remove).getByRole("button", { name: "Remove book" }));
    await waitFor(() => expect(api.removePcBook).toHaveBeenCalledWith(kept));
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(api.changePcBooks).not.toHaveBeenCalled();

    vi.spyOn(Date, "now").mockReturnValue(now + 2_000);
    fireEvent.contextMenu(tile(books, "三四郎"));
    fireEvent.click(tile(books, "三四郎"));
    vi.spyOn(Date, "now").mockReturnValue(now + 3_000);
    await userEvent.click(bar().getByRole("button", { name: "Remove" }));
    remove = screen.getByRole("alertdialog", { name: "Remove 1 book from this phone?" });
    await userEvent.click(
      within(remove).getByRole("switch", { name: "Also remove from the Library" }),
    );
    // Leaving the PC's Library, it names the PC and what goes with the book there.
    expect(
      screen.getByRole("alertdialog", { name: "Remove 1 book from the Library on KOMORI-PC?" }),
    ).toBe(remove);
    expect(
      within(remove).getByText(
        "The book from KOMORI-PC is removed there with its progress, bookmarks and notes. The original EPUB file will not be deleted.",
      ),
    ).toBeTruthy();
    await userEvent.click(within(remove).getByRole("button", { name: "Remove book" }));
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    expect(api.changePcBooks).toHaveBeenLastCalledWith("remove", ["pc-2"], undefined);
    expect(api.removePcBook).toHaveBeenCalledTimes(1);

    // A PC book with no copy here, beside one of the phone's own, leaves the PC's Library too.
    vi.spyOn(Date, "now").mockReturnValue(now + 4_000);
    fireEvent.contextMenu(tile(books, "それから"));
    fireEvent.click(tile(books, "それから"));
    vi.spyOn(Date, "now").mockReturnValue(now + 5_000);
    await userEvent.click(tile(books, "羅生門"));
    await userEvent.click(bar().getByRole("button", { name: "Remove" }));
    remove = screen.getByRole("alertdialog", { name: "Remove 2 books from Komori?" });
    expect(
      within(remove).getByText(
        "The book from KOMORI-PC is removed there with its progress, bookmarks and notes. The original EPUB files will not be deleted.",
      ),
    ).toBeTruthy();
    await userEvent.click(within(remove).getByRole("button", { name: "Cancel" }));
    vi.restoreAllMocks();
  });

  it("renames a series from its page's title, the phone's books here and the PC's on the PC", async () => {
    vi.mocked(api.usePcLink).mockReturnValue(paired);
    const saga = (series: string) => {
      vi.mocked(listLibrary).mockResolvedValue([{ ...own, series, seriesIndex: 2 }, copied]);
      vi.mocked(api.listPcLibrary).mockResolvedValue([{ ...remote, series, seriesIndex: 1 }, kept]);
    };
    saga("Saga");
    page("/library?group=series%3ASaga");
    const title = await screen.findByRole("heading", { level: 1, name: "Saga" });
    await waitFor(() => expect(document.querySelectorAll(".mobile-tile")).toHaveLength(2));
    await userEvent.dblClick(title.firstElementChild!);
    const field = screen.getByRole("textbox", { name: "Group name" });
    saga("New Saga");
    await userEvent.clear(field);
    await userEvent.type(field, "New Saga{Enter}");
    await screen.findByRole("heading", { level: 1, name: "New Saga" });
    expect(renameBookGroup).toHaveBeenCalledWith([
      { id: "phone-1", series: "New Saga", seriesIndex: 2 },
    ]);
    expect(api.renamePcGroup).toHaveBeenCalledWith([
      { id: "pc-1", series: "New Saga", seriesIndex: 1 },
    ]);
    await waitFor(() => expect(document.querySelectorAll(".mobile-tile")).toHaveLength(2));

    // A PC without renaming says so, and the name stays.
    vi.mocked(api.renamePcGroup).mockRejectedValueOnce("otherVersion");
    await userEvent.dblClick(
      screen.getByRole("heading", { level: 1, name: "New Saga" }).firstElementChild!,
    );
    await userEvent.type(screen.getByRole("textbox", { name: "Group name" }), " 2{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not rename the group");
    expect(screen.getByRole("heading", { level: 1, name: "New Saga" })).toBeTruthy();
    // The phone's books keep the name too, so the series does not split.
    expect(renameBookGroup).toHaveBeenCalledTimes(1);
  });

  it("marks the PC's books completed or unread and removes them from the PC's Library", async () => {
    library(paired);
    const books = await allBooks();
    await waitFor(() => expect(titles(books)).toHaveLength(3));
    const bar = () => within(screen.getByRole("toolbar", { name: "Library selection" }));
    const select = (title: string) => {
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now);
      fireEvent.contextMenu(tile(books, title));
      fireEvent.click(tile(books, title));
      vi.spyOn(Date, "now").mockReturnValue(now + 1_000);
    };

    // The copy here is synced first, so what was read here is not lost, and again after.
    select("三四郎");
    await userEvent.click(bar().getByRole("button", { name: "Mark as completed" }));
    const completed = screen.getByRole("dialog", { name: "Mark as completed" });
    await userEvent.click(within(completed).getByRole("button", { name: "Mark as completed" }));
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    // The PC marks it finished on the day chosen here.
    expect(api.changePcBooks).toHaveBeenLastCalledWith("completed", ["pc-2"], expect.any(Number));
    expect(api.autoSync).toHaveBeenCalledTimes(2);

    select("三四郎");
    await userEvent.click(bar().getByRole("button", { name: "Mark as unread" }));
    const unread = screen.getByRole("alertdialog", { name: "Mark this book as unread?" });
    await userEvent.click(within(unread).getByRole("button", { name: "Mark as unread" }));
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    expect(api.changePcBooks).toHaveBeenLastCalledWith("unread", ["pc-2"], undefined);

    // Removing asks first, and says so when the PC does not answer, keeping the selection.
    vi.mocked(api.changePcBooks).mockRejectedValueOnce(Error("unreachable"));
    select("それから");
    await userEvent.click(bar().getByRole("button", { name: "Remove" }));
    const remove = screen.getByRole("alertdialog", {
      name: "Remove 1 book from the Library on KOMORI-PC?",
    });
    await userEvent.click(within(remove).getByRole("button", { name: "Remove book" }));
    expect(await within(remove).findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("toolbar")).toBeTruthy();
    await userEvent.click(within(remove).getByRole("button", { name: "Remove book" }));
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    expect(api.changePcBooks).toHaveBeenLastCalledWith("remove", ["pc-1"], undefined);
    vi.restoreAllMocks();
  });
});
