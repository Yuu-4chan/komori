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
  resolveAppTheme,
} from "./appThemes";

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
      // Muted labels also sit on the Library hero's faint accent tint.
      mutedOnTint: contrast(
        tokens["--text-muted"]!,
        mixColor(tokens["--surface-card"]!, accent, 0.09),
      ),
      accentInk: on(tokens["--accent-ink"]!, tints),
      dangerInk: on(tokens["--danger-ink"]!),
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

  it("keeps Statistics' series and completion colours apart and readable on the card in every theme", () => {
    const custom = { ...defaultAppCustomTheme, base: "light" as const };
    for (const [colors, accent] of [
      ...appPresetThemes.map((theme) => [theme, theme.accent] as const),
      [custom, "#ee88aa"] as const,
      [custom, "#33bbaa"] as const,
      [custom, "#3aa0c8"] as const,
    ]) {
      const tokens = appThemeTokens(colors, accent);
      const card = tokens["--surface-card"]!;
      const series = [1, 2, 3, 4, 5].map((index) => tokens[`--stat-series-${index}`]!);
      for (const color of [...series, tokens["--stat-green-ink"]!])
        expect(contrast(color, card)).toBeGreaterThanOrEqual(seriesContrast);
      const raw = statisticsSeries(accent);
      expect(raw[0]).toBe(accent);
      for (const [index, color] of raw.entries())
        for (const other of raw.slice(index + 1))
          expect(hueDistance(color, other)).toBeGreaterThanOrEqual(seriesHueGap);
    }
    // Sakura's pink accent: the donut's pink gives way to blue, not the completed books' green.
    const sakura = appPresetThemes.find((theme) => theme.id === "sakura")!;
    expect(statisticsSeries(sakura.accent)).not.toContain("#ef7f9e");
    expect(statisticsSeries(sakura.accent)).toContain("#5b8def");
    expect(statisticsSeries(sakura.accent)).not.toContain("#54b788");
    // A sky-blue accent leaves no room for the blue beside teal's place: green, then.
    expect(statisticsSeries("#3aa0c8")[3]).toBe("#54b788");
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
    expect(resolveAppTheme("custom", custom)).toBe(custom);
    expect(resolveAppTheme("sakura", custom).surface).toBe("#fdf9f7");
    expect(resolveAppTheme("gone", custom)).toEqual(resolveAppTheme("hojicha", custom));
  });

  it("derives every surface token from a theme's colors", () => {
    const tokens = appThemeTokens(
      resolveAppTheme("midnight", resolveAppTheme("light", {} as never)),
      "#7aa2f7",
    );
    expect(tokens["--surface-app"]).toBe("#111219");
    expect(tokens["--surface-main"]).toBe("#181a24");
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
      "--danger-ink",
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
      "--stat-green-ink",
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
    expect(
      normalizeAppCustomTheme({
        base: "dark",
        background: "#ABCDEF",
        surface: "#111111",
        text: "#eeeeee",
      }),
    ).toEqual({
      base: "dark",
      background: "#abcdef",
      surface: "#111111",
      text: "#eeeeee",
      logo: "#b8743c",
    });
    expect(
      normalizeAppCustomTheme({
        base: "dark",
        background: "#abcdef",
        surface: "#111111",
        text: "#eeeeee",
        logo: "#F08A9B",
      })?.logo,
    ).toBe("#f08a9b");
    expect(
      normalizeAppCustomTheme({
        base: "dark",
        background: "#abcdef",
        surface: "#111111",
        text: "#eeeeee",
        logo: "pink",
      }),
    ).toBeUndefined();
    expect(
      normalizeAppCustomTheme({
        base: "sepia",
        background: "#abcdef",
        surface: "#111111",
        text: "#eeeeee",
      }),
    ).toBeUndefined();
    expect(
      normalizeAppCustomTheme({
        base: "dark",
        background: "red",
        surface: "#111111",
        text: "#eeeeee",
      }),
    ).toBeUndefined();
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
        base: "light",
        background: "#f0f0f0",
        surface: "#ffffff",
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
