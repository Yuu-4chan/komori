import { describe, expect, it } from "vitest";

import mobile from "../mobile/mobile.css?raw";
import mobileReader from "../mobile/mobileReader.css?raw";
import components from "./components.css?raw";
import dictionary from "./dictionary.css?raw";
import globals from "./globals.css?raw";
import library from "./library.css?raw";
import pages from "./pages.css?raw";
import reader from "./reader.css?raw";
import shell from "./shell.css?raw";
import statistics from "./statistics.css?raw";
import animations from "./animations.css?raw";
import theme from "./theme.css?raw";
import tokens from "./tokens.css?raw";

const sheets = {
  components,
  dictionary,
  globals,
  library,
  pages,
  reader,
  shell,
  statistics,
  mobile,
  mobileReader,
};

/** Each rule's selector and declarations, ignoring comments and at-rule wrappers. */
function rules(css: string): { selector: string; body: string }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }));
}

describe("shared control finish", () => {
  it("draws a chosen segment as a raised tab only in the shared segmented control", () => {
    const raised = Object.entries(sheets).flatMap(([name, css]) =>
      rules(css)
        .filter(
          ({ selector, body }) =>
            /\[aria-pressed="true"\]|is-active|__active/.test(selector) &&
            /background:\s*var\(--surface-raised\)/.test(body),
        )
        .filter(({ selector }) => !/segmented-control/.test(selector))
        .map(({ selector }) => `${name}: ${selector}`),
    );
    expect(raised).toEqual([]);
  });

  it("draws every keyboard focus outline with the one focus ring token", () => {
    expect(tokens).toMatch(/--focus-ring:\s*2px solid var\(--accent-ink\);/);
    const outlines = Object.entries({ ...sheets, theme, animations }).flatMap(([name, css]) =>
      rules(css)
        .filter(({ selector }) => /:focus-visible|:focus-within/.test(selector))
        .flatMap(({ selector, body }) =>
          [...body.matchAll(/(?:^|;|\s)outline:\s*([^;]+);/g)].map((match) => ({
            where: `${name}: ${selector}`,
            value: match[1].trim(),
          })),
        ),
    );
    expect(outlines.length).toBeGreaterThan(20);
    // Keyboard focus is never hidden, nor shown by a tint alone.
    expect(outlines.filter(({ value }) => value !== "var(--focus-ring)")).toEqual([]);
  });

  it("drops a focused element's outline only where focus still shows", () => {
    const all = Object.entries({ ...sheets, theme, animations }).flatMap(([name, css]) =>
      rules(css).map((rule) => ({ ...rule, name })),
    );
    const ringed = (selector: string) =>
      all.some(
        (rule) =>
          rule.selector.split(",").some((part) => part.trim() === selector) &&
          /outline:\s*var\(--focus-ring\)|box-shadow:\s*0 0 0 [\d.]+(px|rem)\b/.test(rule.body),
      );
    // Containers that take focus from code only: a dialog's sheet as it opens, a page section a
    // link jumps to.
    const byCode = /\[tabindex="-1"\]|^\.mobile-sheet$/;
    const hidden = all.flatMap(({ name, selector, body }) =>
      /(?:^|;|\s)outline:\s*(0|none)\s*(;|$)/.test(body)
        ? selector
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.endsWith(":focus"))
            .filter((part) => {
              const element = part.replace(/:focus$/, "");
              if (byCode.test(element) || ringed(`${element}:focus-visible`)) return false;
              // An input inside a box that shows the focus for it.
              const box = element.replace(/\s+input$/, "");
              return box === element || !ringed(`${box}:focus-within`);
            })
            .map((part) => `${name}: ${part}`)
        : [],
    );
    expect(hidden).toEqual([]);
  });

  it("rings every focused text field, or shows focus on the box that hides its input's ring", () => {
    const ring = rules(globals).find(({ body }) => /outline:\s*var\(--focus-ring\)/.test(body));
    expect(ring?.selector).toMatch(/^:where\([^)]*\btextarea\b[^)]*\):focus-visible$/);
    // A box drops its input's outline only when the box itself shows focus: a halo or the ring.
    for (const [name, css] of Object.entries(sheets)) {
      const all = rules(css);
      for (const { selector } of all.filter(
        ({ selector, body }) => /\binput$/.test(selector) && /outline:\s*(0|none)\b/.test(body),
      )) {
        const box = selector.replace(/\s+input$/, "");
        const focused = all.find((rule) => rule.selector === `${box}:focus-within`);
        expect(focused?.body, `${name}: ${box}`).toMatch(
          /box-shadow:\s*0 0 0 [\d.]+(px|rem)\b|outline:\s*var\(--focus-ring\)/,
        );
      }
    }
  });

  it("keeps every scrolling surface on the application's thumb instead of system scrollbars", () => {
    // Standard scrollbar-width/-color switch Chromium back to its arrowed system scrollbar and
    // disable the shared ::-webkit-scrollbar styles; only hidden carousels may opt out.
    const overrides = Object.entries(sheets).flatMap(([name, css]) =>
      [...css.matchAll(/scrollbar-(width|color):\s*([^;]+);/g)]
        .filter((match) => !(match[1] === "width" && match[2].trim() === "none"))
        .map((match) => `${name}: ${match[0]}`),
    );
    expect(overrides).toEqual([]);
    expect(globals).toMatch(/::-webkit-scrollbar-thumb\s*\{/);
  });

  it("ends the phone Library's grid at its last row: the gap is the grid's row-gap, not a row's padding", () => {
    const library = rules(mobile).filter(({ selector }) => selector.includes("mobile-library__"));
    const rows = library.filter(({ selector }) => selector.includes("mobile-library__row"));
    expect(rows.length).toBeGreaterThan(0);
    for (const { selector, body } of rows)
      expect(body, selector).not.toMatch(/padding(-bottom)?\s*:/);
    for (const { selector, body } of library)
      expect(body, selector).not.toMatch(/margin[^:]*:[^;]*-/);
    const grid = library.find(({ selector }) => selector === ".mobile-library__grid");
    expect(grid?.body).toMatch(/row-gap:\s*1\.125rem/);
  });

  it("draws no scroll bars on the phone, whose WebView ignores scrollbar-width", () => {
    const bar = rules(mobile).find(({ selector }) => selector === "::-webkit-scrollbar");
    expect(bar?.body).toMatch(/display:\s*none;/);
  });
});

