import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AppearanceProvider } from "./AppearanceProvider";
import { AppThemeSettings } from "./AppThemeSettings";

vi.mock("../../app/platform", () => ({ isAndroid: true }));

it("offers no app icon on the phone, whose launcher keeps the installed one", async () => {
  const store = { load: async () => ({}), save: vi.fn(async () => {}) };
  render(
    <AppearanceProvider store={store}>
      <AppThemeSettings />
    </AppearanceProvider>,
  );
  expect(await screen.findByRole("radiogroup", { name: "Application theme" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Application language" })).toBeInTheDocument();
  expect(screen.queryByRole("radiogroup", { name: "App icon" })).toBeNull();
});
