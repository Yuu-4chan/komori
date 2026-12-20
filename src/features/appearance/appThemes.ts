/**
 * Application themes: the colors of Komori's own surfaces (pages, cards, panels, popups),
 * separate from the Reader themes that color a book. Each preset is a few colors; every other
 * surface token is derived from them, so the custom theme the reader edits works exactly like a
 * preset. Light or dark follows the Background's lightness. Keep the IDs in step with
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
  /** Light or dark, as the Background's lightness says; saved so older versions can read it. */
  base: AppThemeBase;
  /** The page behind everything. */
  background: string;
  /** What sits on the page: cards, panels, sheets, menus, popovers and dialogs. */
  surface: string;
  text: string;
  /** The logo's color, which its other colors are mixed from. A preset's is its accent. */
  logo: string;
  /**
   * Fields and chips, as a theme made before Surface colored the cards drew them (the presets,
   * and a custom theme saved then), until its Background or Surface changes; otherwise they are
   * derived from Surface.
   */
  fields?: string;
  /** The saved custom theme's version (`appCustomThemeVersion`); presets have none. */
  version?: number;
}

/**
 * The saved custom theme's version: 2 since Background colors the page and Surface the cards.
 * A theme saved without it is migrated once (`legacyCustomTheme`).
 */
export const appCustomThemeVersion = 2;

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
    background: "#fbfcfe",
    surface: "#fdfeff",
    fields: "#f4f7fb",
    text: "#162340",
    accent: "#5874df",
    logo: "#5874df",
  },
  {
    id: "dark",
    label: "appTheme.dark",
    base: "dark",
    background: "#1b1c26",
    surface: "#252630",
    fields: "#21222c",
    text: "#e6e8f2",
    accent: "#7b93f0",
    logo: "#7b93f0",
  },
  {
    id: "sakura",
    label: "appTheme.sakura",
    base: "light",
    background: "#fdf9f7",
    surface: "#fefcfb",
    fields: "#faf4f2",
    text: "#3b2429",
    accent: "#e0606b",
    logo: "#e0606b",
  },
  {
    id: "matcha",
    label: "appTheme.matcha",
    base: "light",
    background: "#f9fbf6",
    surface: "#fcfdfb",
    fields: "#f2f6ee",
    text: "#1e2b20",
    accent: "#4f9a62",
    logo: "#4f9a62",
  },
  {
    id: "hojicha",
    label: "appTheme.hojicha",
    base: "light",
    background: "#fbf7f1",
    surface: "#fdfbf9",
    fields: "#f6f0e7",
    text: "#34291f",
    accent: "#b8743c",
    logo: "#b8743c",
  },
  {
    id: "midnight",
    label: "appTheme.midnight",
    base: "dark",
    background: "#181a24",
    surface: "#21232e",
    fields: "#1d1f2a",
    text: "#c9d1f2",
    accent: "#7aa2f7",
    logo: "#7aa2f7",
  },
  {
    id: "ember",
    label: "appTheme.ember",
    base: "dark",
    background: "#1f1a17",
    surface: "#292421",
    fields: "#25201d",
    text: "#f0e5db",
    accent: "#e58b5c",
    logo: "#e58b5c",
  },
  {
    id: "forest",
    label: "appTheme.forest",
    base: "dark",
    background: "#151f1b",
    surface: "#1f2925",
    fields: "#1b2521",
    text: "#dbe9e1",
    accent: "#5bbd8b",
    logo: "#5bbd8b",
  },
];

export const defaultAppTheme: AppPresetThemeId = "hojicha";

/** The custom theme until the reader edits it: Hojicha's colors. */
export const defaultAppCustomTheme: AppThemeColors = {
  base: "light",
  background: "#fbf7f1",
  surface: "#fdfbf9",
  fields: "#f6f0e7",
  text: "#34291f",
  logo: "#b8743c",
  version: 2,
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

/** Light or dark, as a page of this color is: dark text reads on a light one. */
export const themeBaseOf = (background: string): AppThemeBase =>
  anchorFor(background) === "#000000" ? "light" : "dark";

/**
 * A saved custom theme's valid colors, lowercase, with its base following its Background, or
 * undefined when any is invalid. A theme saved before the logo had a color of its own takes the
 * default custom theme's; one saved before its version mark is migrated so it keeps its look.
 */
export function normalizeAppCustomTheme(value: unknown): AppThemeColors | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { version, base, background, surface, text, logo, fields } = value as Record<
    string,
    unknown
  >;
  if (!isAppThemeBase(base) || !isHexColor(background) || !isHexColor(surface)) return undefined;
  if (!isHexColor(text)) return undefined;
  if (logo !== undefined && !isHexColor(logo)) return undefined;
  if (version !== undefined && version !== appCustomThemeVersion) return undefined;
  if (fields !== undefined && (version === undefined || !isHexColor(fields))) return undefined;
  const colors = {
    base,
    background: background.toLowerCase(),
    surface: surface.toLowerCase(),
    text: text.toLowerCase(),
    logo: (logo ?? defaultAppCustomTheme.logo).toLowerCase(),
    ...(isHexColor(fields) ? { fields: fields.toLowerCase() } : {}),
  };
  const current = version === undefined ? legacyCustomTheme(colors) : colors;
  return { ...current, base: themeBaseOf(current.background), version: appCustomThemeVersion };
}

