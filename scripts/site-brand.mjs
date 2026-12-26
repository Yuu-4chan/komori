// Draws the website's logo and app icon in each application theme's accent, from src/brand:
// site/assets/logo/<theme>.svg for the top bar and site/assets/icon/<theme>.svg for the hero.
// Run after changing the logo or the application themes: node scripts/site-brand.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runnerImport } from "vite";
import { tintedIcon, tintedLogo } from "./icon-art.mjs";

const root = join(import.meta.dirname, "..");
const { appPresetThemes } = (
  await runnerImport(join(root, "src", "features", "appearance", "appThemes.ts"))
).module;
const logo = readFileSync(join(root, "src", "brand", "komori.svg"), "utf8");
const icon = readFileSync(join(root, "src", "brand", "icons", "white.svg"), "utf8");
const assets = join(root, "site", "assets");

/** The accent's share of the tile's bands: a light theme's tile pales downwards, a dark one glows. */
const shares = { light: [52, 38, 26, 15], dark: [14, 26, 40, 56] };

mkdirSync(join(assets, "logo"), { recursive: true });
mkdirSync(join(assets, "icon"), { recursive: true });
for (const { id, base, accent, surface } of appPresetThemes) {
  const bands = shares[base].map((share) => `color-mix(in srgb, ${accent} ${share}%, ${surface})`);
  writeFileSync(join(assets, "logo", `${id}.svg`), tintedLogo(logo, accent));
  writeFileSync(join(assets, "icon", `${id}.svg`), tintedIcon(logo, icon, accent, bands));
}
console.log(`Wrote ${appPresetThemes.length} logos and icons under site/assets.`);
