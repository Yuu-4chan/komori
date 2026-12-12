/**
 * Writes every decimal digit of a typed number in ASCII, so a field accepts the digits an
 * interface language's keyboard types (Arabic ٣٠, Persian ۳۰, Devanagari ३०, full-width ３０).
 * Unicode's decimal digits come in runs of ten from zero, so a digit's value is its place in
 * its run.
 */
export function asciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    let code = digit.codePointAt(0)!;
    let value = 0;
    while (/\p{Nd}/u.test(String.fromCodePoint(code - 1))) {
      code -= 1;
      value += 1;
    }
    return String(value % 10);
  });
}

/**
 * A typed decimal number in ASCII: any script's digits, and the locale's decimal separator (a
 * comma in most languages) or Arabic's ٫ as the point. The locale's group separator stays, so
 * a number written with one is refused rather than misread.
 */
export function asciiDecimal(text: string, locale: string): string {
  const separator =
    new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === "decimal")
      ?.value ?? ".";
  return asciiDigits(text).replace(separator, ".").replace("\u066b", ".");
}
