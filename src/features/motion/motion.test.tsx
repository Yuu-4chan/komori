import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider } from "../appearance/AppearanceProvider";
import {
  normalizeAppearancePreferences,
  type AppearancePreferences,
} from "../appearance/appearancePreferences";
import { Glide, useBookGlide } from "./glide";
import { rearranged } from "./library";
import { defaultAnimations } from "./motionSettings";
import { MotionSettingsCard } from "./MotionSettingsCard";
import { countedText } from "./numbers";
import { popupOrigin } from "./popup";
import {
  animateTurn,
  isForward,
  routeMotion,
  sharedPart,
  turnOffset,
  useMotion,
} from "./transitions";

const at = (path: string) => {
  const [pathname, search] = path.split("?");
  return { pathname, search: search ? `?${search}` : "" };
};

/** Windows' "Animation effects", off or on, as the browser reports them. */
function stubReducedMotion(reduced: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: reduced,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => query);
  return (next: boolean) => {
    query.matches = next;
    for (const listener of listeners) listener();
  };
}

describe("motion settings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    Reflect.deleteProperty(document, "startViewTransition");
    document.documentElement.removeAttribute("data-motion");
  });

  it("keeps each valid saved choice and the defaults for the rest", () => {
    expect(normalizeAppearancePreferences({ animations: null })).toEqual({});
    expect(normalizeAppearancePreferences({ animations: "on" })).toEqual({});
    expect(
      normalizeAppearancePreferences({
        animations: { enabled: false, turns: "curl", books: "cover", drag: 1, duration: 5000 },
      }),
    ).toEqual({ animations: { ...defaultAnimations, enabled: false, books: "cover" } });
  });

  it("follows Windows until the reader chooses, then saves every choice", async () => {
    const switchWindows = stubReducedMotion(true);
    const saved: AppearancePreferences[] = [];
    const user = userEvent.setup();
    render(
      <AppearanceProvider
        store={{ load: async () => ({}), save: async (next) => void saved.push(next) }}
      >
        <MotionSettingsCard />
      </AppearanceProvider>,
    );
    const enable = await screen.findByRole("switch", { name: "Enable animations" });
    expect(enable).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText("Page turns")).not.toBeInTheDocument();
    act(() => switchWindows(false));
    expect(enable).toHaveAttribute("aria-checked", "true");
    act(() => switchWindows(true));
    expect(enable).toHaveAttribute("aria-checked", "false");

    await user.click(enable);
    const turns = screen.getByRole("group", { name: "Page turns" });
    await user.click(within(turns).getByRole("button", { name: "Fade" }));
    await user.click(screen.getByRole("switch", { name: "Reader popup" }));
    await user.click(screen.getByRole("button", { name: "Increase Duration" }));
    await waitFor(() =>
      expect(saved.at(-1)?.animations).toEqual({
        ...defaultAnimations,
        enabled: true,
        turns: "fade",
        popup: false,
        duration: 230,
      }),
    );
  });

  it("marks the root with what plays, and plays nothing while off", async () => {
    const switchWindows = stubReducedMotion(true);
    Object.assign(document, { startViewTransition: () => {} });
    vi.resetModules();
    const { applyAnimations, motionOn } = await import("./motionSettings");
    const root = document.documentElement;
    let stop = applyAnimations({ ...defaultAnimations, popup: false, books: "none" });
    expect(root).not.toHaveAttribute("data-motion");
    expect(motionOn("turns")).toBe(false);
    switchWindows(false);
    expect(root.dataset.motion).toBe("on drag scrolling pages covers cards statistics themes");
    expect([motionOn("turns"), motionOn("books"), motionOn("popup")]).toEqual([true, false, false]);
    stop();
    // A choice of the reader's own holds over Windows.
    stop = applyAnimations({ ...defaultAnimations, enabled: false });
    expect(root).not.toHaveAttribute("data-motion");
    switchWindows(true);
    stop();
    stop = applyAnimations({ ...defaultAnimations, enabled: true });
    expect(root).toHaveAttribute("data-motion");
    stop();
  });
});

describe("the Library's cards", () => {
  it("tells a new order or other books from the same list drawn again", () => {
    expect(rearranged(["a", "b", "c"], ["a", "b", "c"])).toBe(false);
    // More rows come in below without moving anything.
    expect(rearranged(["a", "b"], ["a", "b", "c"])).toBe(false);
    expect(rearranged(["a", "b", "c"], ["c", "b", "a"])).toBe(true);
    expect(rearranged(["a", "b", "c"], ["a", "c"])).toBe(true);
  });
});

describe("counting numbers", () => {
  it("keeps each number's separators and decimals", () => {
    expect(countedText("1,234", 0.5)).toBe("617");
    expect(countedText("12,345 read", 0.5)).toBe("6,173 read");
    expect(countedText("12.5", 0.5)).toBe("6.3");
    expect(countedText("8.1M", 0)).toBe("0.0M");
    expect(countedText("2h 30m", 0.5)).toBe("1h 15m");
    expect(countedText("1.234.567", 1)).toBe("1.234.567");
    expect(countedText("\u2014", 0.5)).toBe("\u2014");
  });
});

describe("the lookup popup", () => {
  const popup = { left: 100, top: 200, width: 400, height: 300 };
  it("grows from the side its word is on", () => {
    expect(popupOrigin({ left: 150, right: 170, top: 170, bottom: 190 }, popup)).toBe("60px 0%");
    expect(popupOrigin({ left: 520, right: 540, top: 250, bottom: 290 }, popup)).toBe("100% 70px");
    expect(popupOrigin({ left: 150, right: 170, top: 510, bottom: 530 }, popup)).toBe("60px 100%");
  });
});

