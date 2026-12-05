// Runs Komori's NSIS installer hooks (`src-tauri/windows/installer-hooks.nsh`) against a model of
// the current user's registry and the install folder, so tests can check every registry write and
// removal, and the thumbnail DLL's names, without running an installer. The model knows only the
// commands the hooks use and refuses any other, so a hook that gains a command needs it here too.

const lower = (text) => text.toLowerCase();

/** Splits an NSIS line into words, keeping quoted words whole and without their quotes. */
function words(line) {
  const result = [];
  const word = /"([^"]*)"|'([^']*)'|`([^`]*)`|(\S+)/gu;
  for (const match of line.matchAll(word)) {
    const text = match[4];
    if (text?.startsWith(";")) break;
    result.push(match[1] ?? match[2] ?? match[3] ?? text);
  }
  return result;
}

/** The hooks file's defines, functions and macros, each body as a list of word lists. */
export function nsisProgram(text) {
  const defines = new Map();
  const functions = new Map();
  const macros = new Map();
  let body = null;
  for (const raw of text.replace(/\r\n/gu, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith(";") || line.startsWith("#")) continue;
    const [command, ...rest] = words(line);
    if (body !== null) {
      if (command === "FunctionEnd" || command === "!macroend") body = null;
      else body.push([command, ...rest]);
    } else if (command === "Function") functions.set(rest[0], (body = []));
    else if (command === "!macro") macros.set(rest[0], (body = []));
    else if (command === "!define") defines.set(rest[0], rest[1] ?? "");
    else if (command !== "!include" && command !== "Var")
      throw Error(`The NSIS model does not know the top-level command ${command}.`);
  }
  return { defines, functions, macros };
}

/** Groups a body's lines into statements, with LogicLib's If and DoWhile blocks nested. */
function blocks(lines) {
  let at = 0;
  const parse = (ends) => {
    const statements = [];
    while (at < lines.length) {
      const line = lines[at];
      if (ends.includes(line[0])) return statements;
      at += 1;
      if (line[0] === "${If}" || line[0] === "${IfNot}") {
        const conditions = [{ negate: line[0] === "${IfNot}", words: line.slice(1) }];
        while (lines[at]?.[0] === "${AndIf}") conditions.push({ words: lines[at++].slice(1) });
        const chosen = parse(["${Else}", "${EndIf}"]);
        let otherwise = [];
        if (lines[at][0] === "${Else}") {
          at += 1;
          otherwise = parse(["${EndIf}"]);
        }
        at += 1;
        statements.push({ kind: "if", conditions, chosen, otherwise });
      } else if (line[0] === "${DoWhile}") {
        const body = parse(["${Loop}"]);
        at += 1;
        statements.push({ kind: "while", condition: line.slice(1), body });
      } else statements.push({ kind: "command", words: line });
    }
    if (ends.length > 0) throw Error(`An NSIS block is missing ${ends.join(" or ")}.`);
    return statements;
  };
  return parse([]);
}

/** `*` matches any run of characters, as NSIS's Delete and FindFirst patterns do. */
const wildcard = (pattern) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*")}$`, "iu");

/**
 * A model installer: `registry` maps a key path under HKCU to its values (value name → data, ""
 * for the default value), `files` are the names in the install folder and `held` the ones
 * Explorer's thumbnail process has loaded, which cannot be deleted until Windows restarts.
 */
