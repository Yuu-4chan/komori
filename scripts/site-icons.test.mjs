import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
});
