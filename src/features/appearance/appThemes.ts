/**
 * Application themes: the colors of Komori's own surfaces (sidebar, pages, cards, popups),
 * separate from the Reader themes that color a book. Each preset is a light or dark base
 * and a few colors; every other surface token is derived from them, so the custom theme
 * the reader edits works exactly like a preset. Keep the IDs in step with
 * `src-tauri/src/appearance_preferences.rs`.
 */
import type { MessageKey } from "../../i18n/i18n";
import {
  anchorFor,
  contrast,
  mixColor,
  readable,
  readableContrast,
  readableShare,
  readableSurface,
} from "./colorContrast";

export type AppThemeBase = "light" | "dark";

export type AppPresetThemeId =
  "light" | "dark" | "sakura" | "matcha" | "hojicha" | "midnight" | "ember" | "forest";

export type AppThemeId = AppPresetThemeId | "custom";

/** The colors a theme is made of, each `#rrggbb`. */
export interface AppThemeColors {
  base: AppThemeBase;
  /** Behind everything: the window and the sidebar. */
  background: string;
  /** The page content area. */
  surface: string;
  text: string;
  /** The logo's color, which its other colors are mixed from. A preset's is its accent. */
  logo: string;
}

export interface AppPresetTheme extends AppThemeColors {
  id: AppPresetThemeId;
  label: MessageKey;
  /** The accent the theme is designed around; choosing the theme applies it. */
  accent: string;
}

export const appPresetThemes: readonly AppPresetTheme[] = [
  {
    id: "light",
    label: "appTheme.light",
    base: "light",
    background: "#eef2f8",
    surface: "#fbfcfe",
    text: "#162340",
    accent: "#5874df",
    logo: "#5874df",
  },
  {
    id: "dark",
    label: "appTheme.dark",
    base: "dark",
    background: "#15161e",
    surface: "#1b1c26",
    text: "#e6e8f2",
    accent: "#7b93f0",
    logo: "#7b93f0",
  },
  {
    id: "sakura",
    label: "appTheme.sakura",
    base: "light",
    background: "#f7efed",
    surface: "#fdf9f7",
    text: "#3b2429",
    accent: "#e0606b",
    logo: "#e0606b",
  },
  {
    id: "matcha",
    label: "appTheme.matcha",
    base: "light",
    background: "#edf1e7",
    surface: "#f9fbf6",
    text: "#1e2b20",
    accent: "#4f9a62",
    logo: "#4f9a62",
  },
  {
    id: "hojicha",
    label: "appTheme.hojicha",
    base: "light",
    background: "#f1eadf",
    surface: "#fbf7f1",
    text: "#34291f",
    accent: "#b8743c",
    logo: "#b8743c",
  },
  {
    id: "midnight",
    label: "appTheme.midnight",
    base: "dark",
    background: "#111219",
    surface: "#181a24",
    text: "#c9d1f2",
    accent: "#7aa2f7",
    logo: "#7aa2f7",
  },
  {
    id: "ember",
    label: "appTheme.ember",
    base: "dark",
    background: "#171311",
    surface: "#1f1a17",
    text: "#f0e5db",
    accent: "#e58b5c",
    logo: "#e58b5c",
  },
  {
    id: "forest",
    label: "appTheme.forest",
    base: "dark",
    background: "#0f1714",
    surface: "#151f1b",
    text: "#dbe9e1",
    accent: "#5bbd8b",
    logo: "#5bbd8b",
  },
];

export const defaultAppTheme: AppPresetThemeId = "hojicha";

/** The custom theme until the reader edits it: Hojicha's colors. */
export const defaultAppCustomTheme: AppThemeColors = {
  base: "light",
  background: "#f1eadf",
  surface: "#fbf7f1",
  text: "#34291f",
  logo: "#b8743c",
};

const presetById = new Map<string, AppPresetTheme>(
  appPresetThemes.map((theme) => [theme.id, theme]),
);

const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[\da-f]{6}$/i.test(value);

const isAppThemeBase = (value: unknown): value is AppThemeBase =>
  value === "light" || value === "dark";

export const isAppThemeId = (value: unknown): value is AppThemeId =>
  value === "custom" || (typeof value === "string" && presetById.has(value));

