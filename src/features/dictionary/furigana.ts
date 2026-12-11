/** A piece of a headword with the reading it takes when it is not kana itself. */
export interface FuriganaSegment {
  text: string;
  reading?: string;
}

const KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
// ヶ and ヵ are counters read か, が or こ: they take their sound from the reading as kanji do.
const COUNTER = /^[ヶヵ]$/u;
// Marks a reading may leave out, as ボーイ・スカウト is read ボーイスカウト.
const MARK = /^[・＝=]$/u;
const VOICEABLE =
  "かきくけこさしすせそたちつてとはひふへほカキクケコサシスセソタチツテトハヒフヘホ";

function hiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** The headword's characters with each iteration mark (ゝゞヽヾ) spelled as the kana it repeats. */
function spelled(characters: string[]): string[] {
  const out: string[] = [];
  characters.forEach((character, index) => {
    const before = out[index - 1] ?? "";
    if (character === "ゝ" || character === "ヽ") out.push(before || character);
    else if (character === "ゞ" || character === "ヾ")
      out.push(
        VOICEABLE.includes(before)
          ? String.fromCharCode(before.charCodeAt(0) + 1)
          : before || character,
      );
    else out.push(character);
  });
  return out;
}

/**
 * Splits a headword so each run that is not kana carries its own part of the reading, aligned on
 * the kana the headword shares with it (読み込む よみこむ → 読[よ]み込[こ]む). A headword that
 * cannot be aligned keeps the whole reading over the whole word.
 */
export function furiganaSegments(expression: string, reading: string): FuriganaSegment[] {
  const characters = Array.from(expression);
  const sounds = spelled(characters);
  if (!reading || hiragana(reading) === hiragana(sounds.join(""))) return [{ text: expression }];
  // Alignment tries each split; very long headwords keep the whole reading.
  if (expression.length > 24 || reading.length > 48) return [{ text: expression, reading }];
  type Kind = "kana" | "kanji" | "mark";
  const runs: { text: string; spelled: string; kind: Kind }[] = [];
  characters.forEach((character, index) => {
    const kind: Kind = COUNTER.test(character)
      ? "kanji"
      : MARK.test(character)
        ? "mark"
        : KANA.test(character) || sounds[index] !== character
          ? "kana"
          : "kanji";
    const last = runs[runs.length - 1];
    if (last && last.kind === kind && kind !== "mark") {
      last.text += character;
      last.spelled += sounds[index];
    } else runs.push({ text: character, spelled: sounds[index], kind });
  });
  const sound = Array.from(reading);
  // Each run's alignment from each reading position, once: a reading that does not align would
  // otherwise try every split (a crafted headword froze the popup for minutes).
  const seen = new Map<number, FuriganaSegment[] | null>();
  const match = (run: number, position: number): FuriganaSegment[] | null => {
    const key = run * (sound.length + 1) + position;
    if (!seen.has(key)) seen.set(key, align(run, position));
    return seen.get(key)!;
  };
  const align = (run: number, position: number): FuriganaSegment[] | null => {
    if (run === runs.length) return position === sound.length ? [] : null;
    const { text, spelled, kind } = runs[run];
    if (kind === "mark") {
      // The reading may spell the mark too, or leave it out.
      const kept = sound[position] === text ? match(run + 1, position + 1) : null;
      const rest = kept ?? match(run + 1, position);
      return rest && [{ text }, ...rest];
    }
    if (kind === "kana") {
      const length = Array.from(text).length;
      if (hiragana(sound.slice(position, position + length).join("")) !== hiragana(spelled))
        return null;
      const rest = match(run + 1, position + length);
      return rest && [{ text }, ...rest];
    }
    for (let end = position + 1; end <= sound.length; end++) {
      const rest = match(run + 1, end);
      if (rest) return [{ text, reading: sound.slice(position, end).join("") }, ...rest];
    }
    return null;
  };
  const segments = match(0, 0);
  if (!segments) return [{ text: expression, reading }];
  // Plain pieces side by side, as around a mark, are one.
  return segments.reduce<FuriganaSegment[]>((joined, segment) => {
    const last = joined[joined.length - 1];
    if (last && last.reading === undefined && segment.reading === undefined)
      last.text += segment.text;
    else joined.push({ ...segment });
    return joined;
  }, []);
}
