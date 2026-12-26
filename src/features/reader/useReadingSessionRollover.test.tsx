import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReadingSession } from "../statistics/readingSession";
import { dayKey } from "../statistics/statistics";
import type { ReaderBookProgress, ReaderRendererFactory } from "./renderer";
import { useReadingSession, type SessionRecording } from "./useReadingSession";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const factory = (() => {
  throw new Error("not mounted in this test");
}) as unknown as ReaderRendererFactory;
const p = (current: number): ReaderBookProgress => ({
  unit: "characters",
  current,
  total: 1_000_000,
  chapter: { current: 0, total: 0 },
});
const auto: SessionRecording = { enabled: true, start: "auto", jumpLimit: 0, idleMinutes: 5 };

function openBook(
  recording: SessionRecording = auto,
  answer: (session: ReadingSession) => Promise<boolean | void> = async () => true,
) {
  const saved: ReadingSession[] = [];
  const save = vi.fn(async (session: ReadingSession) => {
    const result = await answer(session);
    saved.push(session);
    return result;
  });
  let position = 1_000;
  const view = renderHook(
    ({ progress }) => useReadingSession(factory, true, progress, false, save, recording),
    { initialProps: { progress: p(position) } },
  );
  /** Turns a page every 20 s for `minutes`. */
  const read = async (minutes: number) => {
    for (let i = 0; i < minutes * 3; i++) {
      position += 200;
      view.rerender({ progress: p(position) });
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
    }
  };
  const visibility = vi.spyOn(document, "visibilityState", "get");
  const setShown = (shown: boolean) => {
    visibility.mockReturnValue(shown ? "visible" : "hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
  const close = async () => {
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
  };
  return { view, save, saved, read, setShown, close };
}

/** The latest saved state of each session, by id, in the order they began. */
const latest = (saved: ReadingSession[]) => [
  ...new Map(saved.map((session) => [session.id, session])).values(),
];
const day = (time: number) => dayKey(new Date(time));

describe("a Reader session lasts until its day ends", () => {
  it("begins a new session when the window is shown on a later day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 21, 0, 0));
    const { saved, read, setShown, close } = openBook();
    await read(10);
    setShown(false); // closed to the tray; the Reader stays mounted
    vi.setSystemTime(new Date(2026, 10, 2, 21, 0, 0));
    setShown(true);
    await read(10);
    await close();

    const sessions = latest(saved);
    expect(sessions).toHaveLength(2);
    expect(sessions.map((session) => day(session.startedAt))).toEqual([
      dayKey(new Date(2026, 10, 1)),
      dayKey(new Date(2026, 10, 2)),
    ]);
    expect(sessions[1]!.startedAt).toBe(new Date(2026, 10, 2, 21, 0, 0).getTime());
    expect(sessions[1]!.startUnits).toBe(sessions[0]!.endUnits);
    for (const session of sessions) {
      expect(session.activeMs).toBeGreaterThan(9 * 60_000);
      expect(session.endedAt - session.startedAt).toBeLessThan(11 * 60_000);
    }
  });

  it.each([true, false])(
    "goes on with the session after hours away, past the idle limit (hidden: %s)",
    async (hides) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 10, 1, 15, 0, 0));
      const { view, saved, read, setShown, close } = openBook();
      const away = (value: boolean) =>
        hides
          ? setShown(!value)
          : act(() => {
              window.dispatchEvent(new Event(value ? "blur" : "focus"));
            });
      await read(10);
      const before = view.result.current.readingMs();
      away(true);
      await act(async () => vi.advanceTimersByTimeAsync(3 * 60 * 60_000));
      expect(view.result.current.readingMs()).toBe(before);
      expect(view.result.current.state).toBe("counting");
      away(false);
      expect(view.result.current.readingMs()).toBe(before);
      expect(view.result.current.state).toBe("counting");
      await read(10);
      await close();
      const sessions = latest(saved);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.unitsRead).toBe(60 * 200);
      expect(sessions[0]!.activeMs).toBeGreaterThan(19 * 60_000);
      expect(sessions[0]!.activeMs).toBeLessThanOrEqual(20 * 60_000);
    },
  );

  it("keeps the session through a short focus loss that is not hiding", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 21, 0, 0));
    const { saved, read, close } = openBook();
    await read(2);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await read(2);
    await close();
    expect(latest(saved)).toHaveLength(1);
  });

  it("goes on with the session when reading resumes after the idle stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 15, 0, 0));
    const { view, saved, read, close } = openBook();
    await read(10);
    await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(view.result.current.state).toBe("waiting");
    // Only the stretch without reading is dropped.
    const kept = view.result.current.readingMs();
    expect(kept).toBeGreaterThanOrEqual(9.5 * 60_000);
    expect(saved.at(-1)!.activeMs).toBe(kept);
    await read(10);
    expect(view.result.current.state).toBe("counting");
    await close();
    const sessions = latest(saved);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.unitsRead).toBe(60 * 200);
    expect(sessions[0]!.activeMs).toBeGreaterThan(kept + 9 * 60_000);
  });

  it("begins a new session when reading resumes on the next day after the idle stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 23, 0, 0));
    const { view, saved, read, close } = openBook();
    await read(10); // 23:00-23:10
    // No page turn for 2 h: counting stops at 23:15, with the window shown all night.
    await act(async () => vi.advanceTimersByTimeAsync(2 * 60 * 60_000));
    expect(view.result.current.state).toBe("waiting");
    await read(10); // 01:10-01:30 on the next day
    await close();

    const sessions = latest(saved);
    expect(sessions).toHaveLength(2);
    expect(day(sessions[0]!.endedAt)).toBe(dayKey(new Date(2026, 10, 1)));
    expect(day(sessions[1]!.startedAt)).toBe(dayKey(new Date(2026, 10, 2)));
    // The second session begins at its first page turn, where the first one ended.
    expect(sessions[1]!.startUnits).toBe(sessions[0]!.endUnits);
    expect(sessions[1]!.unitsRead).toBe(30 * 200);
  });

  it("begins a new session at local midnight while reading", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 23, 50, 0));
    const { saved, read, close } = openBook();
    await read(30); // 23:50-00:20
    await close();

    const sessions = latest(saved);
    expect(sessions).toHaveLength(2);
    const midnight = new Date(2026, 10, 2).getTime();
    expect(sessions[0]!.startedAt).toBe(new Date(2026, 10, 1, 23, 50).getTime());
    expect(sessions[0]!.endedAt).toBeLessThanOrEqual(midnight + 1_000);
    expect(sessions[1]!.startedAt).toBeGreaterThanOrEqual(midnight);
    expect(sessions[1]!.startedAt).toBeLessThanOrEqual(midnight + 1_000);
    // Nothing read is lost or counted twice across the split.
    expect(sessions[0]!.unitsRead + sessions[1]!.unitsRead).toBe(90 * 200);
    expect(sessions[0]!.activeMs + sessions[1]!.activeMs).toBeGreaterThan(29 * 60_000);
  });

  it("begins a new session when a session paused before midnight resumes after it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 23, 0, 0));
    const { view, saved, read, close } = openBook({ ...auto, idleMinutes: 0 });
    await read(5);
    act(() => view.result.current.toggle()); // P
    await act(async () => vi.advanceTimersByTimeAsync(2 * 60 * 60_000));
    act(() => view.result.current.toggle()); // P again at 01:05
    await read(5);
    await close();
    const sessions = latest(saved);
    expect(sessions).toHaveLength(2);
    expect(day(sessions[1]!.startedAt)).toBe(dayKey(new Date(2026, 10, 2)));
  });

  it("begins a new session when native code refuses a save", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 21, 0, 0));
    let refused = "";
    const { saved, read, close } = openBook(auto, async (session) => {
      if (!refused) refused = session.id;
      return session.id !== refused;
    });
    await read(2); // the first save, at 30 s, is refused
    await close();
    const sessions = latest(saved);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions[0]!.id).toBe(refused);
    expect(sessions.at(-1)!.id).not.toBe(refused);
    expect(sessions.at(-1)!.unitsRead).toBeGreaterThan(0);
  });

  it("writes a failed save again, and tries once more at close", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 1, 21, 0, 0));
    let failures = 1;
    const { save, read, close } = openBook(auto, async () => {
      if (failures-- > 0) throw new Error("storage");
      return true;
    });
    await act(async () => vi.advanceTimersByTimeAsync(30_000)); // the first save fails
    expect(save).toHaveBeenCalledTimes(1);
    // The book stays on its page, and the next flush still writes the session.
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0].id).toBe(save.mock.calls[0]![0].id);

    await read(1);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    const before = save.mock.calls.length;
    failures = 1;
    await close(); // fails, then is written again
    expect(save.mock.calls.length).toBe(before + 2);
    const last = save.mock.calls.at(-1)![0];
    expect(save.mock.calls.at(-2)![0]).toEqual(last);
  });

  it("splits a book left open in the tray for 32 days into sessions native code accepts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 1, 21, 0, 0));
    const { saved, read, setShown, close } = openBook();
    await read(5);
    setShown(false);
    vi.setSystemTime(new Date(2026, 10, 2, 21, 0, 0));
    setShown(true);
    await read(5);
    await close();
    for (const session of latest(saved))
      expect(session.endedAt - session.startedAt).toBeLessThanOrEqual(31 * 86_400_000);
    expect(latest(saved)).toHaveLength(2);
  });
});
