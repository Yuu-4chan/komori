import { caretAtPoint, characterAtPoint } from "./textSelection";

let words: Intl.Segmenter | undefined;

/**
 * How far to move a finger held on the text, in CSS pixels, for Android's long press to select
 * the word it is on, or null when the press is right where it is.
 *
 * The WebView selects from the gap between characters nearest the finger, so a press on the far
 * half of a word's last character selects the word after it, which in Japanese or Chinese is most
 * presses on that half. The near half of the same character gives the word itself.
 */
export function longPressShift(
  document: Document,
  x: number,
  y: number,
): { x: number; y: number } | null {
  const character = characterAtPoint(document, x, y);
  const caret = character && caretAtPoint(document, x, y);
  if (!character || !caret || caret.node !== character.startContainer) return null;
  if (caret.offset <= character.startOffset) return null;
  words ??= new Intl.Segmenter(undefined, { granularity: "word" });
  const { data } = caret.node as Text;
  const word = words.segment(data).containing(character.startOffset);
  if (!word || word.index + word.segment.length !== caret.offset) return null;
  const box = Array.from(character.getClientRects()).find(
    ({ left, top, right, bottom }) => x >= left && x < right && y >= top && y < bottom,
  );
  if (!box) return null;
  // The character's start is at its left, its right in right-to-left text, or its top.
  const near = [
    { x: box.left + box.width / 4, y },
    { x: box.right - box.width / 4, y },
    { x, y: box.top + box.height / 4 },
  ].find((point) => {
    const start = caretAtPoint(document, point.x, point.y);
    return start?.node === caret.node && start.offset === character.startOffset;
  });
  return near ? { x: near.x - x, y: near.y - y } : null;
}
