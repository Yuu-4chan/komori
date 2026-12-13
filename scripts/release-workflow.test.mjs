import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Comment lines dropped: the header names the secrets without using them.
const workflow = readFileSync(".github/workflows/release.yml", "utf8")
  .replace(/\r\n/gu, "\n")
  .replace(/^\s*#.*\n/gmu, "");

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
          "    runs-on: windows-2025\n",
          "    runs-on: windows-2025\n    env:\n      TAURI_SIGNING_PRIVATE_KEY: x\n",
        ),
      ),
    ).toContain("windows: holds the signing key for more than one step");
  });

  it("builds the Windows installer without the key and leaves it out of the frontend", () => {
    expect(workflow).toMatch(/- run: pnpm tauri:build\n/u);
    expect(readFileSync("vite.config.ts", "utf8")).toMatch(/envPrefix: \["VITE_", "TAURI_ENV_"\]/u);
  });

  it("installs an exact cargo-deny before validate:release, so cargo deny runs there", () => {
    const install = workflow.indexOf("run: cargo install cargo-deny --version ");
    expect(install).toBeGreaterThan(0);
    expect(workflow.slice(install)).toMatch(
      /^run: cargo install cargo-deny --version \d+\.\d+\.\d+ --locked\n/u,
    );
    expect(install).toBeLessThan(workflow.indexOf("- run: pnpm validate:release"));
    expect(readFileSync("scripts/validate.mjs", "utf8")).toMatch(
      /cargoDenyRequired = process\.env\.GITHUB_ACTIONS === "true"/u,
    );
  });
});