/**
 * A custom theme saved before version 2, when Background colored the window and Surface the page,
 * whose cards and fields were mixed from them: the same look in today's colors.
 */
function legacyCustomTheme(old: AppThemeColors): AppThemeColors {
  const { base, background, surface, text, logo } = old;
  const anchor = anchorFor(surface);
  const lightSurface = anchor === "#000000";
  const near = (color: string) => readableSurface(color, surface, anchor);
  return {
    base,
    background: surface,
    surface: near(lightSurface ? mix(surface, 45, "#ffffff") : mix(text, 5, surface)),
    fields: near(lightSurface ? mix(background, 55, surface) : mix(text, 3, surface)),
    text,
    logo,
  };
}

/** The colors the chosen theme shows. */
/** The accent the app shows: a preset's own, or the custom theme's saved accent. */
export function resolveAppAccent(id: string, customAccent: string): string {
  if (id === "custom") return customAccent;
  return (presetById.get(id) ?? presetById.get(defaultAppTheme)!).accent;
}

export function resolveAppTheme(id: string, custom: AppThemeColors): AppThemeColors {
  const { background, surface, text, logo, fields } =
    id === "custom" ? custom : (presetById.get(id) ?? presetById.get(defaultAppTheme)!);
  return {
    base: themeBaseOf(background),
    background,
    surface,
    text,
    logo,
    ...(fields ? { fields } : {}),
  };
}

/** `first` with `share` percent of it over `second`, as `#rrggbb`. */
const mix = (first: string, share: number, second: string) =>
  mixColor(first, second, 1 - share / 100);

/**
 * Every derived token for a theme and its accent, as `#rrggbb`. Background is the page behind
 * everything, and light or dark follows its lightness. Surface colors what sits on it (cards,
 * panels, sheets, menus, dialogs, the Reader's side panel), as picked; fields and chips are mixed
 * from it (toward the text on a light page, toward the page on a dark one), and raised controls
 * lift from the page (toward white on a light page, toward the text on a dark one). Borders and
 * secondary text are the text color softened into the page. Text, accent text and the action
 * color are then moved toward black or white only as far as AA contrast needs, on every surface
 * they sit on, and every surface toward the page's ink only as far as that needs, so any custom
 * colors stay readable.
 */
export function appThemeTokens(colors: AppThemeColors, accent: string): Record<string, string> {
  const { background: page, text, logo } = colors;
  const anchor = anchorFor(page);
  const dark = anchor !== "#000000";
  // Black or white always reads on the page; every other surface comes toward it only as far as
  // that ink needs to read there too, so one text color can serve them all.
  const near = (color: string) => readableSurface(color, page, anchor);
  const card = near(colors.surface);
  const subtle = near(
    colors.fields ?? (dark ? mix(colors.surface, 60, page) : mix(text, 4, colors.surface)),
  );
  const raised = near(dark ? mix(text, 8, page) : mix(page, 15, "#ffffff"));
  const soft = near(dark ? mix(accent, 24, page) : mix(accent, 14, card));
  const faint = near(dark ? mix(accent, 11, page) : mix(accent, 7, card));
  // Text also sits on the accent's own tints: a selected row, a quiet button, the Library's hero.
  const surfaces = [page, card, subtle, raised, soft, faint, near(mix(accent, 9, card))];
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
    "--surface-app": page,
    "--surface-sidebar": card,
    "--surface-main": page,
    "--surface-card": card,
    "--surface-subtle": subtle,
    "--surface-raised": raised,
    "--text-primary": primary,
    "--text-secondary": readable(mix(primary, 74, page), anchor, surfaces),
    "--text-muted": readable(mix(primary, 68, page), anchor, surfaces),
    "--text-on-accent": blackLabels ? "#000000" : "#ffffff",
    "--border-soft": mix(primary, dark ? 10 : 9, page),
    "--border-medium": mix(primary, dark ? 16 : 15, page),
    "--accent-base": accent,
    "--accent-ink": ink,
    "--accent-action": action,
    "--accent-action-hover": hover,
    "--accent-soft": soft,
    "--accent-faint": faint,
    "--logo-base": logo,
    // Statistics' series, each moved only as far as 3:1 on the card.
    ...Object.fromEntries(
      statisticsSeries(accent).map((color, index) => [
        `--stat-series-${index + 1}`,
        readable(color, anchor, [card], seriesContrast),
      ]),
    ),
    ...Object.fromEntries(
      heatLevels(ink, card).map((color, index) => [`--stat-heat-${index + 1}`, color]),
    ),
  };
}

