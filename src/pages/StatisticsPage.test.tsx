import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../features/appearance/AppearanceProvider";
import type { AppearancePreferencesStore as AppearanceStore } from "../features/appearance/appearancePreferences";
import {
  listLibrary,
  onLibraryDetailsUpdated,
  setBookCompletedDate,
  type LibraryBook,
} from "../features/library/libraryApi";
import { libraryCache } from "../features/library/libraryCache";
import {
  listLibraryKanji,
  listReadingDevices,
  listReadingSessions,
  editDailyActivity,
  type LibraryKanji,
  type StoredReadingSession,
  DailyActivityConflict,
} from "../features/statistics/statisticsApi";
import { statisticsCache } from "../features/statistics/statisticsCache";
import { StatisticsPage } from "./StatisticsPage";

vi.mock("../features/library/libraryApi", () => ({
  listLibrary: vi.fn(),
  setBookCompletedDate: vi.fn(async () => true),
  onLibraryDetailsUpdated: vi.fn(() => () => {}),
}));
vi.mock("../features/statistics/statisticsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/statistics/statisticsApi")>()),
  listReadingSessions: vi.fn(),
  listReadingDevices: vi.fn(async () => []),
  listLibraryKanji: vi.fn(),
  editDailyActivity: vi.fn(),
}));

