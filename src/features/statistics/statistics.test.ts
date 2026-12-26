import { describe, expect, it } from "vitest";

import type { LibraryBook } from "../library/libraryApi";
import {
  activityKey,
  addDays,
  bestStreakInMonth,
  calendarMonth,
  chartBars,
  chartTicks,
  chartValue,
  comparedTotals,
  completionOrder,
  currentStreak,
  dayCount,
  finishDates,
  heatLevel,
  languageBreakdown,
  libraryCompletions,
  libraryOverview,
  rangePeriods,
  speed,
  startOfDay,
  summarize,
  type StatisticsRange,
} from "./statistics";
import { normalizeSession, type StoredReadingSession } from "./statisticsApi";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "44444444-4444-4444-8444-444444444444";
let sessionIds = 0;

function session(
  bookId: string,
  start: Date,
  minutes: number,
  unitsRead: number,
  extra: Partial<StoredReadingSession> = {},
): StoredReadingSession {
  sessionIds += 1;
  return {
    bookId,
    id: `00000000-0000-4000-8000-${String(sessionIds).padStart(12, "0")}`,
    startedAt: +start,
    endedAt: +start + minutes * 60_000,
    activeMs: minutes * 60_000,
    unit: "characters",
    unitsRead,
    startUnits: 100,
    endUnits: 100 + unitsRead,
    totalUnits: 100_000,
    bookTitle: null,
    finishCleared: false,
    ...extra,
  };
}

const now = new Date(2026, 9, 15, 21, 0);

