import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { defaultAppearance } from "../appearance/appearancePreferences";
import { popupThemeStyle } from "./popupThemes";
import { ReaderWikipediaPopup } from "./ReaderWikipediaPopup";
import { resolveReaderTheme } from "./readerThemes";
import { getWikipediaSummary } from "./wikipedia";

vi.mock("../../app/platform", () => ({ isAndroid: false }));
vi.mock("./wikipedia", () => ({ getWikipediaSummary: vi.fn(() => new Promise(() => {})) }));

afterEach(() => {
  cleanup();
  delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
});

it("wears the lookup popup's theme, radius and shadow: the book's page by default", () => {
  render(
    <AppearanceProvider store={null}>
      <ReaderWikipediaPopup
        language="en"
        onClose={vi.fn()}
        position={{ x: 40, y: 40 }}
        text="Kyoto"
      />
    </AppearanceProvider>,
  );
  const card = screen.getByRole("dialog");
  const { readerPopupTheme, readerPopupRadius, readerTheme, readerCustomThemes } =
    defaultAppearance;
  expect(readerPopupTheme).toBe("reader");
  const expected = popupThemeStyle(
    readerPopupTheme,
    defaultAppearance.readerPopupCustomPalette,
    resolveReaderTheme(readerTheme, readerCustomThemes),
  ) as Record<string, string>;
  expect(Object.keys(expected).length).toBeGreaterThan(0);
  for (const [name, value] of Object.entries(expected))
    if (name.startsWith("--")) expect(card.style.getPropertyValue(name), name).toBe(value);
  expect(card.style.borderRadius).toBe(`${readerPopupRadius}px`);
  expect(card).toHaveAttribute("data-popup-theme", "reader");
});

it("looks its text up as the book's is, keeps it selectable, and leaves Escape to its lookup", async () => {
  vi.mocked(getWikipediaSummary).mockResolvedValueOnce({
    status: "found",
    title: "京都",
    description: "都市",
    extract: "京都は古都である。",
    url: "https://ja.wikipedia.org/wiki/京都",
  });
  const onClose = vi.fn();
  const onLookup = vi.fn(() => 7);
  render(
    <AppearanceProvider store={null}>
      <ReaderWikipediaPopup
        language="ja"
        onClose={onClose}
        onLookup={onLookup}
        position={{ x: 40, y: 40 }}
        text="京都"
      />
    </AppearanceProvider>,
  );
  const extract = await screen.findByText("京都は古都である。");
  // The title, description and introduction are the card's text: selectable, and looked up.
  expect(extract.closest(".reader-wikipedia__text")).not.toBeNull();
  expect(
    screen.getByRole("heading", { name: "京都" }).closest(".reader-wikipedia__text"),
  ).not.toBeNull();
  const text = extract.firstChild!;
  Object.defineProperty(document, "caretPositionFromPoint", {
    configurable: true,
    value: () => ({ offsetNode: text, offset: 3 }),
  });
  const box = { left: 30, right: 50, top: 10, bottom: 30, width: 20, height: 20, x: 30, y: 10 };
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [box],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => box,
  });
  fireEvent.pointerMove(extract, { clientX: 40, clientY: 20 });
  fireEvent.keyDown(window, { key: "Shift" });
  expect(onLookup).toHaveBeenCalledOnce();
  expect(onLookup).toHaveBeenCalledWith(
    expect.objectContaining({ query: "古都である。", trigger: "shift" }),
  );

  // A lookup popup it opened: a press in it keeps the card, and Escape is the lookup's.
  const popup = document.createElement("section");
  popup.className = "reader-lookup";
  document.body.append(popup);
  fireEvent.mouseDown(popup);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
  popup.remove();

  // Neither does a press in the text menu its selection opens: its Copy would go with it.
  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.append(document.createElement("button"));
  document.body.append(menu);
  fireEvent.mouseDown(menu.firstElementChild!);
  expect(onClose).not.toHaveBeenCalled();
  menu.remove();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});
