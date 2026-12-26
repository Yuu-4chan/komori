import { i18n } from "../../i18n/i18n";
import type { LibraryBook } from "../library/libraryApi";
import {
  chineseScript,
  languageName,
  readingStatus,
  type LibraryReadingStatus,
} from "../library/libraryView";
import { sessionMeasurements, type StoredReadingSession } from "./statisticsApi";

export type StatisticsRange = "today" | "month" | "custom" | "all";

/** The month a Month range shows and the days a Custom range spans, each day counted whole. */
export interface RangeChoice {
  month?: Date;
  from?: Date;
  to?: Date;
}

/** A Custom range spans the last week until other days are chosen. */
export const CUSTOM_RANGE_DAYS = 7;

/** Local-time bounds, inclusive start and exclusive end; null for all time. */
export interface Period {
  start: number;
  end: number;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

/** `date`'s time of day on `day`. */
function sameTime(day: Date, date: Date): number {
  return +new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  );
}

/**
 * The range's period and the one before it, to compare with: yesterday for today, the month
 * before for a month (this month unless `choice.month`), and the same number of days just
 * before for a custom range (`choice.from` to `choice.to`, in either order). A range that `now`
 * is still in is compared with as much of the one before: yesterday up to this time, the month
 * before up to this day and time (whole when it is shorter), and so on.
 */
export function rangePeriods(
  range: StatisticsRange,
  now: Date,
  choice: RangeChoice = {},
): { current: Period | null; previous: Period | null } {
  if (range === "all") return { current: null, previous: null };
  if (range === "today") {
    const today = startOfDay(now);
    return {
      current: { start: +today, end: +addDays(today, 1) },
      previous: { start: +addDays(today, -1), end: sameTime(addDays(today, -1), now) },
    };
  }
  if (range === "custom") {
    const to = startOfDay(choice.to ?? now);
    const from = startOfDay(choice.from ?? addDays(to, 1 - CUSTOM_RANGE_DAYS));
    const [first, last] = from <= to ? [from, to] : [to, from];
    const days = dayCount(first, last);
    return {
      current: { start: +first, end: +addDays(last, 1) },
      previous: {
        start: +addDays(first, -days),
        end: +last === +startOfDay(now) ? sameTime(addDays(last, -days), now) : +first,
      },
    };
  }
  const month = startOfMonth(choice.month ?? now);
  const before = addMonths(month, -1);
  const sameDay = addDays(before, now.getDate() - 1);
  return {
    current: { start: +month, end: +addMonths(month, 1) },
    previous: {
      start: +before,
      end:
        +month === +startOfMonth(now) && +startOfMonth(sameDay) === +before
          ? sameTime(sameDay, now)
          : +month,
    },
  };
}

/** What a period before is compared by. */
export type ComparedTotals = Pick<
  ActivitySummary,
  "activeMs" | "sessions" | "characters" | "characterMs" | "words" | "wordMs"
>;

const noTotals = (): ComparedTotals => ({
  activeMs: 0,
  sessions: 0,
  characters: 0,
  characterMs: 0,
  words: 0,
  wordMs: 0,
});

function addTotals(totals: ComparedTotals, session: StoredReadingSession, share = 1) {
  const { unitsRead, activeMs } = sessionMeasurements(session);
  totals.sessions += 1;
  totals.activeMs += activeMs * share;
  if (session.unit === "characters") {
    totals.characters += unitsRead * share;
    totals.characterMs += activeMs * share;
  } else {
    totals.words += unitsRead * share;
    totals.wordMs += activeMs * share;
  }
}

/** A period's totals; a session still going at its end counts for its part before it. */
export function comparedTotals(
  sessions: readonly StoredReadingSession[],
  period: Period,
): ComparedTotals {
  const totals = noTotals();
  for (const session of sessions) {
    if (!inPeriod(session, period) || emptied(session)) continue;
    const length = session.endedAt - session.startedAt;
    addTotals(
      totals,
      session,
      length > 0 ? Math.min(1, (period.end - session.startedAt) / length) : 1,
    );
  }
  return totals;
}

