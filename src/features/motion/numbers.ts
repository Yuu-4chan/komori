import { motionOn, motionSettings } from "./motionSettings";

/**
 * A text part-way to its numbers, each keeping its own separators: `1,234` at a half is `617`,
 * and `12.5` is `6.3`.
 */
export function countedText(text: string, share: number): string {
  return text.replace(/\d+(?:[.,\u00a0\u202f ]\d+)*/g, (number) => {
    const digits = number.replace(/\D/g, "");
    const value = String(Math.round(Number(digits) * share));
    const decimals = /[.,](\d{1,2})$/.exec(number)?.[1].length ?? 0;
    const shown = value.padStart(decimals + 1, "0");
    // The separators go back where they were, counted from the end.
    let result = "";
    let at = shown.length - 1;
    for (let index = number.length - 1; index >= 0 && at >= 0; index--)
      result = (/\d/.test(number[index]) ? shown[at--] : number[index]) + result;
    return result;
  });
}

/** Counts the Statistics page's tiles up as they appear, and again when a range changes them. */
export function countNumbers(content: HTMLElement): () => void {
  const running = new Map<Text, { written: string; frame: number }>();
  const shown = new WeakMap<Element, string>();

  const count = (node: Text, target: string) => {
    cancelAnimationFrame(running.get(node)?.frame ?? 0);
    const start = performance.now();
    const length = motionSettings().duration * 3;
    const write = (time: number) => {
      const state = running.get(node);
      // The page has written another text meanwhile, which starts its own count.
      if (state && state.written !== node.data) return;
      const part = Math.min(1, Math.max(0, (time - start) / length));
      const text = part < 1 ? countedText(target, 1 - (1 - part) ** 3) : target;
      node.data = text;
      if (part < 1 && node.isConnected)
        running.set(node, { written: text, frame: requestAnimationFrame(write) });
      else {
        node.data = target;
        running.delete(node);
      }
    };
    running.delete(node);
    write(start);
  };

  const look = () => {
    if (!motionOn("statistics")) return;
    for (const value of content.querySelectorAll(".statistics-metric strong")) {
      const node = value.firstChild;
      if (!(node instanceof Text) || running.get(node)?.written === node.data) continue;
      if (shown.get(value) === node.data) continue;
      shown.set(value, node.data);
      if (/[1-9]/.test(node.data)) count(node, node.data);
    }
  };
  const observer = new MutationObserver(look);
  observer.observe(content, { childList: true, characterData: true, subtree: true });
  look();
  return () => {
    observer.disconnect();
    for (const { frame } of running.values()) cancelAnimationFrame(frame);
  };
}
