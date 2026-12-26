import { describe, expect, it, vi } from "vitest";

vi.mock("../../app/platform", () => ({ isAndroid: true }));

const { defaultAsianFont, defaultWesternFont, fontPairFaces, normalizeFontChoice } =
  await import("./fontChoices");

describe("fonts on the phone", () => {
  it("names the system serif's faces in vertical text, which a generic family's metrics need", () => {
    const pair = {
      asian: defaultAsianFont,
      western: defaultWesternFont,
      downloaded: [],
      weights: { western: 400, asian: 400 },
    };
    expect(fontPairFaces(pair)).not.toContain('local("Noto Serif")');
    const face = fontPairFaces({ ...pair, vertical: true })
      .split("\n")
      .find((line) => line.includes('local("Noto Serif")'));
    expect(face).toContain('font-family: "Komori Western"');
    expect(face).toContain("ascent-override: 88%");
  });

  it("reads in the system serif, never in a font only Windows has", () => {
    expect(defaultWesternFont).toEqual({ source: "preset", id: "serif" });
    for (const id of ["georgia", "segoe-ui", "yu-mincho", "yu-gothic"])
      expect(normalizeFontChoice({ source: "preset", id }, undefined)).toBeUndefined();
    expect(normalizeFontChoice({ source: "preset", id: "inter" }, undefined)).toEqual({
      source: "preset",
      id: "inter",
    });
    expect(normalizeFontChoice({ source: "google", id: "noto-serif-jp" }, undefined)).toEqual({
      source: "google",
      id: "noto-serif-jp",
    });
  });
});