describe("statistics", () => {
  it("uses corrected measurements for all ranges, shading, speeds and streaks while keeping checkpoints", () => {
    const raw = session(A, new Date(2026, 9, 15, 8), 20, 2000, { startUnits: 0, endUnits: 100000 });
    const corrected = { ...raw, adjustment: { unitsDelta: -2000, activeMsDelta: -1200000 } };
    expect(normalizeSession(corrected)).toEqual(corrected);
    expect(summarize([corrected], null)).toMatchObject({
      activeMs: 0,
      characters: 0,
      sessions: 1,
      started: 1,
      finished: 1,
    });
    expect(calendarMonth([corrected], now)[14].level).toBe(0);
    expect(currentStreak([corrected], now)).toBe(0);
    const increased = { ...raw, adjustment: { unitsDelta: 4000, activeMsDelta: 2400000 } };
    for (const range of ["today", "month", "all"] as const) {
      const summary = summarize([increased], rangePeriods(range, now).current);
      expect(summary).toMatchObject({ characters: 6000, activeMs: 3600000 });
      expect(speed(summary.characters, summary.characterMs)).toBe(6000);
    }
    expect(calendarMonth([increased], now)[14].level).toBe(4);
    expect(
      normalizeSession({ ...raw, adjustment: { unitsDelta: 1.5, activeMsDelta: 0 } }),
    ).toBeNull();
  });
  it("summarizes a range by local start day, with speed, books started and finished", () => {
    const sessions = [
      session(A, new Date(2026, 8, 30, 23, 50), 30, 9_000),
      session(A, new Date(2026, 9, 1, 8), 60, 18_000, { startUnits: 0, endUnits: 18_000 }),
      session(B, new Date(2026, 9, 15, 7), 20, 2_000, {
        unit: "words",
        startUnits: 98_000,
        endUnits: 100_000,
      }),
      session(A, new Date(2026, 9, 15, 20), 10, 3_000),
    ];
    const month = summarize(sessions, rangePeriods("month", now).current);
    expect(month).toMatchObject({
      activeMs: 90 * 60_000,
      sessions: 3,
      characters: 21_000,
      words: 2_000,
      started: 1,
      finished: 1,
    });
    expect(month.books.map((book) => [book.bookId, book.unitsRead])).toEqual([
      [A, 21_000],
      [B, 2_000],
    ]);
    // Each book's own totals: its sessions, the days they began on, and the last one's end.
    expect(
      month.books.map(({ bookId, activeMs, sessions, days, lastReadAt }) => [
        bookId,
        activeMs,
        sessions,
        days,
        lastReadAt,
      ]),
    ).toEqual([
      [A, 70 * 60_000, 2, 2, +new Date(2026, 9, 15, 20, 10)],
      [B, 20 * 60_000, 1, 1, +new Date(2026, 9, 15, 7, 20)],
    ]);
    const all = summarize(sessions, null);
    expect(all.books[0]).toMatchObject({ bookId: A, sessions: 3, days: 3, unitsRead: 30_000 });
    expect(speed(month.characters, month.characterMs)).toBe(18_000);
    expect(speed(month.words, month.wordMs)).toBe(6_000);
    expect(speed(10, 59_000)).toBeNull();
    const today = summarize(sessions, rangePeriods("today", now).current);
    expect(today).toMatchObject({ sessions: 2, characters: 3_000, words: 2_000 });
    expect(summarize(sessions, rangePeriods("all", now).current).sessions).toBe(4);
    // A book marked unread since no longer counts as finished by its earlier sessions.
    const unread = sessions.map((entry) => ({ ...entry, finishCleared: entry.bookId === B }));
    expect(summarize(unread, rangePeriods("month", now).current).finished).toBe(0);
  });

  it("summarizes a chosen month or custom days against the period just before", () => {
    const sessions = [
      session(A, new Date(2026, 7, 20, 9), 30, 4_000),
      session(A, new Date(2026, 8, 3, 9), 30, 6_000),
      session(A, new Date(2026, 8, 30, 23, 50), 30, 9_000),
      session(B, new Date(2026, 9, 1, 8), 60, 18_000),
      session(B, new Date(2026, 9, 5, 8), 10, 1_000),
    ];
    // An earlier month, compared with the month before it.
    const september = rangePeriods("month", now, { month: new Date(2026, 8, 17) });
    expect(september.current).toEqual({
      start: +new Date(2026, 8, 1),
      end: +new Date(2026, 9, 1),
    });
    expect(summarize(sessions, september.current)).toMatchObject({ characters: 15_000 });
    expect(summarize(sessions, september.previous)).toMatchObject({ characters: 4_000 });
    // Custom days count whole, both ends included, in either order; before them come as many.
    const custom = rangePeriods("custom", now, {
      from: new Date(2026, 9, 5, 18),
      to: new Date(2026, 8, 30, 7),
    });
    expect(custom).toEqual({
      current: { start: +new Date(2026, 8, 30), end: +new Date(2026, 9, 6) },
      previous: { start: +new Date(2026, 8, 24), end: +new Date(2026, 8, 30) },
    });
    expect(summarize(sessions, custom.current)).toMatchObject({ sessions: 3, characters: 28_000 });
    expect(summarize(sessions, custom.previous).sessions).toBe(0);
    // Without days chosen, a custom range is the last week, today included.
    expect(rangePeriods("custom", now).current).toEqual({
      start: +addDays(startOfDay(now), -6),
      end: +addDays(startOfDay(now), 1),
    });
    expect(dayCount(new Date(2026, 2, 1), new Date(2026, 2, 31))).toBe(31);
  });

  it("compares a range still going with as much of the one before", () => {
    const morning = new Date(2026, 9, 15, 10, 30);
    // Yesterday up to this time, not its whole evening.
    expect(rangePeriods("today", morning).previous).toEqual({
      start: +new Date(2026, 9, 14),
      end: +new Date(2026, 9, 14, 10, 30),
    });
    // The month before up to the same day and time; whole when it has no such day.
    expect(rangePeriods("month", morning).previous).toEqual({
      start: +new Date(2026, 8, 1),
      end: +new Date(2026, 8, 15, 10, 30),
    });
    expect(rangePeriods("month", new Date(2026, 2, 31, 9)).previous).toEqual({
      start: +new Date(2026, 1, 1),
      end: +new Date(2026, 2, 1),
    });
    // A month that is over is compared whole.
    expect(rangePeriods("month", morning, { month: new Date(2026, 7, 1) }).previous).toEqual({
      start: +new Date(2026, 6, 1),
      end: +new Date(2026, 7, 1),
    });
    // Seven days up to now, and the seven before up to the same time.
    expect(rangePeriods("custom", morning).previous).toEqual({
      start: +new Date(2026, 9, 2),
      end: +new Date(2026, 9, 8, 10, 30),
    });
    // A session still going at that time counts for its part before it.
    const sessions = [
      session(A, new Date(2026, 9, 14, 9), 30, 6_000),
      session(A, new Date(2026, 9, 14, 10, 15), 60, 8_000),
      session(A, new Date(2026, 9, 14, 21), 90, 30_000),
      session(B, new Date(2026, 9, 14, 8), 10, 900, { unit: "words" }),
    ];
    expect(comparedTotals(sessions, rangePeriods("today", morning).previous!)).toEqual({
      sessions: 3,
      activeMs: 55 * 60_000,
      characters: 8_000,
      characterMs: 45 * 60_000,
      words: 900,
      wordMs: 10 * 60_000,
    });
  });

  it("charts a range by its days, and a long one by its months", () => {
    const sessions = [
      session(A, new Date(2026, 6, 31, 23, 50), 60, 12_000),
      session(A, new Date(2026, 9, 1, 8), 30, 9_000),
      session(A, new Date(2026, 9, 1, 20), 30, 6_000),
      session(B, new Date(2026, 9, 15, 7), 20, 2_000, { unit: "words" }),
    ];
    const of = (range: StatisticsRange, choice?: Parameters<typeof rangePeriods>[2]) =>
      chartBars(sessions, range, now, rangePeriods(range, now, choice).current);
    const month = of("month");
    expect([month.by, month.bars.length]).toEqual(["day", 31]);
    expect(month.bars[0].totals).toMatchObject({ activeMs: 60 * 60_000, characters: 15_000 });
    expect(month.bars[14].totals).toMatchObject({ words: 2_000, characters: 0 });
    // Today is shown among the last week's days.
    const week = of("today");
    expect(week.bars.map(({ date }) => date.getDate())).toEqual([9, 10, 11, 12, 13, 14, 15]);
    // Every month since the first session, those without reading too.
    const all = of("all");
    expect(all.by).toBe("month");
    expect(all.bars.map(({ date, totals }) => [date.getMonth(), totals.characters])).toEqual([
      [6, 12_000],
      [7, 0],
      [8, 0],
      [9, 15_000],
    ]);
    expect(all.bars.map(({ totals }) => chartValue(totals, "speed", "characters"))).toEqual([
      12_000,
      null,
      null,
      15_000,
    ]);
    expect(of("custom").bars).toHaveLength(7);
    const long = of("custom", { from: new Date(2026, 6, 20), to: new Date(2026, 9, 15) });
    expect([long.by, long.bars.length]).toEqual(["month", 4]);
    expect(chartBars([], "all", now, null)).toMatchObject({ by: "day" });
  });

  it("puts the graph's lines on round values", () => {
    const minutes = (max: number) => chartTicks(max * 60_000, "time").map((tick) => tick / 60_000);
    expect(minutes(0)).toEqual([0, 1]);
    expect(minutes(47)).toEqual([0, 15, 30, 45, 60]);
    expect(minutes(200)).toEqual([0, 60, 120, 180, 240]);
    expect(minutes(60 * 90)).toEqual([0, 3000, 6000]);
    expect(chartTicks(17_300, "characters")).toEqual([0, 5_000, 10_000, 15_000, 20_000]);
    expect(chartTicks(3, "words")).toEqual([0, 1, 2, 3]);
  });

  it("builds the month's calendar, heat levels and streaks", () => {
    const sessions = [
      session(A, new Date(2026, 9, 12, 9), 5, 100),
      session(A, new Date(2026, 9, 13, 9), 20, 100),
      session(A, new Date(2026, 9, 14, 9), 45, 100),
      session(A, new Date(2026, 9, 14, 21), 30, 100),
      session(A, new Date(2026, 9, 3, 9), 61, 100),
    ];
    const days = calendarMonth(sessions, now);
    expect(days).toHaveLength(31);
    expect(days[0].date.getDay()).toBe(4);
    expect(days.map((day) => day.level).slice(11, 15)).toEqual([1, 2, 4, 0]);
    expect(days[2].level).toBe(4);
    expect([0, 1, 14 * 60_000, 15 * 60_000, 59 * 60_000, 60 * 60_000].map(heatLevel)).toEqual([
      0, 1, 1, 2, 3, 4,
    ]);
    // Today has no reading yet, so the streak runs up to yesterday.
    expect(currentStreak(sessions, now)).toBe(3);
    expect(currentStreak(sessions, new Date(2026, 9, 17))).toBe(0);
    expect(bestStreakInMonth(sessions, now)).toBe(3);
  });

  it("describes the Library: overview, languages and completion order", () => {
    const book = (id: string, extra: Partial<LibraryBook>): LibraryBook => ({
      id,
      title: id,
      author: null,
      fileName: `${id}.epub`,
      importedAt: "2026-01-01T00:00:00Z",
      availability: "available",
      hasCover: false,
      ...extra,
    });
    const books = [
      book("ja1", { language: "ja", characters: 300_000 }),
      book("ja2", {
        language: "ja-JP",
        characters: 100_000,
        progress: { unit: "characters", current: 100_000, total: 100_000 },
      }),
      book("zh", { language: "zh-TW", characters: 100_000, importedAt: "2026-10-03T00:00:00Z" }),
      book("en1", {
        language: "en",
        progress: { unit: "words", current: 10, total: 50_000 },
      }),
      book("en2", { language: "en", words: 20_000 }),
      book("none", {}),
    ];
    expect(libraryOverview(books, now)).toEqual({
      books: 6,
      addedThisMonth: 1,
      cjkCharacters: 500_000,
      words: 70_000,
      wordBooks: 3,
      countedWordBooks: 2,
      completed: 1,
    });
    const languages = languageBreakdown(books);
    expect(languages.cjk.map((share) => [share.key, share.books, share.characters])).toEqual([
      ["ja", 2, 400_000],
      ["zh", 1, 100_000],
    ]);
    expect(languages.other.map((share) => [share.label, share.books])).toEqual([
      ["English", 2],
      ["Unknown language", 1],
    ]);
    // Cantonese and Mandarin tags are Chinese too.
    const cantonese = book("yue", { language: "yue-HK", characters: 30_000 });
    const mandarin = book("cmn", { language: "cmn", characters: 20_000 });
    expect(
      languageBreakdown([cantonese, mandarin]).cjk.map((share) => [share.key, share.characters]),
    ).toEqual([["zh", 50_000]]);
    expect(completionOrder(books).map((entry) => [entry.book.id, entry.status])).toEqual([
      ["ja2", "completed"],
      ["en1", "reading"],
      ["ja1", "not-started"],
      ["zh", "not-started"],
      ["en2", "not-started"],
      ["none", "not-started"],
    ]);
  });

  it("accepts only well-formed stored sessions", () => {
    const valid = session(A, now, 10, 100);
    expect(normalizeSession(valid)).toEqual(valid);
    // Another device's session keeps who read it.
    const synced = { ...valid, device: B };
    expect(normalizeSession(synced)).toEqual(synced);
    expect(normalizeSession({ ...valid, device: "phone" })).toEqual(valid);
    for (const invalid of [
      null,
      { ...valid, bookId: "C:/private/a.epub" },
      { ...valid, id: 7 },
      { ...valid, unit: "pages" },
      { ...valid, activeMs: valid.endedAt - valid.startedAt + 1 },
      { ...valid, endedAt: valid.startedAt - 1 },
      { ...valid, unitsRead: -1 },
      { ...valid, unitsRead: 1.5 },
      { ...valid, totalUnits: 0 },
      { ...valid, endUnits: valid.totalUnits + 1 },
    ])
      expect(normalizeSession(invalid)).toBeNull();
  });
});

