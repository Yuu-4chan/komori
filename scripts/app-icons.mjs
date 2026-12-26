// Renders Komori's app icons from src/brand: each choice's window and tray icon into
// src-tauri/icons/app/, the default choice as the executable's full icon set, and its Android
// launcher icons (legacy and adaptive) into src-tauri/icons/android/ and the Android project.
// Run after changing the logo, an icon or the default: node scripts/app-icons.mjs
import { execFile } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { appIcons, defaultAppIcon } from "../src/brand/appIcons.ts";
import { adaptiveIconLayers } from "./icon-art.mjs";

const root = join(import.meta.dirname, "..");
const icons = join(root, "src-tauri", "icons");
const brand = join(root, "src", "brand");
const logo = readFileSync(join(brand, "komori.svg"), "utf8");
const icon = (id) => readFileSync(join(brand, "icons", `${id}.svg`), "utf8");
const work = mkdtempSync(join(tmpdir(), "komori-icons-"));
mkdirSync(join(icons, "app"), { recursive: true });
const run = promisify(execFile);
const tauriIcon = (...options) =>
  run(process.execPath, [join(root, "scripts", "tauri.mjs"), "icon", ...options]);
/** Every size is reduced from one large picture: pixel art drawn at 24 or 48 px loses its shape. */
const render = async (name, source) => {
  const svg = join(work, `${name}.svg`);
  const large = join(work, `${name}-large`);
  const out = join(work, name);
  writeFileSync(svg, source);
  await tauriIcon(svg, "-p", "960", "-o", large);
  await tauriIcon(join(large, "960x960.png"), "-o", out);
  return { svg, out };
};

// Android draws an adaptive icon from two full-bleed layers; Tauri renders a layer as the
// foreground of its own icon set.
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@mipmap/ic_launcher_background"/>
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
async function renderAndroid() {
  const android = join(icons, "android");
  const layers = adaptiveIconLayers(logo, icon(defaultAppIcon));
  const foreground = (await render("android-foreground", layers.foreground)).out;
  const background = (await render("android-background", layers.background)).out;
  rmSync(join(android, "values"), { recursive: true, force: true });
  for (const folder of readdirSync(android).filter((name) => /^mipmap-.+dpi$/u.test(name))) {
    const from = (out) => join(out, "android", folder, "ic_launcher_foreground.png");
    cpSync(from(foreground), join(android, folder, "ic_launcher_foreground.png"));
    cpSync(from(background), join(android, folder, "ic_launcher_background.png"));
  }
  for (const name of ["ic_launcher.xml", "ic_launcher_round.xml"])
    writeFileSync(join(android, "mipmap-anydpi-v26", name), adaptive);
  cpSync(android, join(root, "src-tauri", "gen", "android", "app", "src", "main", "res"), {
    recursive: true,
  });
}

async function renderIcon(id) {
  const { svg, out } = await render(id, icon(id));
  cpSync(join(out, "128x128.png"), join(icons, "app", `${id}.png`));
  // The website's Settings > App icon picture shows the same set.
  cpSync(join(out, "128x128.png"), join(root, "site", "assets", "icons", `${id}.png`));
  if (id !== defaultAppIcon) return;
  cpSync(svg, join(icons, "icon.svg"));
  // The website's favicon.
  cpSync(svg, join(root, "site", "assets", "icon.svg"));
  cpSync(out, icons, { recursive: true });
  await renderAndroid();
}

try {
  // A few at a time: each one starts the Tauri command twice.
  const waiting = [...appIcons];
  const worker = async () => {
    while (waiting.length) await renderIcon(waiting.shift());
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`Rendered ${appIcons.length} app icons; ${defaultAppIcon} is the executable's.`);
