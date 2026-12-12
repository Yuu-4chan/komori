import { render, screen } from "@testing-library/react";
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
