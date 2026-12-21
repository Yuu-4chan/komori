import { act, render, screen } from "@testing-library/react";
import { useState, type CSSProperties } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/app", () => ({ onBackButtonPress: vi.fn(async () => ({})) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

const { MobileSheet } = await import("./MobileSheet");
const { ThemeScope } = await import("../components/ui/themeScope");

function Page({ hidden = false }: { hidden?: boolean }) {
  const [first, setFirst] = useState(false);
  const [second, setSecond] = useState(false);
  return (
    <>
      <button onClick={() => setFirst(true)} type="button">
        Open
      </button>
      <MobileSheet hidden={hidden} label="First" onClose={() => setFirst(false)} open={first}>
        <button onClick={() => setSecond(true)} type="button">
          More
        </button>
        <button onClick={() => setFirst(false)} type="button">
          Done
        </button>
      </MobileSheet>
      <MobileSheet label="Second" onClose={() => setSecond(false)} open={second}>
        <button onClick={() => setSecond(false)} type="button">
          Back
        </button>
      </MobileSheet>
    </>
  );
}

const page = () => document.body.firstElementChild as HTMLElement;
const layer = (name: string) =>
  screen.getByRole("dialog", { name, hidden: true }).parentElement as HTMLElement;

describe("MobileSheet", () => {
  it("wears the colors of the scope it opens in, such as the Reader's, and none elsewhere", () => {
    const scope = { "--accent-base": "#c6d0f5", "--surface-main": "#303446" } as CSSProperties;
    const { unmount } = render(
      <ThemeScope.Provider value={scope}>
        <MobileSheet label="Chapters" onClose={() => {}} open>
          <p>Contents</p>
        </MobileSheet>
      </ThemeScope.Provider>,
    );
    const sheet = screen.getByRole("dialog", { name: "Chapters" });
    expect(sheet).toHaveAttribute("data-theme-scope");
    expect(sheet.style.getPropertyValue("--surface-main")).toBe("#303446");
    unmount();
    render(
      <MobileSheet label="Library" onClose={() => {}} open>
        <p>Books</p>
      </MobileSheet>,
    );
    const plain = screen.getByRole("dialog", { name: "Library" });
    expect(plain).not.toHaveAttribute("data-theme-scope");
    expect(plain.style.getPropertyValue("--surface-main")).toBe("");
  });

  it("takes the focus, makes the page under it inert and gives both back as it closes", () => {
    render(<Page />);
    const open = screen.getByRole("button", { name: "Open" });
    open.focus();
    act(() => open.click());

    const sheet = screen.getByRole("dialog", { name: "First" });
    expect(document.activeElement).toBe(sheet);
    expect(page().hasAttribute("inert")).toBe(true);
    expect(layer("First").hasAttribute("inert")).toBe(false);

    act(() => screen.getByRole("button", { name: "Done" }).click());
    expect(page().hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(open);
  });

  it("keeps only the latest sheet usable, and the one under it again once that closes", () => {
    render(<Page />);
    act(() => screen.getByRole("button", { name: "Open" }).click());
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    act(() => more.click());

    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Second" }));
    expect(page().hasAttribute("inert")).toBe(true);
    expect(layer("First").hasAttribute("inert")).toBe(true);
    expect(layer("Second").hasAttribute("inert")).toBe(false);

    act(() => screen.getByRole("button", { name: "Back" }).click());
    expect(layer("First").hasAttribute("inert")).toBe(false);
    expect(page().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(more);
  });

  it("leaves the page alone while the sheet is out of sight, and what was inert before", () => {
    const { rerender } = render(<Page hidden />);
    const root = page();
    act(() => screen.getByRole("button", { name: "Open" }).click());
    expect(root.hasAttribute("inert")).toBe(false);

    rerender(<Page />);
    expect(root.hasAttribute("inert")).toBe(true);

    const other = document.createElement("div");
    other.setAttribute("inert", "");
    document.body.prepend(other);
    rerender(<Page hidden />);
    rerender(<Page />);
    act(() => screen.getByRole("button", { name: "Done" }).click());
    expect(root.hasAttribute("inert")).toBe(false);
    expect(other.hasAttribute("inert")).toBe(true);
    other.remove();
  });
});
