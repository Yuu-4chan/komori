import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Comment lines dropped: the header names the secrets without using them.
const read = (name) =>
  readFileSync(`.github/workflows/${name}`, "utf8")
    .replace(/\r\n/gu, "\n")
    .replace(/^\s*#.*\n/gmu, "");
const workflow = read("release.yml");
const checks = read("checks.yml");

/** Each job of a workflow with its text, by name. */
function jobs(text) {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length);
  return new Map(
    body
      .split(/^(?= {2}\S)/mu)
      .filter((job) => job.trim())
      .map((job) => [job.trim().split(":")[0], job]),
  );
}

/** Each job's steps as text blocks, with the lines above the first step as the job's own block. */
function blocks(text) {
  const result = [];
  let current = null;
  for (const line of text.split("\n")) {
    if (/^ {2}\S/u.test(line) || /^\S/u.test(line) || /^ {6}- /u.test(line)) {
      current = { head: line.trim(), lines: [] };
      result.push(current);
    }
    current?.lines.push(line);
  }
  return result.map(({ head, lines }) => ({ head, text: lines.join("\n") }));
}

// A command that builds, installs or runs project code: none may see the signing key.
const buildCommand =
  /\b(?:pnpm|npm|npx|cargo|gradle|gradlew|vite|vitest)\b|tauri\.mjs|tauri(?:\.js)? (?:build|android)|validate/u;

/** Steps or job/workflow blocks that hold the updater signing key while running anything else. */
function signingKeyLeaks(text) {
  return blocks(text)
    .filter(({ text }) => /TAURI_SIGNING_/u.test(text))
    .flatMap(({ head, text }) => {
      if (!head.startsWith("- ")) return [`${head} holds the signing key for more than one step`];
      const run = text.split(/\n\s+run: \|?\n?/u)[1] ?? "";
      const signs = /release-sign\.mjs|tauri\.js signer sign/u.test(run);
      return signs && !buildCommand.test(run) ? [] : [`${head} runs more than the signer`];
    });
}

describe("release workflow", () => {
  it("gives the updater signing key only to steps that run the signer alone", () => {
    expect(signingKeyLeaks(workflow)).toEqual([]);
    expect(workflow).toMatch(/node scripts\/release-sign\.mjs/u);
    expect(workflow).toMatch(/tauri\.js signer sign/u);
  });

  it("catches a build step or a job that holds the key", () => {
    const signStep = /( {6}- name: Sign the installer\n(?: {8}.*\n)+)/u;
    expect(workflow).toMatch(signStep);
    expect(
      signingKeyLeaks(
        workflow.replace(signStep, (step) =>
          step.replace("release-sign.mjs", "pnpm tauri:release"),
        ),
      ),
    ).toEqual(["- name: Sign the installer runs more than the signer"]);
    expect(
      signingKeyLeaks(
        workflow.replace(
          /(\n {2}windows:\n(?: {4}.*\n)*? {4}runs-on: .*\n)/u,
          "$1    env:\n      TAURI_SIGNING_PRIVATE_KEY: x\n",
        ),
      ),
    ).toContain("windows: holds the signing key for more than one step");
  });

  it("builds the Windows installer without the key and leaves it out of the frontend", () => {
    expect(workflow).toMatch(/- run: pnpm tauri:build\n/u);
    expect(readFileSync("vite.config.ts", "utf8")).toMatch(/envPrefix: \["VITE_", "TAURI_ENV_"\]/u);
  });

  it("runs every check of validate:release", () => {
    // Where each check runs; a check added to validate.mjs needs its place here and in a workflow.
    const places = {
      format: [checks, "- run: pnpm format:check\n"],
      lint: [checks, "- run: pnpm lint\n"],
      typecheck: [checks, "- run: pnpm typecheck\n"],
      "production-csp": [checks, "- run: node scripts/check-csp.mjs\n"],
      "frontend-tests": [checks, "- run: pnpm test:run\n"],
      "rust-format": [checks, "- run: cargo fmt --all "],
      // Clippy on all targets checks everything cargo check does.
      "rust-check": [checks, "--all-targets -- -D warnings\n"],
      "rust-clippy": [checks, "- run: cargo clippy --workspace "],
      "rust-tests": [checks, "- run: cargo test --workspace "],
      // The Android job compiles the phone's native code; clippy on it is a local check.
      "rust-clippy-android": [workflow, "pnpm tauri android build "],
      "cargo-deny": [workflow, "- run: cargo deny --manifest-path src-tauri/Cargo.toml "],
      // Tauri runs the frontend build before the native one.
      "frontend-build": [workflow, "- run: pnpm tauri:build\n"],
      "reader-real": [workflow, "- run: pnpm test:reader-real\n"],
    };
    const validate = readFileSync("scripts/validate.mjs", "utf8");
    const names = [...validate.matchAll(/\bname: "([^"]+)"|pnpmCheck\("([^"]+)"/gu)];
    expect(new Set(names.map(([, name, pnpmName]) => name ?? pnpmName))).toEqual(
      new Set(Object.keys(places)),
    );
    for (const [text, command] of Object.values(places)) expect(text).toContain(command);
    expect(jobs(workflow).get("checks")).toContain("uses: ./.github/workflows/checks.yml\n");
    expect(checks).toMatch(/^ {2}workflow_call:\n/mu);
  });

  it("drafts a release only after every other job, and lets no job go on past a failure", () => {
    const all = jobs(workflow);
    const needs = all
      .get("release")
      .match(/^ {4}needs: \[(.*)\]\n/mu)[1]
      .split(", ");
    expect(new Set([...needs, "release"])).toEqual(new Set(all.keys()));
    // Without a condition of its own, the release job is skipped when a job it needs fails.
    expect(all.get("release")).not.toMatch(/^ {4}if:/mu);
    expect(workflow + checks).not.toMatch(/continue-on-error|always\(\)|cancelled\(\)/u);
  });

  it("passes no secrets to the checks", () => {
    expect(jobs(workflow).get("checks")).not.toMatch(/secrets/u);
  });

  it("runs an exact cargo-deny only when its checksum matches", () => {
    const deny = jobs(workflow).get("cargo-deny");
    expect(deny).toMatch(/ VERSION: \d+\.\d+\.\d+\n/u);
    expect(deny).toMatch(/ SHA256: [0-9a-f]{64}\n/u);
    const order = ["curl ", "sha256sum --check --strict", "tar -xzf", "- run: cargo deny "];
    const positions = order.map((step) => deny.indexOf(step));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
  });
});
