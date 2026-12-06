// Checks the argument names the frontend sends to each native command against the command's
// Rust parameters: a key renamed on one side only would otherwise be dropped in silence (Tauri
// rejects a missing required argument at run time, and ignores an extra one). Reads every
// `#[tauri::command]` in src-tauri/src and the commands `generate_handler!` registers, and every
// call in src whose first argument is a registered command's name (`invoke` and its wrappers).
// Usage: node scripts/command-contract.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const sourceFiles = (directory, pattern) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path, pattern);
    return pattern.test(name) && !/\.test\.[jt]sx?$/u.test(name) ? [path] : [];
  });

/** The text from `open` (an index of `(`, `{` or `[`) to its matching closer, exclusive. */
function balanced(text, open, quotes = "\"'`") {
  const closers = { "(": ")", "{": "}", "[": "]", "<": ">" };
  const stack = [closers[text[open]]];
  for (let at = open + 1; at < text.length; at += 1) {
    const char = text[at];
    if (quotes.includes(char)) {
      for (at += 1; at < text.length && text[at] !== char; at += 1) if (text[at] === "\\") at += 1;
    } else if (char === "/" && text[at + 1] === "/") {
      at = text.indexOf("\n", at);
      if (at < 0) break;
    } else if (closers[char] && (char !== "<" || stack.at(-1) === ">")) stack.push(closers[char]);
    else if (char === stack.at(-1) && (stack.pop(), stack.length === 0))
      return text.slice(open + 1, at);
  }
  throw Error(`Unbalanced ${text[open]} at ${open}`);
}

/** Splits `text` at commas outside brackets, generics and strings (Rust: `quotes` '"'). */
function topLevel(text, quotes = "\"'`") {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quotes.includes(char)) {
      for (at += 1; at < text.length && text[at] !== char; at += 1) if (text[at] === "\\") at += 1;
    } else if ("([{<".includes(char)) depth += 1;
    else if (")]}>".includes(char) && !"=-".includes(text[at - 1])) depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

const camelCase = (name) =>
  name.replace(/^_+/u, "").replace(/_([a-z0-9])/gu, (_, letter) => letter.toUpperCase());

// Tauri fills these from the app, not from the frontend's arguments.
const injected =
  /^(?:tauri::)?(?:State|AppHandle|Window|WebviewWindow|Webview|ipc::Request|Request)\b/u;

