import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReaderLocator } from "../features/reader/renderer";
import type { PcConflict, PcSync } from "./pcLinkApi";

vi.mock("./pcLinkApi", async (original) => ({
  ...(await original<typeof import("./pcLinkApi")>()),
  getPcConflict: vi.fn(async () => null),
  resolvePcConflict: vi.fn(async () => true),
  autoSync: vi.fn(async () => null),
}));
vi.mock("../features/reader/readingPosition", () => ({ readerPositionStore: vi.fn() }));
vi.mock("../app/windowLifecycle", () => ({ flushPendingWrites: vi.fn(async () => {}) }));

const api = await import("./pcLinkApi");
const { readerPositionStore } = await import("../features/reader/readingPosition");
const { flushPendingWrites } = await import("../app/windowLifecycle");
const { useReaderSync } = await import("./ContinueFrom");

const conflict: PcConflict = {
  pc: { position: { spineIndex: 6, progress: 0.4 }, progress: null },
  pcAt: null,
  phone: { position: { spineIndex: 2, progress: 0.25 }, progress: null },
  phoneAt: null,
};
const pcPlace: ReaderLocator = { spineIndex: 4, progress: 0.5 };

function synced(result: Partial<PcSync>) {
  const detail = { changed: false, sent: false, moved: [], ...result } as PcSync;
  act(() => void window.dispatchEvent(new CustomEvent(api.pcSynced, { detail })));
}

function sync(ready = true) {
  const goToPosition = vi.fn();
  const onChanged = vi.fn();
  const hook = renderHook(
    ({ ready }) => useReaderSync({ bookId: "1", ready, goToPosition, onChanged }),
    { initialProps: { ready } },
  );
  return { ...hook, goToPosition, onChanged };
}

afterEach(async () => {
  // Leaving the book syncs once its writes settle: that runs before the next test.
  cleanup();
  await act(async () => {});
  vi.clearAllMocks();
});

describe("the open book's sync with the PC", () => {
  it("asks where to continue once the book shows, not again after a reflow", async () => {
    vi.mocked(api.getPcConflict).mockResolvedValue(conflict);
    const { result, rerender } = sync(false);
    expect(api.getPcConflict).not.toHaveBeenCalled();
    rerender({ ready: true });
    await waitFor(() => expect(result.current.conflict).toEqual(conflict));
    // Back or a tap outside, then an Appearance change lays the book out again.
    act(() => result.current.close());
    rerender({ ready: false });
    rerender({ ready: true });
    await act(async () => {});
    expect(result.current.conflict).toBeNull();
    expect(api.getPcConflict).toHaveBeenCalledTimes(1);

    // A sync asks again.
    synced({});
    await waitFor(() => expect(result.current.conflict).toEqual(conflict));
    expect(api.getPcConflict).toHaveBeenCalledTimes(2);
  });

  it("follows the PC's place when a sync moves the open book, and only then", async () => {
    const load = vi.fn(async () => pcPlace);
    vi.mocked(readerPositionStore).mockReturnValue({ load } as never);
    const { goToPosition } = sync();
    synced({ changed: true, moved: ["2"] });
    await act(async () => {});
    expect(goToPosition).not.toHaveBeenCalled();
    synced({ changed: true, moved: ["1"] });
    await waitFor(() => expect(goToPosition).toHaveBeenCalledWith(pcPlace));
    expect(readerPositionStore).toHaveBeenCalledWith("1");

    // A place that fails to load leaves the book where it is.
    load.mockRejectedValueOnce(Error("gone"));
    synced({ changed: true, moved: ["1"] });
    await act(async () => {});
    expect(goToPosition).toHaveBeenCalledTimes(1);
  });

  it("reads the book's bookmarks and notes again after a sync that changed the phone's", async () => {
    const { onChanged } = sync();
    synced({ changed: false, sent: true });
    expect(onChanged).not.toHaveBeenCalled();
    synced({ changed: true });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("syncs on leaving the book once its place is saved", async () => {
    let saved = () => {};
    vi.mocked(flushPendingWrites).mockReturnValueOnce(
      new Promise<boolean>((resolve) => (saved = () => resolve(true))),
    );
    const { unmount } = sync();
    unmount();
    await act(async () => {});
    expect(flushPendingWrites).toHaveBeenCalled();
    expect(api.autoSync).not.toHaveBeenCalled();
    await act(async () => saved());
    expect(api.autoSync).toHaveBeenCalledTimes(1);
  });
});
