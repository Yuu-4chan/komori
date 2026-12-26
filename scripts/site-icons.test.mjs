import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultAppIcon } from "../src/brand/appIcons.ts";

// scripts/app-icons.mjs renders the app icons into src-tauri/icons/app and copies them to the
// website, which shows the whole set; a hand copy would fall behind a new or changed icon.
describe("website app icons", () => {
  it("are the app's own icons, every one of them", () => {
    const app = readdirSync("src-tauri/icons/app").filter((name) => name.endsWith(".png"));
    const site = readdirSync("site/assets/icons").filter((name) => name.endsWith(".png"));
    expect(site.sort()).toEqual(app.sort());
    for (const name of site)
      expect(
        readFileSync(`site/assets/icons/${name}`).equals(
          readFileSync(`src-tauri/icons/app/${name}`),
        ),
        name,
      ).toBe(true);
  });

  it("has the default one as the favicon", () => {
    const art = readFileSync(`src/brand/icons/${defaultAppIcon}.svg`, "utf8");
    expect(readFileSync("site/assets/icon.svg", "utf8")).toBe(art);
    expect(readFileSync("src-tauri/icons/icon.svg", "utf8")).toBe(art);
    for (const page of ["site/index.html", "site/docs/index.html"])
      expect(readFileSync(page, "utf8"), page).toMatch(
        new RegExp(`<link rel="icon" href="[./]*assets/icons/${defaultAppIcon}\\.png"`, "u"),
      );
  });
});
