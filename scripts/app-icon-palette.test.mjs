import { readFileSync, readdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { appIcons } from "../src/brand/appIcons.ts";
import { bandAt, grid, pixelsOf, tintedIcon, tintedLogo } from "./icon-art.mjs";

/** An 8-bit RGBA, non-interlaced PNG's pixels, as scripts/app-icons.mjs renders them. */
function decodePng(bytes) {
  let at = 8;
  let header;
  const data = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    const chunk = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR") header = chunk;
    if (kind === "IDAT") data.push(chunk);
    at += 12 + length;
  }
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  expect([header[8], header[9], header[12]]).toEqual([8, 6, 0]);
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? pixels[y * stride + x - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = x >= 4 && y > 0 ? pixels[(y - 1) * stride + x - 4] : 0;
      const guess = left + up - corner;
      const paeth = [left, up, corner].sort((a, b) => Math.abs(guess - a) - Math.abs(guess - b))[0];
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter];
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predicted) & 255;
    }
  }
  return {
    width,
    pixel: (x, y) => [...pixels.subarray(y * stride + x * 4, y * stride + x * 4 + 4)],
  };
}

const channels = (color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
const logo = readFileSync("src/brand/komori.svg", "utf8");
const drawing = pixelsOf(logo);

// Settings shows the SVGs in src/brand/icons; the taskbar, Alt+Tab and the tray show the PNGs that
// scripts/app-icons.mjs rendered from them. A changed SVG without a new render shows one icon in
// Settings and another on the taskbar.
describe("app icon images", () => {
  it.each(appIcons)("%s is its SVG, pixel for pixel", (id) => {
    const art = pixelsOf(readFileSync(`src/brand/icons/${id}.svg`, "utf8"));
    const { width, pixel } = decodePng(readFileSync(`src-tauri/icons/app/${id}.png`));
    expect(width).toBe(128);
    const wrong = [];
    for (let y = 0; y < grid; y += 1)
      for (let x = 0; x < grid; x += 1) {
        // The middle of the pixel's own 4 by 4 block, clear of the reduction's soft edges.
        const [red, green, blue, alpha] = pixel(x * 4 + 2, y * 4 + 2);
        const color = art[y][x] && channels(art[y][x]);
        const near = (value, index) => Math.abs(value - color[index]) <= 12;
        if (color ? alpha < 243 || ![red, green, blue].every(near) : alpha > 12)
          wrong.push(`${x},${y}`);
      }
    expect(wrong).toEqual([]);
  });

  it.each(appIcons)("%s is the logo's drawing on a tile of four bands", (id) => {
    const art = pixelsOf(readFileSync(`src/brand/icons/${id}.svg`, "utf8"));
    const bands = [5, 10, 18, 26].map((y) => art[y][0]);
    for (let y = 0; y < grid; y += 1)
      for (let x = 0; x < grid; x += 1)
        if (drawing[y][x]) expect(art[y][x], `${x},${y}`).not.toBeNull();
        else if (art[y][x]) expect(art[y][x], `${x},${y}`).toBe(bands[bandAt(x, y)]);
  });
});

describe("the logo", () => {
  it("takes every color from the theme's logo color", () => {
    const classes = new Set(drawing.flat().filter(Boolean));
    for (const name of classes)
      expect(logo).toMatch(
        new RegExp(`\\.${name} \\{ fill: color-mix\\(in srgb, var\\(--logo-base, #`, "u"),
      );
    expect(tintedLogo(logo, "#123456")).not.toContain("var(");
  });

  it("is on the website in each theme's accent, on its own and on a tile", () => {
    const tile = readFileSync("src/brand/icons/white.svg", "utf8");
    for (const name of readdirSync("site/assets/logo")) {
      const drawn = readFileSync(`site/assets/logo/${name}`, "utf8");
      const accent = drawn.match(/in srgb, (#[\da-f]{6}) /u)[1];
      expect(drawn, name).toBe(tintedLogo(logo, accent));
      const icon = readFileSync(`site/assets/icon/${name}`, "utf8");
      const bands = [...icon.matchAll(/\.band-\d \{ fill: (.+); \}/gu)].map(([, color]) => color);
      expect(bands).toHaveLength(4);
      expect(icon, name).toBe(tintedIcon(logo, tile, accent, bands));
    }
  });
});
