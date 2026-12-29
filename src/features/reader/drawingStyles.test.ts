import { Blob as NativeBlob } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inertSvg } from "./bookImages";
import { drawingSheets, drawingStyles } from "./drawingStyles";

const page = (head: string, drawing: string) =>
  new DOMParser().parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head><body class="plate"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${drawing}</svg></body></html>`,
    "application/xhtml+xml",
  );

/** What the styles say of the drawing's first rect. */
function rect(css: string, attributes = "") {
  const document = page("", `<g><rect id="r" class="a b" ${attributes}/></g>`);
  const styles = drawingStyles(document.querySelector("svg")!, [css]);
  return Object.fromEntries(styles.get(document.querySelector("rect")!) ?? []);
}

afterEach(() => vi.unstubAllGlobals());

describe("a drawing's styles", () => {
  it("takes what the book's rules say of each part, by strength and then by order", () => {
    expect(rect(".a { fill: none; stroke: red } rect { fill: blue }")).toMatchObject({
      fill: "none",
      stroke: "red",
    });
    expect(rect(".a { fill: red } .b { fill: blue }").fill).toBe("blue");
    expect(rect("#r { fill: red } g rect.a.b { fill: blue }").fill).toBe("red");
    expect(rect("rect { opacity: 0.1 !important } #r { opacity: 0.2 }").opacity).toBe("0.1");
    expect(rect(".plate p, .plate .a { fill: red } .b { fill: blue }").fill).toBe("red");
    expect(rect("p { fill: red }")).toEqual({});
  });

  it("puts a style attribute over the rules, but not over an important one", () => {
    expect(rect("#r { fill: red }", 'style="fill: none"').fill).toBe("none");
    expect(rect("rect { opacity: 0.1 !important }", 'style="opacity: 0.2"').opacity).toBe("0.1");
  });

  it("refers only to parts of the same drawing, and skips what it cannot read", () => {
    expect(rect('.a { fill: url("#sky"); clip-path: url(https://evil/#c) }')).toEqual({
      fill: "url(#sky)",
    });
    expect(rect("rect:::bad { fill: red } .a { fill: blue }").fill).toBe("blue");
  });

  it("keeps the drawing itself shown where its page hides it", () => {
    const document = page("", "<rect/>");
    const root = document.querySelector("svg")!;
    const styles = drawingStyles(root, ["svg { display: none; fill: red } rect { display: none }"]);
    expect([...styles.get(root)!]).toEqual([["fill", "red"]]);
    expect(styles.get(document.querySelector("rect")!)!.get("display")).toBe("none");
  });

  it("lists the page's stylesheets in the order they apply", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query !== "print" }));
    const document = page(
      '<link rel="stylesheet" href="a.css"/><style>.a{}</style><style media="print">.b{}</style>' +
        '<link rel="alternate stylesheet" href="b.css"/><link rel="icon" href="c.png"/><style type="text/x">x</style>',
      "",
    );
    expect(drawingSheets(document)).toEqual([{ href: "a.css" }, { text: ".a{}" }]);
  });

  it("draws the rebuilt picture as the page does, without the styles themselves", async () => {
    vi.stubGlobal("Blob", NativeBlob);
    const document = page(
      "",
      '<rect class="a" fill="black" width="10"/><path style="stroke:#222"/>',
    );
    const root = document.querySelector("svg")!;
    const css = ".a { fill: none; stroke-width: 8px; background: url(https://evil) }";
    const blob = await inertSvg(root, async () => "", drawingStyles(root, [css]));
    const text = await blob.text();
    expect(text).toContain('fill="none"');
    expect(text).toContain('stroke-width="8px"');
    expect(text).toMatch(/<path stroke="(#222|rgb\(34, 34, 34\))"/);
    expect(text).not.toMatch(/evil|style=|class=/);
  });
});
