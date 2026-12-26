/**
 * Komori's app icons: the spellbook on a rounded tile, each drawn in `src/brand/icons/<id>.svg`.
 * `scripts/app-icons.mjs` renders them into the native window and tray icons; Settings shows them.
 */
export const appIcons = [
  "navy",
  "plum",
  "charcoal",
  "teal",
  "forest",
  "twilight",
  "ocean",
  "midnight",
  "beige",
  "white",
  "butter",
  "sky",
  "lavender",
  "mint",
  "peach",
  "sunrise",
] as const;

export type AppIconId = (typeof appIcons)[number];
/** The executable's own icon, which shortcuts and a closed pinned button keep. */
export const defaultAppIcon: AppIconId = "twilight";
export const isAppIcon = (value: unknown): value is AppIconId =>
  appIcons.some((id) => id === value);
