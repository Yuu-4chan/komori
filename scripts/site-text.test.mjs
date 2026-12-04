import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lookupLanguages } from "../src/features/dictionary/lookupLanguage";

const interfaceLanguages = readdirSync("src/i18n/messages").filter((name) =>
  /^[a-z]{2}(?:-[A-Z]{2})?\.ts$/u.test(name),
).length;
const text = (path) => readFileSync(path, "utf8").replace(/\s+/gu, " ");

// The public pages state how many languages Komori looks up and speaks; the app decides.
describe("public text", () => {
  it("gives the app's numbers of lookup and interface languages", () => {
    expect(lookupLanguages.length).toBe(23);
    expect(interfaceLanguages).toBe(24);
    const home = text("site/index.html");
    expect(home).toContain(`${lookupLanguages.length} lookup languages`);
    expect(home).toContain(`interface in ${interfaceLanguages} languages`);
    const docs = text("site/docs/index.html");
    expect(docs).toContain(`one of ${lookupLanguages.length}:`);
    expect(docs).toContain(`available in ${interfaceLanguages} languages:`);
    expect(text("README.md")).toContain(`Lookup in ${lookupLanguages.length} languages`);
  });

  it("names Wikipedia wherever the network use is listed", () => {
    for (const path of ["docs/privacy.md", "README.md", "site/docs/index.html"])
      expect(text(path), path).toMatch(/Wikipedia/u);
    for (const path of ["docs/privacy.md", "docs/features.md", "README.md"])
      expect(text(path), path).not.toMatch(/Komori pages|which part of Komori/u);
  });
});
