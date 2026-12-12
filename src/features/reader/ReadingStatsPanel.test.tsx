import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listBookReadingSessions } from "../statistics/statisticsApi";
import { ReadingStatsPanel } from "./ReadingStatsPanel";
import type { ReaderBookProgress } from "./renderer";

vi.mock("../statistics/statisticsApi", async (original) => ({
  ...(await original<typeof import("../statistics/statisticsApi")>()),
  listBookReadingSessions: vi.fn(),
}));
afterEach(() => vi.mocked(listBookReadingSessions).mockReset());

const progress = {
  unit: "characters",
  current: 5_000,
  total: 100_000,
  chapter: { current: 0, total: 10_000 },
} as unknown as ReaderBookProgress;
const live = () => ({ readingMs: 4 * 60_000, unitsRead: 1_200, session: null });

function bookRow(label: string) {
  const book = screen.getByRole("heading", { name: "This book" }).closest("section")!;
  return within(book).getByText(label).nextElementSibling;
}

describe("the Reader pill's statistics", () => {
  it("never passes the current session off as the whole book while sessions load or fail", async () => {
    let fail!: (error: Error) => void;
    vi.mocked(listBookReadingSessions).mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    render(<ReadingStatsPanel bookId="book" live={live} progress={progress} />);
    expect(bookRow("Reading time")).toHaveTextContent(/^—$/);
    expect(bookRow("Sessions")).toHaveTextContent(/^—$/);
    // The session itself and the book's place are known.
    const session = screen.getByRole("heading", { name: "This session" }).closest("section")!;
    expect(within(session).getByText("Reading time").nextElementSibling).toHaveTextContent("4m");
    expect(bookRow("Progress")).toHaveTextContent("5%");
    fail(new Error("catalog busy"));
    await Promise.resolve();
    expect(bookRow("Reading time")).toHaveTextContent(/^—$/);
    expect(bookRow("Characters read")).toHaveTextContent(/^—$/);
  });

  it("shows the book's totals once its saved sessions load", async () => {
    vi.mocked(listBookReadingSessions).mockResolvedValue([]);
    render(<ReadingStatsPanel bookId="book" live={live} progress={progress} />);
    await waitFor(() => expect(bookRow("Reading time")).not.toHaveTextContent(/^—$/));
    expect(bookRow("Sessions")).not.toHaveTextContent(/^—$/);
  });
});