describe("design tokens", () => {
  /** Every declaration of a property, with where it is. */
  const declarations = (property: RegExp) =>
    Object.entries(sheets).flatMap(([name, css]) =>
      rules(css).flatMap(({ selector, body }) =>
        [...body.matchAll(new RegExp(`(?:^|;|\\s)(${property.source}):\\s*([^;]+);`, "g"))].map(
          (match) => ({ sheet: name, where: `${name}: ${selector}`, value: match[2].trim() }),
        ),
      ),
    );
  // The base values, not the wide-window ones the 1800 px breakpoint sets.
  const base = tokens.slice(
    tokens.indexOf(":root {"),
    tokens.indexOf("@media (min-width: 1800px)"),
  );
  const tokenValues = (prefix: string) =>
    new Map(
      [...base.matchAll(new RegExp(`(--${prefix}[\\w-]*):\\s*([\\d.]+(?:rem|px));`, "g"))].map(
        (match) => [match[2], match[1]],
      ),
    );
  const px = (value: string) =>
    value.endsWith("rem") ? `${Number.parseFloat(value) * 16}px` : value;

  it("uses the token where a literal font size or radius has a token's value", () => {
    const sizes = tokenValues("font-size-");
    const radii = tokenValues("radius-");
    for (const [value, name] of radii) radii.set(px(value), name);
    const literal = /^[\d.]+(?:rem|px)$/;
    const same = [
      // The phone keeps its own fixed scale; the desktop's sizes grow on wide windows.
      ...declarations(/font-size/).filter(
        ({ sheet, value }) =>
          !sheet.startsWith("mobile") && literal.test(value) && sizes.has(value),
      ),
      ...declarations(/border-radius/).filter(
        ({ value }) => literal.test(value) && radii.has(value),
      ),
    ];
    expect(same).toEqual([]);
  });

  it("colours every single-meaning state from the theme: no fixed green, gold, violet or red", () => {
    // Progress, completion, warnings, Remove and Delete and errors take the accent's tokens.
    const fixedTokens =
      /--(?:danger|danger-ink|warning|progress-fill|stat-(?:green|green-ink|gold|violet|pink|teal|blue))\b/;
    const found = Object.entries(sheets).flatMap(([name, css]) =>
      rules(css)
        .filter(({ body }) => fixedTokens.test(body))
        .map(({ selector }) => `${name}: ${selector}`),
    );
    expect(found).toEqual([]);
    expect(tokens).not.toMatch(fixedTokens);
    for (const selector of [".button--danger", ".button--secondary.button--remove"]) {
      const body =
        rules(components).find((rule) => rule.selector.split(/,\s*/).includes(selector))?.body ??
        "";
      expect(body, selector).toMatch(/var\(--(?:text-on-accent|accent-ink)\)/);
    }
  });

  it("marks a state in a readable accent token, never the decorative accent itself", () => {
    const decorative = Object.entries(sheets).flatMap(([name, css]) =>
      rules(css).flatMap(({ selector, body }) =>
        [...body.matchAll(/(?:^|;|\s)([\w-]+):\s*(?:[^;]*\s)?var\(--accent-base\);/g)]
          .filter((match) => !match[1].startsWith("--"))
          .map((match) => `${name}: ${selector} { ${match[1]} }`),
      ),
    );
    expect(decorative).toEqual([]);
  });

  it("draws text on the accent action in the on-accent colour", () => {
    const literal = Object.entries(sheets).flatMap(([name, css]) =>
      rules(css)
        .filter(
          ({ body }) =>
            /background:\s*var\(--accent-action\)/.test(body) && /(?:^|[;\s])color:\s*#/.test(body),
        )
        .map(({ selector }) => `${name}: ${selector}`),
    );
    expect(literal).toEqual([]);
  });

  // Sizes, radii, shadows and colours still written out, per sheet. Lower a number when a literal
  // gives way to a token; never raise one: a new size or colour belongs in tokens.css.
  const ceilings: Record<string, Record<string, number>> = {
    // The Reader's sidebar and popup are drawn in px; the phone keeps its own fixed scale.
    fontSize: { dictionary: 3, reader: 41, shell: 1, statistics: 3, mobile: 72, mobileReader: 25 },
    radius: {
      components: 2,
      library: 3,
      pages: 1,
      reader: 9,
      shell: 2,
      statistics: 3,
      mobile: 20,
      mobileReader: 5,
    },
    shadow: {
      components: 2,
      dictionary: 2,
      globals: 1,
      library: 6,
      pages: 2,
      reader: 7,
      statistics: 1,
      mobile: 3,
      mobileReader: 1,
    },
    // Over covers, images and the Windows close button, which keep fixed colours.
    color: { components: 3, library: 5, reader: 14, shell: 2, mobile: 1, mobileReader: 1 },
  };
  const counts = {
    fontSize: declarations(/font-size/).filter(({ value }) => /^[\d.]+(?:rem|px|em)$/.test(value)),
    radius: declarations(/border-radius/).filter(({ value }) => /^[\d.]+(?:rem|px)/.test(value)),
    shadow: declarations(/box-shadow/).filter(({ value }) => /rgba?\(|#[\da-f]{3}/i.test(value)),
    color: declarations(/color|background|background-color|border-color/).filter(({ value }) =>
      /^(#[\da-f]{3,8}|rgba?\([^)]*\))$/i.test(value),
    ),
  };

  it("adds no new literal size, radius, shadow or colour where tokens exist", () => {
    const over = Object.entries(counts).flatMap(([kind, found]) =>
      Object.keys(sheets)
        .map((sheet) => ({
          kind,
          sheet,
          count: found.filter((entry) => entry.sheet === sheet).length,
          ceiling: ceilings[kind]![sheet] ?? 0,
        }))
        .filter(({ count, ceiling }) => count > ceiling),
    );
    expect(over).toEqual([]);
  });
});

describe("disabled controls", () => {
  const all = Object.values(sheets).flatMap(rules);

  it("dims every disabled control, selects included, and lights no hover border on one", () => {
    const dimmed = all.find(
      ({ selector, body }) =>
        selector.startsWith(":where(") && /:disabled/.test(selector) && /opacity:/.test(body),
    );
    expect(dimmed?.selector.split(/[(),\s]+/)).toContain("select");
    expect(dimmed?.body).toMatch(/cursor:\s*not-allowed;/);
    const hovers = all
      .filter(({ selector }) =>
        /\.(select-control select|text-field__input|color-field__hex)[^,\s]*:hover/.test(selector),
      )
      .flatMap(({ selector }) => selector.split(/,\s*/));
    expect(hovers.length).toBeGreaterThanOrEqual(3);
    expect(hovers.filter((selector) => !selector.includes(":not(:disabled)"))).toEqual([]);
  });

  it("dims every disabled desktop control by the one token, and lights no hover on a disabled switch", () => {
    // The phone's sheets keep their own touch-screen finish.
    const desktop = Object.entries(sheets)
      .filter(([name]) => !name.startsWith("mobile"))
      .flatMap(([, css]) => rules(css));
    const disabledOpacities = desktop
      .filter(({ selector }) => /:disabled|\[aria-disabled="true"\]/.test(selector))
      .flatMap(({ selector, body }) =>
        [...body.matchAll(/(?:^|;|\s)opacity:\s*([^;]+);/g)].map((match) => [selector, match[1]]),
      )
      // A saved Anki action stays at full strength: it is done, not unavailable.
      .filter(([, value]) => value !== "var(--opacity-disabled)" && value !== "1");
    expect(disabledOpacities).toEqual([]);
    const switchHovers = all
      .flatMap(({ selector }) => selector.split(/,\s*/))
      .filter((selector) => /\.toggle-setting[^\s]*:hover/.test(selector));
    expect(switchHovers.length).toBeGreaterThanOrEqual(2);
    expect(
      switchHovers.filter((selector) => !selector.includes(':not([aria-disabled="true"])')),
    ).toEqual([]);
  });
});

describe("mirrored interface", () => {
  /** A value's top-level parts: `0 calc(1px + 2px)` is two. */
  const parts = (value: string) => {
    const found: string[] = [];
    let depth = 0;
    let current = "";
    for (const char of value.trim()) {
      depth += char === "(" ? 1 : char === ")" ? -1 : 0;
      if (/\s/.test(char) && depth === 0) {
        if (current) found.push(current);
        current = "";
      } else current += char;
    }
    if (current) found.push(current);
    return found;
  };
  // Sides that are physical by nature: the device's safe areas, the Reader's own scrollbar at
  // the window's edge, and Japanese pitch marks, which run left to right in either interface.
  const physical = /safe-area-|stable-area-/;
  const allowed = /reader-scrollbar|pitch-kana/;

  it("sets no left or right side outside right-to-left rules, except centring and both sides alike", () => {
    const found = Object.entries(sheets).flatMap(([name, css]) =>
      rules(css)
        .filter(({ selector }) => !/dir=|:dir\(/.test(selector) && !allowed.test(selector))
        .flatMap(({ selector, body }) => {
          const declarations = body
            .split(";")
            .map((each) => each.split(/:(.*)/s).map((part) => part.trim()))
            .filter(([property]) => property);
          const value = (property: string) => declarations.find(([each]) => each === property)?.[1];
          return declarations
            .filter(([property, raw = ""]) => {
              if (physical.test(raw)) return false;
              if (/^(margin|padding|border)-(left|right)/.test(property)) return true;
              if (/^border-(top|bottom)-(left|right)-radius$/.test(property)) return true;
              if (/^(text-align|float|clear)$/.test(property)) return /\b(left|right)\b/.test(raw);
              if (property === "left" || property === "right")
                return !/^(calc\()?50%/.test(raw) && value("left") !== value("right");
              if (/^(padding|margin|border-width|inset)$/.test(property)) {
                const [, right, , left] = parts(raw);
                return left !== undefined && left !== right;
              }
              if (property === "border-radius" && !raw.includes("/")) {
                const [a, b = a, c = a, d = b] = parts(raw);
                return a !== b || c !== d;
              }
              return false;
            })
            .map(([property, raw]) => `${name}: ${selector} { ${property}: ${raw} }`);
        }),
    );
    expect(found).toEqual([]);
  });
});

describe("native text selection", () => {
  it("selects nothing on the interface by dragging, and keeps copyable content selectable", () => {
    const declared = (value: string) =>
      Object.values(sheets).flatMap((css) =>
        rules(css)
          .filter(({ body }) => body.match(/(?:^|;|\s)user-select:\s*([a-z]+);/)?.[1] === value)
          .flatMap(({ selector }) => selector.split(",").map((part) => part.trim())),
      );
    expect(declared("none")).toContain("body");
    expect(declared("text")).toEqual(
      expect.arrayContaining([
        "input",
        "textarea",
        ".lookup-entry",
        ".reader-note-passage",
        ".reader-sidebar__book--open",
        ".library-folders strong",
        '[role="alert"]',
      ]),
    );
  });
});

describe("programmatic focus", () => {
  it("frames no container focused only by code, and rings the image viewer's pan area", () => {
    const all = Object.values(sheets).flatMap(rules);
    const reset = all.find(
      ({ selector, body }) =>
        selector.includes('[tabindex="-1"]:focus') && /outline:\s*none;/.test(body),
    );
    expect(reset?.selector).toMatch(/main/);
    expect(
      all.find(({ selector }) => selector === ".reader-image-viewer__art:focus-visible")?.body,
    ).toMatch(/outline:\s*var\(--focus-ring\);/);
  });
});

describe("typed text", () => {
  it("draws what the reader types in a muted field in the primary text colour, not the placeholder's", () => {
    const all = Object.values(sheets).flatMap(rules);
    const muted = all
      .filter(
        ({ selector, body }) =>
          /^\.[\w-]+$/.test(selector) && /(?:^|[;\s])color:\s*var\(--text-muted\);/.test(body),
      )
      .map(({ selector }) => selector);
    const fields = all.filter(({ selector }) =>
      muted.some((container) => selector === `${container} input`),
    );
    expect(fields.map(({ selector }) => selector)).toEqual(
      expect.arrayContaining([".dictionary-search input", ".book-search input"]),
    );
    expect(
      fields
        .filter(({ body }) => !/(?:^|[;\s])color:\s*var\(--text-primary\);/.test(body))
        .map(({ selector }) => selector),
    ).toEqual([]);
  });
});

describe("grouped settings rows", () => {
  const all = Object.values(sheets).flatMap(rules);
  // A rule's declarations for one selector, alone or in a selector list.
  const body = (selector: string) =>
    all
      .filter((rule) => rule.selector.split(/,\s*/).includes(selector))
      .map((rule) => rule.body)
      .join("");

  it("draws a list of settings rows as one box divided by hairlines, not a card per row", () => {
    expect(body(".settings-rows")).toMatch(/border:\s*1px solid var\(--border-soft\);/);
    expect(body(".settings-rows > li + li")).toMatch(
      /border-top:\s*1px solid var\(--border-soft\);/,
    );
    expect(body(".settings-rows li")).not.toMatch(/border/);
    expect(body(".settings-source-row")).not.toMatch(/border:/);
    expect(body(".settings-source-row + .settings-source-row")).toMatch(/border-top:/);
  });

  it("leaves a row's buttons their standard label size", () => {
    expect(
      all
        .filter(({ selector }) => /\.settings-rows span(?![\w-])/.test(selector))
        .map((r) => r.selector),
    ).toEqual([]);
  });

  it("lowers a row's controls to the row height, and lays a font out like any other row", () => {
    expect(tokens).toMatch(/--control-height-row:\s*2\.25rem;/);
    expect(body(".settings-list > .settings-field")).toMatch(
      /--control-height:\s*var\(--control-height-row\);/,
    );
    const placed = all.find(({ selector }) =>
      /^\.settings-list\s*>\s*\.settings-field\s*:is\([^)]*\.font-picker__controls/.test(selector),
    );
    expect(placed?.body).toMatch(
      /position:\s*absolute;[^]*width:\s*var\(--settings-control-width\);/,
    );
    expect(body(".settings-list > .settings-field > .reader-font-field")).toMatch(
      /display:\s*contents;/,
    );
    expect(body(".settings-list > .settings-field .font-picker__controls > .icon-button")).toMatch(
      /height:\s*var\(--control-height\);/,
    );
  });

  it("puts Save on the right like every other action, and draws no box inside a kanji result", () => {
    expect(body(".anki-save-bar")).toMatch(/justify-items:\s*end;/);
    expect(body(".dictionary-sheet > .dictionary-kanji-card")).not.toMatch(/background:\s*var/);
  });
});

describe("application frame", () => {
  it("keeps the scrollbar's width on every page and scrolls content under a surface", () => {
    const body = (selector: string) =>
      rules(shell).find((rule) => rule.selector === selector)?.body;
    expect(body(".app-shell__content")).toMatch(/scrollbar-gutter:\s*stable;/);
    expect(body(".app-topbar--floating")).toMatch(
      /background:\s*color-mix\(in srgb, var\(--surface-main\)/,
    );
    expect(body(".app-shell__content::-webkit-scrollbar-track:vertical")).toMatch(
      /margin-top:\s*var\(--topbar-height\);/,
    );
  });

  it("centers an empty Library's top bar buttons without the search's reserved width", () => {
    const empty = rules(shell).find((rule) => rule.selector === ".app-topbar__search:empty");
    expect(empty?.body).toMatch(/display:\s*none;/);
  });
});

describe("the Library's selection bar", () => {
  it("wraps inside the window rather than running Remove and Done past its edge", () => {
    const bar = rules(library).find(({ selector }) => selector === ".library-selection-bar");
    expect(bar?.body).toMatch(/flex-wrap:\s*wrap;/);
    expect(bar?.body).toMatch(/max-width:\s*calc\(100vw - 2rem\);/);
  });
});

describe("Statistics' language legend", () => {
  it("puts a row's value under its name in a narrow legend, rather than cutting the name", () => {
    expect(
      rules(statistics).find((r) => r.selector === ".language-breakdown__legend")?.body,
    ).toMatch(/container-type:\s*inline-size;/);
    const narrow =
      /@container \(max-width: [\d.]+rem\) \{([\s\S]*?)\n\}/.exec(statistics)?.[1] ?? "";
    expect(narrow).toMatch(
      /\.language-row\s*\{[^}]*grid-template-columns:\s*0\.55rem minmax\(0, 1fr\);/,
    );
    expect(narrow).toMatch(/\.language-row > span:last-child\s*\{[^}]*grid-column:\s*2;/);
  });
});

describe("the mirrored interface", () => {
  it("points a closed disclosure's chevron left in Arabic", () => {
    const rule = rules(tokens).find(
      ({ selector }) =>
        selector.startsWith(':root[dir="rtl"]') && /lookup-source__caret/.test(selector),
    );
    expect(rule?.selector).toMatch(/settings-disclosure:not\(\[open\]\)/);
    expect(rule?.body).toMatch(/transform:\s*rotate\(90deg\);/);
  });
});

describe("CJK characters", () => {
  it("draws the character explorer's tiles in the lookup font, which follows each tile's language", () => {
    const tile = rules(statistics).find(({ selector }) => selector === ".character-tile strong");
    expect(tile?.body).toMatch(/font-family:\s*var\(--font-lookup\);/);
    expect(tokens).toMatch(/\[lang\|="zh"\]\s*\{\s*--font-lookup:/);
  });
});

describe("Statistics tiles", () => {
  it("wraps a tile's hint to a second line rather than cutting it to one", () => {
    const hint = rules(statistics).find(({ selector }) => selector === ".statistics-metric small");
    expect(hint?.body).not.toMatch(/white-space:\s*nowrap/);
    expect(hint?.body).toMatch(/-webkit-line-clamp:\s*2;/);
  });
});

describe("custom properties", () => {
  // Every style sheet, including ones this file does not list above.
  const everySheet = import.meta.glob<string>("../**/*.css", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  // Set from script, on the element or an ancestor, rather than in a sheet.
  const fromScript = new Set([
    "--border-subtle",
    "--chart-at",
    "--contents-depth",
    "--keyboard-inset",
    "--popup-font",
    "--preview-accent",
    "--preview-background",
    "--preview-card",
    "--preview-muted",
    "--preview-surface",
    "--preview-text",
    "--pull-down",
    "--pull-shown",
    "--pull-turn",
    "--reader-scroll-along",
    "--reader-scroll-thumb",
    "--swatch-color",
  ]);

  it("uses only properties a sheet or script defines where a var() has no fallback", () => {
    const clean = Object.values(everySheet).map((css) => css.replace(/\/\*[\s\S]*?\*\//g, ""));
    const defined = new Set(
      clean.flatMap((css) => [...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])),
    );
    const undefinedUses = clean
      .flatMap((css) => [...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]!))
      .filter((name) => !defined.has(name) && !fromScript.has(name));
    expect([...new Set(undefinedUses)]).toEqual([]);
  });
});

describe("the phone's lookup popup", () => {
  it("is styled for the phone in the Reader too, which is outside the phone's shell", () => {
    const popupRules = rules(mobileReader).filter(({ selector }) =>
      /\.(reader-lookup|lookup-entry__actions)\b/.test(selector),
    );
    expect(popupRules.length).toBeGreaterThan(0);
    for (const { selector } of popupRules)
      expect(selector, selector).toMatch(/:is\(\.mobile-shell, \.reader-shell--mobile\)/);
  });
});

describe("the phone's touch targets", () => {
  const phone = [...rules(mobile), ...rules(mobileReader)];
  const rem = (value: string) =>
    [...value.matchAll(/(-?[\d.]+)(rem|px)/g)].reduce(
      (sum, [, number, unit]) => sum + Number(number) / (unit === "px" ? 16 : 1),
      0,
    );
  /** A selector list's selectors, split at its own commas, not those inside `:is()`. */
  const selectors = (list: string) => {
    const parts = [""];
    let depth = 0;
    for (const char of list) {
      depth += char === "(" ? 1 : char === ")" ? -1 : 0;
      if (char === "," && depth === 0) parts.push("");
      else parts[parts.length - 1] += char;
    }
    return parts.map((part) => part.trim().replace(/\s+/g, " "));
  };
  /** The drawn height a rule gives, in rem: `calc(a - b)` counts as a − b. */
  const height = (body: string) => {
    const value = /(?:^|[;\s])(?:min-)?height:\s*([^;]+);/.exec(body)?.[1];
    if (!value) return null;
    const calc = /calc\(\s*([\d.]+rem)\s*-\s*([\d.]+px)\s*\)/.exec(value);
    return calc ? rem(calc[1]!) - rem(calc[2]!) : rem(value);
  };
  // What each enlarged control's hit area adds above and below.
  const hitAreas = new Map<string, number>();
  for (const { selector, body } of phone) {
    const inset = /inset:\s*(-[\d.]+rem)/.exec(body)?.[1];
    if (!inset || !/content:\s*""/.test(body)) continue;
    for (const part of selectors(selector))
      if (part.endsWith("::after")) hitAreas.set(part.replace(/::after$/, ""), -rem(inset));
  }
  const controls =
    /(\.button|\.icon-button|\.anki-action|\.dictionary-audio-button|source-chip|__close|__action|__copy|__clear|__filter|__badge|__session|__nav|\.mobile-choice)(\.[\w-]+)?$/;

  it("gives every control drawn smaller than the phone's a touch of its size", () => {
    const small = phone.flatMap(({ selector, body }) =>
      selectors(selector)
        .filter((part) => controls.test(part))
        .map((part) => ({ part, drawn: height(body) }))
        .filter(({ drawn }) => drawn !== null && drawn < 2.75),
    );
    expect(small.length).toBeGreaterThan(0);
    const short = small.filter(
      ({ part, drawn }) => drawn! + 2 * (hitAreas.get(part) ?? 0) < 2.75 - 0.001,
    );
    expect(short).toEqual([]);
  });
});

describe("book text in the mirrored interface", () => {
  it("lets the Reader's book title, author, chapter and image captions take their own direction", () => {
    const rule = tokens.slice(
      tokens.indexOf("/* Imported text"),
      tokens.indexOf("unicode-bidi: plaintext"),
    );
    for (const name of [
      "reader-sidebar__book",
      "reader-sidebar__series",
      "reader-sidebar__status-chapter",
      "reader-image-card__meta",
      "reader-image-viewer__meta",
    ])
      expect(rule).toContain(`.${name},`);
    // The sidebar's hidden panel name is interface text.
    expect(rule).not.toContain(".reader-sidebar__title");
  });
});

it("sets search excerpts in the interface or lookup font, never a fixed Japanese one", () => {
  const excerpt = reader.slice(reader.indexOf(".reader-search-result p {"));
  expect(excerpt.slice(0, excerpt.indexOf("}"))).toContain("font-family: var(--font-interface)");
  expect(reader).not.toMatch(/reader-search-result[^{]*\{[^}]*Yu Mincho/);
});

it("keeps search results inside their panel however long a chapter's title is", () => {
  for (const selector of [".reader-search-panel {", ".reader-search-results {"]) {
    const rule = reader.slice(reader.indexOf(selector));
    expect(rule.slice(0, rule.indexOf("}"))).toContain("grid-template-columns: minmax(0, 1fr)");
  }
});

it("gives the Reader's font fields the selects' pop-up button look and its swatch names room", () => {
  const rule = (selector: string) => {
    const start = reader.lastIndexOf(`${selector} {`);
    return reader.slice(start, reader.indexOf("}", start));
  };
  expect(rule(".font-picker__input-control")).toContain("box-shadow: var(--shadow-xs)");
  expect(rule(".font-picker__input-control:hover")).toContain("border-color: var(--border-accent)");
  expect(rule(".font-picker__input-control:focus-within")).toContain("outline-offset: 1px");
  expect(rule(".reader-theme-swatch small")).toContain("line-clamp: 2");
  expect(rule(".reader-theme-swatch small")).toContain("font-size: var(--font-size-1)");
});

it("keeps a long label inside its Reader Appearance segment", () => {
  const start = reader.indexOf(".reader-appearance-rows .segmented-control button {");
  const rule = reader.slice(start, reader.indexOf("}", start));
  expect(rule).toContain("min-width: 0");
  expect(rule).toContain("white-space: normal");
  expect(rule).toContain("overflow-wrap: anywhere");
});

describe("the phone's selection ring", () => {
  it("draws a selected cover's ring whole in a row that scrolls sideways", () => {
    const body = (selector: string) =>
      rules(mobile).find((rule) => rule.selector === selector)?.body ?? "";
    const ring = body(".mobile-tile.is-selected .library-book__cover");
    expect(ring).toMatch(/outline:\s*var\(--mobile-ring\) solid/);
    expect(ring).toMatch(/outline-offset:\s*var\(--mobile-ring-offset\);/);
    expect(mobile).toMatch(
      /--mobile-ring-room:\s*calc\(var\(--mobile-ring\) \+ var\(--mobile-ring-offset\)\);/,
    );
    // Scrolling sideways clips the track on every side: it leaves the ring's room at its start,
    // top and bottom, and its negative margins keep the covers where they were.
    const track = body(".mobile-carousel__track");
    for (const side of ["padding-block", "padding-inline-start"])
      expect(track).toMatch(new RegExp(`${side}:\\s*var\\(--mobile-ring-room\\);`));
    for (const side of ["margin-block", "margin-inline-start"])
      expect(track).toMatch(
        new RegExp(`${side}:\\s*calc\\(-1 \\* var\\(--mobile-ring-room\\)\\);`),
      );
    expect(track).toMatch(/scroll-padding-inline:\s*var\(--mobile-ring-room\) 0;/);
  });
});
