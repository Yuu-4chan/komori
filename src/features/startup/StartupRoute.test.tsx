import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { getSetupPending, getStartupBook } from "./startupApi";
import { scanLibraryFolders } from "../library/libraryApi";
import { onOpenedFile, takeOpenedFile } from "../reader/openedFiles";
vi.mock("../reader/openedFiles", async (original) => ({
  ...(await original<typeof import("../reader/openedFiles")>()),
  takeOpenedFile: vi.fn(async () => null),
  onOpenedFile: vi.fn(() => () => {}),
  getOpenedFile: vi.fn(async () => null),
}));
vi.mock("./startupApi", async (original) => ({
  ...(await original<typeof import("./startupApi")>()),
  getStartupBook: vi.fn(),
  getSetupPending: vi.fn(async () => false),
}));
vi.mock("../library/libraryApi", async (original) => ({
  ...(await original<typeof import("../library/libraryApi")>()),
  scanLibraryFolders: vi.fn(async () => []),
  listLibrary: vi.fn(async () => []),
  getLibraryBook: vi.fn(async () => null),
}));

const ID = "11111111-1111-4111-8111-111111111111";
function Location() {
  return <output aria-label="Route">{useLocation().pathname}</output>;
}
function mount(route = "/") {
  render(
    <MemoryRouter initialEntries={[route]}>
      <AppearanceProvider store={null}>
        <App />
        <Location />
      </AppearanceProvider>
    </MemoryRouter>,
  );
}
describe("Startup destination", () => {
  beforeEach(() => vi.clearAllMocks());
  it("reopens the native last catalog ID and scans folders even without the application shell", async () => {
    vi.mocked(getStartupBook).mockResolvedValue(ID);
    mount();
    await waitFor(() => expect(screen.getByLabelText("Route")).toHaveTextContent(`/reader/${ID}`), {
      timeout: 8000,
    });
    expect(scanLibraryFolders).toHaveBeenCalledTimes(1);
  });
  it.each([null, "failure"])(
    "opens the Library for disabled/missing/removed state or a failed native read (%s)",
    async (result) => {
      if (result === "failure") vi.mocked(getStartupBook).mockRejectedValue(Error("failed"));
      else vi.mocked(getStartupBook).mockResolvedValue(null);
      mount();
      await waitFor(() => expect(screen.getByLabelText("Route")).toHaveTextContent("/library"));
    },
  );
  it("opens a book opened from a folder before the last book", async () => {
    const FILE = "22222222-2222-4222-8222-222222222222";
    vi.mocked(takeOpenedFile).mockResolvedValueOnce(FILE);
    vi.mocked(getStartupBook).mockResolvedValue(ID);
    mount();
    await waitFor(() =>
      expect(screen.getByLabelText("Route")).toHaveTextContent(`/reader/file/${FILE}`),
    );
    expect(getStartupBook).not.toHaveBeenCalled();
    expect(getSetupPending).not.toHaveBeenCalled();
  });
  it("opens a new installation's setup before the last book", async () => {
    vi.mocked(getSetupPending).mockResolvedValueOnce(true);
    mount();
    await waitFor(() => expect(screen.getByLabelText("Route")).toHaveTextContent("/setup"));
    expect(getStartupBook).not.toHaveBeenCalled();
  });
  it("opens the last book when the setup's state cannot be read", async () => {
    vi.mocked(getSetupPending).mockRejectedValueOnce(Error("failed"));
    vi.mocked(getStartupBook).mockResolvedValue(ID);
    mount();
    await waitFor(() => expect(screen.getByLabelText("Route")).toHaveTextContent(`/reader/${ID}`), {
      timeout: 8000,
    });
  });
  it("opens a book opened from a folder while Komori runs", async () => {
    const FILE = "44444444-4444-4444-8444-444444444444";
    mount("/library");
    const open = vi.mocked(onOpenedFile).mock.calls.at(-1)![0];
    act(() => open(FILE));
    expect(screen.getByLabelText("Route")).toHaveTextContent(`/reader/file/${FILE}`);
  });
  it("preserves a direct route", async () => {
    // A last book that a wrong redirect would open.
    vi.mocked(getStartupBook).mockResolvedValue(ID);
    mount("/settings?section=general");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByRole("button", { name: "General" });
    expect(screen.getByLabelText("Route")).toHaveTextContent("/settings");
    expect(getStartupBook).not.toHaveBeenCalled();
    expect(takeOpenedFile).not.toHaveBeenCalled();
  });
  it("shows the Library after 2 s without an answer, then still opens a book opened from a folder", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const FILE = "33333333-3333-4333-8333-333333333333";
      let answer!: (id: string) => void;
      vi.mocked(takeOpenedFile).mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      mount();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(screen.getByLabelText("Route")).toHaveTextContent("/library");
      await act(async () => answer(FILE));
      await waitFor(() =>
        expect(screen.getByLabelText("Route")).toHaveTextContent(`/reader/file/${FILE}`),
      );
      expect(getStartupBook).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("shows the Library after 2 s when the last book never answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(getStartupBook).mockReturnValueOnce(new Promise(() => {}));
      mount();
      await act(() => vi.advanceTimersByTimeAsync(1900));
      expect(screen.getByLabelText("Route")).toHaveTextContent(/^\/$/);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(screen.getByLabelText("Route")).toHaveTextContent("/library");
    } finally {
      vi.useRealTimers();
    }
  });
});
