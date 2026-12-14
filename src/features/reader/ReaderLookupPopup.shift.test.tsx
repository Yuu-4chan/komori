import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { listDictionaries, lookupTerms } from "../dictionary/dictionaryApi";

vi.mock("../../app/platform", () => ({ isAndroid: false }));
vi.mock("../dictionary/dictionaryApi", () => ({
  lookupTerms: vi.fn(),
  lookupKanji: vi.fn(),
  listDictionaries: vi.fn(),
}));

const { ReaderLookupPopup } = await import("./ReaderLookupPopup");

vi.mocked(listDictionaries).mockResolvedValue([]);
vi.mocked(lookupTerms).mockResolvedValue({
  text: "読書",
  groups: [
    {
      expression: "読書",
      reading: "どくしょ",
      text: "読書",
      deinflection: null,
      terms: [
        {
          dictionaryId: 1,
          dictionaryTitle: "国語",
          definitionTags: "n",
          rules: "",
          score: 0,
          sequence: 1,
          termTags: "",
          tags: [],
          glossary: ["本を読むこと"],
        },
      ],
      frequencies: [],
      transcriptions: [],
      pitches: [],
    },
  ],
});

afterEach(() => {
  cleanup();
  delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
});

it("opens one child popup for repeated Shift presses over a word in a popup until it closes", async () => {
  let childId: number | undefined;
  let ids = 0;
  const onChildLookup = vi.fn(() => (childId = ++ids));
  const popup = (child: number | undefined) => (
    <AppearanceProvider store={null}>
      <ReaderLookupPopup
        childId={child}
        onChildLookup={onChildLookup}
        onSearchTerm={vi.fn()}
        query="読書"
      />
    </AppearanceProvider>
  );
  const { rerender } = render(popup(undefined));
  const gloss = await screen.findByText("本を読むこと");
  const text = [...gloss.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!;
  // The character under the pointer: 読 in the definition.
  Object.defineProperty(document, "caretPositionFromPoint", {
    configurable: true,
    value: () => ({ offsetNode: text, offset: 2 }),
  });
  const box = { left: 30, right: 50, top: 10, bottom: 30, width: 20, height: 20, x: 30, y: 10 };
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [box],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => box,
  });
  const shift = () => {
    fireEvent.keyDown(window, { key: "Shift" });
    fireEvent.keyUp(window, { key: "Shift" });
  };

  fireEvent.pointerMove(gloss, { clientX: 40, clientY: 20 });
  shift();
  expect(onChildLookup).toHaveBeenCalledTimes(1);
  rerender(popup(childId));
  shift();
  // Moving within the word without Shift, then pressing it again, opens nothing either.
  fireEvent.pointerMove(gloss, { clientX: 41, clientY: 20 });
  shift();
  expect(onChildLookup).toHaveBeenCalledTimes(1);

  // Once the child popup has closed, Shift looks the word up again.
  rerender(popup(undefined));
  shift();
  expect(onChildLookup).toHaveBeenCalledTimes(2);
});
