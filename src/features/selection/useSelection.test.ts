import { describe, expect, it } from "vitest";

import { orderSelected } from "./useSelection";

describe("the selection's order", () => {
  it("follows what is shown, then the selected books no longer shown in Library order", () => {
    const all = ["a", "b", "c", "d", "e"];
    expect(orderSelected(["d", "b", "a"], all, new Set(["a", "c", "d", "e"]))).toEqual([
      "d",
      "a",
      "c",
      "e",
    ]);
    expect(orderSelected(["d", "b"], all, new Set())).toEqual([]);
  });

  it("orders a Library of many thousands at once", () => {
    const all = Array.from({ length: 50_000 }, (_, index) => `book-${index}`);
    const shown = all.filter((_, index) => index % 2 === 0).reverse();
    const selected = new Set([all[1]!, all[0]!, all[49_998]!]);
    // Each key is looked up once: comparing every key with every shown one would take minutes.
    expect(orderSelected(shown, all, selected)).toEqual([all[49_998], all[0], all[1]]);
  });
});
