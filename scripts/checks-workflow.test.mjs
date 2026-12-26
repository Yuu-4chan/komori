import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name) =>
  readFileSync(`.github/workflows/${name}`, "utf8")
    .replace(/\r\n/gu, "\n")
    .replace(/^\s*#.*\n/gmu, "");
const checks = read("checks.yml");
const release = read("release.yml");

describe("checks workflow", () => {
  it("runs on every pull request and on main, reading only and without secrets", () => {
    expect(checks).toMatch(/^on:\n {2}pull_request:\n {2}push:\n {4}branches: \[main\]\n/mu);
    // This trigger would run a fork's code with the repository's own rights.
    expect(checks).not.toMatch(/pull_request_target/u);
    expect(checks).not.toMatch(/secrets\.|github\.token/u);
    expect(checks.match(/permissions:\n(?: {2}.*\n)+/gu)).toEqual([
      "permissions:\n  contents: read\n",
    ]);
  });

  it("runs what validate:task runs", () => {
    for (const command of [
      "pnpm format:check",
      "pnpm lint",
      "pnpm typecheck",
      "node scripts/check-csp.mjs",
      "pnpm test:run",
      "cargo fmt --all",
      "cargo clippy --workspace",
      "cargo test --workspace",
    ])
      expect(checks).toContain(`- run: ${command}`);
    expect(checks).toMatch(/cargo clippy .*--all-targets -- -D warnings/u);
    // The notices test reads each crate's source.
    expect(checks.indexOf("cargo fetch --locked")).toBeLessThan(checks.indexOf("pnpm test:run"));
  });

  it("uses the release's pinned actions, Node and Rust", () => {
    const actions = [...checks.matchAll(/uses: (\S+)/gu)].map(([, action]) => action);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action).toMatch(/@[0-9a-f]{40}$/u);
      expect(release).toContain(`uses: ${action}`);
    }
    const versions = (text, pattern) => new Set([...text.matchAll(pattern)].map(([, v]) => v));
    for (const pattern of [/node-version: (\S+)/gu, /rustup default (\S+)/gu])
      expect(versions(checks, pattern)).toEqual(versions(release, pattern));
  });
});
