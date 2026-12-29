import { invoke, isTauri } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { findNativeSections, measureNativeSections } from "./nativeMeasures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const url = "http://komori-book.localhost/0b0e7a3e-0000-4000-8000-000000000000/0123456789abcdef";
const measure = {
  characters: 6,
  words: 2,
  letters: 6,
  cjk: 0,
  image: false,
  text: true,
  anchors: [{ characters: 3, words: 1, raw: 4, inside: true }],
};
const sections = [
  { entry: 3, ids: ["x"] },
  { entry: 5, ids: [] },
];

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockReset();
});

it("asks for the chapters of the prepared source version", async () => {
  vi.mocked(invoke).mockResolvedValue([measure, null]);
  expect(await measureNativeSections(url, sections)).toEqual([measure, undefined]);
  expect(invoke).toHaveBeenCalledWith("measure_book_sections", {
    id: "0b0e7a3e-0000-4000-8000-000000000000",
    stamp: "0123456789abcdef",
    sections,
  });
});

it("leaves every chapter to the Reader without a usable answer", async () => {
  const unread = [undefined, undefined];
  for (const answer of [null, [measure], "text"]) {
    vi.mocked(invoke).mockResolvedValue(answer);
    expect(await measureNativeSections(url, sections)).toEqual(unread);
  }
  vi.mocked(invoke).mockRejectedValue(new Error("private path"));
  expect(await measureNativeSections(url, sections)).toEqual(unread);
  vi.mocked(isTauri).mockReturnValue(false);
  vi.mocked(invoke).mockClear();
  expect(await measureNativeSections(url, sections)).toEqual(unread);
  expect(invoke).not.toHaveBeenCalled();
});

it("asks which chapters hold a query", async () => {
  vi.mocked(invoke).mockResolvedValue([true, false, null]);
  expect(await findNativeSections(url, "word", [3, 5, 6])).toEqual([true, false, undefined]);
  expect(invoke).toHaveBeenCalledWith("find_book_sections", {
    id: "0b0e7a3e-0000-4000-8000-000000000000",
    stamp: "0123456789abcdef",
    query: "word",
    entries: [3, 5, 6],
  });
  vi.mocked(invoke).mockResolvedValue(null);
  expect(await findNativeSections(url, "word", [3])).toEqual([undefined]);
});

it("refuses a chapter whose answer is not whole", async () => {
  for (const broken of [
    { ...measure, characters: -1 },
    { ...measure, words: 1.5 },
    { ...measure, anchors: [] },
    { ...measure, anchors: [{ characters: 1 }] },
    { ...measure, image: undefined },
  ]) {
    vi.mocked(invoke).mockResolvedValue([broken, null]);
    expect(await measureNativeSections(url, sections)).toEqual([undefined, undefined]);
  }
});
