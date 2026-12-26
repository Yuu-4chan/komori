// The pixels of Komori's logo and app icons (src/brand): 32 by 32 art, each colour one SVG path of
// one-pixel-high runs. An app icon is the logo's drawing on a rounded tile of four colour bands.

export const grid = 32;

/** The fill (or class) of every pixel of a drawing as rows, null where nothing is drawn. */
export function pixelsOf(svg) {
  const pixels = Array.from({ length: grid }, () => Array(grid).fill(null));
  for (const [, fill, runs] of svg.matchAll(/<path (?:fill|class)="([^"]+)" d="([^"]+)"/gu))
    for (const [, x, y, width] of runs.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/gu))
      pixels[y].fill(fill, Number(x), Number(x) + Number(width));
  return pixels;
}

const seams = [7, 15, 23];

/** The tile's colour band (0 to 3, top to bottom) at a pixel; a row where two meet alternates. */
export function bandAt(x, y) {
  const band = seams.filter((seam) => y > seam).length;
  return seams.includes(y) && x % 2 === 0 ? band + 1 : band;
}

/** An icon's four band colours, read at its left edge, which the drawing never reaches. */
const bandsOf = (pixels) => [5, 10, 18, 26].map((y) => pixels[y][0]);

/** SVG paths for a square of pixels from `from` to `to`, one path a colour. */
function paths(colorAt, from, to, attribute = "fill") {
  const runs = new Map();
  for (let y = from; y < to; y += 1)
    for (let x = from; x < to;) {
      const color = colorAt(x, y);
      let end = x + 1;
      while (end < to && colorAt(end, y) === color) end += 1;
      if (color) runs.set(color, `${runs.get(color) ?? ""}M${x} ${y}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  return [...runs].map(([color, d]) => `<path ${attribute}="${color}" d="${d}"/>`).join("\n  ");
}

/**
 * Android's adaptive icon layers for an app icon. A launcher shows the middle 72 of the layers'
 * 108 dp through its mask and promises only a 66 dp circle, so the foreground is the drawing alone
 * at a size that circle holds, and the background is the tile's bands filling the whole layer.
 */
export function adaptiveIconLayers(logo, icon) {
  const drawing = pixelsOf(logo);
  const pixels = pixelsOf(icon);
  const bands = bandsOf(pixels);
  const from = -14;
  const to = grid - from;
  const layer = (body) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="960" viewBox="${from} ${from} ${to - from} ${to - from}" shape-rendering="crispEdges">\n  ${body}\n</svg>\n`;
  return {
    foreground: layer(paths((x, y) => (drawing[y]?.[x] ? pixels[y][x] : null), from, to)),
    background: layer(paths((x, y) => bands[bandAt(x, y)], from, to)),
  };
}

/** The logo in one colour, which its own style mixes every shade from. */
export const tintedLogo = (logo, base) =>
  logo.replaceAll(/var\(--logo-base, #[\da-f]{6}\)/gu, base);

/** The logo in one colour on an app icon's tile, its four bands in the CSS colours given. */
export function tintedIcon(logo, icon, base, bands) {
  const drawing = pixelsOf(logo);
  const tile = pixelsOf(icon);
  const styles = bands.map((color, band) => `    .band-${band} { fill: ${color}; }\n`).join("");
  const background = paths(
    (x, y) => (tile[y][x] && !drawing[y][x] ? `band-${bandAt(x, y)}` : null),
    0,
    grid,
    "class",
  );
  return tintedLogo(logo, base).replace("  </style>", `${styles}  </style>\n  ${background}`);
}
