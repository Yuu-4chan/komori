import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { appIcons } from "../../brand/appIcons";
import { AppearanceProvider } from "./AppearanceProvider";
import {
  defaultAppearance,
  normalizeAppearancePreferences,
  type AppearancePreferences,
} from "./appearancePreferences";
import { AppThemeSettings } from "./AppThemeSettings";

it("keeps a saved app icon only when it is one of the choices, twilight by default", () => {
  expect(defaultAppearance.appIcon).toBe("twilight");
  expect(normalizeAppearancePreferences({ appIcon: "teal" })).toEqual({ appIcon: "teal" });
  expect(normalizeAppearancePreferences({ appIcon: "pink", theme: "light" })).toEqual({
    theme: "light",
  });
});

it("shows each icon's own picture in Settings", async () => {
  render(
    <AppearanceProvider store={{ load: async () => ({}), save: async () => {} }}>
      <AppThemeSettings />
    </AppearanceProvider>,
  );
  const icons = await screen.findByRole("radiogroup", { name: "App icon" });
  const pictures = [...icons.querySelectorAll("img")].map((image) => image.getAttribute("src"));
  expect(pictures).toHaveLength(appIcons.length);
  expect(new Set(pictures).size).toBe(appIcons.length);
  pictures.forEach((picture, index) =>
    expect(picture, appIcons[index]).toMatch(/^data:image\/svg|\.svg/u),
  );
});

it("saves the chosen icon from Settings and shows it chosen after a restart", async () => {
  let saved: Partial<AppearancePreferences> = {};
  const store = {
    load: async () => saved,
    save: vi.fn(async (value: AppearancePreferences) => {
      saved = value;
    }),
  };
  const user = userEvent.setup();
  const first = render(
    <AppearanceProvider store={store}>
      <AppThemeSettings />
    </AppearanceProvider>,
  );
  const icons = await screen.findByRole("radiogroup", { name: "App icon" });
  expect(icons.querySelectorAll('[role="radio"]')).toHaveLength(appIcons.length);
  expect(screen.getByRole("radio", { name: "Twilight" })).toHaveAttribute("aria-checked", "true");
  await user.click(screen.getByRole("radio", { name: "Teal" }));
  await waitFor(() => expect(saved.appIcon).toBe("teal"));
  first.unmount();
  render(
    <AppearanceProvider store={store}>
      <AppThemeSettings />
    </AppearanceProvider>,
  );
  expect(await screen.findByRole("radio", { name: "Teal" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

it("makes each choice grid one Tab stop whose arrow keys move the choice", async () => {
  const user = userEvent.setup();
  render(
    <AppearanceProvider store={null}>
      <AppThemeSettings />
    </AppearanceProvider>,
  );
  const icons = await screen.findByRole("radiogroup", { name: "App icon" });
  const radios = Array.from(icons.querySelectorAll<HTMLElement>('[role="radio"]'));
  // Only the chosen icon is in the Tab order.
  expect(radios.filter((radio) => radio.tabIndex === 0)).toEqual([
    screen.getByRole("radio", { name: "Twilight" }),
  ]);
  const chosen = radios.indexOf(screen.getByRole("radio", { name: "Twilight" }));
  radios[chosen]!.focus();
  await user.keyboard("{ArrowRight}");
  const next = (chosen + 1) % radios.length;
  expect(radios[next]).toHaveFocus();
  expect(radios[next]).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{End}");
  expect(radios.at(-1)).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{ArrowDown}");
  expect(radios[0]).toHaveFocus();
  // Mirrored, the right arrow goes back.
  document.documentElement.dir = "rtl";
  icons.style.direction = "rtl";
  try {
    await user.keyboard("{ArrowRight}");
    expect(radios.at(-1)).toHaveFocus();
  } finally {
    document.documentElement.dir = "";
  }
  const themes = screen.getByRole("radiogroup", { name: "Application theme" });
  expect(
    Array.from(themes.querySelectorAll<HTMLElement>('[role="radio"]')).filter(
      (radio) => radio.tabIndex === 0,
    ),
  ).toHaveLength(1);
});
