import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The website's small text is muted text and links, mixed in site.css from each theme's four
// colors. This reads the themes and the mixes from the stylesheet and checks WCAG contrast.
const css = readFileSync("site/assets/site.css", "utf8");

const themes = [...css.matchAll(/\[data-theme="(\w+)"\]\s*\{([^}]*)\}/gu)].map(([, name, body]) => {
  const value = (property) =>
    body.match(new RegExp(`--t-${property}:\\s*(#[0-9a-f]{6})`, "u"))?.[1];
  return {
    name,
    light: /color-scheme:\s*light/u.test(body),
    bg: value("bg"),
    surface: value("surface"),
    text: value("text"),
    accent: value("accent"),
  };
});

/** A property's first and last percentage: its light and dark mix, or its only one. */
function mixes(property) {
  const line = css.match(new RegExp(`\\n\\s*${property}:([^;]*);`, "u"))?.[1] ?? "";
  const found = [...line.matchAll(/(\d+(?:\.\d+)?)%/gu)].map((match) => Number(match[1]) / 100);
  return { line, light: found[0], dark: found.at(-1) };
}

const hex = (value) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const luminance = (rgb) => {
  const [r, g, b] = rgb.map(linear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};
const mix = (a, b, share) => a.map((value, i) => value * share + b[i] * (1 - share));
const toOklab = (rgb) => {
  const [r, g, b] = rgb.map(linear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const fromOklab = ([L, A, B]) => {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.min(1, Math.max(0, gamma(c))));
};
const mixOklab = (a, b, share) => fromOklab(mix(toOklab(a), toOklab(b), share));
const white = [1, 1, 1];
const black = [0, 0, 0];

describe("website contrast", () => {
  it("reads the eight themes and the mixes", () => {
    expect(themes.map((theme) => theme.name)).toEqual([
      "light",
      "dark",
      "sakura",
      "matcha",
      "hojicha",
      "midnight",
      "ember",
      "forest",
    ]);
    for (const theme of themes)
      expect(Object.values(theme).every((v) => v !== undefined)).toBe(true);
    expect(mixes("--muted").line).toContain("var(--t-text)");
    expect(mixes("--accent").line).toContain("#000");
  });

  it("gives muted text and links 4.5:1 on the page, its surfaces and raised surfaces", () => {
    const muted = mixes("--muted");
    const accent = mixes("--accent");
    const raised = mixes("--surface-raised");
    const failures = [];
    for (const theme of themes) {
      const [bg, surface, text, accentColor] = [
        theme.bg,
        theme.surface,
        theme.text,
        theme.accent,
      ].map(hex);
      const scheme = theme.light ? "light" : "dark";
      const mutedColor = mix(text, bg, muted[scheme]);
      const link = theme.light ? mixOklab(accentColor, black, accent.light) : accentColor;
      const grounds = { bg, surface, raised: mix(surface, white, raised[scheme]) };
      for (const [ground, color] of Object.entries(grounds)) {
        for (const [what, ink] of [
          ["muted", mutedColor],
          ["link", link],
        ]) {
          const ratio = contrast(ink, color);
          if (ratio < 4.5) failures.push(`${theme.name} ${what} on ${ground}: ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("shows the screenshot viewer's focus ring against its dark backdrop", () => {
    const backdrop = css.match(/\.viewer::backdrop\s*\{[^}]*rgb\(0 0 0 \/ (\d+)%\)/u)?.[1];
    expect(backdrop).toBeDefined();
    const ring = css.match(
      /\.viewer :focus-visible\s*\{[^}]*outline-color:\s*(#[0-9a-f]{3,6})/u,
    )?.[1];
    expect(ring, "the viewer sets its own focus ring color").toBeDefined();
    const full = ring.length === 4 ? `#${[...ring.slice(1)].map((c) => c + c).join("")}` : ring;
    for (const theme of themes) {
      const behind = mix(black, hex(theme.bg), Number(backdrop) / 100);
      expect(contrast(hex(full), behind), theme.name).toBeGreaterThanOrEqual(3);
    }
  });
});
