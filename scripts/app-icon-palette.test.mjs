import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { appIcons } from "../src/brand/appIcons.ts";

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

// Settings draws each icon from appIcons; the taskbar, Alt+Tab and the tray show the PNGs that
// scripts/app-icons.mjs rendered from it. A palette change without a new render shows one
// colour in Settings and another on the taskbar.
describe("app icon images", () => {
  it.each(appIcons.map((icon) => [icon.id, icon]))("%s follows its tile colours", (id, icon) => {
    const { width, pixel } = decodePng(readFileSync(`src-tauri/icons/app/${id}.png`));
    expect(width).toBe(128);
    const [first, last = first] = icon.tile.map(channels);
    // Bare tile along the edges, its gradient running from the top left to the bottom right.
    for (const [x, y] of [
      [12, 12],
      [64, 4],
      [4, 64],
      [123, 64],
      [64, 123],
      [115, 115],
    ]) {
      const t = (x + y + 1) / (2 * width);
      const expected = first.map((value, index) => value + (last[index] - value) * t);
      const [red, green, blue, alpha] = pixel(x, y);
      expect(alpha, `${id} ${x},${y}`).toBe(255);
      [red, green, blue].forEach((value, index) =>
        expect(Math.abs(value - expected[index]), `${id} ${x},${y}`).toBeLessThanOrEqual(4),
      );
    }
  });
});
