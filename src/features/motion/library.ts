import { motionOn, motionSettings } from "./motionSettings";

/** How long after a press or key the list it changed may still be redrawn. */
const ANSWER_MS = 1000;

interface Snapshot {
  at: number;
  href: string;
  scrollTop: number;
  cards: Map<string, DOMRect>;
}

/** The cards in view, by book and by whether they stand in a sideways row, in page order. */
function cardsInView(content: HTMLElement): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const card of content.querySelectorAll<HTMLElement>("[data-catalog-id]")) {
    const box = card.getBoundingClientRect();
    if (!box.height || box.bottom < 0 || box.top > innerHeight) continue;
    const row = card.closest(".library-carousel") ? "row" : "grid";
    found.set(`${row}:${card.dataset.catalogId}`, card);
  }
  return found;
}

/**
 * Whether a list shows other books, or its books in another order, rather than the same ones
 * redrawn: both are the keys in view, in page order.
 */
export function rearranged(before: readonly string[], after: readonly string[]): boolean {
  const kept = after.filter((key) => before.includes(key));
  return kept.length < before.length || kept.some((key, index) => key !== before[index]);
}

/**
 * Slides the Library's cards to their new places when a sort or a filter moves them. The list is
 * drawn anew each time, so the places are compared by book rather than by element.
 */
function slideCards(content: HTMLElement): () => void {
  let before: Snapshot | null = null;
  const remember = () => {
    if (!motionOn("cards")) return;
    const cards = [...cardsInView(content)].map(
      ([key, card]) => [key, card.getBoundingClientRect()] as const,
    );
    before = {
      at: performance.now(),
      href: location.href,
      scrollTop: content.scrollTop,
      cards: new Map(cards),
    };
  };
  const slide = () => {
    if (!before) return;
    // Another page or group has its own animation, and a scroll only brings more rows in.
    if (performance.now() - before.at > ANSWER_MS || before.href !== location.href) {
      before = null;
      return;
    }
    const after = cardsInView(content);
    if (!after.size || !rearranged([...before.cards.keys()], [...after.keys()])) return;
    if (Math.abs(content.scrollTop - before.scrollTop) > 1 && content.scrollTop !== 0) return;
    const { cards } = before;
    const duration = motionSettings().duration * 1.4;
    for (const [key, card] of after) {
      const from = cards.get(key);
      const to = card.getBoundingClientRect();
      const x = from ? from.left - to.left : 0;
      const y = from ? from.top - to.top : 0;
      if (from && !x && !y) continue;
      // A list may empty before its new cards come, so the places are kept until some move.
      before = null;
      card.animate(
        from ? { translate: [`${x}px ${y}px`, "0px 0px"] } : { opacity: [0, 1], scale: [0.94, 1] },
        { duration, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
    }
  };
  const observer = new MutationObserver(slide);
  observer.observe(content, { childList: true, subtree: true });
  const inputs = ["pointerdown", "click", "keydown", "input"] as const;
  for (const type of inputs) document.addEventListener(type, remember, true);
  return () => {
    observer.disconnect();
    for (const type of inputs) document.removeEventListener(type, remember, true);
  };
}

/** Covers that have shown once appear at once when their card is drawn again. */
const shownCovers = new Set<string>();

/** Fades each cover in the first time it loads. */
function fadeCovers(): () => void {
  const loaded = (event: Event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.closest(".library-book__cover")) return;
    if (shownCovers.has(image.src)) return;
    shownCovers.add(image.src);
    if (motionOn("covers"))
      image.animate(
        { opacity: [0, 1] },
        { duration: motionSettings().duration * 1.5, easing: "ease-out" },
      );
  };
  // A load does not bubble, but the document hears of it on its way down.
  document.addEventListener("load", loaded, true);
  return () => document.removeEventListener("load", loaded, true);
}

/** The Library's own animations, while `content` is the application's page. */
export function animateLibrary(content: HTMLElement): () => void {
  const stops = [slideCards(content), fadeCovers()];
  return () => stops.forEach((stop) => stop());
}
