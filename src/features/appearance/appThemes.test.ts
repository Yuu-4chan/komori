import { describe, expect, it } from "vitest";

import { normalizeAppearancePreferences } from "./appearancePreferences";
import { contrast, mixColor } from "./colorContrast";
import {
  heatContrast,
  hueDistance,
  seriesContrast,
  seriesHueGap,
  statisticsSeries,
  appPresetThemes,
  appThemeTokens,
  defaultAppCustomTheme,
  type AppThemeColors,
  isAppThemeId,
  normalizeAppCustomTheme,
  readerPanelTokens,
  resolveAppTheme,
  themeBaseOf,
} from "./appThemes";
import { readerPresetThemes } from "../reader/readerThemes";

describe("Application themes", () => {
  const surfaceTokens = [
    "--surface-app",
    "--surface-main",
    "--surface-card",
    "--surface-subtle",
    "--surface-raised",
  ];
  /** Every text token's lowest contrast on the surfaces it sits on, and the action's label. */
  const lowest = (colors: AppThemeColors, accent: string) => {
    const tokens = appThemeTokens(colors, accent);
    const surfaces = surfaceTokens.map((name) => tokens[name]!);
    const on = (ink: string, extra: string[] = []) =>
      Math.min(...[...surfaces, ...extra].map((surface) => contrast(ink, surface)));
    const tints = [tokens["--accent-soft"]!, tokens["--accent-faint"]!];
    return {
      primary: on(tokens["--text-primary"]!),
      secondary: on(tokens["--text-secondary"]!),
      muted: on(tokens["--text-muted"]!),
      // Muted labels also sit on the accent's tints: a selected row, a quiet button.
      mutedOnTint: Math.min(...tints.map((tint) => contrast(tokens["--text-muted"]!, tint))),
      accentInk: on(tokens["--accent-ink"]!, tints),
      onAction: Math.min(
        contrast(tokens["--text-on-accent"]!, tokens["--accent-action"]!),
        contrast(tokens["--text-on-accent"]!, tokens["--accent-action-hover"]!),
      ),
    };
  };
  const readableEverywhere = (colors: AppThemeColors, accent: string, what: string) => {
    for (const [token, ratio] of Object.entries(lowest(colors, accent)))
      expect(ratio, `${what}: ${token}`).toBeGreaterThanOrEqual(4.5);
  };

  it("gives the Reader's own surfaces each Reader theme's colors alone, readable", () => {
    // A light and a dark custom theme with colored text, as well as the presets.
    const custom = [
      { id: "gold on black", background: "#1c1a14", text: "#d8b86a" },
      { id: "plum on cream", background: "#f7f0e6", text: "#6a2a52" },
    ];
    for (const reader of [...readerPresetThemes, ...custom]) {
      const tokens = readerPanelTokens(reader);
      const base = themeBaseOf(reader.background);
      expect(tokens["--surface-main"], reader.id).toBe(reader.background);
      // The panel lifts a little from the page, not into another theme.
      expect(contrast(tokens["--surface-sidebar"]!, reader.background)).toBeLessThan(1.3);
      expect(tokens["--shadow-float"]).toContain(base === "dark" ? "0.38" : "22, 39, 84");
      expect(tokens["--popup-shadow"]).toBe(`var(--popup-shadow-${base})`);
      // Nothing keeps the app theme's accent: it is the Reader theme's text, and the tokens the
      // style sheets derive from it at the root are set from it too.
      expect(tokens["--accent-base"]).toBe(reader.text);
      expect(tokens["--logo-base"]).toBe(reader.text);
      expect(tokens["--accent-strong"]).toBe(tokens["--accent-ink"]);
      expect(tokens["--accent-hover"]).toBe(tokens["--accent-action-hover"]);
      expect(tokens["--surface-selected"]).toBe(tokens["--accent-soft"]);
      expect(tokens["--focus-ring"]).toBe(`2px solid ${tokens["--accent-ink"]}`);
      expect(tokens["--text-selection"]).toContain(reader.text);
      expect(tokens["--border-accent"]).toMatch(/^#[\da-f]{6}$/);
      // Filled buttons are toned, not a glaring fill of the text, and their labels read.
      const card = tokens["--surface-card"]!;
      for (const fill of [tokens["--button-fill"]!, tokens["--button-fill-hover"]!]) {
        expect(contrast(fill, card), reader.id).toBeLessThan(2.5);
        expect(contrast(tokens["--button-fill-text"]!, fill), reader.id).toBeGreaterThanOrEqual(
          4.5,
        );
      }
      expect(tokens["--button-fill-shadow"]).toBe("none");
      readableEverywhere(
        {
          base,
          background: reader.background,
          surface: tokens["--surface-card"]!,
          text: reader.text,
          logo: reader.text,
        },
        reader.text,
        reader.id,
      );
    }
  });

  it("keeps every preset's text, accent text and action labels readable on its surfaces", () => {
    for (const theme of appPresetThemes) readableEverywhere(theme, theme.accent, theme.id);
  });

  it("keeps a custom theme readable whatever colors and accent the reader picks", () => {
    const hojicha = resolveAppTheme("hojicha", defaultAppCustomTheme);
    const dark = resolveAppTheme("dark", defaultAppCustomTheme);
    const palettes: [string, AppThemeColors][] = [
      ["hojicha", hojicha],
      ["dark", dark],
      ["dark colours on the light base", { ...dark, base: "light" }],
      ["light colours on the dark base", { ...hojicha, base: "dark" }],
      [
        "mid grey, white text, dark",
        {
          base: "dark",
          background: "#6e6e6e",
          surface: "#7a7a7a",
          text: "#ffffff",
          logo: "#7a7a7a",
        },
      ],
      [
        "mid grey, black text, light",
        {
          base: "light",
          background: "#808080",
          surface: "#8c8c8c",
          text: "#000000",
          logo: "#8c8c8c",
        },
      ],
      ["text the surface's colour", { ...hojicha, text: hojicha.surface }],
      ["dark text the surface's colour", { ...dark, text: dark.surface }],
      [
        "white everything",
        {
          base: "light",
          background: "#ffffff",
          surface: "#ffffff",
          text: "#ffffff",
          logo: "#ffffff",
        },
      ],
      [
        "black everything",
        {
          base: "dark",
          background: "#000000",
          surface: "#000000",
          text: "#000000",
          logo: "#000000",
        },
      ],
    ];
    const accents = [
      "#ffff00",
      "#00ff00",
      "#00ffff",
      "#ffffff",
      "#000000",
      "#0000ff",
      "#ff0000",
      "#7a7a7a",
    ];
    for (const [name, colors] of palettes)
      for (const accent of [...accents, colors.surface])
        readableEverywhere(colors, accent, `${name} + ${accent}`);
  });

  it("derives Statistics' series from the accent, apart and readable on the card in every theme", () => {
    const custom = defaultAppCustomTheme;
    for (const [colors, accent] of [
      ...appPresetThemes.map((theme) => [theme, theme.accent] as const),
      [custom, "#ee88aa"] as const,
      [custom, "#33bbaa"] as const,
      [custom, "#3aa0c8"] as const,
      // A grey accent's steps still tell apart.
      [custom, "#7a7a7a"] as const,
    ]) {
      const tokens = appThemeTokens(colors, accent);
      const card = tokens["--surface-card"]!;
      const series = [1, 2, 3, 4, 5].map((index) => tokens[`--stat-series-${index}`]!);
      for (const color of series)
        expect(contrast(color, card)).toBeGreaterThanOrEqual(seriesContrast);
      for (const set of [statisticsSeries(accent), series])
        for (const [index, color] of set.entries())
          for (const other of set.slice(index + 1))
            expect(
              hueDistance(color, other),
              `${accent}: ${color} ${other}`,
            ).toBeGreaterThanOrEqual(seriesHueGap);
      expect(statisticsSeries(accent)[0]).toBe(accent);
    }
    // The whole set follows the accent: no fixed pink, violet, teal, gold, blue or green.
    const fixed = ["#ef7f9e", "#a77ddd", "#4fb3bf", "#e1a83b", "#5b8def", "#54b788"];
    for (const theme of appPresetThemes)
      for (const color of statisticsSeries(theme.accent)) expect(fixed).not.toContain(color);
    expect(statisticsSeries("#e0606b")).not.toEqual(statisticsSeries("#4f9a62"));
  });

  it("keeps every read day's heat 3:1 on the card, rising to the accent ink, in every theme", () => {
    const custom = { ...defaultAppCustomTheme, base: "light" as const };
    const dark = { ...defaultAppCustomTheme, base: "dark" as const, surface: "#1d1f24" };
    for (const [colors, accent] of [
      ...appPresetThemes.map((theme) => [theme, theme.accent] as const),
      [custom, "#ee88aa"] as const,
      [custom, "#ffff00"] as const,
      [dark, "#0000ff"] as const,
    ]) {
      const tokens = appThemeTokens(colors, accent);
      const card = tokens["--surface-card"]!;
      const levels = [1, 2, 3, 4].map((level) => contrast(tokens[`--stat-heat-${level}`]!, card));
      expect(levels[0]).toBeGreaterThanOrEqual(heatContrast);
      expect(levels[0]).toBeLessThan(heatContrast + 0.2);
      for (const [index, level] of levels.slice(1).entries())
        expect(level).toBeGreaterThan(levels[index]!);
      expect(tokens["--stat-heat-4"]).toBe(tokens["--accent-ink"]);
    }
  });

  it("keeps a preset's own colours where they already read", () => {
    const tokens = appThemeTokens(resolveAppTheme("light", defaultAppCustomTheme), "#5874df");
    expect(tokens["--text-primary"]).toBe("#162340");
    expect(tokens["--text-on-accent"]).toBe("#ffffff");
  });

  it("lifts raised controls from the surface, not to fixed white, so dark colours on Light still read", () => {
    const dark = resolveAppTheme("dark", defaultAppCustomTheme);
    const tokens = appThemeTokens({ ...dark, base: "light" }, "#7b93f0");
    expect(tokens["--surface-raised"]).not.toBe("#ffffff");
    expect(contrast(tokens["--text-primary"]!, tokens["--surface-raised"]!)).toBeGreaterThan(10);
  });

  it("puts black labels on a bright accent rather than muddying it", () => {
    const tokens = appThemeTokens(resolveAppTheme("hojicha", defaultAppCustomTheme), "#ffff00");
    expect(tokens["--text-on-accent"]).toBe("#000000");
  });

  it("offers light and dark presets and the custom theme", () => {
    expect(appPresetThemes.map((theme) => `${theme.id}:${theme.base}`)).toEqual([
      "light:light",
      "dark:dark",
      "sakura:light",
      "matcha:light",
      "hojicha:light",
      "midnight:dark",
      "ember:dark",
      "forest:dark",
    ]);
    expect(isAppThemeId("custom")).toBe(true);
    expect(isAppThemeId("neon")).toBe(false);
  });

  it("resolves a preset, the custom colors, or Hojicha for an unknown ID", () => {
    const custom = {
      base: "dark" as const,
      background: "#000000",
      surface: "#111111",
      text: "#eeeeee",
      logo: "#f08a9b",
    };
    expect(resolveAppTheme("custom", custom)).toEqual(custom);
    expect(resolveAppTheme("sakura", custom).background).toBe("#fdf9f7");
    expect(resolveAppTheme("sakura", custom).surface).toBe("#fefcfb");
    // Light or dark follows the Background, whatever the saved base says.
    expect(resolveAppTheme("custom", { ...custom, base: "light" }).base).toBe("dark");
    expect(resolveAppTheme("custom", { ...custom, background: "#f4f4f4" }).base).toBe("light");
    expect(resolveAppTheme("gone", custom)).toEqual(resolveAppTheme("hojicha", custom));
  });

  it("derives every surface token from a theme's colors", () => {
    const tokens = appThemeTokens(
      resolveAppTheme("midnight", resolveAppTheme("light", {} as never)),
      "#7aa2f7",
    );
    // Background is the page behind everything; Surface the cards and the Reader's side panel.
    expect(tokens["--surface-app"]).toBe("#181a24");
    expect(tokens["--surface-main"]).toBe("#181a24");
    expect(tokens["--surface-card"]).toBe("#21232e");
    expect(tokens["--surface-sidebar"]).toBe("#21232e");
    expect(tokens["--text-primary"]).toBe("#c9d1f2");
    expect(Object.keys(tokens)).toEqual([
      "--surface-app",
      "--surface-sidebar",
      "--surface-main",
      "--surface-card",
      "--surface-subtle",
      "--surface-raised",
      "--text-primary",
      "--text-secondary",
      "--text-muted",
      "--text-on-accent",
      "--border-soft",
      "--border-medium",
      "--accent-base",
      "--accent-ink",
      "--accent-action",
      "--accent-action-hover",
      "--accent-soft",
      "--accent-faint",
      "--logo-base",
      "--stat-series-1",
      "--stat-series-2",
      "--stat-series-3",
      "--stat-series-4",
      "--stat-series-5",
      "--stat-heat-1",
      "--stat-heat-2",
      "--stat-heat-3",
      "--stat-heat-4",
    ]);
    expect(tokens["--logo-base"]).toBe("#7aa2f7");
  });

  it("draws each preset's logo in its accent", () => {
    expect(Object.fromEntries(appPresetThemes.map((theme) => [theme.id, theme.logo]))).toEqual({
      light: "#5874df",
      dark: "#7b93f0",
      sakura: "#e0606b",
      matcha: "#4f9a62",
      hojicha: "#b8743c",
      midnight: "#7aa2f7",
      ember: "#e58b5c",
      forest: "#5bbd8b",
    });
  });

  it("keeps a saved custom theme only when every color is valid", () => {
    const saved = {
      version: 2,
      base: "light",
      background: "#ABCDEF",
      surface: "#111111",
      text: "#eeeeee",
    };
    // Its base follows its Background, whatever was saved.
    expect(normalizeAppCustomTheme(saved)).toEqual({
      version: 2,
      base: "light",
      background: "#abcdef",
      surface: "#111111",
      text: "#eeeeee",
      logo: "#b8743c",
    });
    expect(normalizeAppCustomTheme({ ...saved, logo: "#F08A9B" })?.logo).toBe("#f08a9b");
    expect(normalizeAppCustomTheme({ ...saved, fields: "#22AA33" })?.fields).toBe("#22aa33");
    for (const invalid of [
      { logo: "pink" },
      { base: "sepia" },
      { background: "red" },
      { fields: "grey" },
      { version: 3 },
    ])
      expect(normalizeAppCustomTheme({ ...saved, ...invalid }), JSON.stringify(invalid)).toBe(
        undefined,
      );
    // Only a version 2 theme keeps a field tone of its own.
    const { version: _, ...legacy } = saved;
    expect(normalizeAppCustomTheme({ ...legacy, fields: "#22aa33" })).toBeUndefined();
  });

  it("migrates a custom theme saved before Background colored the page, keeping its look", () => {
    // Saved when Background colored the window and Surface the page, cards mixed from them.
    const legacy = {
      base: "light",
      background: "#e8d8f0",
      surface: "#f4ecf8",
      text: "#2a1030",
      logo: "#b8743c",
    };
    const migrated = normalizeAppCustomTheme(legacy)!;
    expect(migrated).toEqual({
      version: 2,
      base: "light",
      background: "#f4ecf8",
      surface: "#faf6fc",
      fields: "#ede1f4",
      text: "#2a1030",
      logo: "#b8743c",
    });
    // The tokens it drew before, from the code that drew them.
    const tokens = appThemeTokens(migrated, "#cc5588");
    expect(tokens).toMatchObject({
      "--surface-main": "#f4ecf8",
      "--surface-card": "#faf6fc",
      "--surface-subtle": "#ede1f4",
    });
    // Migrated once: a saved version 2 theme is read as it is.
    expect(normalizeAppCustomTheme(migrated)).toEqual(migrated);
    expect(normalizeAppCustomTheme(defaultAppCustomTheme)).toEqual(defaultAppCustomTheme);
  });

  it("colours the page from Background and cards from Surface, as picked, in a custom theme", () => {
    const colors = {
      ...defaultAppCustomTheme,
      fields: undefined,
      background: "#e6f0e8",
      surface: "#fff4fa",
    };
    const tokens = appThemeTokens(colors, "#b8743c");
    expect(tokens["--surface-main"]).toBe("#e6f0e8");
    expect(tokens["--surface-app"]).toBe("#e6f0e8");
    expect(tokens["--surface-card"]).toBe("#fff4fa");
    expect(tokens["--surface-sidebar"]).toBe("#fff4fa");
    // Fields and chips are mixed from Surface.
    expect(tokens["--surface-subtle"]).toBe(mixColor("#fff4fa", "#34291f", 0.04));
    // The same on a dark page.
    const dark = appThemeTokens(
      { ...colors, background: "#101418", surface: "#2a1f33", text: "#eeeeee" },
      "#b8743c",
    );
    expect(dark["--surface-card"]).toBe("#2a1f33");
    expect(dark["--surface-subtle"]).toBe(mixColor("#2a1f33", "#101418", 0.4));
  });

  it("loads each valid app theme and Library choice on its own", () => {
    expect(
      normalizeAppearancePreferences({
        theme: "forest",
        appCustomTheme: {
          base: "light",
          background: "#f0f0f0",
          surface: "#ffffff",
          text: "#101010",
        },
        libraryView: "list",
        librarySort: "publisher",
        librarySortReversed: true,
        libraryFilter: "reading",
        libraryCardSeries: "yes",
        libraryCardLastRead: true,
      }),
    ).toEqual({
      theme: "forest",
      appCustomTheme: {
        version: 2,
        base: "light",
        background: "#ffffff",
        surface: "#ffffff",
        fields: "#f7f7f7",
        text: "#101010",
        logo: "#b8743c",
      },
      libraryView: "list",
      librarySortReversed: true,
      libraryFilter: "reading",
      libraryCardLastRead: true,
    });
  });
});
