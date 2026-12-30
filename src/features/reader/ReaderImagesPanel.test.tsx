import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderImagesPanel } from "./ReaderImagesPanel";

type Item = { id: string; label: string; alt: string; section: number; minor?: true };

describe("ReaderImagesPanel list", () => {
  const picture = (id: string, minor?: true): Item => ({
    id,
    label: "Chapter 1",
    alt: id,
    section: 1,
    ...(minor && { minor }),
  });
  function Panel({ items, onOpen = () => {} }: { items: Item[]; onOpen?: () => void }) {
    const [showMinor, setShowMinor] = useState(false);
    const [listImages] = useState(() => async () => ({
      items,
      truncated: false,
      minorTruncated: true,
      failedSections: 0,
    }));
    return (
      <ReaderImagesPanel
        ready
        listImages={listImages}
        loadImage={async () => ({ url: "blob:thumb", width: 10, height: 10 })}
        releaseImage={() => {}}
        onOpen={onOpen}
        showMinor={showMinor}
        onShowMinorChange={setShowMinor}
      />
    );
  }
  const names = () =>
    screen.getAllByRole("button", { name: /^Open image/ }).map((card) => card.ariaLabel);

  it("lists the illustrations, or every image when asked", async () => {
    const onOpen = vi.fn();
    const items = [picture("Cover"), picture("Icon", true), picture("Plate")];
    render(<Panel items={items} onOpen={onOpen} />);
    expect(await screen.findByText("2 images")).toBeInTheDocument();
    expect(names()).toEqual(["Open image 1: Cover", "Open image 2: Plate"]);
    expect(screen.queryByText("Showing only the first images.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open image 2: Plate" }));
    expect(onOpen).toHaveBeenLastCalledWith([items[0], items[2]], 1, expect.anything());

    const choice = screen.getByRole("group", { name: "Images" });
    const [illustrations, all] = within(choice).getAllByRole("button");
    expect(illustrations).toHaveTextContent("Illustrations");
    expect(illustrations).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(all);
    expect(all).toHaveTextContent("All images");
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("3 images")).toBeInTheDocument();
    expect(names()).toHaveLength(3);
    expect(screen.getByText("Showing only the first images.")).toBeInTheDocument();
    fireEvent.click(illustrations);
    expect(names()).toHaveLength(2);
  });

  it("offers no choice where it would change nothing", async () => {
    const { unmount } = render(<Panel items={[picture("Cover"), picture("Plate")]} />);
    expect(await screen.findByText("2 images")).toBeInTheDocument();
    expect(screen.queryByRole("group")).toBeNull();
    unmount();
    // A book of small images alone still shows them.
    render(<Panel items={[picture("Icon", true), picture("Mark", true)]} />);
    expect(await screen.findByText("2 images")).toBeInTheDocument();
    expect(names()).toHaveLength(2);
    expect(screen.queryByRole("group")).toBeNull();
  });
});

describe("ReaderImagesPanel thumbnails", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("watches the thumbnails against the phone sheet that scrolls them", async () => {
    const roots: (Element | Document | null | undefined)[] = [];
    let report: IntersectionObserverCallback = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          roots.push(options?.root);
          report = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const loadImage = vi.fn(async () => ({ url: "blob:thumb", width: 10, height: 10 }));
    render(
      <section className="mobile-sheet">
        <ReaderImagesPanel
          ready
          listImages={async () => ({
            items: [{ id: "i1", label: "Chapter 1", alt: "Map", section: 0 }],
            truncated: false,
            failedSections: 0,
          })}
          loadImage={loadImage}
          releaseImage={() => {}}
          onOpen={() => {}}
          showMinor={false}
          onShowMinorChange={() => {}}
        />
      </section>,
    );
    await screen.findByRole("button", { name: /Open image 1/ });
    // The card's effect creates its observer after the card shows; under load that comes later.
    await waitFor(() => expect(roots).toEqual([document.querySelector(".mobile-sheet")]));
    expect(loadImage).not.toHaveBeenCalled();
    report([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(await screen.findByRole("img", { name: "Map" })).toHaveAttribute("src", "blob:thumb");
  });
});
