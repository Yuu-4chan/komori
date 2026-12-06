import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { orderSelected, useSelection } from "./useSelection";

describe("the selection", () => {
  it("drops IDs that leave the list and keeps the same set when none does", () => {
    const view = renderHook(({ ids }) => useSelection(ids), { initialProps: { ids: [1, 2, 3] } });
    act(() => view.result.current.replace([1, 2]));
    const kept = view.result.current.selectedIds;
    view.rerender({ ids: [1, 2, 3, 4] });
    expect(view.result.current.selectedIds).toBe(kept);
    view.rerender({ ids: [2, 3] });
    expect([...view.result.current.selectedIds]).toEqual([2]);
    expect(view.result.current.selectedCount).toBe(1);
    expect(view.result.current.isSelected(1)).toBe(false);
    // Select all takes the list as it is now.
    act(() => view.result.current.selectAll());
    expect([...view.result.current.selectedIds]).toEqual([2, 3]);
    act(() => view.result.current.cancel());
    expect(view.result.current.selectedCount).toBe(0);
    expect(view.result.current.active).toBe(false);
  });
});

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
