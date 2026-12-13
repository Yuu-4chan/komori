import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ReaderRendererFactory, ReaderSelection } from "./renderer";
import { useReaderRenderer } from "./useReaderRenderer";
import { waitUntil } from "../../test/wait";

function Reader({
  factory,
  onContentDocument,
  onSelectionChanged,
}: {
  factory: ReaderRendererFactory;
  onContentDocument: (document: Document) => void;
  onSelectionChanged: (selection: ReaderSelection | null) => void;
}) {
  const { hostRef, reflowing } = useReaderRenderer(
    factory,
    onContentDocument,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    onSelectionChanged,
  );
  return <div ref={hostRef} data-reflowing={reflowing} />;
}

describe("useReaderRenderer", () => {
  it("keeps the book open when the Reader's callbacks change, and calls the latest", async () => {
    let content!: (document: Document) => void;
    let select!: (selection: ReaderSelection | null) => void;
    const mount = vi.fn(async (...args: unknown[]) => {
      content = args[3] as typeof content;
      select = args[8] as typeof select;
      return "ready" as const;
    });
    const dispose = vi.fn();
    const factory: ReaderRendererFactory = () => ({
      advancePage: vi.fn(async () => undefined),
      retreatPage: vi.fn(async () => undefined),
      mount,
      dispose,
    });
    const first = { onContentDocument: vi.fn(), onSelectionChanged: vi.fn() };
    const view = render(<Reader factory={factory} {...first} />);
    await waitUntil(() => expect(mount).toHaveBeenCalledOnce());
    // A lookup popup resized gives the Reader new callbacks.
    const second = { onContentDocument: vi.fn(), onSelectionChanged: vi.fn() };
    view.rerender(<Reader factory={factory} {...second} />);
    await new Promise((resolve) => setTimeout(resolve));
    expect(mount).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
    content(document);
    select(null);
    expect(second.onContentDocument).toHaveBeenCalledWith(document);
    expect(second.onSelectionChanged).toHaveBeenCalledWith(null);
    expect(first.onContentDocument).not.toHaveBeenCalled();
    view.unmount();
  });

  it("reports a layout the renderer starts on its own, as after a resize, as a reflow", async () => {
    let layout!: (layingOut: boolean) => void;
    const mount = vi.fn(async () => "ready" as const);
    const factory: ReaderRendererFactory = () => ({
      advancePage: vi.fn(async () => undefined),
      retreatPage: vi.fn(async () => undefined),
      mount,
      dispose: vi.fn(),
      watchLayout: (listener) => {
        layout = listener;
        return () => undefined;
      },
    });
    const view = render(
      <Reader factory={factory} onContentDocument={vi.fn()} onSelectionChanged={vi.fn()} />,
    );
    const host = view.container.firstElementChild!;
    await waitUntil(() => expect(layout).toBeDefined());
    expect(host.getAttribute("data-reflowing")).toBe("false");
    act(() => layout(true));
    expect(host.getAttribute("data-reflowing")).toBe("true");
    act(() => layout(false));
    expect(host.getAttribute("data-reflowing")).toBe("false");
    view.unmount();
  });
});
