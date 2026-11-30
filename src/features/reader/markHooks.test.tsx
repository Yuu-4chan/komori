import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GoneError, type BookmarkStore, type ReaderBookmark } from "./bookmarks";
import type { NoteStore, ReaderNote } from "./notes";
import { useBookmarks } from "./useBookmarks";
import { useNotes } from "./useNotes";

const locator = { spineIndex: 1, sectionKey: "s", contentKey: "c", progress: 0.5 };
const note = (id: string): ReaderNote => ({ id, locator, passage: "passage", body: id });
const bookmark = (id: string): ReaderBookmark => ({ id, locator, excerpt: "", label: id });

function noteStore(items: ReaderNote[]) {
  return {
    load: vi.fn(async () => items),
    create: vi.fn(),
    edit: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  } satisfies NoteStore;
}

function bookmarkStore(items: ReaderBookmark[]) {
  return {
    load: vi.fn(async () => items),
    create: vi.fn(),
    rename: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  } satisfies BookmarkStore;
}

const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe("the open book's notes", () => {
  it("are read again on a refresh, showing the ones listed meanwhile", async () => {
    const store = noteStore([note("a")]);
    const { result } = renderHook(() => useNotes(store));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    store.load.mockResolvedValue([note("b")]);
    let answer: (items: ReaderNote[]) => void = () => {};
    store.load.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    act(() => result.current.refresh());
    expect(ids(result.current.items)).toEqual(["a"]);
    expect(result.current.status).toBe("ready");
    await act(async () => answer([note("b")]));
    expect(ids(result.current.items)).toEqual(["b"]);
  });

  it("are read again after an action that ran while they were read", async () => {
    const store = noteStore([note("a"), note("b")]);
    const { result } = renderHook(() => useNotes(store));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    let answer: (items: ReaderNote[]) => void = () => {};
    store.load.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    store.load.mockResolvedValue([note("b")]);
    act(() => result.current.refresh());
    await act(async () => void (await result.current.remove("a")));
    // What was read before the removal is not shown; what is read after it is.
    await act(async () => answer([note("a"), note("b")]));
    await waitFor(() => expect(store.load).toHaveBeenCalledTimes(3));
    expect(ids(result.current.items)).toEqual(["b"]);
  });

  it("drop one the store no longer holds when it is edited or removed", async () => {
    const store = noteStore([note("a"), note("b"), note("c")]);
    const { result } = renderHook(() => useNotes(store));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    store.remove.mockRejectedValueOnce(new GoneError("Gone"));
    await act(async () => void (await result.current.remove("a")));
    expect(ids(result.current.items)).toEqual(["b", "c"]);
    expect(result.current.error).toBe("Gone");
    store.edit.mockRejectedValueOnce(new GoneError("Gone"));
    await act(async () => void (await result.current.edit("b", "new")));
    expect(ids(result.current.items)).toEqual(["c"]);
    // Any other failure keeps the note.
    store.remove.mockRejectedValueOnce(Error("Failed"));
    await act(async () => void (await result.current.remove("c")));
    expect(ids(result.current.items)).toEqual(["c"]);
  });
});

describe("the open book's bookmarks", () => {
  it("are read again on a refresh, after an action running", async () => {
    const store = bookmarkStore([bookmark("a"), bookmark("b")]);
    const { result } = renderHook(() => useBookmarks(store));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    let removed = () => {};
    store.remove.mockReturnValueOnce(new Promise<void>((resolve) => (removed = resolve)));
    store.load.mockResolvedValue([bookmark("b"), bookmark("c")]);
    let removing: Promise<boolean> = Promise.resolve(false);
    act(() => void (removing = result.current.remove("a")));
    act(() => result.current.refresh());
    expect(store.load).toHaveBeenCalledTimes(1);
    await act(async () => {
      removed();
      await removing;
    });
    await waitFor(() => expect(ids(result.current.items)).toEqual(["b", "c"]));
  });

  it("drop one the store no longer holds when it is renamed or removed", async () => {
    const store = bookmarkStore([bookmark("a"), bookmark("b"), bookmark("c")]);
    const { result } = renderHook(() => useBookmarks(store));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    store.remove.mockRejectedValueOnce(new GoneError("Gone"));
    await act(async () => void (await result.current.remove("a")));
    expect(ids(result.current.items)).toEqual(["b", "c"]);
    expect(result.current.error).toBe("Gone");
    store.rename.mockRejectedValueOnce(new GoneError("Gone"));
    await act(async () => void (await result.current.rename("b", "new")));
    expect(ids(result.current.items)).toEqual(["c"]);
    store.remove.mockRejectedValueOnce(Error("Failed"));
    await act(async () => void (await result.current.remove("c")));
    expect(ids(result.current.items)).toEqual(["c"]);
  });
});