export function nsisMachine(text, { version = "1.0.0", instdir = "C:\\Komori", registry } = {}) {
  const program = nsisProgram(text);
  const defines = new Map([...program.defines, ["VERSION", version], ["MAINBINARYNAME", "komori"]]);
  const keys = new Map();
  const machine = {
    files: new Set(),
    held: new Set(),
    afterRestart: [],
    tick: 1000,
    /** The registry as `{ "<key path>": { "<value name>": data } }`, keys in their case. */
    registry() {
      return Object.fromEntries(
        [...keys.values()]
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((key) => [key.path, Object.fromEntries(key.values)]),
      );
    },
    value(key, name = "") {
      return keys.get(lower(key))?.values.get(name);
    },
    run(name) {
      const body = program.functions.get(name) ?? program.macros.get(name);
      if (body === undefined) throw Error(`The hooks have no ${name}.`);
      execute(blocks(body));
    },
    /** The installer's file copy of the DLL, then the post-install hook. */
    install() {
      if (machine.held.has("komori-thumbnails.dll"))
        throw Error("komori-thumbnails.dll is in use: the installer shows its retry dialog.");
      machine.files.add("komori-thumbnails.dll");
      variables.set("UpdateMode", "0");
      machine.run("NSIS_HOOK_POSTINSTALL");
    },
    /** The uninstaller (or an update's run of it) after removing Komori's own other files. */
    uninstall({ update = false } = {}) {
      variables.set("UpdateMode", update ? "1" : "0");
      machine.run("NSIS_HOOK_POSTUNINSTALL");
    },
    variable(name) {
      return variables.get(name);
    },
  };
  const variables = new Map([["INSTDIR", instdir]]);
  for (let index = 0; index < 10; index += 1) variables.set(String(index), "");
  const stack = [];
  let errors = false;

  const ensureKey = (path) => {
    const parts = path.split("\\");
    for (let length = 1; length <= parts.length; length += 1) {
      const sub = parts.slice(0, length).join("\\");
      if (!keys.has(lower(sub))) keys.set(lower(sub), { path: sub, values: new Map() });
    }
    return keys.get(lower(path));
  };
  for (const [path, values] of Object.entries(registry ?? {}))
    for (const [name, data] of Object.entries(values)) ensureKey(path).values.set(name, data);
  for (const path of Object.keys(registry ?? {})) ensureKey(path);

  const subkeys = (path) => [...keys.keys()].filter((key) => key.startsWith(`${lower(path)}\\`));
  const inFolder = (path) => {
    const prefix = `${lower(variables.get("INSTDIR"))}\\`;
    if (!lower(path).startsWith(prefix)) throw Error(`${path} is outside the install folder.`);
    return path.slice(prefix.length);
  };
  const matching = (pattern) =>
    [...machine.files].filter((name) => wildcard(inFolder(pattern)).test(name)).sort();

  const expand = (text) =>
    text
      .replace(/\$\{(\w+)\}/gu, (whole, name) => {
        if (!defines.has(name)) throw Error(`${whole} is not defined.`);
        return expand(defines.get(name));
      })
      .replace(/\$(\w+)/gu, (whole, name) => {
        if (!variables.has(name)) throw Error(`The NSIS model has no variable ${whole}.`);
        return variables.get(name);
      });
  const assign = (target, value) => {
    if (!target.startsWith("$")) throw Error(`${target} is not a variable.`);
    variables.set(target.slice(1), value);
  };
  const root = (hive) => {
    if (hive !== "HKCU") throw Error(`The hooks write ${hive}; Komori installs for the user only.`);
  };

  const test = ({ negate = false, words: [left, operator, right] }) => {
    let result;
    if (left === "${Errors}" && operator === undefined) result = errors;
    else {
      const a = expand(left);
      const b = expand(right);
      if (operator === "==") result = lower(a) === lower(b);
      else if (operator === "!=") result = lower(a) !== lower(b);
      else if (operator === "=") result = Number(a) === Number(b);
      else if (operator === "<>") result = Number(a) !== Number(b);
      else if (operator === "<") result = Number(a) < Number(b);
      else throw Error(`The NSIS model does not know the comparison ${operator}.`);
    }
    return negate ? !result : result;
  };

  const handles = new Map();
  const commands = {
    Push: ([value]) => stack.push(expand(value)),
    Pop: ([target]) => assign(target, stack.pop()),
    StrCpy: ([target, value]) => assign(target, expand(value)),
    IntOp: ([target, a, operator, b]) => {
      if (operator !== "+") throw Error(`The NSIS model does not know IntOp ${operator}.`);
      assign(target, String(Number(expand(a)) + Number(expand(b))));
    },
    ClearErrors: () => {
      errors = false;
    },
    ReadRegStr: ([target, hive, key, name]) => {
      root(hive);
      const value = keys.get(lower(expand(key)))?.values.get(expand(name));
      if (value === undefined) errors = true;
      assign(target, value ?? "");
    },
    WriteRegStr: ([hive, key, name, value]) => {
      root(hive);
      ensureKey(expand(key)).values.set(expand(name), expand(value));
    },
    DeleteRegValue: ([hive, key, name]) => {
      root(hive);
      keys.get(lower(expand(key)))?.values.delete(expand(name));
    },
    // NSIS: /ifempty keeps a key that has subkeys, /ifnovalues one that has values.
    DeleteRegKey: (args) => {
      const flags = args.filter((word) => word.startsWith("/")).map(lower);
      const [hive, key] = args.filter((word) => !word.startsWith("/"));
      root(hive);
      const path = expand(key);
      const found = keys.get(lower(path));
      if (found === undefined) return;
      if (flags.includes("/ifempty") && subkeys(path).length > 0) return;
      if (flags.includes("/ifnovalues") && found.values.size > 0) return;
      for (const sub of [lower(path), ...subkeys(path)]) keys.delete(sub);
    },
    Rename: ([from, to]) => {
      const source = inFolder(expand(from));
      const target = inFolder(expand(to));
      if (!machine.files.has(source) || machine.files.has(target)) errors = true;
      else {
        machine.files.delete(source);
        machine.files.add(target);
        if (machine.held.delete(source)) machine.held.add(target);
      }
    },
    FindFirst: ([handle, target, pattern]) => {
      const found = matching(expand(pattern));
      handles.set(handle, found);
      assign(target, found.shift() ?? "");
    },
    FindNext: ([handle, target]) => assign(target, handles.get(handle).shift() ?? ""),
    FindClose: ([handle]) => handles.delete(handle),
    Delete: (args) => {
      const later = args[0] === "/REBOOTOK";
      for (const name of matching(expand(args.at(-1)))) {
        if (!machine.held.has(name)) machine.files.delete(name);
        else if (later) machine.afterRestart.push(name);
        else errors = true;
      }
    },
    RMDir: (args) => {
      const later = args[0] === "/REBOOTOK";
      if (machine.files.size === 0) machine.removedFolder = true;
      else if (later) machine.afterRestart.push(expand(args.at(-1)));
      else errors = true;
    },
    "System::Call": ([call]) => {
      if (call.startsWith("kernel32::GetTickCount()")) variables.set("0", String(machine.tick));
      else if (!call.startsWith("shell32::SHChangeNotify("))
        throw Error(`The NSIS model does not know ${call}.`);
    },
    Call: ([name]) => machine.run(name),
  };

  function execute(statements) {
    for (const statement of statements) {
      if (statement.kind === "if") {
        execute(statement.conditions.every(test) ? statement.chosen : statement.otherwise);
      } else if (statement.kind === "while") {
        let guard = 0;
        while (test({ words: statement.condition })) {
          if ((guard += 1) > 1000) throw Error("An NSIS loop does not end.");
          execute(statement.body);
        }
      } else {
        const [command, ...args] = statement.words;
        if (!(command in commands)) throw Error(`The NSIS model does not know ${command}.`);
        commands[command](args);
      }
    }
  }

  return machine;
}
