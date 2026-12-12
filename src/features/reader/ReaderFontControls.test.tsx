import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { FontPicker } from "./ReaderFontControls";

vi.mock("./readerFonts", () => ({
  useReaderFonts: vi.fn(() => ({
    fonts: [],
    pending: null,
    completed: 0,
    total: 0,
    error: null,
  })),
  checkSystemFont: vi.fn(async (family: string) => ({ family, available: true })),
  listSystemFonts: vi.fn(async () => []),
  changeDownloadedFont: vi.fn(async () => {}),
  refreshReaderFonts: vi.fn(async () => {}),
  importReaderFonts: vi.fn(async () => {}),
}));

it("says an uploaded font a picker still uses was removed, not that it is not downloaded", () => {
  render(
    <FontPicker
      category="western"
      label="Western font"
      onChange={() => {}}
      value={{ source: "uploaded", id: "11111111-1111-4111-8111-111111111111" }}
    />,
  );
  expect(screen.getByRole("combobox", { name: "Western font" })).toHaveValue(
    "Uploaded font unavailable",
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "This font is no longer imported. Fallback fonts are in use.",
  );
  expect(screen.getByRole("status")).not.toHaveTextContent("not downloaded");
});

it("lines the font list up with the field's start in the mirrored interface", async () => {
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 600,
    right: 800,
    top: 100,
    bottom: 136,
    width: 200,
    height: 36,
  } as DOMRect);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
  document.documentElement.dir = "rtl";
  try {
    render(
      <FontPicker
        category="western"
        label="Western font"
        onChange={() => {}}
        value={{ source: "preset", id: "georgia" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose Western font" }));
    // 272px wide, it ends at the field's right edge.
    const list = await screen.findByRole("listbox");
    expect(list.parentElement).toHaveStyle({ left: "528px", width: "272px" });
  } finally {
    document.documentElement.dir = "";
    rect.mockRestore();
  }
});