const JA = "11111111-1111-4111-8111-111111111111";
const EN = "22222222-2222-4222-8222-222222222222";
const book = (id: string, extra: Partial<LibraryBook>): LibraryBook => ({
  id,
  title: null,
  author: null,
  fileName: `${id}.epub`,
  importedAt: "2026-01-01T00:00:00Z",
  availability: "available",
  hasCover: false,
  ...extra,
});
const books = [
  book(JA, {
    title: "秋の手紙",
    author: "山田 花子",
    language: "ja",
    characters: 200_000,
    progress: { unit: "characters", current: 50_000, total: 200_000 },
  }),
  book(EN, {
    title: "Harbor Notes",
    language: "en",
    progress: { unit: "words", current: 188_000, total: 188_000 },
  }),
];
let ids = 0;
const session = (
  bookId: string,
  start: Date,
  minutes: number,
  unitsRead: number,
  extra: Partial<StoredReadingSession> = {},
): StoredReadingSession => ({
  bookId,
  id: `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
  startedAt: +start,
  endedAt: +start + minutes * 60_000,
  activeMs: minutes * 60_000,
  unit: "characters",
  unitsRead,
  startUnits: 1_000,
  endUnits: 1_000 + unitsRead,
  totalUnits: 200_000,
  bookTitle: null,
  finishCleared: false,
  ...extra,
});

function Location() {
  return <span data-testid="location">{useLocation().pathname + useLocation().search}</span>;
}

function renderPage(store: AppearanceStore | null = null) {
  return render(
    <AppearanceProvider store={store}>
      <MemoryRouter initialEntries={["/statistics"]}>
        <Routes>
          <Route path="*" element={<StatisticsPage />} />
        </Routes>
        <Location />
      </MemoryRouter>
    </AppearanceProvider>,
  );
}

beforeEach(() => {
  // No answer queued by one test reaches the next.
  for (const mock of [editDailyActivity, listLibrary, listReadingSessions, listLibraryKanji])
    vi.mocked(mock).mockReset();
  vi.mocked(listReadingDevices).mockReset().mockResolvedValue([]);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 9, 15, 21, 0));
  libraryCache.reset();
  statisticsCache.forget();
  vi.mocked(listLibrary).mockResolvedValue(books);
  vi.mocked(listReadingSessions).mockResolvedValue([
    session(JA, new Date(2026, 8, 12, 9), 30, 6_000),
    session(JA, new Date(2026, 9, 14, 9), 60, 18_000),
    session(EN, new Date(2026, 9, 15, 8), 20, 6_000, {
      unit: "words",
      startUnits: 182_000,
      endUnits: 188_000,
      totalUnits: 188_000,
    }),
  ]);
  vi.mocked(listLibraryKanji).mockResolvedValue([
    {
      language: "ja",
      books: 1,
      kanji: Array.from("日本人心山田花子読書時間", (character, index) => ({
        character,
        books: index < 2 ? 2 : 1,
        completed: index === 0,
      })).concat(
        Array.from({ length: 60 }, (_, index) => ({
          character: String.fromCodePoint(0x4e00 + index),
          books: 1,
          completed: false,
        })),
      ),
    },
  ]);
});
afterEach(() => vi.useRealTimers());

describe("Statistics", () => {
  it("edits books beyond the three-row preview, including removed books while recording is off", async () => {
    const extra = "99999999-9999-4999-8999-999999999999";
    vi.mocked(listReadingSessions).mockResolvedValueOnce([
      session(JA, new Date(2026, 9, 15, 9), 60, 1000),
      session(EN, new Date(2026, 9, 15, 10), 30, 1000, { unit: "words" }),
      session(extra, new Date(2026, 9, 15, 11), 10, 1000, { bookTitle: "Removed first" }),
      session("88888888-8888-4888-8888-888888888888", new Date(2026, 9, 15, 12), 5, 1000, {
        bookTitle: "Removed fourth",
        unit: "words",
      }),
    ]);
    renderPage({
      load: vi.fn(async () => ({ statisticsEnabled: false })),
      save: vi.fn(async () => {}),
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    expect(
      within(calendar).queryByRole("button", { name: "Edit daily activity for Removed fourth" }),
    ).not.toBeInTheDocument();
    await user.click(within(calendar).getByRole("button", { name: "Show all 4 books" }));
    await user.click(
      within(calendar).getByRole("button", { name: "Edit daily activity for Removed fourth" }),
    );
    expect(
      within(screen.getByRole("dialog")).getByRole("textbox", { name: "Words read" }),
    ).toHaveValue("1000");
    fireEvent.change(
      within(screen.getByRole("dialog")).getByRole("textbox", { name: "Words read" }),
      { target: { value: "800" } },
    );
    vi.mocked(editDailyActivity).mockResolvedValueOnce(await listReadingSessions());
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save changes" }),
    );
    expect(editDailyActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        bookId: "88888888-8888-4888-8888-888888888888",
        unit: "words",
        unitsRead: 800,
        expectedUnits: 1000,
        expectedSessions: 1,
      }),
    );
    expect(await screen.findByText("Daily activity saved.")).toBeInTheDocument();
  });

  it("shows and edits a day read in two units one unit at a time", async () => {
    vi.mocked(listReadingSessions).mockResolvedValue([
      session(EN, new Date(2026, 9, 15, 8), 20, 6_000, { unit: "words" }),
      session(EN, new Date(2026, 9, 15, 12), 10, 900),
    ]);
    renderPage();
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    const rows = within(calendar).getAllByRole("button", {
      name: "Edit daily activity for Harbor Notes",
    });
    expect(rows.map((row) => row.closest("li")!.querySelector("small")!.textContent)).toEqual([
      "6,000 Wo. · 20m",
      "900 Ch. · 10m",
    ]);
    fireEvent.click(rows[1]);
    const dialog = screen.getByRole("dialog", { name: "Edit Daily Activity" });
    expect(within(dialog).getByRole("textbox", { name: "Characters read" })).toHaveValue("900");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Characters read" }), {
      target: { value: "1000" },
    });
    vi.mocked(editDailyActivity).mockResolvedValueOnce(await listReadingSessions());
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(editDailyActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          unit: "characters",
          unitsRead: 1000,
          activeMs: 600_000,
          expectedUnits: 900,
          expectedActiveMs: 600_000,
          expectedSessions: 1,
        }),
      ),
    );
  });

  it("saves amounts typed in another script's digits", async () => {
    renderPage();
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    fireEvent.click(
      within(calendar).getByRole("button", { name: "Edit daily activity for Harbor Notes" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Daily Activity" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Words read" }), {
      target: { value: "٣٠٠٠" },
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Time spent (minutes)" }), {
      target: { value: "۳۰٫۵" },
    });
    vi.mocked(editDailyActivity).mockResolvedValueOnce(await listReadingSessions());
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(editDailyActivity).toHaveBeenCalledWith(
        expect.objectContaining({ unitsRead: 3000, activeMs: 1_830_000 }),
      ),
    );
  });

  it("saves minutes written with the interface language's decimal comma", async () => {
    const store = {
      load: vi.fn(async () => ({ interfaceLanguage: "pt-BR" })),
      save: vi.fn(async () => {}),
    } as unknown as AppearanceStore;
    renderPage(store);
    const calendar = await screen.findByRole("region", { name: "Atividade Diária" });
    fireEvent.click(
      within(calendar).getByRole("button", { name: "Editar a atividade diária de Harbor Notes" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Editar a Atividade Diária" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Tempo gasto (minutos)" }), {
      target: { value: "30,5" },
    });
    vi.mocked(editDailyActivity).mockResolvedValueOnce(await listReadingSessions());
    fireEvent.click(within(dialog).getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() =>
      expect(editDailyActivity).toHaveBeenCalledWith(
        expect.objectContaining({ activeMs: 1_830_000 }),
      ),
    );
  });

  it("refreshes a stale day and reopens with the new totals without replacing the unsaved draft", async () => {
    const original = await listReadingSessions();
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    await user.click(
      within(calendar).getByRole("button", { name: "Edit daily activity for Harbor Notes" }),
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Words read" }), {
      target: { value: "500" },
    });
    vi.mocked(editDailyActivity).mockRejectedValueOnce(
      new DailyActivityConflict("This day's reading changed."),
    );
    vi.mocked(listReadingSessions).mockResolvedValue(
      original.map((s) =>
        s.bookId === EN
          ? { ...s, unitsRead: 6010, activeMs: s.activeMs + 60000, endedAt: s.endedAt + 60000 }
          : s,
      ),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("reading changed");
    expect(within(dialog).getByRole("textbox", { name: "Words read" })).toHaveValue("500");
    await waitFor(() =>
      expect(
        within(calendar).getByRole("complementary", { name: "Day details" }),
      ).toHaveTextContent("6,010 Wo."),
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(
      within(calendar).getByRole("button", { name: "Edit daily activity for Harbor Notes" }),
    );
    expect(
      within(screen.getByRole("dialog")).getByRole("textbox", { name: "Words read" }),
    ).toHaveValue("6010");
    // Saved again, the edit expects the refreshed totals.
    vi.mocked(editDailyActivity).mockResolvedValueOnce(await listReadingSessions());
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save changes" }),
    );
    expect(editDailyActivity).toHaveBeenLastCalledWith(
      expect.objectContaining({ bookId: EN, expectedUnits: 6010, expectedSessions: 1 }),
    );
  });

  it("right-clicks a stable book/day, validates, cancels and saves with refreshed totals", async () => {
    const view = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    const edit = () =>
      within(calendar).getByRole("button", { name: "Edit daily activity for Harbor Notes" });
    fireEvent.contextMenu(edit().closest("li")!);
    let dialog = screen.getByRole("dialog", { name: "Edit Daily Activity" });
    expect(dialog).toHaveTextContent("October 15, 2026");
    expect(within(dialog).getByRole("textbox", { name: "Words read" })).toHaveValue("6000");
    await user.clear(within(dialog).getByRole("textbox", { name: "Words read" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Words read" }), "-1");
    expect(within(dialog).getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("whole words");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(editDailyActivity).not.toHaveBeenCalled();
    expect(edit()).toHaveFocus();
    // Closing a native modal can uncover another cell without moving the pointer.
    fireEvent.mouseEnter(within(calendar).getByRole("button", { name: "October 14: 1h 00m read" }));
    expect(edit()).toBeInTheDocument();
    expect(edit()).toHaveFocus();
    await user.click(edit());
    dialog = screen.getByRole("dialog");
    const units = within(dialog).getByRole("textbox", { name: "Words read" });
    const minutes = within(dialog).getByRole("textbox", { name: "Time spent (minutes)" });
    for (const invalid of ["", "1.5", "1000000001", "NaN"]) {
      fireEvent.change(units, { target: { value: invalid } });
      expect(within(dialog).getByRole("button", { name: "Save changes" })).toBeDisabled();
    }
    fireEvent.change(units, { target: { value: "3000" } });
    for (const invalid of ["", "-1", "1440.001", "Infinity"]) {
      fireEvent.change(minutes, { target: { value: invalid } });
      expect(within(dialog).getByRole("button", { name: "Save changes" })).toBeDisabled();
    }
    fireEvent.change(minutes, { target: { value: "30.5" } });
    const original = await listReadingSessions();
    const saved = original.map((s) =>
      s.bookId === EN ? { ...s, adjustment: { unitsDelta: -3000, activeMsDelta: 630000 } } : s,
    );
    let resolveSave!: (sessions: StoredReadingSession[]) => void;
    vi.mocked(editDailyActivity).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Saving daily activity");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(editDailyActivity).toHaveBeenCalledWith({
      bookId: EN,
      dayStart: +new Date(2026, 9, 15),
      dayEnd: +new Date(2026, 9, 16),
      unit: "words",
      unitsRead: 3000,
      activeMs: 1830000,
      expectedUnits: 6000,
      expectedActiveMs: 1200000,
      expectedSessions: 1,
    });
    resolveSave(saved);
    expect(await screen.findByText("Daily activity saved.")).toBeInTheDocument();
    expect(within(calendar).getByRole("complementary", { name: "Day details" })).toHaveTextContent(
      "3,000 Wo.",
    );
    const metrics = screen.getByRole("region", { name: "Reading Activity" });
    expect(
      within(metrics).getByText("Reading time", { selector: "span" }).closest("article"),
    ).toHaveTextContent("1h 30m");
    expect(
      within(metrics).getByText("Words read", { selector: "span" }).closest("article"),
    ).toHaveTextContent("3,000");
    expect(
      within(metrics).getByText("Books finished", { selector: "span" }).closest("article"),
    ).toHaveTextContent("1");
    view.unmount();
    vi.mocked(listReadingSessions).mockResolvedValue(saved);
    renderPage();
    const reloaded = await screen.findByRole("region", { name: "Daily Activity" });
    expect(within(reloaded).getByRole("complementary", { name: "Day details" })).toHaveTextContent(
      "3,000 Wo.",
    );
  });

  it("makes the month one Tab stop that the arrow keys move through by day and week", async () => {
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    const days = () =>
      Array.from(calendar.querySelectorAll<HTMLElement>(".statistics-calendar__day"));
    const stops = () => days().filter((day) => day.tabIndex >= 0);
    expect(days()).toHaveLength(31);
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toHaveAccessibleName(/^October 15:/);

    stops()[0].focus();
    const focused = () => document.activeElement?.getAttribute("aria-label");
    await user.keyboard("{ArrowRight}");
    expect(focused()).toMatch(/^October 16:/);
    await user.keyboard("{ArrowUp}");
    expect(focused()).toMatch(/^October 9:/);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(focused()).toMatch(/^October 23:/);
    await user.keyboard("{End}{ArrowRight}");
    expect(focused()).toMatch(/^October 31:/);
    await user.keyboard("{Home}{ArrowLeft}");
    expect(focused()).toMatch(/^October 1:/);
    expect(stops()).toEqual([document.activeElement]);
    expect(within(calendar).getByRole("complementary", { name: "Day details" })).toHaveTextContent(
      "Oct 1, 2026",
    );
  });

  it("keeps failed edits in the floating editor without exposing native errors, and cancels with Escape", async () => {
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    await user.click(within(calendar).getByRole("button", { name: "October 14: 1h 00m read" }));
    await user.click(
      within(calendar).getByRole("button", { name: "Edit daily activity for 秋の手紙" }),
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Characters read" }), {
      target: { value: "0" },
    });
    vi.mocked(editDailyActivity).mockRejectedValueOnce(new Error("C:/private/library.sqlite3"));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "previous statistics are kept",
    );
    expect(document.body).not.toHaveTextContent("private");
    expect(within(dialog).getByRole("textbox", { name: "Characters read" })).toHaveValue("0");
    expect(within(calendar).getByRole("complementary", { name: "Day details" })).toHaveTextContent(
      "18,000 Ch.",
    );
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("graphs the range's reading by the day or month, in the measure chosen", async () => {
    const save = vi.fn(async () => {});
    renderPage({ load: vi.fn(async () => ({})), save } as unknown as AppearanceStore);
    const chart = await screen.findByRole("region", { name: "Reading Over Time" });
    const rows = () =>
      within(chart)
        .getAllByRole("row")
        .map((row) => row.textContent);
    expect(rows()).toEqual(["Wed, Oct 141h 00m", "Thu, Oct 1520m"]);
    // A bar's value shows while it is pointed at, and by the arrow keys.
    const slots = chart.querySelectorAll(".reading-chart__slot");
    expect(slots).toHaveLength(31);
    fireEvent.pointerEnter(slots[13]);
    expect(within(chart).getByRole("status")).toHaveTextContent("1h 00mWed, Oct 14");
    const plot = chart.querySelector(".reading-chart__plot")!;
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(within(chart).getByRole("status")).toHaveTextContent("20mThu, Oct 15");
    fireEvent.pointerLeave(plot);
    expect(within(chart).queryByRole("status")).toBeNull();

    fireEvent.click(within(chart).getByRole("button", { name: "Characters" }));
    expect(rows()).toEqual(["Wed, Oct 1418,000"]);
    fireEvent.click(within(chart).getByRole("button", { name: "Speed" }));
    expect(rows()).toEqual(["Wed, Oct 1418,000 Ch./h"]);
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ statisticsChart: "speed" })),
    );
    // All time reads by the month.
    fireEvent.click(screen.getByRole("button", { name: "Statistics range: Month" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /All time/ }));
    expect(rows()).toEqual(["September 202612,000 Ch./h", "October 202618,000 Ch./h"]);
  });

  it("shows each range's real reading and the Library's cards", async () => {
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const metrics = await screen.findByRole("region", { name: "Reading Activity" });
    const metric = (label: string) =>
      within(metrics).getByText(label, { selector: "span" }).closest("article")!;
    expect(metric("Reading time")).toHaveTextContent("1h 20m");
    expect(metric("Reading time")).toHaveTextContent("+167% vs the same days last month");
    expect(metric("Sessions")).toHaveTextContent("2");
    expect(metric("Characters read")).toHaveTextContent("18,000");
    expect(metric("Words read")).toHaveTextContent("6,000");
    expect(metric("Avg. Ch./h")).toHaveTextContent("18,000");
    expect(metric("Books finished")).toHaveTextContent("1");

    await user.click(screen.getByRole("button", { name: "Statistics range: Month" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Today/ }));
    expect(metric("Reading time")).toHaveTextContent("20m");
    expect(metric("Characters read")).toHaveTextContent("0");
    expect(metric("Avg. Wo./h")).toHaveTextContent("18,000");
    await user.click(screen.getByRole("button", { name: "Statistics range: Today" }));
    await user.click(screen.getByRole("menuitemradio", { name: /All time/ }));
    expect(metric("Reading time")).toHaveTextContent("1h 50m");
    expect(metric("Characters read")).toHaveTextContent("24,000");

    const overview = screen.getByRole("region", { name: "Library Overview" });
    expect(within(overview).getByText("Books").closest("article")).toHaveTextContent("2");
    expect(within(overview).getByText("Completed").closest("article")).toHaveTextContent(
      "50% of library",
    );
    expect(within(overview).getByText("Current streak").closest("article")).toHaveTextContent(
      "2 days",
    );
    expect(screen.getByRole("img", { name: "200,000 CJK characters" })).toBeInTheDocument();
    expect(screen.getByText("English").closest(".language-row")).toHaveTextContent("1 book");
    expect(
      screen.getByRole("img", { name: "1 completed, 1 in progress, 0 not started" }),
    ).toBeInTheDocument();
    // The reading volume cards are gone.
    expect(screen.queryByRole("region", { name: /volume/i })).not.toBeInTheDocument();
  });

  it("writes signs, years and dates as the interface language does", async () => {
    const store = (saved: Record<string, unknown>) =>
      ({
        load: vi.fn(async () => saved),
        save: vi.fn(async () => {}),
      }) as unknown as AppearanceStore;
    const swedish = renderPage(store({ interfaceLanguage: "sv", statisticsRange: "today" }));
    // Less than yesterday: Swedish writes the minus sign, not a hyphen.
    expect(await screen.findByText(/−67/)).toBeInTheDocument();
    expect(screen.queryByText(/-67/)).not.toBeInTheDocument();
    swedish.unmount();
    const thai = renderPage(store({ interfaceLanguage: "th", statisticsRange: "month" }));
    const trigger = await screen.findByRole("button", { expanded: false, name: /2569/ });
    fireEvent.click(trigger);
    const popover = screen.getByRole("dialog");
    // The Buddhist year the popover shows names it too.
    expect(popover).toHaveAccessibleName(popover.querySelector("strong")!.textContent!);
    expect(popover.getAttribute("aria-label")).toContain("2569");
    thai.unmount();
    renderPage(store({ statisticsRange: "all" }));
    expect(
      (await screen.findAllByText("All tracked reading since Sep 12, 2026")).length,
    ).toBeGreaterThan(0);
  });

  it("starts both calendars' weeks on the interface language's first day", async () => {
    const store = (interfaceLanguage: string) =>
      ({
        load: vi.fn(async () => ({ interfaceLanguage, statisticsRange: "custom" })),
        save: vi.fn(async () => {}),
      }) as unknown as AppearanceStore;
    for (const [language, first, blanks, weekEnd] of [
      ["ja", "日", 4, "2026-10-10"],
      ["ar", "السبت", 5, "2026-10-09"],
      ["de", "Mo", 3, "2026-10-11"],
    ] as const) {
      const view = renderPage(store(language));
      const grid = await waitFor(() => {
        const found = document.querySelector(".statistics-calendar");
        expect(found).not.toBeNull();
        return found!;
      });
      // October 2026 begins on a Thursday.
      expect(grid.querySelector(".statistics-calendar__weekdays span")).toHaveTextContent(first);
      expect(grid.querySelectorAll(".statistics-calendar__blank")).toHaveLength(blanks);
      // The From field's calendar (October 9, a Friday) leads with the same day, and End goes
      // to the last day of that week.
      fireEvent.click(document.querySelector<HTMLButtonElement>(".day-picker__trigger")!);
      const picker = document.querySelector<HTMLElement>(".day-picker__popover")!;
      expect(
        picker.querySelectorAll(".day-picker__grid > span:not(.day-picker__weekday)"),
      ).toHaveLength(blanks);
      const focused = picker.querySelector<HTMLElement>('[data-day="2026-10-09"]')!;
      focused.focus();
      fireEvent.keyDown(focused, { key: "End" });
      expect(document.activeElement).toHaveAttribute("data-day", weekEnd);
      view.unmount();
    }
  });

  it("keeps the range and the kanji script as saved choices", async () => {
    let saved: Record<string, unknown> = {};
    const store = {
      load: vi.fn(async () => saved),
      save: vi.fn(async (preferences: Record<string, unknown>) => {
        saved = preferences;
      }),
    };
    const view = renderPage(store as unknown as AppearanceStore);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole("button", { name: "Statistics range: Month" }));
    await user.click(screen.getByRole("menuitemradio", { name: /All time/ }));
    const explorer = (await screen.findByText("Character Explorer")).closest("article")!;
    await user.click(within(explorer).getByRole("button", { name: "Chinese" }));
    await waitFor(() =>
      expect(saved).toMatchObject({ statisticsRange: "all", statisticsKanjiScript: "zh" }),
    );
    view.unmount();
    renderPage(store as unknown as AppearanceStore);
    expect(
      await screen.findByRole("button", { name: "Statistics range: All time" }),
    ).toBeInTheDocument();
    const reopened = (await screen.findByText("Character Explorer")).closest("article")!;
    expect(within(reopened).getByRole("button", { name: "Chinese" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("follows the day when the page stays open past midnight", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 23, 50));
    vi.mocked(listReadingSessions).mockResolvedValue([
      session(JA, new Date(2026, 9, 31, 22), 45, 9_000),
      session(JA, new Date(2026, 10, 1, 0, 5), 10, 2_000),
    ]);
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const metrics = await screen.findByRole("region", { name: "Reading Activity" });
    const metric = (label: string) =>
      within(metrics).getByText(label, { selector: "span" }).closest("article")!;
    await user.click(screen.getByRole("button", { name: "Statistics range: Month" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Today/ }));
    expect(metric("Reading time")).toHaveTextContent("45m");
    const calendar = screen.getByRole("region", { name: "Daily Activity" });
    const details = within(calendar).getByRole("complementary", { name: "Day details" });
    expect(details).toHaveTextContent("45m reading");

    // The window was in the background past midnight; it is focused again.
    vi.setSystemTime(new Date(2026, 10, 1, 0, 20));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(metric("Reading time")).toHaveTextContent("10m");
    expect(within(calendar).getByRole("button", { name: "November 30: no reading" })).toBeTruthy();
    expect(details).toHaveTextContent("10m reading");
    expect(
      within(screen.getByRole("region", { name: "Library Overview" }))
        .getByText("Current streak")
        .closest("article"),
    ).toHaveTextContent("2 days");
  });

  it("turns to the new day at midnight while the page is shown", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 50));
    vi.mocked(listReadingSessions).mockResolvedValue([
      session(JA, new Date(2026, 9, 31, 22), 45, 9_000),
    ]);
    renderPage();
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    const details = within(calendar).getByRole("complementary", { name: "Day details" });
    expect(details).toHaveTextContent("45m reading");
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(within(calendar).getByRole("button", { name: "November 30: no reading" })).toBeTruthy();
    expect(details).toHaveTextContent("Rest day");
  });

  it("shows an earlier month or chosen days, each against the period before", async () => {
    const { container } = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const metrics = await screen.findByRole("region", { name: "Reading Activity" });
    const metric = (label: string) =>
      within(metrics).getByText(label, { selector: "span" }).closest("article")!;
    const range = container.querySelector<HTMLElement>(".statistics-range")!;
    const calendar = screen.getByRole("region", { name: "Daily Activity" });
    expect(metrics).toHaveTextContent("October 2026");
    // The month field beside the range shows a year's months, back to the first session's;
    // the daily calendar follows.
    const monthField = within(range).getByRole("button", { name: "Month: October 2026" });
    await user.click(monthField);
    expect(screen.getByRole("button", { name: "November 2026" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "August 2026" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous year" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "October 2026" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "September 2026" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(monthField).toHaveTextContent("September 2026");
    expect(monthField).toHaveFocus();
    expect(metrics).toHaveTextContent("September 2026");
    expect(metric("Reading time")).toHaveTextContent("30m");
    expect(metric("Reading time")).not.toHaveTextContent("vs");
    expect(
      within(calendar).getByRole("button", { name: "September 12: 30m read" }),
    ).toBeInTheDocument();
    // The arrows move by a month, Escape closes.
    await user.click(monthField);
    expect(screen.getByRole("button", { name: "September 2026" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: "October 2026" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(monthField).toHaveTextContent("September 2026");

    // Custom days: the last week at first, then the days chosen.
    await user.click(screen.getByRole("button", { name: "Statistics range: Month" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Custom range/ }));
    expect(within(metrics).getByText(/Oct 9\s–\s15, 2026/)).toBeInTheDocument();
    expect(metric("Reading time")).toHaveTextContent("1h 20m");
    expect(metric("Reading time")).not.toHaveTextContent("vs");
    await user.click(within(range).getByRole("button", { name: /^From/ }));
    await user.click(screen.getByRole("button", { name: "Thursday, October 15, 2026" }));
    expect(within(range).getByRole("button", { name: /^From/ })).toHaveTextContent("Oct 15, 2026");
    expect(within(metrics).getByText("Oct 15, 2026")).toBeInTheDocument();
    expect(metric("Reading time")).toHaveTextContent("20m");
    expect(metric("Reading time")).toHaveTextContent("-67% vs the period before");
    // The last day can go no earlier than the first.
    await user.click(within(range).getByRole("button", { name: /^To/ }));
    expect(screen.getByRole("button", { name: "Wednesday, October 14, 2026" })).toBeDisabled();
  });

  it("shows only the books finished in the range as covers, each opening its own totals", async () => {
    let page = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const card = await screen.findByRole("region", { name: "Books Read" });
    const covers = () => within(card).getAllByRole("button", { name: /秋の手紙|Harbor Notes/ });
    // 秋の手紙 was read this month but not finished.
    expect(covers().map((cover) => cover.getAttribute("aria-label"))).toEqual(["Harbor Notes"]);
    const value = (dialog: HTMLElement, label: string) =>
      within(dialog).getByText(label, { selector: "dt" }).nextElementSibling;

    await user.click(covers()[0]);
    let dialog = screen.getByRole("dialog", { name: "Harbor Notes" });
    expect(dialog).toHaveTextContent("Completed");
    expect(value(dialog, "Words read")).toHaveTextContent("6,000");
    expect(value(dialog, "Avg. Wo./h")).toHaveTextContent("18,000");
    expect(screen.getByRole("button", { name: "Finished Oct 15, 2026" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(covers()[0]).toHaveFocus();
    page.unmount();

    // Given a finished day, 秋の手紙 is listed after the book finished later, with all its sessions.
    vi.mocked(listReadingSessions).mockResolvedValueOnce([
      session(JA, new Date(2026, 8, 12, 9), 30, 6_000),
      session(JA, new Date(2026, 9, 14, 9), 60, 18_000, {
        finishedAt: +new Date(2026, 9, 10, 12),
      }),
      session(EN, new Date(2026, 9, 15, 8), 20, 6_000, {
        unit: "words",
        startUnits: 182_000,
        endUnits: 188_000,
        totalUnits: 188_000,
      }),
    ]);
    page = renderPage();
    const finished = await screen.findByRole("region", { name: "Books Read" });
    expect(
      within(finished)
        .getAllByRole("button", { name: /秋の手紙|Harbor Notes/ })
        .map((cover) => cover.getAttribute("aria-label")),
    ).toEqual(["Harbor Notes", "秋の手紙"]);
    await user.click(within(finished).getByRole("button", { name: "秋の手紙" }));
    dialog = screen.getByRole("dialog", { name: "秋の手紙" });
    expect(dialog).toHaveTextContent("山田 花子");
    expect(dialog).toHaveTextContent("25%");
    expect(value(dialog, "Reading time")).toHaveTextContent("1h 30m");
    expect(value(dialog, "Sessions")).toHaveTextContent("2");
    expect(value(dialog, "Characters read")).toHaveTextContent("24,000");
    expect(value(dialog, "Avg. Ch./h")).toHaveTextContent("16,000");
    expect(value(dialog, "Days read")).toHaveTextContent("2");
    // Escape, as the browser reports it to a modal dialog.
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    page.unmount();

    // A book marked completed in the Library is finished without any session, on the day it was
    // marked, whenever it was read since.
    const nightTrain = (completedAt: Date) =>
      book("33333333-3333-4333-8333-333333333333", {
        title: "Night Train",
        lastReadAt: new Date(2026, 9, 14, 20).toISOString(),
        progress: {
          unit: "characters",
          current: 90_000,
          total: 90_000,
          completedAt: completedAt.toISOString(),
        },
      });
    vi.mocked(listLibrary)
      .mockResolvedValueOnce([...books, nightTrain(new Date(2026, 9, 12, 12))])
      .mockResolvedValueOnce([...books, nightTrain(new Date(2026, 9, 11, 12))]);
    libraryCache.reset();
    statisticsCache.forget();
    page = renderPage();
    const marked = await screen.findByRole("region", { name: "Books Read" });
    await waitFor(() =>
      expect(
        within(marked)
          .getAllByRole("button", { name: /秋の手紙|Harbor Notes|Night Train/ })
          .map((cover) => cover.getAttribute("aria-label")),
      ).toEqual(["Harbor Notes", "Night Train"]),
    );
    await user.click(within(marked).getByRole("button", { name: "Night Train" }));
    dialog = screen.getByRole("dialog", { name: "Night Train" });
    expect(value(dialog, "Sessions")).toHaveTextContent("0");
    // With no session, a day chosen is kept in the Library, which is listed again.
    const listed = vi.mocked(listLibrary).mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Finished Oct 12, 2026" }));
    await user.keyboard("{ArrowLeft}{Enter}");
    expect(setBookCompletedDate).toHaveBeenCalledWith(
      "33333333-3333-4333-8333-333333333333",
      +new Date(2026, 9, 11, 12),
    );
    expect(
      await within(dialog).findByRole("button", { name: "Finished Oct 11, 2026" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(listLibrary).mock.calls.length).toBeGreaterThan(listed));
    // It has no sessions' day to go back to.
    expect(
      within(dialog).queryByRole("button", { name: "Reset finished date" }),
    ).not.toBeInTheDocument();
  });

  it("leaves out the word cards when no book is counted in words", async () => {
    vi.mocked(listLibrary).mockResolvedValue(books.slice(0, 1));
    vi.mocked(listReadingSessions).mockResolvedValue([
      session(JA, new Date(2026, 9, 14, 9), 60, 18_000),
    ]);
    renderPage();
    const metrics = await screen.findByRole("region", { name: "Reading Activity" });
    expect(within(metrics).getByText("Characters read")).toBeInTheDocument();
    expect(within(metrics).queryByText("Words read")).not.toBeInTheDocument();
    const overview = screen.getByRole("region", { name: "Library Overview" });
    expect(within(overview).getByText("CJK characters")).toBeInTheDocument();
    expect(within(overview).queryByText("Words counted")).not.toBeInTheDocument();
  });

  it("shows a calendar day's reading and books, in the range's month", async () => {
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    // The range is the page's one month: the calendar has no switcher of its own.
    expect(within(calendar).queryByRole("button", { name: "Previous month" })).toBeNull();
    expect(within(calendar).getByRole("button", { name: "October 31: no reading" })).toBeTruthy();
    // Today is chosen first.
    const details = within(calendar).getByRole("complementary", { name: "Day details" });
    expect(details).toHaveTextContent("20m reading");
    expect(within(calendar).getByRole("complementary", { name: "Books Read" })).toHaveTextContent(
      "Harbor Notes",
    );
    const october14 = within(calendar).getByRole("button", { name: "October 14: 1h 00m read" });
    // Hovering a day leaves the chosen one; a click picks it.
    await user.hover(october14);
    expect(details).toHaveTextContent("20m reading");
    await user.click(october14);
    expect(details).toHaveTextContent("1h 00m reading");
    expect(details).toHaveTextContent("18,000 Ch.");
    expect(within(calendar).getByRole("complementary", { name: "Books Read" })).toHaveTextContent(
      "山田 花子18,000 Ch. · 1h 00m",
    );
    await user.click(within(calendar).getByRole("button", { name: "October 13: no reading" }));
    expect(details).toHaveTextContent("Rest day");
    expect(within(calendar).getByText("No book read")).toBeInTheDocument();
    // An earlier month in the range shows it, its first day chosen.
    await user.click(screen.getByRole("button", { name: "Month: October 2026" }));
    await user.click(screen.getByRole("button", { name: "September 2026" }));
    expect(
      within(calendar).getByRole("button", { name: "September 12: 30m read" }),
    ).toBeInTheDocument();
    expect(details).toHaveTextContent("Sep 1, 2026");
    // Today and All time show this month again, today chosen.
    await user.click(screen.getByRole("button", { name: "Statistics range: Month" }));
    await user.click(screen.getByRole("menuitemradio", { name: /All time/ }));
    expect(within(calendar).getByRole("button", { name: "October 31: no reading" })).toBeTruthy();
    expect(details).toHaveTextContent("20m reading");
  });

  it("splits a day's reading between this PC and a phone that synced", async () => {
    const phone = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    vi.mocked(listReadingDevices).mockResolvedValue([{ id: phone, name: "Galaxy S24" }]);
    vi.mocked(listReadingSessions).mockResolvedValue([
      session(JA, new Date(2026, 9, 14, 9), 60, 18_000),
      session(JA, new Date(2026, 9, 15, 7), 10, 2_000, { device: phone }),
      // A book only the phone has.
      session("cccccccc-cccc-4ccc-8ccc-cccccccccccc", new Date(2026, 9, 15, 6), 5, 500, {
        device: phone,
        bookTitle: "Phone book",
      }),
      session(EN, new Date(2026, 9, 15, 8), 20, 6_000, {
        unit: "words",
        startUnits: 182_000,
        endUnits: 188_000,
        totalUnits: 188_000,
      }),
    ]);
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calendar = await screen.findByRole("region", { name: "Daily Activity" });
    const details = within(calendar).getByRole("complementary", { name: "Day details" });
    expect(details).toHaveTextContent("35m reading");
    const devices = within(details).getByRole("list", { name: "Reading by device" });
    expect(
      within(devices)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["This PC20m", "Galaxy S2415m"]);
    expect(screen.getByText("Phone and PC")).toBeInTheDocument();
    // Named by the phone, not as removed from the Library.
    const phoneBook = within(within(calendar).getByRole("complementary", { name: "Books Read" }))
      .getAllByText("Phone book")[0]
      .closest("li")!;
    expect(phoneBook).toHaveTextContent("Galaxy S24");
    expect(phoneBook).not.toHaveTextContent("Removed from library");
    // A day read on one device alone lists none.
    await user.click(within(calendar).getByRole("button", { name: "October 14: 1h 00m read" }));
    expect(within(details).queryByRole("list")).toBeNull();
  });

  it("keeps the kanji shown while a library change reloads them, and shows only the newest list", async () => {
    renderPage();
    const explorer = (await screen.findByText("Character Explorer")).closest("article")!;
    await within(explorer).findByRole("button", { name: /^日:/ });
    const changed = vi.mocked(onLibraryDetailsUpdated).mock.calls.at(-1)![0] as () => void;
    const answers: ((kanji: LibraryKanji[]) => void)[] = [];
    vi.mocked(listLibraryKanji).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const list = (characters: string): LibraryKanji[] => [
      {
        language: "ja",
        books: 1,
        kanji: Array.from(characters, (character) => ({ character, books: 1, completed: false })),
      },
    ];
    act(() => changed());
    act(() => changed());
    await waitFor(() => expect(answers).toHaveLength(2));
    // The list stays on screen while it reloads.
    expect(within(explorer).getByRole("button", { name: /^日:/ })).toBeInTheDocument();
    await act(async () => answers[1]!(list("新")));
    await act(async () => answers[0]!(list("旧")));
    expect(within(explorer).getByRole("button", { name: /^新:/ })).toBeInTheDocument();
    expect(within(explorer).queryByRole("button", { name: /^旧:/ })).not.toBeInTheDocument();
  });

  it("explores the Library's kanji with search, preview and Dictionary lookup", async () => {
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const explorer = (await screen.findByText("Character Explorer")).closest("article")!;
    await within(explorer).findByRole("button", { name: /^日: in 2 books, seen in a completed/ });
    expect(within(explorer).getAllByRole("button", { name: /Look up/ })).toHaveLength(48);
    await user.click(within(explorer).getByRole("button", { name: "Show all 72 characters" }));
    expect(within(explorer).getAllByRole("button", { name: /Look up/ })).toHaveLength(72);
    await user.click(within(explorer).getByRole("button", { name: "Show preview" }));
    const characterSearch = within(explorer).getByRole("textbox", { name: "Search characters" });
    expect(characterSearch).toHaveAttribute("spellcheck", "false");
    await user.type(characterSearch, "読書x");
    expect(
      within(explorer)
        .getAllByRole("button", { name: /Look up/ })
        .map((tile) => tile.textContent),
    ).toEqual(["読1 book", "書1 book"]);
    // The tile's language picks its font (the lookup font follows `lang`).
    expect(
      within(explorer)
        .getAllByRole("button", { name: /Look up/ })[0]!
        .querySelector("strong"),
    ).toHaveAttribute("lang", "ja");
    await user.click(within(explorer).getByRole("button", { name: "Chinese" }));
    expect(explorer).toHaveTextContent("No Chinese books with counted characters yet.");
    await user.click(within(explorer).getByRole("button", { name: "Japanese" }));
    await user.click(within(explorer).getByRole("button", { name: /^読:/ }));
    expect(screen.getByTestId("location")).toHaveTextContent(
      `/dictionary?q=${encodeURIComponent("読")}`,
    );
  });

  it("says when statistics are off and keeps removed and unread books honest", async () => {
    vi.mocked(listReadingSessions).mockResolvedValueOnce([
      session(JA, new Date(2026, 9, 14, 9), 60, 18_000),
      session(EN, new Date(2026, 9, 15, 8), 20, 6_000, {
        unit: "words",
        startUnits: 182_000,
        endUnits: 188_000,
        totalUnits: 188_000,
        finishCleared: true,
      }),
      session("99999999-9999-4999-8999-999999999999", new Date(2026, 9, 15, 9), 10, 3_000, {
        bookTitle: "A removed book",
      }),
    ]);
    const store = {
      load: vi.fn(async () => ({ statisticsEnabled: false })),
      save: vi.fn(async () => {}),
    };
    renderPage(store);
    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent("Reading statistics are off");
    expect(within(note).getByRole("link", { name: "Turn them on in Settings" })).toHaveAttribute(
      "href",
      "/settings?section=statistics",
    );
    const metrics = screen.getByRole("region", { name: "Reading Activity" });
    // Harbor Notes was marked unread since its last session.
    expect(
      within(metrics).getByText("Books finished", { selector: "span" }).closest("article"),
    ).toHaveTextContent("0");
    const calendar = screen.getByRole("region", { name: "Daily Activity" });
    expect(within(calendar).getByRole("complementary", { name: "Books Read" })).toHaveTextContent(
      "A removed book",
    );
  });

  it("opens again with what it showed last, while it reads it again", async () => {
    const view = renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("Loading statistics");
    const activity = () => screen.getByRole("region", { name: "Reading Activity" });
    const sessions = () => within(activity()).getByText("Sessions").closest("article");
    await screen.findByRole("region", { name: "Reading Activity" });
    await screen.findByRole("button", { name: /^日: in 2 books/ });
    expect(sessions()).toHaveTextContent("2");
    view.unmount();

    // A book read meanwhile: the last statistics show at once, then the new ones.
    const before = await vi.mocked(listReadingSessions).mock.results[0].value;
    vi.mocked(listReadingSessions).mockResolvedValue([
      ...before,
      session(JA, new Date(2026, 9, 15, 20), 10, 1_000),
    ]);
    const again = renderPage();
    expect(screen.queryByText("Loading statistics…")).not.toBeInTheDocument();
    expect(sessions()).toHaveTextContent("2");
    expect(screen.getByRole("button", { name: /^日: in 2 books/ })).toBeInTheDocument();
    await waitFor(() => expect(sessions()).toHaveTextContent("3"));
    again.unmount();

    // Deleted statistics or a restored backup show nothing from before.
    statisticsCache.forget();
    renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("Loading statistics");
    await screen.findByRole("region", { name: "Reading Activity" });
  });

  it("is honest when nothing was read and when loading fails", async () => {
    vi.mocked(listReadingSessions).mockResolvedValueOnce([]);
    const view = renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("Loading statistics");
    expect(await screen.findByText(/No reading sessions yet/)).toBeInTheDocument();
    const metrics = screen.getByRole("region", { name: "Reading Activity" });
    expect(
      within(metrics).getByText("Reading time", { selector: "span" }).closest("article"),
    ).toHaveTextContent("0m");
    expect(within(metrics).getByText("Avg. Ch./h").closest("article")).toHaveTextContent("—");
    view.unmount();

    vi.mocked(listReadingSessions).mockRejectedValueOnce(new Error("C:/private/library.sqlite3"));
    vi.mocked(listLibraryKanji).mockRejectedValueOnce(new Error("failed"));
    renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    expect(await screen.findByText("Statistics could not be loaded")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("private");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByText("The library's characters could not be loaded.")).toBeInTheDocument(),
    );
    expect(await screen.findByText("Reading Activity")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^日: in 2 books/ })).toBeInTheDocument();
  });
});