/** Each `#[tauri::command]` function in src-tauri/src: its parameters as the frontend names them. */
export function rustCommands(rust) {
  const commands = new Map();
  for (const { file, text } of rust) {
    for (const match of text.matchAll(/#\[tauri::command\][\s\S]*?\bfn\s+(\w+)\s*(<)?/gu)) {
      let at = match.index + match[0].length - (match[2] ? 1 : 0);
      if (match[2]) at += balanced(text, at, '"').length + 2;
      at = text.indexOf("(", at);
      const params = topLevel(balanced(text, at, '"'), '"')
        .map((param) => param.replace(/^(?:#\[[^\]]*\]\s*)*(?:mut\s+)?/u, ""))
        .map((param) => {
          const colon = param.indexOf(":");
          return { name: param.slice(0, colon).trim(), type: param.slice(colon + 1).trim() };
        })
        .filter(({ type }) => !injected.test(type))
        .map(({ name, type }) => ({ key: camelCase(name), optional: /^Option\s*</u.test(type) }));
      // A command defined twice (once per platform) takes either definition's arguments.
      const known = commands.get(match[1]);
      commands.set(match[1], known ? { ...known, alternatives: [params] } : { file, params });
    }
  }
  return commands;
}

/** The command names `generate_handler!` registers, on any platform. */
export function registeredCommands(rust) {
  const text = rust.find(({ file }) => file === "src-tauri/src/lib.rs")?.text ?? "";
  const names = new Set();
  for (const match of text.matchAll(/generate_handler!\s*\[/gu))
    for (const entry of balanced(text, match.index + match[0].length - 1).split(","))
      if (entry.replace(/#\[[^\]]*\]/gu, "").trim())
        names.add(
          entry
            .replace(/#\[[^\]]*\]/gu, "")
            .trim()
            .split("::")
            .at(-1),
        );
  return names;
}

/** The keys of an object literal's text, and whether it spreads another object into itself. */
function literalKeys(body) {
  const keys = [];
  let spread = false;
  for (const entry of topLevel(body)) {
    if (entry.startsWith("...")) spread = true;
    else keys.push(entry.match(/^["']?([\w$]+)["']?/u)[1]);
  }
  return { keys, spread };
}

/**
 * Each call in src that names a registered command in its first or second argument (`invoke`,
 * and wrappers such as `runBulkOperation("library", "import_books", { ... })`): its file, line and
 * the keys of the argument after the name (one set per literal: `a ? { x } : { x, y }` gives
 * two), or null when that argument is not written as object literals there.
 */
export function frontendCalls(frontend, commands) {
  const calls = [];
  for (const { file, text } of frontend) {
    for (const match of text.matchAll(
      /\b([A-Za-z_$][\w$]*)\s*(?:<[^()]*?>)?\(\s*(?:"[\w-]*"\s*,\s*)?"([a-z][a-z0-9_]*)"/gu,
    )) {
      const [, callee, name] = match;
      if (callee !== "invoke" && !commands.has(name)) continue;
      const open = text.indexOf("(", match.index + callee.length);
      const all = topLevel(balanced(text, open));
      const rest = all.slice(all.indexOf(`"${name}"`) + 1);
      let literals = [];
      if (rest.length === 0) literals = [{ keys: [], spread: false }];
      else {
        // Only an argument made of object literals (`{ ... }`, or `c ? { ... } : { ... }`) is
        // checked: its outermost literals are replaced by `{}` to see its shape. Arguments after
        // it are the wrapper's own (`runBulkOperation(…, { ids }, titles)`) or `invoke`'s options.
        const argument = rest[0];
        const bodies = [];
        let shape = "";
        for (let at = 0; at < argument.length; at += 1) {
          if (argument[at] === "{") {
            const body = balanced(argument, at);
            bodies.push(body);
            shape += "{}";
            at += body.length + 1;
          } else shape += argument[at];
        }
        literals = /^(?:\{\}|[^{}?:]+\?\s*\{\}\s*:\s*\{\})$/u.test(shape.trim())
          ? bodies.map(literalKeys)
          : null;
      }
      // A wrapper (`request("name", { ... })`) may add arguments of its own: only the keys it is
      // given are checked against the command.
      if (callee !== "invoke") for (const literal of literals ?? []) literal.spread = true;
      calls.push({
        file,
        line: text.slice(0, match.index).split("\n").length,
        name,
        literals,
      });
    }
  }
  return calls;
}

/** The repository's Rust sources and frontend sources (tests left out), as { file, text }. */
export function contractSources(root) {
  const load = (folder, pattern) =>
    sourceFiles(join(root, ...folder), pattern).map((path) => ({
      file: relative(root, path).replaceAll("\\", "/"),
      text: readFileSync(path, "utf8").replace(/\r\n/gu, "\n"),
    }));
  return { rust: load(["src-tauri", "src"], /\.rs$/u), frontend: load(["src"], /\.tsx?$/u) };
}

/** Every mismatch between the frontend's calls and the commands' parameters. */
export function contractProblems({ rust, frontend }) {
  const commands = rustCommands(rust);
  const registered = registeredCommands(rust);
  const problems = [];
  for (const name of registered)
    if (!commands.has(name))
      problems.push(`${name} is registered but no #[tauri::command] defines it`);
  for (const call of frontendCalls(frontend, commands)) {
    const where = `${call.file}:${call.line} ${call.name}`;
    const command = commands.get(call.name);
    if (!command || !registered.has(call.name)) {
      problems.push(`${where}: no registered command has this name`);
      continue;
    }
    for (const literal of call.literals ?? []) {
      const fits = (params) => {
        const known = new Set(params.map(({ key }) => key));
        const unknown = literal.keys.filter((key) => !known.has(key));
        const missing = literal.spread
          ? []
          : params.filter(({ key, optional }) => !optional && !literal.keys.includes(key));
        return [
          ...unknown.map((key) => `sends ${key}, which ${command.file} does not take`),
          ...missing.map(({ key }) => `leaves out ${key}, which ${command.file} requires`),
        ];
      };
      const found = [command.params, ...(command.alternatives ?? [])].map(fits);
      if (found.every((list) => list.length > 0))
        problems.push(...found[0].map((problem) => `${where}: ${problem}`));
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = contractProblems(contractSources(process.cwd()));
  for (const problem of problems) console.error(problem);
  console.log(problems.length ? `${problems.length} command mismatches.` : "Commands match.");
  process.exit(problems.length ? 1 : 0);
}
