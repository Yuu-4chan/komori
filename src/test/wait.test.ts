import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { getConfig } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { waitUntil } from "./wait";

function testFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return testFiles(path);
    return /\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("waitUntil", () => {
  it("waits as long as Testing Library's findBy and waitFor", async () => {
    expect(getConfig().asyncUtilTimeout).toBe(5000);
    const started = Date.now();
    // Past vi.waitFor's own one-second default.
    await waitUntil(() => expect(Date.now() - started).toBeGreaterThan(1200));
  });

  it("is the only wait outside Testing Library's in the tests", () => {
    const src = join(process.cwd(), "src");
    const own = join(src, "test", "wait.test.ts");
    const bare = testFiles(src).filter(
      (path) => path !== own && /\bvi\.wait(?:For|Until)\(/.test(readFileSync(path, "utf8")),
    );
    expect(bare.map((path) => relative(src, path))).toEqual([]);
  });
});
