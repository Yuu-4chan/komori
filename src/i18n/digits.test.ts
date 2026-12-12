import { describe, expect, it } from "vitest";

import { asciiDigits } from "./digits";

describe("asciiDigits", () => {
  it("writes the digits of every script in ASCII and leaves the rest", () => {
    expect(asciiDigits("0123456789")).toBe("0123456789");
    expect(asciiDigits("٣٠")).toBe("30");
    expect(asciiDigits("۱۲٫۵")).toBe("12٫5");
    expect(asciiDigits("३०")).toBe("30");
    expect(asciiDigits("３０.５")).toBe("30.5");
    expect(asciiDigits("𝟗𝟖")).toBe("98");
    expect(asciiDigits("a-1 ½")).toBe("a-1 ½");
  });
});
