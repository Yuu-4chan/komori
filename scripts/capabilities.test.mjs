import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Window } from "@tauri-apps/api/window";
import { describe, expect, it } from "vitest";

// The main window is granted only the Tauri permissions its own calls need (review A-7): a
// new call fails here until its permission is added, and a permission no call needs is removed.
const capability = JSON.parse(readFileSync("src-tauri/capabilities/default.json", "utf8"));

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

function needed() {
  const needs = new Set();
  const windowMethods = Object.getOwnPropertyNames(Window.prototype).filter(
    (name) => name !== "constructor",
  );
  for (const path of sources("src")) {
    const text = readFileSync(path, "utf8");
    for (const [, names, module] of text.matchAll(
      /import\s*\{([^}]*)\}\s*from\s*"@tauri-apps\/api\/([a-z-]+)"/g,
    )) {
      for (const name of names.split(",").map((part) => part.trim().split(/\s+as\s+/)[0])) {
        if (!name || name.startsWith("type ")) continue;
        const key = `${module}.${name}`;
        if (key === "core.invoke" || key === "core.isTauri" || key === "window.getCurrentWindow")
          continue;
        if (key === "event.listen") {
          needs.add("core:event:allow-listen").add("core:event:allow-unlisten");
        } else if (key === "app.onBackButtonPress") {
          needs.add("core:app:allow-register-listener").add("core:app:allow-remove-listener");
        } else throw new Error(`${path}: no permission is known for ${key}; add it here`);
      }
    }
    if (text.includes('from "@tauri-apps/api/window"'))
      for (const method of windowMethods)
        if (text.includes(`.${method}(`)) {
          if (
            /^on[A-Z]/.test(method) &&
            method !== "onCloseRequested" &&
            method !== "onDragDropEvent"
          )
            needs.add("core:event:allow-listen").add("core:event:allow-unlisten");
          else if (/^on[A-Z]/.test(method))
            throw new Error(`${path}: ${method} needs more than event listeners; add it here`);
          else needs.add(`core:window:allow-${kebab(method)}`);
        }
    // Tauri's title-bar regions drag the window and maximize it on a double click.
    if (text.includes("data-tauri-drag-region"))
      needs
        .add("core:window:allow-start-dragging")
        .add("core:window:allow-internal-toggle-maximize");
  }
  return needs;
}

describe("main window capability", () => {
  it("grants exactly the Tauri permissions Komori's pages call", () => {
    expect(capability.windows).toEqual(["main"]);
    expect([...capability.permissions].sort()).toEqual([...needed()].sort());
  });

  it("grants no default set, plugin or scope", () => {
    for (const permission of capability.permissions) {
      expect(typeof permission, String(permission)).toBe("string");
      expect(permission).toMatch(/^core:(event|app|window):allow-[a-z-]+$/);
    }
  });
});
