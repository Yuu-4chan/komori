import { beforeEach, describe, expect, it, vi } from "vitest";

import { pcSession } from "./pcLibrarySession";
import { sortBooks } from "../features/library/libraryView";
import type { PcBook, PcSync } from "./pcLinkApi";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));

const { asLibraryBook, syncPc } = await import("./pcLinkApi");

const quiet: PcSync = {
  address: "192.168.0.10",
  port: 39_217,
  paired: true,
  pcName: "KOMORI-PC",
  syncOn: true,
  lastSynced: null,
  changed: false,
  sent: false,
  moved: [],
};

beforeEach(() => pcSession.reset());

describe("a sync with the PC", () => {
  it("leaves the PC's listing current unless it sent, took or moved something", async () => {
    const cases: [PcSync, boolean][] = [
      [quiet, false],
      [{ ...quiet, sent: true }, true],
      [{ ...quiet, changed: true }, true],
      [{ ...quiet, moved: ["phone-1"] }, true],
    ];
    for (const [result, stale] of cases) {
      pcSession.set({ listedAt: 1_000 });
      invoke.mockResolvedValueOnce(result);
      expect(await syncPc()).toEqual(result);
      expect(invoke).toHaveBeenLastCalledWith("sync_pc");
      expect(pcSession.get().listedAt === 0).toBe(stale);
    }
  });
});

describe("the PC's books in the phone's Library", () => {
  const book = (id: string, title: string, importedAt?: string): PcBook => ({
    id,
    title,
    author: null,
    fileName: `${id}.epub`,
    size: 1,
    cover: null,
    coverUrl: null,
    progress: null,
    lastReadAt: null,
    series: null,
    seriesIndex: null,
    language: null,
    localId: null,
    onPhone: false,
    kept: false,
    ...(importedAt === undefined ? {} : { importedAt }),
  });

  it("are ordered by when the PC added them, and by title from a PC that does not say", () => {
    const books = [
      book("a", "Alpha", "2026-01-05T00:00:00.000Z"),
      book("b", "Beta", "2026-11-05T00:00:00.000Z"),
    ].map(asLibraryBook);
    expect(sortBooks(books, "added", false).map((each) => each.title)).toEqual(["Beta", "Alpha"]);
    expect(sortBooks(books, "added", true).map((each) => each.title)).toEqual(["Alpha", "Beta"]);
    const older = [book("b", "Beta"), book("a", "Alpha")].map(asLibraryBook);
    expect(older.map((each) => each.importedAt)).toEqual(["", ""]);
    expect(sortBooks(older, "added", false).map((each) => each.title)).toEqual(["Alpha", "Beta"]);
  });
});
