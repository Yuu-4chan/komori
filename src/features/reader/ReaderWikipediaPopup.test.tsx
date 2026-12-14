import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { defaultAppearance } from "../appearance/appearancePreferences";
import { popupThemeStyle } from "./popupThemes";
import { ReaderWikipediaPopup } from "./ReaderWikipediaPopup";
import { resolveReaderTheme } from "./readerThemes";

vi.mock("./wikipedia", () => ({ getWikipediaSummary: () => new Promise(() => {}) }));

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