/** The shadows of a light page and of a dark one, as `theme.css` sets them for the app. */
const lightShadows = {
  "--shadow-xs": "0 2px 5px rgba(22, 39, 84, 0.045)",
  "--shadow-sm": "0 7px 20px rgba(22, 39, 84, 0.075)",
  "--shadow-float": "0 10px 32px rgba(22, 39, 84, 0.13), 0 1px 3px rgba(22, 39, 84, 0.06)",
};
const darkShadows = {
  "--shadow-xs": "0 2px 6px rgba(0, 0, 0, 0.18)",
  "--shadow-sm": "0 8px 24px rgba(0, 0, 0, 0.24)",
  "--shadow-float": "0 12px 36px rgba(0, 0, 0, 0.38), 0 1px 3px rgba(0, 0, 0, 0.22)",
};

/**
 * The Reader's own surfaces (the side panel, and the dialogs, menus and toolbars it opens) in
 * the Reader theme's colors alone: its page and text as a theme's, with its text as the accent
 * and the logo, so nothing in them keeps the app theme's colors. The panel lifts a little from
 * the page (toward white on a light one, toward the text on a dark one), and everything in it
 * keeps the contrast any theme's does; its filled buttons are toned with the text, not filled
 * with it. The tokens the app's style sheets derive from these at
 * the root are set here too, since a derived custom property does not follow an override.
 */
export function readerPanelTokens(reader: {
  background: string;
  text: string;
}): Record<string, string> {
  const base = themeBaseOf(reader.background);
  const surface =
    base === "light"
      ? mix(reader.background, 55, "#ffffff")
      : mix(reader.text, 6, reader.background);
  const accent = reader.text;
  const tokens = appThemeTokens(
    { base, background: reader.background, surface, text: reader.text, logo: accent },
    accent,
  );
  // Filled buttons are toned with the text rather than filled with it, and cast no glow.
  const fill = mix(accent, base === "dark" ? 20 : 12, surface);
  const fillHover = mix(accent, base === "dark" ? 28 : 18, surface);
  const fillText = readable(tokens["--text-primary"]!, base === "dark" ? "#ffffff" : "#000000", [
    fill,
    fillHover,
  ]);
  return {
    ...tokens,
    "--accent-strong": tokens["--accent-ink"]!,
    "--accent-hover": tokens["--accent-action-hover"]!,
    "--surface-selected": tokens["--accent-soft"]!,
    "--border-accent": mix(accent, base === "dark" ? 52 : 38, tokens["--border-soft"]!),
    "--text-selection": `color-mix(in srgb, ${accent} 34%, transparent)`,
    "--focus-ring": `2px solid ${tokens["--accent-ink"]!}`,
    "--popup-shadow": `var(--popup-shadow-${base})`,
    "--button-fill": fill,
    "--button-fill-hover": fillHover,
    "--button-fill-text": fillText,
    "--button-fill-shadow": "none",
    ...(base === "light" ? lightShadows : darkShadows),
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

/** The contrast Statistics' series keep against the card. */
export const seriesContrast = 3;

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

/** The least saturation a series colour takes, so a grey accent's steps still tell apart. */
const seriesSaturation = 0.45;

/** Hue steps from the accent, in degrees: each series stands as far from the last as it can. */
const seriesSteps = [0, 144, 288, 72, 216];

/** `#rrggbb` to hue (degrees), saturation and lightness (0-1). */
function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const max = Math.max(r!, g!, b!);
  const min = Math.min(r!, g!, b!);
  const lightness = (max + min) / 2;
  const range = max - min;
  if (range === 0) return [0, 0, lightness];
  const saturation = range / (1 - Math.abs(2 * lightness - 1));
  const sector =
    max === r
      ? ((g! - b!) / range + 6) % 6
      : max === g
        ? (b! - r!) / range + 2
        : (r! - g!) / range + 4;
  return [sector * 60, saturation, lightness];
}

function fromHsl(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = (((hue % 360) + 360) % 360) / 60;
  const second = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r, g, b] =
    sector < 1
      ? [chroma, second, 0]
      : sector < 2
        ? [second, chroma, 0]
        : sector < 3
          ? [0, chroma, second]
          : sector < 4
            ? [0, second, chroma]
            : sector < 5
              ? [second, 0, chroma]
              : [chroma, 0, second];
  const offset = lightness - chroma / 2;
  return `#${[r, g, b]
    .map((part) =>
      Math.round((part + offset) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * Statistics' series: the accent, then hue steps of 72° from it at the accent's own lightness and
 * saturation (at least `seriesSaturation`), for the donut's languages and then the other
 * languages. Every pair is at least 72° apart, well past `seriesHueGap`, so the whole set changes
 * with the theme and its colours still tell apart.
 */
export function statisticsSeries(accent: string): string[] {
  const [start, saturation, lightness] = toHsl(accent);
  return seriesSteps.map((step) =>
    step === 0 ? accent : fromHsl(start + step, Math.max(saturation, seriesSaturation), lightness),
  );
}
