/**
 * The letter a shortcut's key stands for. A Latin layout keeps its own letters (AZERTY's A key
 * gives "q"); under any other layout (Russian, Greek, Arabic, Thai…) the key gives the Latin
 * letter at its place on the keyboard, as native Windows shortcuts and WebView2's own
 * accelerators match it. Other keys are returned lower-cased.
 */
export function shortcutKey(event: Pick<KeyboardEvent, "key" | "code">): string {
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  return /^Key[A-Z]$/.test(event.code ?? "") ? event.code.slice(3).toLowerCase() : key;
}
