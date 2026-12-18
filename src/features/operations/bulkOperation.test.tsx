import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen, type EventCallback } from "@tauri-apps/api/event";
import { runBulkOperation, useBulkOperation, type BulkProgress } from "./bulkOperation";
import { OperationNotice } from "./OperationNotice";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
let callback: EventCallback<BulkProgress>;
const stop = vi.fn();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function Observer() {
  const operation = useBulkOperation("library");
  return (
    <>
      <button disabled={operation?.active}>Add books</button>
      <OperationNotice operation={operation} />
    </>
  );
}
function progress(
  operationId: string,
  completed: number,
  total: number | null,
  phase: BulkProgress["phase"] = "processing",
) {
  act(() =>
    callback({ event: "bulk-progress", id: 1, payload: { operationId, completed, total, phase } }),
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listen).mockImplementation(async (_event, handler) => {
    callback = handler as EventCallback<BulkProgress>;
    return stop;
  });
});

it("subscribes before invoking, retains ownership across routes, and ignores stale/regressive events", async () => {
  const subscribed = deferred<() => void>();
  vi.mocked(listen).mockImplementationOnce((_event, handler) => {
    callback = handler as EventCallback<BulkProgress>;
    return subscribed.promise;
  });
  const reply = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(reply.promise);
  const first = render(<Observer />);
  let running!: Promise<unknown>;
  act(() => {
    running = runBulkOperation("library", "remove_books", { ids: ["one", "two", "three"] });
  });
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Add books" })).toBeDisabled();
  subscribed.resolve(stop);
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  const operationId = (vi.mocked(invoke).mock.calls[0][1] as Record<string, unknown>)
    .operationId as string;
  progress(operationId, 0, 3);
  progress("another-operation", 3, 3);
  progress(operationId, 1, 3);
  progress(operationId, 0, 3);
  progress(operationId, 2, 99);
  expect(screen.getByRole("progressbar")).toHaveValue(1);
  expect(screen.getByRole("status")).toHaveTextContent("Removing… 1 / 3");
  first.unmount();
  progress(operationId, 2, 3);
  render(<Observer />);
  expect(screen.getByRole("status")).toHaveTextContent("Removing… 2 / 3");
  await expect(runBulkOperation("library", "import_books")).rejects.toThrow("Another operation");
  progress(operationId, 3, 3, "reclaiming");
  progress(operationId, 2, 3);
  expect(screen.getByRole("status")).toHaveTextContent("Reclaiming space… 3 / 3");
  expect(screen.getByRole("button", { name: "Add books" })).toBeDisabled();
  await act(async () => {
    reply.resolve({
      results: [
        { id: "one", status: "removed" },
        { id: "two", status: "failed" },
        { id: "three", status: "removed" },
      ],
      maintenance: { status: "failed" },
    });
    await running;
  });
  expect(screen.getByRole("button", { name: "Add books" })).toBeEnabled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The items were removed, but Komori could not free",
  );
  expect(stop).toHaveBeenCalledTimes(1);
  progress(operationId, 0, null, "picking");
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
});

it("reconciles the final count from per-item results, preserves outcomes through cancellation and empty scans", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    results: [{ status: "removed" }, { status: "failed" }],
    maintenance: { status: "compacted", sizeBefore: 20, sizeAfter: 10 },
  });
  await runBulkOperation("library", "remove_books");
  render(<Observer />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "2 / 2 processed. 1 could not be removed. The others were removed.",
  );
  vi.mocked(invoke).mockResolvedValueOnce({ canceled: true, results: [] });
  await act(async () => {
    await runBulkOperation("library", "import_books");
  });
  expect(screen.getByRole("status")).toHaveTextContent("2 / 2 processed");
  vi.mocked(invoke).mockResolvedValueOnce([]);
  await act(async () => {
    await runBulkOperation("library", "scan_library_folders");
  });
  expect(screen.getByRole("status")).toHaveTextContent("2 / 2 processed");
});

it("does not mutate without a listener and hides command diagnostics while releasing pending controls", async () => {
  render(<Observer />);
  vi.mocked(listen).mockRejectedValueOnce(new Error("private path"));
  await act(async () => {
    await expect(runBulkOperation("library", "import_books")).rejects.toThrow(
      "Komori could not finish",
    );
  });
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Add books" })).toBeEnabled();
  expect(screen.getByRole("alert")).not.toHaveTextContent("private path");
  vi.mocked(invoke).mockRejectedValueOnce(new Error("private database"));
  await act(async () => {
    await expect(runBulkOperation("library", "remove_books")).rejects.toThrow(
      "Komori could not finish",
    );
  });
  expect(stop).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert")).not.toHaveTextContent("private database");
});

