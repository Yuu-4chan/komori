import { describe, expect, it } from "vitest";
import cases from "./wordCountCases.json";
import {
  countUnits,
  progressUnit,
  readableText,
  readableUnits,
  scriptCounts,
} from "./readingMeasure";

// The same cases are counted natively in `src-tauri/src/epub/details.rs`, so the Library and the
// Reader give a book the same total.
const section = (body: string) =>
  new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");

describe("the Reader's word and character counts", () => {
  it.each(cases)("$body: $words words, $characters characters", ({ body, words, characters }) => {
    const document = section(body);
    expect(countUnits(readableText(document), "words")).toBe(words);
    expect(countUnits(readableText(document), "characters")).toBe(characters);
    expect(readableUnits(document, "words")).toBe(words);
    expect(readableUnits(document, "characters")).toBe(characters);
  });

  it("counts Thai, Khmer and Lao books in words a dictionary finds", () => {
    for (const text of [
      "ภาษาไทยเป็นภาษาที่ไม่มีช่องว่างระหว่างคำ",
      "ភាសាខ្មែរគឺជាភាសាផ្លូវការនៃប្រទេសកម្ពុជា",
    ]) {
      expect(progressUnit(scriptCounts(text))).toBe("words");
      expect(countUnits(text, "words")).toBeGreaterThan(5);
    }
  });

  it("counts a book that declares Chinese, Japanese or Korean in characters", () => {
    const counts = scriptCounts("ある日の暮方の事である。" + " This eBook is free.".repeat(20));
    expect(progressUnit(counts)).toBe("words");
    expect(progressUnit(counts, "en")).toBe("words");
    expect(progressUnit(counts, "ja")).toBe("characters");
    expect(progressUnit(counts, "zh-TW")).toBe("characters");
    // Tags as native code normalizes them: underscores, three-letter codes, either case.
    for (const tag of ["jpn", "ja_JP", " JA ", "zho", "chi", "kor", "zh_TW", "cmn-Hans", "yue"])
      expect(progressUnit(counts, tag), tag).toBe("characters");
    expect(progressUnit(counts, "jav")).toBe("words");
    expect(progressUnit(counts, "jpx")).toBe("words");
    expect(progressUnit(scriptCounts("Only English here."), "ko")).toBe("words");
  });

  it("counts the text before a point as the whole section counts it", () => {
    const document = section("<p>Line one<br/>line two</p><p>ภาษาไทย<b>เป็น</b>ภาษา</p>");
    const [, second] = document.querySelectorAll("p");
    const before = readableText(document, { node: second!.firstChild!, offset: 0 });
    expect(countUnits(before, "words")).toBe(4);
    expect(before).toBe("Line one\nline two\n");
  });
});