describe("routes", () => {
  it("knows opening and closing a book from changing pages", () => {
    expect(routeMotion(at("/library"), at("/reader/a"))).toBe("open");
    expect(routeMotion(at("/reader/a"), at("/library"))).toBe("close");
    expect(routeMotion(at("/library"), at("/statistics"))).toBe("page");
    expect(routeMotion(at("/library"), at("/library?group=x"))).toBe("page");
    expect(routeMotion(at("/settings"), at("/settings?section=anki"))).toBeNull();
    expect(routeMotion(at("/"), at("/library"))).toBeNull();
    expect(routeMotion(at("/setup"), at("/library"))).toBeNull();
    expect(routeMotion(at("/reader/a"), at("/reader/b"))).toBeNull();
  });

  it("goes forward along the dock and into a group", () => {
    expect(isForward(at("/dictionary"), at("/library"))).toBe(true);
    expect(isForward(at("/settings"), at("/library"))).toBe(false);
    expect(isForward(at("/library"), at("/library?group=x"))).toBe(true);
    expect(isForward(at("/library?group=x"), at("/library"))).toBe(false);
  });

  it("shows each address at once where nothing animates", () => {
    const shown: string[] = [];
    let go: (path: string) => void = () => {};
    function Probe() {
      go = useNavigate();
      const { pathname } = useMotion();
      shown.push(pathname);
      return <p>{pathname}</p>;
    }
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/library"]}>
          <Probe />
        </MemoryRouter>
      </StrictMode>,
    );
    act(() => go("/statistics"));
    expect(screen.getByText("/statistics")).toBeInTheDocument();
  });
});

describe("page turns", () => {
  const metrics = (
    position: number,
    reversed = false,
    axis: "vertical" | "horizontal" = "vertical",
  ) => ({
    axis,
    reversed,
    position,
    length: 5000,
    visible: 1000,
  });

  it("brings the next page in from the side the book reads towards", () => {
    expect(turnOffset("advance", false, null, null)).toEqual({ x: 1, y: 0 });
    expect(turnOffset("advance", true, null, null)).toEqual({ x: -1, y: 0 });
    expect(turnOffset("retreat", true, null, null)).toEqual({ x: 1, y: 0 });
  });

  it("moves a scrolling book by as much as it scrolled, or a whole page past a chapter", () => {
    expect(turnOffset("advance", false, metrics(0), metrics(900))).toEqual({ x: 0, y: 0.9 });
    expect(turnOffset("retreat", false, metrics(900), metrics(400))).toEqual({ x: 0, y: -0.5 });
    expect(turnOffset("advance", false, metrics(4000), metrics(0))).toEqual({ x: 0, y: 1 });
    expect(
      turnOffset("advance", true, metrics(0, true, "horizontal"), metrics(900, true, "horizontal")),
    ).toEqual({ x: -0.9, y: 0 });
  });

  it("draws the lines both pages show once", () => {
    expect(sharedPart({ x: 0, y: 0.9 })).toBe("inset(0 0 10% 0)");
    expect(sharedPart({ x: 0, y: -0.9 })).toBe("inset(10% 0 0 0)");
    expect(sharedPart({ x: -0.9, y: 0 })).toBe("inset(0 0 0 10%)");
    expect(sharedPart({ x: 1, y: 0 })).toBe("inset(0 0% 0 0)");
  });

  it("only turns the page where the browser cannot animate it", async () => {
    const turn = vi.fn(async () => {});
    const host = document.createElement("div");
    await animateTurn({ host, direction: "advance", reversed: false, metrics: () => null }, turn);
    expect(turn).toHaveBeenCalledOnce();
    expect(host.getAttribute("style")).toBeNull();
  });
});

describe("gliding", () => {
  let frames: FrameRequestCallback[] = [];
  let now = 0;
  const frame = () => {
    now += 16;
    for (const run of frames.splice(0)) run(now);
  };
  beforeEach(() => {
    now = 0;
    frames = [];
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("scrolls exactly the distance, by whole pixels, slowing down", () => {
    const steps: number[] = [];
    const glide = new Glide((distance) => steps.push(distance) > 0);
    glide.add(100);
    glide.add(100);
    while (frames.length) frame();
    expect(steps.reduce((sum, step) => sum + step)).toBe(200);
    expect(steps.every(Number.isInteger)).toBe(true);
    expect(steps[0]).toBeGreaterThan(steps.at(-1)!);
    expect(steps.length).toBeGreaterThan(5);
  });

  it("turns back from where it is, and ends where it cannot move", () => {
    let room = true;
    const glide = new Glide(() => room);
    glide.add(300);
    frame();
    glide.add(-100);
    expect(glide.remaining).toBe(-100);
    room = false;
    frame();
    expect(glide.remaining).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it("leaves a book's scrolling as it was where nothing animates", () => {
    const book = {
      scrollBy: vi.fn(() => true),
      scrollWithin: vi.fn(() => "scrolled" as const),
      chapterEdge: vi.fn(() => false),
    };
    function Probe() {
      const glide = useBookGlide(book);
      return <button onClick={() => glide.scrollBy(100)}>scroll</button>;
    }
    render(<Probe />);
    act(() => screen.getByText("scroll").click());
    expect(book.scrollWithin).toHaveBeenCalledExactlyOnceWith(100);
    expect(frames).toHaveLength(0);
  });
});