/**
 * A saved custom theme's valid colors, lowercase, or undefined when any is invalid. A theme
 * saved before the logo had a color of its own takes the default custom theme's.
 */
export function normalizeAppCustomTheme(value: unknown): AppThemeColors | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { base, background, surface, text, logo } = value as Record<string, unknown>;
  if (!isAppThemeBase(base) || !isHexColor(background) || !isHexColor(surface)) return undefined;
  if (!isHexColor(text)) return undefined;
  if (logo !== undefined && !isHexColor(logo)) return undefined;
  return {
    base,
    background: background.toLowerCase(),
    surface: surface.toLowerCase(),
    text: text.toLowerCase(),
    logo: (logo ?? defaultAppCustomTheme.logo).toLowerCase(),
  };
}

/** The colors the chosen theme shows. */
/** The accent the app shows: a preset's own, or the custom theme's saved accent. */
export function resolveAppAccent(id: string, customAccent: string): string {
  if (id === "custom") return customAccent;
  return (presetById.get(id) ?? presetById.get(defaultAppTheme)!).accent;
}

export function resolveAppTheme(id: string, custom: AppThemeColors): AppThemeColors {
  if (id === "custom") return custom;
  const { base, background, surface, text, logo } =
    presetById.get(id) ?? presetById.get(defaultAppTheme)!;
  return { base, background, surface, text, logo };
}

/** `first` with `share` percent of it over `second`, as `#rrggbb`. */
const mix = (first: string, share: number, second: string) =>
  mixColor(first, second, 1 - share / 100);

/**
 * Every derived token for a theme and its accent, as `#rrggbb`. Cards lift toward white on a
 * light surface and toward the text color on a dark one (whatever the base says); borders and
 * secondary text are the text color softened into the surface. Text, accent text and the action
 * color are then moved toward black or white only as far as AA contrast needs, on every surface
 * they sit on, so any custom colors stay readable.
 */
/** `--danger` in tokens.css. */
const danger = "#d65e6a";

export function appThemeTokens(colors: AppThemeColors, accent: string): Record<string, string> {
  const { base, surface, text, logo } = colors;
  const dark = base === "dark";
  const anchor = anchorFor(surface);
  const lightSurface = anchor === "#000000";
  // Black or white always reads on the surface; every other surface comes toward it only as far
  // as that ink needs to read there too, so one text color can serve them all.
  const near = (color: string) => readableSurface(color, surface, anchor);
  const background = near(colors.background);
  const card = near(lightSurface ? mix(surface, 45, "#ffffff") : mix(text, 5, surface));
  const subtle = near(lightSurface ? mix(background, 55, surface) : mix(text, 3, surface));
  const raised = near(lightSurface ? mix(surface, 15, "#ffffff") : mix(text, 8, surface));
  const soft = near(dark ? mix(accent, 24, surface) : mix(accent, 14, card));
  const faint = near(dark ? mix(accent, 11, surface) : mix(accent, 7, card));
  // Text also sits on the accent's own tints: a selected row, a quiet button, the Library's hero.
  const surfaces = [
    background,
    surface,
    card,
    subtle,
    raised,
    soft,
    faint,
    near(mix(accent, 9, card)),
  ];
  const primary = readable(text, anchor, surfaces);
  const ink = readable(
    dark ? mix(accent, 64, primary) : mix(accent, 58, primary),
    anchor,
    surfaces,
  );
  const darkest = dark ? "#05060a" : "#0c1020";
  const mixedAction = mix(accent, dark ? 70 : 62, darkest);
  const mixedHover = mix(accent, dark ? 60 : 50, darkest);
  // White labels on the action color, darkened a little if need be; on a bright accent that
  // would need much more, black labels on the accent's own action color instead.
  const darkening = readableShare(mixedAction, darkest, ["#ffffff"]);
  const blackLabels = darkening > 0.25 && contrast("#000000", mixedAction) >= readableContrast;
  const action = blackLabels ? mixedAction : mixColor(mixedAction, darkest, darkening);
  const hover = blackLabels
    ? readable(mix(accent, dark ? 80 : 72, "#ffffff"), "#ffffff", ["#000000"])
    : readable(mixedHover, darkest, ["#ffffff"]);
  return {
    "--surface-app": background,
    "--surface-sidebar": background,
    "--surface-main": surface,
    "--surface-card": card,
    "--surface-subtle": subtle,
    "--surface-raised": raised,
    "--text-primary": primary,
    "--text-secondary": readable(mix(primary, 74, surface), anchor, surfaces),
    "--text-muted": readable(mix(primary, 68, surface), anchor, surfaces),
    "--text-on-accent": blackLabels ? "#000000" : "#ffffff",
    "--border-soft": mix(primary, lightSurface ? 9 : 10, surface),
    "--border-medium": mix(primary, lightSurface ? 15 : 16, surface),
    // Danger text, also on its own faint tint (a hovered Remove).
    "--danger-ink": readable(mix(danger, 65, primary), anchor, [
      ...surfaces,
      near(mix(danger, 10, raised)),
    ]),
    "--accent-base": accent,
    "--accent-ink": ink,
    "--accent-action": action,
    "--accent-action-hover": hover,
    "--accent-soft": soft,
    "--accent-faint": faint,
    "--logo-base": logo,
    // Statistics' series and completion colours, each moved only as far as 3:1 on the card.
    ...Object.fromEntries(
      statisticsSeries(accent).map((color, index) => [
        `--stat-series-${index + 1}`,
        readable(color, anchor, [card], seriesContrast),
      ]),
    ),
    "--stat-green-ink": readable(statisticsGreen, anchor, [card], seriesContrast),
    ...Object.fromEntries(
      heatLevels(ink, card).map((color, index) => [`--stat-heat-${index + 1}`, color]),
    ),
  };
}

