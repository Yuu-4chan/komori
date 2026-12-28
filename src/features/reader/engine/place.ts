import type { PageAxis } from "./pageLayout";

/** How a section's pages follow one another, which its boxes are measured along. */
export interface PageFlow {
  axis: PageAxis;
  /** Whether its columns run right to left. */
  rtl: boolean;
  /** The width of the frame it is shown in. */
  width: number;
}

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** Where a box begins and ends along the pages, from the first edge of its frame. */
export function boxSpan(box: Box, flow: PageFlow): [from: number, to: number] {
  if (flow.axis === "vertical") return [box.top, box.bottom];
  if (flow.rtl) return [flow.width - box.right, flow.width - box.left];
  return [box.left, box.right];
}

/** Siblings from which the first one reaching a page is found by halving. */
const HALVED_SIBLINGS = 24;
/** Siblings before a found one that are measured too: a float can lie a page after its text. */
const CHECKED_BEFORE = 6;

const isText = (node: Node | null): node is Text =>
  node?.nodeType === Node.TEXT_NODE && !!(node as Text).data.trim();

/**
 * The first text node, in document order, that reaches past an edge. Text runs along the
 * pages, so elements whose content ends before the edge are passed over whole.
 */
function firstTextPast(root: Node, past: (box: DOMRect) => boolean): Text | undefined {
  const range = root.ownerDocument!.createRange();
  const reaches = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!isText(node)) return false;
      range.selectNodeContents(node);
      return past(range.getBoundingClientRect());
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const box = (node as Element).getBoundingClientRect();
    // An element without a box of its own, such as display: contents, may hold some.
    if (!box.width && !box.height) return !!node.firstChild;
    if (past(box)) return true;
    // Text can run on past its element's own box, as in a block of a set height.
    range.selectNodeContents(node);
    return past(range.getBoundingClientRect());
  };
  const search = (parent: Node): Text | undefined => {
    const children = parent.childNodes;
    let from = 0;
    if (children.length >= HALVED_SIBLINGS) {
      let end = children.length;
      while (from < end) {
        const middle = (from + end) >> 1;
        // Siblings that draw nothing say nothing: the next one that does decides.
        let at = middle;
        while (at < end && !draws(children[at])) at++;
        if (at === end || reaches(children[at])) end = middle;
        else from = at + 1;
      }
      from = Math.max(0, from - CHECKED_BEFORE);
    }
    for (let at = from; at < children.length; at++) {
      const child = children[at];
      if (!reaches(child)) continue;
      if (child.nodeType === Node.TEXT_NODE) return child as Text;
      const found = search(child);
      if (found) return found;
    }
    return undefined;
  };
  return search(root);
}

function draws(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return isText(node);
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const box = (node as Element).getBoundingClientRect();
  return box.width > 0 || box.height > 0;
}

function textWalker(root: Node): TreeWalker {
  return root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) =>
    isText(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  );
}

function lastText(root: Node): Text | undefined {
  const walker = textWalker(root);
  let last: Node | null = null;
  for (let node = walker.lastChild(); node; node = walker.lastChild()) last = node;
  return (last as Text | null) ?? undefined;
}

function textBefore(root: Node, node: Text): Text | undefined {
  const walker = textWalker(root);
  walker.currentNode = node;
  return (walker.previousNode() as Text | null) ?? undefined;
}

/** A text node's words, split at each space between them, as offsets into it. */
function words(node: Text): Array<[number, number]> {
  const text = node.data.trimEnd();
  const start = text.length - text.trimStart().length;
  let at = text.indexOf(" ", start);
  if (at === -1) return [[0, node.length]];
  const found: Array<[number, number]> = [[start, at]];
  while (at !== -1) {
    const from = at + 1;
    at = text.indexOf(" ", from);
    const to = at === -1 ? text.length : at;
    // Two spaces in a row hold no word between them.
    if (to > from) found.push([from, to]);
  }
  return found;
}

/** The first word a test holds for, given it holds for every word after one it holds for. */
function firstWord(node: Text, test: (box: DOMRect) => boolean) {
  const all = words(node);
  const range = node.ownerDocument.createRange();
  let low = 0;
  let high = all.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    range.setStart(node, all[middle][0]);
    range.setEnd(node, all[middle][1]);
    if (test(range.getBoundingClientRect())) high = middle;
    else low = middle + 1;
  }
  return { all, at: low };
}

export interface TextPlace {
  node: Node;
  offset: number;
}