describe("finished dates", () => {
  const month = (index: number) => ({
    start: +new Date(2026, index, 1),
    end: +new Date(2026, index + 1, 1),
  });
  const toEnd = { startUnits: 99_000, endUnits: 100_000 };

  it("counts a book on the day the reader set instead of the day it was read to the end", () => {
    const read = session(A, new Date(2026, 9, 20, 8), 30, 1000, toEnd);
    const later = session(A, new Date(2026, 9, 22, 8), 10, 0, {
      startUnits: 100_000,
      endUnits: 100_000,
      finishedAt: +new Date(2026, 8, 30, 12),
    });
    expect(summarize([read], month(9)).finished).toBe(1);
    expect(summarize([read, later], month(9)).finished).toBe(0);
    expect(summarize([read, later], month(8)).finished).toBe(1);
    expect(summarize([read, later], null).finished).toBe(1);
    expect(finishDates([read])).toEqual(new Map([[A, { at: read.startedAt, set: false }]]));
    expect(finishDates([read, later])).toEqual(
      new Map([[A, { at: +new Date(2026, 8, 30, 12), set: true }]]),
    );
  });

  it("finishes a book its sessions never read to the end, and none marked unread", () => {
    const partial = session(B, new Date(2026, 9, 5, 8), 30, 1000, {
      finishedAt: +new Date(2026, 9, 6, 12),
    });
    expect(summarize([partial], month(9)).finished).toBe(1);
    const cleared = { ...partial, finishCleared: true };
    expect(summarize([cleared], month(9)).finished).toBe(0);
    expect(finishDates([cleared, session(A, new Date(2026, 9, 5), 5, 10)]).size).toBe(0);
  });

  it("lists only the books finished in the range, with all their sessions, the last first", () => {
    const earlier = session(A, new Date(2026, 8, 20, 8), 40, 2000);
    const finishA = session(A, new Date(2026, 9, 3, 8), 30, 1000, toEnd);
    const finishB = session(B, new Date(2026, 9, 10, 8), 20, 500, toEnd);
    const unfinished = session(C, new Date(2026, 9, 12, 8), 60, 3000);
    const all = [earlier, finishA, finishB, unfinished];
    const october = summarize(all, month(9));
    expect(october.books.map((book) => book.bookId)).toEqual([C, A, B]);
    expect(october.finishedBooks.map((book) => book.bookId)).toEqual([B, A]);
    expect(october.finishedBooks[1]).toMatchObject({
      activeMs: 70 * 60_000,
      unitsRead: 3000,
      sessions: 2,
      days: 2,
    });
    expect(summarize(all, month(8)).finishedBooks).toEqual([]);
    expect(summarize([unfinished], null).finishedBooks).toEqual([]);
  });

  it("finishes the books the Library shows completed, after a set day or a read to the end", () => {
    const at = (day: number) => new Date(2026, 9, day, 18).toISOString();
    const book = (id: string, current: number, lastReadAt: string | null) => ({
      id,
      importedAt: at(1),
      lastReadAt,
      progress: { unit: "characters" as const, current, total: 100_000 },
    });
    const partial = session(A, new Date(2026, 9, 3, 8), 30, 1000);
    const readToEnd = session(B, new Date(2026, 9, 4, 8), 30, 1000, toEnd);
    const completions = libraryCompletions(
      [
        book(A, 100_000, at(9)),
        book(B, 100_000, at(11)),
        book(C, 100_000, null),
        book("unread", 99_999, at(9)),
        {
          ...book("no total", 0, at(9)),
          progress: { unit: "words" as const, current: 0, total: 0 },
        },
      ],
      [partial, readToEnd],
    );
    expect([...completions.keys()]).toEqual([A, B, C]);
    expect(completions.get(C)?.at).toBe(+new Date(2026, 9, 1, 18));
    expect(libraryCompletions([book(A, 100_000, null)], [partial]).get(A)?.at).toBe(
      partial.endedAt,
    );
    // Marked completed, it keeps that day while reading on moves the last save.
    const marked = book(A, 100_000, at(20));
    const progress = { ...marked.progress, completedAt: at(2) };
    expect(libraryCompletions([{ ...marked, progress }], []).get(A)?.at).toBe(
      +new Date(2026, 9, 2, 18),
    );

    const october = summarize([partial, readToEnd], month(9), completions);
    expect(october.finished).toBe(3);
    // B keeps the day its session read it to the end; C was never read here.
    expect(october.finishedBooks.map((finished) => finished.bookId)).toEqual([A, B, C]);
    // Never read here, it has no day it was last read on.
    expect(october.finishedBooks[2]).toMatchObject({
      sessions: 0,
      unitsRead: 0,
      days: 0,
      lastReadAt: 0,
    });
    expect(summarize([partial, readToEnd], month(8), completions).finished).toBe(0);
    expect(summarize([], null, completions).finished).toBe(3);
    const dates = finishDates([partial, readToEnd], completions);
    expect(dates.get(A)).toEqual({ at: +new Date(2026, 9, 9, 18), set: false });
    expect(dates.get(B)).toEqual({ at: readToEnd.startedAt, set: false });

    // A day the reader set wins over the Library's.
    const set = { ...partial, finishedAt: +new Date(2026, 8, 30, 12) };
    expect(summarize([set], month(9), completions).finishedBooks.map((b) => b.bookId)).toEqual([
      B,
      C,
    ]);
    expect(finishDates([set], completions).get(A)?.set).toBe(true);
  });

  it("keeps a book read in two units apart in each unit, never adding characters to words", () => {
    const characters = session(A, new Date(2026, 9, 3, 8), 30, 1000);
    const words = session(A, new Date(2026, 9, 3, 20), 10, 80, { unit: "words" });
    const day = summarize([characters, words], {
      start: +new Date(2026, 9, 3),
      end: +new Date(2026, 9, 4),
    });
    expect(day).toMatchObject({ characters: 1000, words: 80, sessions: 2 });
    expect(day.books.map((book) => [activityKey(book), book.unitsRead, book.sessions])).toEqual([
      [`${A}:characters`, 1000, 1],
      [`${A}:words`, 80, 1],
    ]);
    expect(day.books[1]).toMatchObject({ activeMs: 600_000, days: 1, lastReadAt: words.endedAt });
  });

  it("leaves out a session an idle stop emptied, but not one corrected to nothing", () => {
    const read = session(A, new Date(2026, 9, 3, 8), 30, 1000);
    const emptied = session(A, new Date(2026, 9, 4, 8), 0, 0, { activeMs: 0 });
    const corrected = session(A, new Date(2026, 9, 5, 8), 10, 100, {
      adjustment: { unitsDelta: -100, activeMsDelta: -600_000 },
    });
    expect(summarize([read, emptied], month(9)).sessions).toBe(1);
    expect(summarize([read, emptied, corrected], month(9)).books[0]).toMatchObject({
      sessions: 2,
      days: 2,
    });
  });

  it("keeps a valid finished date from native sessions and drops anything else", () => {
    const valid = session(A, new Date(2026, 9, 5, 8), 30, 1000);
    const at = +new Date(2026, 9, 6, 12);
    expect(normalizeSession({ ...valid, finishedAt: at })?.finishedAt).toBe(at);
    for (const finishedAt of [0, 1.5, "x", Date.now() + 2 * 86_400_000])
      expect(normalizeSession({ ...valid, finishedAt })).not.toHaveProperty("finishedAt");
  });
});
