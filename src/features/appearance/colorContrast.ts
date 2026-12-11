/** WCAG contrast helpers for `#rrggbb` colours, shared by the application and popup themes. */

/** The contrast WCAG AA asks of normal text. */
export const readableContrast = 4.5;

const rgb = (hex: string) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));

export const luminance = (hex: string) =>
  rgb(hex).reduce((sum, byte, index) => {
    const channel = byte / 255;
    return (
      sum +
      (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4) *
        [0.2126, 0.7152, 0.0722][index]
    );
  }, 0);

export const contrast = (first: string, second: string) => {
  const a = luminance(first),
    b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

/** `first` with `share` (0-1) of `second` mixed in, as `#rrggbb`. */
export const mixColor = (first: string, second: string, share: number) => {
  const other = rgb(second);
  return (
    "#" +
    rgb(first)
      .map((byte, index) =>
        Math.round(byte * (1 - share) + other[index] * share)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
};

/** Black or white, whichever reads better on the colour. */
export const anchorFor = (color: string) =>
  contrast("#000000", color) >= contrast("#ffffff", color) ? "#000000" : "#ffffff";

/** How far (0-1) `color` must move toward `anchor` to read on every surface; 1 when it never does. */
export function readableShare(
  color: string,
  anchor: string,
  surfaces: string[],
  minimum = readableContrast,
): number {
  for (let step = 0; step <= 100; step++) {
    const candidate = mixColor(color, anchor, step / 100);
    if (surfaces.every((surface) => contrast(candidate, surface) >= minimum)) return step / 100;
  }
  return 1;
}

/** Keep the chosen color when readable, otherwise mix only as far as needed. */
export function readable(
  color: string,
  anchor: string,
  surfaces: string[],
  minimum = readableContrast,
): string {
  return mixColor(color, anchor, readableShare(color, anchor, surfaces, minimum));
}

/** A surface moved toward `background` only as far as `ink` needs to read on it. */
export function readableSurface(surface: string, background: string, ink: string): string {
  for (let step = 0; step <= 100; step++) {
    const candidate = mixColor(surface, background, step / 100);
    if (contrast(ink, candidate) >= readableContrast) return candidate;
  }
  return background;
}