it("clears a finished outcome once the page showing it is left, but keeps one finished elsewhere", async () => {
  const reply = deferred<unknown>();
  vi.mocked(invoke).mockReturnValueOnce(reply.promise);
  const page = render(<Observer />);
  let running!: Promise<unknown>;
  act(() => {
    running = runBulkOperation("dictionaries", "remove_dictionaries");
  });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  page.unmount();
  await act(async () => {
    reply.resolve({ results: [{ status: "removed" }], maintenance: { status: "compacted" } });
    await running;
  });
  function Dictionaries() {
    return <OperationNotice operation={useBulkOperation("dictionaries")} />;
  }
  const revisit = render(<Dictionaries />);
  expect(screen.getByRole("status")).toHaveTextContent("1 / 1 processed.");
  revisit.unmount();
  await act(() => new Promise((done) => setTimeout(done, 0)));
  render(<Dictionaries />);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("hides what comes before any progress, and stops adding books from the notice", async () => {
  const reply = deferred<unknown>();
  vi.mocked(invoke).mockImplementation((command) =>
    command === "import_books" ? reply.promise : Promise.resolve(undefined),
  );
  render(<Observer />);
  let running!: Promise<unknown>;
  act(() => {
    running = runBulkOperation("library", "import_books");
  });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  const operationId = (vi.mocked(invoke).mock.calls[0][1] as Record<string, unknown>)
    .operationId as string;
  progress(operationId, 0, null, "picking");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  progress(operationId, 1, 3);
  act(() => screen.getByRole("button", { name: "Stop" }).click());
  expect(invoke).toHaveBeenCalledWith("stop_bulk_operation", { operationId });
  expect(screen.getByRole("status")).toHaveTextContent("Stopping…");
  expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
  await act(async () => {
    reply.resolve({ canceled: false, results: [] });
    await running;
  });
});

it("stops adding dictionaries from the notice, between two archives", async () => {
  const reply = deferred<unknown>();
  vi.mocked(invoke).mockImplementation((command) =>
    command === "import_dictionaries" ? reply.promise : Promise.resolve(undefined),
  );
  render(<OperationNoticeFor store="dictionaries" />);
  let running!: Promise<unknown>;
  act(() => {
    running = runBulkOperation("dictionaries", "import_dictionaries");
  });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  const operationId = (vi.mocked(invoke).mock.calls[0][1] as Record<string, unknown>)
    .operationId as string;
  progress(operationId, 1, 3);
  act(() => screen.getByRole("button", { name: "Stop" }).click());
  expect(invoke).toHaveBeenCalledWith("stop_bulk_operation", { operationId });
  expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
  await act(async () => {
    reply.resolve({ canceled: false, results: [] });
    await running;
  });
});

function OperationNoticeFor({ store }: { store: "dictionaries" }) {
  return <OperationNotice operation={useBulkOperation(store)} />;
}

it("leaves a single removal's outcome to its dialog, and says nothing of kept removals when none was", async () => {
  const view = render(<Observer />);
  for (const [command, results] of [
    ["remove_book", false],
    ["remove_dictionary", "failed"],
    ["remove_dictionary", "notFound"],
  ] as const) {
    vi.mocked(invoke).mockResolvedValueOnce({ results, maintenance: null });
    await act(async () => {
      await runBulkOperation("library", command, { id: "one" });
    });
    // No second report of the dialog's own outcome, and no success closing itself.
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  }
  // A failed reclaim after a single removal is still told.
  vi.mocked(invoke).mockResolvedValueOnce({ results: true, maintenance: { status: "failed" } });
  await act(async () => {
    await runBulkOperation("library", "remove_book", { id: "one" });
  });
  expect(screen.getByRole("alert")).toBeInTheDocument();
  view.unmount();

  vi.mocked(invoke).mockResolvedValueOnce({
    results: [
      { id: "one", status: "failed" },
      { id: "two", status: "notFound" },
    ],
    maintenance: null,
  });
  await runBulkOperation(
    "library",
    "remove_books",
    { ids: ["one", "two"] },
    { one: "Book One", two: "Book Two" },
  );
  render(<Observer />);
  const notice = screen.getByRole("status");
  expect(notice).not.toHaveTextContent("The others were removed");
  // Books the Library no longer lists are named by the titles they had, not by ID.
  expect(notice).toHaveTextContent("Book One:");
  expect(notice).toHaveTextContent("Book Two:");
  expect(notice).not.toHaveTextContent("Entry");
});
