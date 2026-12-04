import { describe, expect, it } from "vitest";
import {
  contractProblems,
  contractSources,
  frontendCalls,
  rustCommands,
} from "./command-contract.mjs";

const sources = contractSources(process.cwd());

/** The sources with one file's text changed. */
function changed(side, file, from, to) {
  const files = sources[side].map((source) => {
    if (source.file !== file) return source;
    expect(source.text).toContain(from);
    return { file, text: source.text.replace(from, to) };
  });
  return { ...sources, [side]: files };
}

describe("TypeScript ↔ Rust command contract", () => {
  it("sends every command the arguments its Rust function takes", () => {
    expect(contractProblems(sources)).toEqual([]);
  });

  it("reads the commands and the calls, wrappers included", () => {
    const commands = rustCommands(sources.rust);
    expect(commands.get("save_book_progress")?.params).toEqual([
      { key: "id", optional: false },
      { key: "progress", optional: false },
    ]);
    const calls = frontendCalls(sources.frontend, commands);
    expect(calls.length).toBeGreaterThan(120);
    expect(calls.find(({ name }) => name === "save_book_progress")?.literals).toEqual([
      { keys: ["id", "progress"], spread: false },
    ]);
    // runBulkOperation("library", "remove_books", { ids }) adds the operation ID itself.
    expect(calls.find(({ name }) => name === "remove_books")?.literals).toEqual([
      { keys: ["ids"], spread: true },
    ]);
    // Only an argument that is not written as object literals is left unchecked.
    expect(calls.filter(({ literals }) => literals === null).map(({ name }) => name)).toEqual([
      "save_book_image",
    ]);
  });

  it("fails when an argument is renamed on one side only", () => {
    expect(
      contractProblems(
        changed(
          "frontend",
          "src/features/reader/readingPosition.ts",
          'await invoke("save_book_progress", {\n        id: catalogId,',
          'await invoke("save_book_progress", {\n        bookId: catalogId,',
        ),
      ),
    ).toEqual([
      expect.stringMatching(
        /save_book_progress: sends bookId, which src-tauri\/src\/reading_position\.rs does not take$/u,
      ),
      expect.stringMatching(
        /save_book_progress: leaves out id, which src-tauri\/src\/reading_position\.rs requires$/u,
      ),
    ]);
    const rust = sources.rust.find(({ text }) => /fn save_book_progress\(/u.test(text));
    const renamed = changed(
      "rust",
      rust.file,
      /fn save_book_progress\([\s\S]*?\bid: String/u.exec(rust.text)[0],
      /fn save_book_progress\([\s\S]*?\bid: String/u
        .exec(rust.text)[0]
        .replace(/\bid: String$/u, "book_id: String"),
    );
    expect(contractProblems(renamed)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/save_book_progress: sends id, which .* does not take$/u),
        expect.stringMatching(/save_book_progress: leaves out bookId, which .* requires$/u),
      ]),
    );
  });

  it("fails on a command name the native side does not register", () => {
    expect(
      contractProblems(
        changed(
          "frontend",
          "src/features/reader/readingPosition.ts",
          'invoke("save_book_progress"',
          'invoke("save_book_progres"',
        ),
      ),
    ).toEqual([expect.stringMatching(/save_book_progres: no registered command has this name$/u)]);
  });
});