/** What the graph's bars show: time read, characters or words read, or reading speed. */
export type ChartMeasure = "time" | "characters" | "words" | "speed";

export interface ChartBar {
  /** The day, or the month's first. */
  date: Date;
  totals: ComparedTotals;
}

/** The most days a graph shows one by one; a longer range shows its months. */
const MAX_DAY_BARS = 62;

/**
 * The graph of a range: a month's days, a custom range's days (or its months when long), all
 * reading's months since the first session, and the last week's days for today.
 */
export function chartBars(
  sessions: readonly StoredReadingSession[],
  range: StatisticsRange,
  now: Date,
  period: Period | null,
): { by: "day" | "month"; bars: ChartBar[] } {
  const today = startOfDay(now);
  let first: Date;
  let last: Date;
  let by: "day" | "month" = "day";
  if (range === "today") {
    first = addDays(today, 1 - CUSTOM_RANGE_DAYS);
    last = today;
  } else if (period) {
    first = new Date(period.start);
    last = addDays(startOfDay(new Date(period.end)), -1);
    if (dayCount(first, last) > MAX_DAY_BARS) by = "month";
  } else {
    const began = sessions.reduce((least, session) => Math.min(least, session.startedAt), +today);
    first = startOfMonth(new Date(began));
    last = addDays(addMonths(today, 1), -1);
    if (+first !== +startOfMonth(today)) by = "month";
  }
  const bars: ChartBar[] = [];
  const byKey = new Map<string, ChartBar>();
  const keyOf = (date: Date) => dayKey(by === "day" ? date : startOfMonth(date));
  for (
    let date = by === "day" ? first : startOfMonth(first);
    date <= last;
    date = by === "day" ? addDays(date, 1) : addMonths(date, 1)
  ) {
    const bar = { date, totals: noTotals() };
    bars.push(bar);
    byKey.set(dayKey(date), bar);
  }
  const shown = { start: +first, end: +addDays(last, 1) };
  for (const session of sessions) {
    if (!inPeriod(session, shown) || emptied(session)) continue;
    const bar = byKey.get(keyOf(new Date(session.startedAt)));
    if (bar) addTotals(bar.totals, session);
  }
  return { by, bars };
}

/** A bar's value in milliseconds, units, or units per hour; null for a speed not known yet. */
export function chartValue(
  totals: ComparedTotals,
  measure: ChartMeasure,
  speedUnit: "characters" | "words",
): number | null {
  if (measure === "time") return totals.activeMs;
  if (measure !== "speed") return totals[measure];
  return speedUnit === "characters"
    ? speed(totals.characters, totals.characterMs)
    : speed(totals.words, totals.wordMs);
}