/**
 * The start of the first word on the page between two edges of a section's frame. Where the
 * text node crossing the page's start has no word beginning on it, the node's own start.
 */
export function pageStart(body: Node, flow: PageFlow, from: number): TextPlace {
  const node = firstTextPast(body, (box) => boxSpan(box, flow)[1] > from) ?? lastText(body);
  if (!node) return { node: body, offset: 0 };
  const { all, at } = firstWord(node, (box) => boxSpan(box, flow)[0] >= from);
  return { node, offset: (all[at] ?? all[0])[0] };
}

/** The end of the last word on the page that ends at an edge of a section's frame. */
export function pageEnd(body: Node, flow: PageFlow, to: number): TextPlace {
  const span = (box: DOMRect) => boxSpan(box, flow).map(Math.round);
  let node = firstTextPast(body, (box) => span(box)[1] > to);
  if (node) {
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    if (span(range.getBoundingClientRect())[0] > to) node = textBefore(body, node) ?? node;
  } else node = lastText(body);
  if (!node) return { node: body, offset: body.childNodes.length };
  const { all, at } = firstWord(node, (box) => boxSpan(box, flow)[1] > to);
  if (at >= all.length) return { node, offset: all[all.length - 1][1] };
  const range = node.ownerDocument.createRange();
  range.setStart(node, all[at][0]);
  range.setEnd(node, all[at][1]);
  const after = boxSpan(range.getBoundingClientRect(), flow)[0] > to;
  return { node, offset: all[after && at > 0 ? at - 1 : at][1] };
}

const PREFIX = "komori-place:";

/** The elements before a node among its siblings. */
function elementsBefore(node: Node): number {
  let count = 0;
  for (let at = node.previousSibling; at; at = at.previousSibling)
    if (at.nodeType === Node.ELEMENT_NODE) count++;
  return count;
}

/**
 * A place in a section's text as a string, which finds it again in the section rendered
 * afresh: the elements that lead to it, counted among elements alone, then the characters
 * before it since the last of them, however the text there is split into nodes. It names
 * places while a book is open and is never saved.
 */
export function placeToken(body: Element, { node, offset }: TextPlace): string {
  const steps: number[] = [];
  let characters = 0;
  let parent: Node | null;
  if (node.nodeType === Node.ELEMENT_NODE) {
    parent = node;
    const child = node.childNodes[offset];
    if (child) {
      steps.unshift(elementsBefore(child));
      characters = textSince(child);
    } else {
      steps.unshift((node as Element).childElementCount);
      characters = node.lastChild ? textSince(node.lastChild, true) : 0;
    }
  } else {
    parent = node.parentNode;
    steps.unshift(elementsBefore(node));
    characters = textSince(node) + offset;
  }
  for (let at = parent; at && at !== body; at = at.parentNode) steps.unshift(elementsBefore(at));
  return `${PREFIX}${steps.join("/")}:${characters}`;
}

/** The characters between the last element before a node and the node, or its end. */
function textSince(node: Node, included = false): number {
  let count = 0;
  for (let at = included ? node : node.previousSibling; at; at = at.previousSibling) {
    if (at.nodeType === Node.ELEMENT_NODE) break;
    if (at.nodeType === Node.TEXT_NODE) count += (at as Text).length;
  }
  return count;
}

/** The place a token names in a section's body, as a collapsed range. */
export function placeRange(body: Element, token: string): Range {
  const range = body.ownerDocument.createRange();
  const [path, characters] = token.slice(PREFIX.length).split(":");
  const steps = path.split("/").map(Number);
  const gap = steps.pop() ?? 0;
  let parent: Element = body;
  for (const step of steps) {
    const next = parent.children[step];
    if (!next) throw new Error("No such place in the section");
    parent = next;
  }
  let left = Number(characters);
  let last: Text | undefined;
  for (let at = gap ? parent.children[gap - 1]?.nextSibling : parent.firstChild; at;) {
    if (at.nodeType === Node.ELEMENT_NODE) break;
    if (at.nodeType === Node.TEXT_NODE) {
      last = at as Text;
      if (left <= last.length) {
        range.setStart(last, left);
        return range;
      }
      left -= last.length;
    }
    at = at.nextSibling;
  }
  if (last) range.setStart(last, last.length);
  else {
    const before = gap ? parent.children[gap - 1] : undefined;
    if (before) range.setStartAfter(before);
    else range.setStart(parent, 0);
  }
  range.collapse(true);
  return range;
}