/** The contrast every read day's heat keeps against the card. */
export const heatContrast = 3;

/**
 * The calendar's four heat levels for read days, on the card: from the accent ink's tint that
 * just reaches 3:1 up to the accent ink itself, in even steps of contrast. Five levels cannot
 * each be 3:1 from the next, so read days stand apart from unread ones (the faint
 * `--stat-heat-0`) and the day panel gives the exact time.
 */
export function heatLevels(ink: string, card: string): string[] {
  const top = contrast(ink, card);
  return [0, 1, 2]
    .map((step) => {
      const target = heatContrast + ((top - heatContrast) * step) / 3;
      for (let share = 0; share <= 100; share++) {
        const candidate = mixColor(card, ink, share / 100);
        if (contrast(candidate, card) >= target) return candidate;
      }
      return ink;
    })
    .concat(ink);
}

/** The contrast Statistics' series and completion colours keep against the card. */
export const seriesContrast = 3;

const statisticsGreen = "#54b788";

/** A colour's hue in degrees, or null for a grey whose hue cannot be told apart. */
function hue(hex: string): number | null {
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range < 0.12) return null;
  const sector =
    max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return sector * 60;
}

/** How far apart two colours' hues are, 0-180; 180 when either is grey. */
export function hueDistance(first: string, second: string): number {
  const a = hue(first);
  const b = hue(second);
  if (a === null || b === null) return 180;
  const distance = Math.abs(a - b);
  return Math.min(distance, 360 - distance);
}

/** Below this, two series colours read as one. */
export const seriesHueGap = 25;

/**
 * Statistics' series: the accent, then pink, violet and teal for the donut's languages, and gold
 * for the other languages. A fixed colour as close in hue to the accent as Sakura's pink gives
 * way to blue, or to green where blue would be as close to another; green otherwise marks
 * completed books.
 */
export function statisticsSeries(accent: string): string[] {
  const series = [accent, "#ef7f9e", "#a77ddd", "#4fb3bf", "#e1a83b"];
  for (let index = 1; index < series.length; index++) {
    if (hueDistance(series[index]!, accent) >= seriesHueGap) continue;
    const others = series.filter((_, other) => other !== index);
    const gap = (color: string) => Math.min(...others.map((other) => hueDistance(color, other)));
    series[index] = gap(statisticsBlue) >= seriesHueGap ? statisticsBlue : statisticsGreen;
  }
  return series;
}

const statisticsBlue = "#5b8def";