/** Round steps up to the first at or above `max`, zero first: at most four above it. */
export function chartTicks(max: number, measure: ChartMeasure): number[] {
  const minute = 60_000;
  const timeSteps = [1, 5, 10, 15, 30, 60, 120, 180, 300].map((minutes) => minutes * minute);
  const round = (least: number, unit: number) => {
    const scale = 10 ** Math.floor(Math.log10(Math.max(least / unit, 1)));
    return unit * scale * ([1, 2, 5, 10].find((step) => step * scale * unit >= least) ?? 10);
  };
  const least = Math.max(max, 1) / 4;
  const step =
    measure === "time"
      ? (timeSteps.find((candidate) => candidate >= least) ?? round(least, 60 * minute))
      : round(least, 1);
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

/** The days from `first` to `last`, both counted, whatever daylight saving does between them. */
export function dayCount(first: Date, last: Date): number {
  return Math.round((+startOfDay(last) - +startOfDay(first)) / 86_400_000) + 1;
}

/** A session belongs to the local day (and month) it started on. */
function inPeriod(session: StoredReadingSession, period: Period | null): boolean {
  return !period || (session.startedAt >= period.start && session.startedAt < period.end);
}

/**
 * A book's reading in one unit. A book read in two units (after a recount, or on devices that
 * count it differently) has one activity per unit, since characters and words never add up.
 */
export interface BookActivity {
  bookId: string;
  unit: StoredReadingSession["unit"];
  unitsRead: number;
  activeMs: number;
  /** The book's sessions, the days they began on, and when the last one ended (0 for none). */
  sessions: number;
  days: number;
  lastReadAt: number;
}

export interface ActivitySummary {
  activeMs: number;
  sessions: number;
  characters: number;
  words: number;
  /** Active time of sessions in each unit, for speed. */
  characterMs: number;
  wordMs: number;
  /** Books begun from their start, and books read to their end. */
  started: number;
  finished: number;
  /** Each book read, most read first (by time). */
  books: BookActivity[];
  /** Each book finished, with its totals over all its sessions, the last finished first. */
  finishedBooks: BookActivity[];
  /** The time each device read, this one (null) first, then the most read. */
  devices: DeviceActivity[];
}

export interface DeviceActivity {
  /** The device that read, or null for this one. */
  device: string | null;
  activeMs: number;
}

/** Whether a session read its book to the end. */
function readsToEnd(session: StoredReadingSession): boolean {
  return (
    !session.finishCleared &&
    session.endUnits >= session.totalUnits &&
    session.startUnits < session.totalUnits
  );
}

export interface BookFinish {
  /**
   * When the book was finished: the day the reader set, else the start of the last session that
   * read it to the end, else when the Library's progress reached its end.
   */
  at: number;
  /** The reader set it. */
  set: boolean;
}

/** A book the Library shows completed (marked so, or its progress at the end), and since when. */
export interface LibraryCompletion {
  at: number;
  unit: StoredReadingSession["unit"];
}

const noCompletions: ReadonlyMap<string, LibraryCompletion> = new Map();

/**
 * The Library's completed books: progress at its end, as of the day it was marked completed, else
 * its last save, else the book's last session, else its import.
 */
export function libraryCompletions(
  books: readonly Pick<LibraryBook, "id" | "progress" | "lastReadAt" | "importedAt">[],
  sessions: readonly StoredReadingSession[],
): Map<string, LibraryCompletion> {
  const lastSession = new Map<string, number>();
  for (const session of sessions)
    lastSession.set(
      session.bookId,
      Math.max(lastSession.get(session.bookId) ?? 0, session.endedAt),
    );
  const completions = new Map<string, LibraryCompletion>();
  for (const book of books) {
    const progress = book.progress;
    if (!progress || !(progress.total > 0) || progress.current < progress.total) continue;
    const marked = Date.parse(progress.completedAt ?? "");
    const saved = Number.isFinite(marked) ? marked : Date.parse(book.lastReadAt ?? "");
    const at = Number.isFinite(saved)
      ? saved
      : (lastSession.get(book.id) ?? Date.parse(book.importedAt ?? ""));
    if (Number.isFinite(at)) completions.set(book.id, { at, unit: progress.unit });
  }
  return completions;
}

/** When each finished book was finished, by book ID. */
export function finishDates(
  sessions: readonly StoredReadingSession[],
  completions: ReadonlyMap<string, LibraryCompletion> = noCompletions,
): Map<string, BookFinish> {
  const dates = new Map<string, BookFinish>();
  for (const session of sessions) {
    const known = dates.get(session.bookId);
    if (!session.finishCleared && session.finishedAt !== undefined) {
      if (!known?.set || session.finishedAt > known.at)
        dates.set(session.bookId, { at: session.finishedAt, set: true });
    } else if (readsToEnd(session) && !known?.set && (!known || session.startedAt > known.at)) {
      dates.set(session.bookId, { at: session.startedAt, set: false });
    }
  }
  for (const [bookId, { at }] of completions)
    if (!dates.has(bookId)) dates.set(bookId, { at, set: false });
  return dates;
}

/** A session emptied by an idle stop read nothing; one corrected to nothing still counts. */
function emptied(session: StoredReadingSession): boolean {
  if (session.activeMs > 0 || session.unitsRead > 0) return false;
  const { unitsRead, activeMs } = sessionMeasurements(session);
  return activeMs <= 0 && unitsRead <= 0;
}

/** The key of a book's activity in one unit, unique among a summary's books. */
export function activityKey(activity: Pick<BookActivity, "bookId" | "unit">): string {
  return `${activity.bookId}:${activity.unit}`;
}

/** Adds a session to its book's totals and days in the session's unit. */
function addToBook(
  books: Map<string, BookActivity>,
  bookDays: Map<string, Set<string>>,
  session: StoredReadingSession,
) {
  const { unitsRead, activeMs } = sessionMeasurements(session);
  const key = activityKey(session);
  const book = books.get(key) ?? {
    bookId: session.bookId,
    unit: session.unit,
    unitsRead: 0,
    activeMs: 0,
    sessions: 0,
    days: 0,
    lastReadAt: 0,
  };
  book.unitsRead += unitsRead;
  book.activeMs += activeMs;
  book.sessions += 1;
  book.lastReadAt = Math.max(book.lastReadAt, session.endedAt);
  books.set(key, book);
  const days = bookDays.get(key) ?? new Set<string>();
  days.add(dayKey(new Date(session.startedAt)));
  bookDays.set(key, days);
}

/**
 * Totals over the sessions in a period. A book counts as finished on the day the reader set,
 * else in the session that read it to its end, else when the Library shows it completed.
 */
export function summarize(
  sessions: readonly StoredReadingSession[],
  period: Period | null,
  completions: ReadonlyMap<string, LibraryCompletion> = noCompletions,
): ActivitySummary {
  const summary: ActivitySummary = {
    activeMs: 0,
    sessions: 0,
    characters: 0,
    words: 0,
    characterMs: 0,
    wordMs: 0,
    started: 0,
    finished: 0,
    books: [],
    finishedBooks: [],
    devices: [],
  };
  const books = new Map<string, BookActivity>();
  const bookDays = new Map<string, Set<string>>();
  const devices = new Map<string | null, number>();
  const started = new Set<string>();
  const finished = new Set<string>();
  // A finished date the reader set replaces the sessions that read the book to its end.
  const setFinishes = new Map<string, number>();
  for (const session of sessions)
    if (!session.finishCleared && session.finishedAt !== undefined)
      setFinishes.set(
        session.bookId,
        Math.max(setFinishes.get(session.bookId) ?? 0, session.finishedAt),
      );
  for (const [bookId, at] of setFinishes)
    if (!period || (at >= period.start && at < period.end)) finished.add(bookId);
  for (const session of sessions) {
    if (!inPeriod(session, period) || emptied(session)) continue;
    const { unitsRead, activeMs } = sessionMeasurements(session);
    summary.sessions += 1;
    summary.activeMs += activeMs;
    if (session.unit === "characters") {
      summary.characters += unitsRead;
      summary.characterMs += activeMs;
    } else {
      summary.words += unitsRead;
      summary.wordMs += activeMs;
    }
    if (session.startUnits === 0 && session.unitsRead > 0) started.add(session.bookId);
    if (readsToEnd(session) && !setFinishes.has(session.bookId)) finished.add(session.bookId);
    addToBook(books, bookDays, session);
    const device = session.device ?? null;
    devices.set(device, (devices.get(device) ?? 0) + activeMs);
  }
  // Marked completed, or moved to the end without a session reading it there.
  if (completions.size) {
    const readToEnd = new Set(sessions.filter(readsToEnd).map((session) => session.bookId));
    for (const [bookId, { at }] of completions)
      if (
        !setFinishes.has(bookId) &&
        !readToEnd.has(bookId) &&
        (!period || (at >= period.start && at < period.end))
      )
        finished.add(bookId);
  }
  summary.started = started.size;
  summary.finished = finished.size;
  for (const book of books.values()) book.days = bookDays.get(activityKey(book))?.size ?? 0;
  summary.books = [...books.values()].sort(
    (a, b) => b.activeMs - a.activeMs || b.unitsRead - a.unitsRead,
  );
  if (finished.size) {
    const finishedBooks = new Map<string, BookActivity>();
    const finishedDays = new Map<string, Set<string>>();
    for (const session of sessions)
      if (finished.has(session.bookId) && !emptied(session))
        addToBook(finishedBooks, finishedDays, session);
    for (const book of finishedBooks.values())
      book.days = finishedDays.get(activityKey(book))?.size ?? 0;
    const dates = finishDates(sessions, completions);
    const read = new Set([...finishedBooks.values()].map((book) => book.bookId));
    // A book marked completed without being read here has no totals, and no day it was last read.
    for (const bookId of finished)
      if (!read.has(bookId)) {
        const unit = completions.get(bookId)?.unit ?? "characters";
        finishedBooks.set(activityKey({ bookId, unit }), {
          bookId,
          unit,
          unitsRead: 0,
          activeMs: 0,
          sessions: 0,
          days: 0,
          lastReadAt: 0,
        });
      }
    const at = (book: BookActivity) => dates.get(book.bookId)?.at ?? book.lastReadAt;
    summary.finishedBooks = [...finishedBooks.values()].sort((a, b) => at(b) - at(a));
  }
  summary.devices = [...devices]
    .map(([device, activeMs]) => ({ device, activeMs }))
    .sort((a, b) => (a.device === null ? -1 : b.device === null ? 1 : b.activeMs - a.activeMs));
  return summary;
}

/** Units per hour of active reading, or null with less than a minute read in that unit. */
export function speed(units: number, ms: number): number | null {
  if (ms < 60_000) return null;
  return Math.round(units / (ms / 3_600_000));
}

export type HeatLevel = 0 | 1 | 2 | 3 | 4;

/** Calendar shading by minutes read: none, under 15, under 30, under 60, an hour or more. */
export function heatLevel(activeMs: number): HeatLevel {
  const minutes = activeMs / 60_000;
  if (activeMs <= 0) return 0;
  if (minutes < 15) return 1;
  if (minutes < 30) return 2;
  if (minutes < 60) return 3;
  return 4;
}

export interface CalendarDay {
  date: Date;
  summary: ActivitySummary;
  level: HeatLevel;
}

/** Every day of the month containing `month`, with its reading. */
export function calendarMonth(
  sessions: readonly StoredReadingSession[],
  month: Date,
): CalendarDay[] {
  const first = startOfMonth(month);
  const days: CalendarDay[] = [];
  for (let date = first; date.getMonth() === first.getMonth(); date = addDays(date, 1)) {
    const summary = summarize(sessions, { start: +date, end: +addDays(date, 1) });
    days.push({ date, summary, level: heatLevel(summary.activeMs) });
  }
  return days;
}

/** The local day key of a time, such as `2026-10-02`. */
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Days read in a row up to today (or up to yesterday while today has none yet). */
export function currentStreak(sessions: readonly StoredReadingSession[], now: Date): number {
  const read = readDays(sessions);
  let day = startOfDay(now);
  if (!read.has(dayKey(day))) day = addDays(day, -1);
  let streak = 0;
  while (read.has(dayKey(day))) {
    streak += 1;
    day = addDays(day, -1);
  }
  return streak;
}

/** The longest run of days read within the month containing `month`. */
export function bestStreakInMonth(sessions: readonly StoredReadingSession[], month: Date): number {
  const read = readDays(sessions);
  let best = 0;
  let run = 0;
  const first = startOfMonth(month);
  for (let date = first; date.getMonth() === first.getMonth(); date = addDays(date, 1)) {
    run = read.has(dayKey(date)) ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

function readDays(sessions: readonly StoredReadingSession[]): Set<string> {
  const days = new Set<string>();
  for (const session of sessions) {
    const { activeMs, unitsRead } = sessionMeasurements(session);
    if (activeMs > 0 || unitsRead > 0) days.add(dayKey(new Date(session.startedAt)));
  }
  return days;
}

const cjkLanguages = ["ja", "zh", "ko"] as const;
type CjkLanguage = (typeof cjkLanguages)[number];

/** `ja`, `zh`, or `ko` for a Chinese (any of its languages), Japanese, or Korean book's tag. */
function cjkLanguage(tag: string | null | undefined): CjkLanguage | null {
  if (chineseScript(tag)) return "zh";
  const primary = tag?.split("-")[0]?.toLowerCase();
  return cjkLanguages.find((language) => language === primary) ?? null;
}

/** Whether a book is read in characters (its counted characters or progress say so). */
function isCharacterBook(book: LibraryBook): boolean {
  if (book.progress) return book.progress.unit === "characters";
  return book.characters !== null && book.characters !== undefined;
}

export interface LibraryOverview {
  books: number;
  addedThisMonth: number;
  cjkCharacters: number;
  /** Words in word-based books Komori counted, and how many such books there are. */
  words: number;
  wordBooks: number;
  countedWordBooks: number;
  completed: number;
}

export function libraryOverview(books: readonly LibraryBook[], now: Date): LibraryOverview {
  const month = +startOfMonth(now);
  const overview: LibraryOverview = {
    books: books.length,
    addedThisMonth: 0,
    cjkCharacters: 0,
    words: 0,
    wordBooks: 0,
    countedWordBooks: 0,
    completed: 0,
  };
  for (const book of books) {
    const imported = Date.parse(book.importedAt);
    if (imported >= month) overview.addedThisMonth += 1;
    if (readingStatus(book) === "completed") overview.completed += 1;
    if (isCharacterBook(book)) {
      overview.cjkCharacters += book.characters ?? book.progress?.total ?? 0;
    } else {
      overview.wordBooks += 1;
      // Counted at import, or by the Reader for a book Komori has not counted yet.
      const words =
        book.words ?? (book.progress?.unit === "words" ? book.progress.total : undefined);
      if (typeof words === "number") {
        overview.countedWordBooks += 1;
        overview.words += words;
      }
    }
  }
  return overview;
}

export interface LanguageShare {
  key: string;
  label: string;
  books: number;
  characters: number;
}

/** CJK characters by language, largest first, and the remaining books by language. */
export function languageBreakdown(books: readonly LibraryBook[]): {
  cjk: LanguageShare[];
  other: LanguageShare[];
} {
  const cjk = new Map<string, LanguageShare>();
  const other = new Map<string, LanguageShare>();
  for (const book of books) {
    const language = cjkLanguage(book.language);
    if (language && isCharacterBook(book)) {
      const share = cjk.get(language) ?? {
        key: language,
        label: languageName(language),
        books: 0,
        characters: 0,
      };
      share.books += 1;
      share.characters += book.characters ?? book.progress?.total ?? 0;
      cjk.set(language, share);
    } else {
      const tag = book.language?.split("-")[0]?.toLowerCase() || "";
      const share = other.get(tag) ?? {
        key: tag,
        label: tag ? languageName(tag) : i18n().t("libraryCard.unknownLanguage"),
        books: 0,
        characters: 0,
      };
      share.books += 1;
      other.set(tag, share);
    }
  }
  const byCharacters = (a: LanguageShare, b: LanguageShare) =>
    b.characters - a.characters || b.books - a.books || a.label.localeCompare(b.label);
  const byBooks = (a: LanguageShare, b: LanguageShare) =>
    (a.key === "" ? 1 : 0) - (b.key === "" ? 1 : 0) ||
    b.books - a.books ||
    a.label.localeCompare(b.label);
  return { cjk: [...cjk.values()].sort(byCharacters), other: [...other.values()].sort(byBooks) };
}

/** Every book's status: completed first, then in progress, then not started. */
export function completionOrder(
  books: readonly LibraryBook[],
): { book: LibraryBook; status: LibraryReadingStatus }[] {
  const order: Record<LibraryReadingStatus, number> = {
    completed: 0,
    reading: 1,
    "not-started": 2,
  };
  return books
    .map((book) => ({ book, status: readingStatus(book) }))
    .sort((a, b) => order[a.status] - order[b.status]);
}
