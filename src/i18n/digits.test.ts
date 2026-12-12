import { describe, expect, it } from "vitest";

import { asciiDecimal, asciiDigits } from "./digits";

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

  it("reads the interface language's decimal separator, or Arabic's, as the point", () => {
    expect(asciiDecimal("30,5", "pt-BR")).toBe("30.5");
    expect(asciiDecimal("30,5", "de")).toBe("30.5");
    expect(asciiDecimal("30.5", "en-US")).toBe("30.5");
    // In English the comma groups thousands: left as typed, so it is refused, not read as a point.
    expect(asciiDecimal("1,5", "en-US")).toBe("1,5");
    expect(asciiDecimal("۳۰٫۵", "ar-u-nu-latn")).toBe("30.5");
  });
});
