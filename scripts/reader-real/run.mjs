// Real-engine Reader smoke test: builds Komori under its own identifier (so its library, settings
// and WebView data live apart from the real ones), imports synthetic EPUBs and drives the Reader
// over CDP, asserting reading points (first visible character or section, the saved locator),
// never pixels. It also checks the built WebView's effective CSP and that the updater refuses
// installers not signed by the release key. Windows only.
// `pnpm test:reader-real [--no-build] [--only <name>]`.
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { connect, delay } from "./cdp.mjs";
import { writeBooks, writeDropFiles } from "./books.mjs";

const IDENTIFIER = "app.komori.readerreal.test";
const LIVE_IDENTIFIER = "app.komori.reader";
const WIDTH = 1456;
const HEIGHT = 909;
// WebView2's debugging port and arguments, given both through Tauri's own option (built into
// this build's window config) and WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, so neither is relied on.
const port = 47652;
const browserArgs = [
  `--remote-debugging-port=${port}`,
  // Tauri's defaults (replaced by any arguments given), plus occlusion that would pause the page.
  "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
].join(" ");
const root = process.cwd();
const here = join(root, "scripts", "reader-real");
const targetDir = join(root, "src-tauri", "target", "reader-real");
const exe = process.env.KOMORI_READER_REAL_EXE ?? join(targetDir, "release", "komori.exe");
const dataDir = join(process.env.APPDATA, IDENTIFIER);
// A fresh WebView data folder per run: a WebView2 process can hold the last one for a while.
const webviewRoot = join(tmpdir(), "komori-reader-real-webview");
const webviewDir = join(webviewRoot, String(Date.now()));
const liveStore = join(process.env.APPDATA, LIVE_IDENTIFIER, "library.sqlite3");
const booksDir = join(tmpdir(), "komori-reader-real-books");
const dropDir = join(tmpdir(), "komori-reader-real-drop");
const reportDir = join(root, "artifacts", "validation", "reader-real");
// Komori's own stdout and stderr (a panic, a WebView2 error) across this run's launches.
const appLog = join(reportDir, "app.log");
const probe = readFileSync(join(here, "probe.js"), "utf8");
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;

if (process.platform !== "win32") {
  console.error("The real-engine Reader smoke test runs on Windows only.");
  process.exit(1);
}

// Which engine shows the books: Komori's own with KOMORI_READER_PAGES=own, else EPUB.js.
const ownPages = process.env.KOMORI_READER_PAGES === "own";
const engine = ownPages ? "own" : "epubjs";

const stamp = (path) => (existsSync(path) ? statSync(path).mtimeMs : null);
const liveBefore = [stamp(liveStore), stamp(`${liveStore}-wal`)];

// ---------- build ----------
if (!args.includes("--no-build") || !existsSync(exe)) {
  console.log(`Building Komori as ${IDENTIFIER} into ${targetDir} ...`);
  // The main window as configured, with the debugging port; arrays are replaced, not merged.
  const config = JSON.parse(readFileSync(join(here, "tauri.conf.json"), "utf8"));
  const { windows } = JSON.parse(
    readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"),
  ).app;
  config.app = { windows: windows.map((w) => ({ ...w, additionalBrowserArgs: browserArgs })) };
  mkdirSync(targetDir, { recursive: true });
  const configFile = join(targetDir, "reader-real.conf.json");
  writeFileSync(configFile, JSON.stringify(config, null, 2));
  execFileSync(
    process.execPath,
    ["scripts/tauri.mjs", "build", "--no-bundle", "--config", configFile],
    { stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: targetDir } },
  );
}

// ---------- isolated data ----------
if (!resolve(dataDir).endsWith(IDENTIFIER) || IDENTIFIER === LIVE_IDENTIFIER)
  throw new Error(`Refusing to clear ${dataDir}.`);
rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
rmSync(appLog, { force: true });
for (const old of existsSync(webviewRoot) ? readdirSync(webviewRoot) : [])
  try {
    rmSync(join(webviewRoot, old), { recursive: true, force: true });
  } catch {
    // Still held by an exiting WebView2 process; a later run removes it.
  }
rmSync(booksDir, { recursive: true, force: true });
const books = writeBooks(booksDir);
rmSync(dropDir, { recursive: true, force: true });
const dropFiles = writeDropFiles(dropDir);

// ---------- app lifecycle ----------
let windowControl;
function windows() {
  if (windowControl) return windowControl;
  const child = spawn(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, "window.ps1")],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let buffer = "";
  const waiters = [];
  child.stdout.on("data", (data) => {
    buffer += data.toString();
    for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1))
      waiters.shift()?.(buffer.slice(0, i).trim());
  });
  const ready = new Promise((r) => waiters.push(r));
  windowControl = {
    command: async (line) => {
      await ready;
      const reply = new Promise((r) => waiters.push(r));
      child.stdin.write(`${line}\n`);
      return reply;
    },
    quit: () => child.stdin.end("quit\n"),
  };
  return windowControl;
}

let app;
let cdp;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const appEnv = () => ({
  ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: webviewDir,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArgs,
});

/** The installed WebView2 Runtime and its running processes, for a page that never appeared. */
function webviewDiagnostics(pid) {
  const script = [
    "$key = 'SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'",
    "$versions = @(foreach ($hive in 'HKLM:', 'HKCU:') { (Get-ItemProperty \"$hive\\$key\" -ErrorAction SilentlyContinue).pv }) | Where-Object { $_ }",
    "'WebView2 Runtime: ' + $(if ($versions) { $versions -join ', ' } else { 'not found' })",
    "$processes = @(Get-CimInstance Win32_Process -Filter \"Name = 'msedgewebview2.exe'\")",
    "'WebView2 processes: ' + $processes.Count",
    `'Komori process: ${pid}'`,
    "$processes | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { '  browser ' + $_.ProcessId + ', parent ' + $_.ParentProcessId + ', debugging port flag: ' + ($_.CommandLine -match '--remote-debugging-port') + ', data: ' + $(if ($_.CommandLine -match '--user-data-dir=(\"[^\"]+\"|\\S+)') { $Matches[1] } else { '?' }) }",
  ].join("\n");
  try {
    return execFileSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 30000,
    }).trimEnd();
  } catch (error) {
    return `WebView2 diagnostics failed: ${error.message}`;
  }
}

let launchedAt = 0;
async function launch() {
  launchedAt = Date.now();
  mkdirSync(reportDir, { recursive: true });
  const log = openSync(appLog, "a");
  app = spawn(exe, [], { detached: true, stdio: ["ignore", log, log], env: appEnv() });
  closeSync(log);
  let exited = null;
  app.on("exit", (code, signal) => (exited = signal ?? `code ${code}`));
  app.unref();
  const placed = await windows().command(`place ${app.pid} ${WIDTH} ${HEIGHT}`);
  try {
    // A cold machine can take long to start WebView2 the first time; say when it does.
    cdp = await connect(port, { timeoutMs: 180000 });
    const seconds = Math.round((Date.now() - launchedAt) / 1000);
    if (seconds > 30) console.log(`  Komori's page took ${seconds} s to appear over CDP.`);
  } catch (error) {
    // Say why: no window, an exit (a panic is in the log), or a webview without its page.
    const targets = await fetch(`http://127.0.0.1:${port}/json`)
      .then((r) => r.json())
      .then((pages) => pages.map((p) => `${p.type} "${p.title}"`).join(", ") || "none")
      .catch(() => "port closed");
    const tail = existsSync(appLog)
      ? readFileSync(appLog, "utf8").trimEnd().split("\n").slice(-20).join("\n")
      : "";
    throw new Error(
      `${error.message} Window: ${placed}. Process: ${exited ? `exited, ${exited}` : "running"}. ` +
        `CDP targets: ${targets}.${tail ? `\nApp output:\n${tail}` : " No app output."}\n` +
        webviewDiagnostics(app.pid),
    );
  }
  for (let i = 0; i < 150; i++) {
    const loaded = await cdp
      .evaluate(`document.readyState === "complete" && !!window.__TAURI_INTERNALS__`)
      .catch(() => false);
    if (loaded) break;
    await delay(200);
  }
  await cdp.evaluate(probe);
}

/** Closes the window the way a user does; resolves how long Komori took to exit, in ms. */
async function closeApp() {
  const pid = app.pid;
  const started = Date.now();
  // The page stays attached while it closes, so its warnings still arrive.
  await windows().command(`close ${pid}`);
  for (let i = 0; i < 150 && alive(pid); i++) await delay(100);
  const elapsed = Date.now() - started;
  cdp?.close();
  if (alive(pid)) {
    process.kill(pid);
    throw new Error("Komori did not exit after its window was closed.");
  }
  // WebView2 releases its user data folder a moment after the app exits.
  await delay(1500);
  return elapsed;
}

/** The page's console warnings and errors from now on, as they arrive. */
async function pageWarnings() {
  const since = Date.now();
  const warnings = [];
  cdp.on((method, params) => {
    if (
      method === "Runtime.consoleAPICalled" &&
      (params.type === "warning" || params.type === "error") &&
      params.timestamp >= since
    )
      warnings.push(params.args.map((arg) => arg.value ?? arg.description).join(" "));
  });
  await cdp.send("Runtime.enable");
  return warnings;
}

// ---------- reader helpers ----------
const evaluate = (expression) => cdp.evaluate(expression);
const state = () => evaluate("__readerReal.state()");
const firstVisible = () => evaluate("__readerReal.firstVisible()");
const settle = (timeout = 20000) => evaluate(`__readerReal.settle({ timeout: ${timeout} })`);
const pointVisible = (point) =>
  evaluate(`__readerReal.pointVisible(${point.section}, ${point.offset})`);
const layout = () => evaluate("__readerReal.layout()");
const publishedPoint = () => evaluate("__readerReal.publishedPoint()");

async function setPreferences(patch) {
  const saved = await cdp.invoke("get_appearance_preferences");
  await cdp.invoke("save_appearance_preferences", { preferences: { ...saved, ...patch } });
  await evaluate("location.href = '/library'; true").catch(() => {});
  await delay(500);
  for (let i = 0; i < 100; i++) {
    const loaded = await evaluate(
      `document.readyState === "complete" && !!document.querySelector("main")`,
    ).catch(() => false);
    if (loaded) break;
    await delay(200);
  }
  await evaluate(probe);
}

/**
 * Starts the next open at the beginning of the book, or of the section it names, whatever an
 * earlier scenario saved. The Reader writes a turn's position up to a second later, so it is
 * closed first, as setPreferences does, or its last write could land after this one.
 */
async function startAt(id, spineIndex = 0) {
  await cdp.invoke("save_reading_position", {
    id,
    position: { spineIndex, sectionKey: null, progress: 0 },
  });
}

/**
 * Waits until the opened book shows, as the Reader's own Contents and links do before they
 * jump. A slow machine can take over 20 s to lay out a 1000-section chapter; a jump sent to the
 * adapter before then is one the app never makes.
 */
async function bookShown(timeout = 90000) {
  for (const until = Date.now() + timeout; Date.now() < until; await delay(50))
    if (await evaluate("!!__readerReal.adapter()?.ready")) return true;
  return false;
}

const bookId = {};
// No writing mode is chosen, so each book keeps its own.
const DEFAULTS = {
  readerViewMode: "paginated",
  readerWritingMode: undefined,
  readerFontSize: 16,
};

/** Opens `book` with these preferences and waits until the Reader settles there. */
async function open(book, patch = {}, spineIndex = 0) {
  await setPreferences({ ...DEFAULTS, ...patch });
  await startAt(bookId[book], spineIndex);
  await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
  return reopened();
}

async function reopened() {
  for (let i = 0; i < 150 && !(await state()).adapter; i++) await delay(100);
  const settled = await settle(30000);
  await evaluate("__readerReal.focus()");
  return { settled, state: await state(), first: await firstVisible() };
}

/** Sends `key` and waits for the Reader to settle. */
async function press(key) {
  await cdp.key(key);
  await settle();
  return firstVisible();
}

async function scroll(deltaY, times = 1) {
  const center = await evaluate(
    `(() => { const r = document.querySelector(".reader-viewport").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  for (let i = 0; i < times; i++) {
    await cdp.wheel(center.x, center.y, deltaY);
    await delay(120);
  }
}

/** Waits for the saved reading position to equal the published one. */
async function savedMatchesPublished(book, timeout = 6000) {
  let saved;
  let published;
  for (const until = Date.now() + timeout; Date.now() < until; await delay(200)) {
    published = (await state()).published;
    saved = await cdp.invoke("get_reading_position", { id: bookId[book] });
    if (
      saved &&
      published &&
      saved.spineIndex === published.spineIndex &&
      Math.abs(saved.progress - published.progress) < 1e-9
    )
      return { ok: true, saved, published };
  }
  return { ok: false, saved, published };
}

const after = (a, b) =>
  !!a && !!b && (a.section > b.section || (a.section === b.section && a.offset > b.offset));
const at = (p) => (p ? `${p.section}:${p.offset}${p.marker ? ` ${p.marker}` : ""}` : "nothing");

// ---------- assertions ----------
const results = [];
function check(scenario, name, ok, detail = "") {
  results.push({ scenario, name, ok: !!ok, detail });
  console.log(`${ok ? "  ok  " : "  FAIL"} ${scenario}: ${name}${detail ? ` (${detail})` : ""}`);
}

const scenarios = [];
const scenario = (name, run) => scenarios.push({ name, run });

async function turnsForward(label, book, key, patch) {
  const opened = await open(book, patch);
  check(
    label,
    "opens settled at the start of the book",
    opened.settled.settled && opened.first?.section === 0 && opened.first.offset < 40,
    at(opened.first),
  );
  let previous = opened.first;
  let advanced = true;
  for (let i = 0; i < 3; i++) {
    const next = await press(key);
    if (!after(next, previous)) advanced = false;
    previous = next;
  }
  check(
    label,
    `${key} moves the first visible character forward three times`,
    advanced,
    at(previous),
  );
  const saved = await savedMatchesPublished(book);
  check(label, "saves the published locator", saved.ok, JSON.stringify(saved.published));
  return previous;
}

async function scrollsForward(label, book, patch) {
  const opened = await open(book, patch);
  check(
    label,
    "opens settled at the start of the book",
    opened.settled.settled && opened.first?.section === 0 && opened.first.offset < 40,
    at(opened.first),
  );
  await scroll(500, 4);
  await settle();
  const next = await firstVisible();
  check(
    label,
    "the wheel moves the first visible character forward",
    after(next, opened.first),
    at(next),
  );
  const saved = await savedMatchesPublished(book);
  check(label, "saves the published locator", saved.ok, JSON.stringify(saved.published));
}

scenario("paginated-horizontal", () =>
  turnsForward("paginated horizontal", "S05-flow-paginated", "ArrowRight"),
);
scenario("continuous-horizontal", () =>
  scrollsForward("continuous horizontal", "S05-flow-paginated", { readerViewMode: "continuous" }),
);
scenario("paginated-vertical-rl", async () => {
  await turnsForward("paginated vertical-rl", "S11-vertical-rl-markers", "ArrowLeft", {
    readerWritingMode: "vertical",
  });
  check(
    "paginated vertical-rl",
    "lays the book out vertical-rl",
    (await layout())?.writingMode === "vertical-rl",
  );
});
// The Reader's writing mode always applies: a book declaring vertical-lr reads vertical-rl when
// Vertical is chosen and horizontally otherwise.
scenario("declared-vertical-lr", async () => {
  await turnsForward("declared vertical-lr, Vertical", "S11lr-vertical-lr-markers", "ArrowLeft", {
    readerWritingMode: "vertical",
  });
  check(
    "declared vertical-lr, Vertical",
    "lays the book out vertical-rl",
    (await layout())?.writingMode === "vertical-rl",
  );
  await turnsForward(
    "declared vertical-lr, Horizontal",
    "S11lr-vertical-lr-markers",
    "ArrowRight",
    {
      readerWritingMode: "horizontal",
    },
  );
  check(
    "declared vertical-lr, Horizontal",
    "lays the book out horizontally",
    (await layout())?.writingMode === "horizontal-tb",
  );
});
scenario("continuous-vertical", async () => {
  await scrollsForward("continuous vertical-rl", "S11-vertical-rl-markers", {
    readerViewMode: "continuous",
    readerWritingMode: "vertical",
  });
  check(
    "continuous vertical-rl",
    "lays the book out vertical-rl",
    (await layout())?.writingMode === "vertical-rl",
  );
});
scenario("paginated-chosen-vertical", async () => {
  await turnsForward("paginated chosen vertical", "S05-flow-paginated", "ArrowLeft", {
    readerWritingMode: "vertical",
  });
  check(
    "paginated chosen vertical",
    "lays the book out vertical-rl",
    (await layout())?.writingMode === "vertical-rl",
  );
});
// Paginated pages a reflowable book whatever rendition:flow it declares: each of the
// first two sections takes several pages and shows every marker paragraph.
scenario("authored-flow", async () => {
  for (const book of [
    "S03-flow-scrolled-doc",
    "S04-flow-scrolled-continuous",
    "S05-flow-paginated",
  ]) {
    const label = `authored flow ${book.slice(0, 3)}`;
    const opened = await open(book);
    check(
      label,
      "opens settled at the start under Paginated",
      opened.settled.settled && opened.first?.section === 0,
      at(opened.first),
    );
    const pages = [1, 0];
    const markers = new Set(await evaluate("__readerReal.visibleMarkers()"));
    let first = opened.first;
    for (let i = 0; i < 40 && first?.section < 2; i++) {
      first = await press("ArrowRight");
      if (first?.section < 2) pages[first.section]++;
      for (const marker of await evaluate("__readerReal.visibleMarkers()")) markers.add(marker);
    }
    const missing = [0, 1].flatMap((section) =>
      Array.from({ length: 30 }, (_, p) => `[0${section}-${String(p).padStart(3, "0")}]`).filter(
        (marker) => !markers.has(marker),
      ),
    );
    check(
      label,
      "pages each of the first two sections at least three times",
      pages.every((n) => n >= 3),
      `pages ${pages.join("/")}`,
    );
    check(
      label,
      "shows every marker paragraph of both sections",
      missing.length === 0,
      `${60 - missing.length}/60 shown`,
    );
  }
});
scenario("toc-fragments", async () => {
  for (const book of ["S08a-toc-missing-fragment", "S08b-toc-mixed-fragments"]) {
    const opened = await open(book);
    check(
      `toc fragments ${book.slice(0, 4)}`,
      "opens settled at the start",
      opened.settled.settled && opened.first?.section === 0,
      at(opened.first),
    );
  }
});

// A placeholder navigation document leaves the book's NCX to list its contents.
scenario("ncx-contents", async () => {
  const label = "contents from the NCX";
  await open("S15-placeholder-nav");
  const entries = await evaluate(
    "(__readerReal.adapter()?.contents ?? []).map((entry) => [entry.label, entry.navigable])",
  );
  check(
    label,
    "lists the NCX's chapters",
    JSON.stringify(entries) ===
      JSON.stringify([
        ["Part 0", true],
        ["Part 1", true],
        ["Part 2", true],
      ]),
    JSON.stringify(entries),
  );
  const jumped = await evaluate('__readerReal.adapter().goToContentsEntry("toc.2")');
  await settle();
  const shown = await firstVisible();
  check(label, "opens a chapter it lists", jumped && shown?.section === 2, at(shown));
});

async function crossImages(label, patch, forward, { imageOnly = true } = {}) {
  const opened = await open("S07-adjacent-images", patch);
  check(label, "opens at the first section", opened.first?.section === 0, at(opened.first));
  const seen = new Set([0]);
  let media = false;
  let stuck = 0;
  let last = opened.state.published;
  for (let i = 0; i < 60 && !seen.has(3); i++) {
    await forward();
    const first = await firstVisible();
    const now = (await state()).published;
    for (const section of [first?.section, ...(first?.mediaSections ?? [])])
      if (section !== undefined && section !== null) seen.add(section);
    if (first?.mediaSections?.includes(2)) media = true;
    stuck = JSON.stringify(now) === JSON.stringify(last) ? stuck + 1 : 0;
    last = now;
    if (stuck >= 3) break;
  }
  if (!imageOnly) {
    check(
      label,
      "crosses the image-ending section into the text after it",
      seen.has(1) && seen.has(3) && stuck < 3,
      [...seen].join(","),
    );
    return;
  }
  check(
    label,
    "crosses the image-ending and image-only sections into the text after them",
    seen.has(1) && seen.has(2) && seen.has(3) && stuck < 3,
    [...seen].join(","),
  );
  check(label, "shows the image-only section's images", media);
}

scenario("image-crossings-paginated", async () => {
  await crossImages("image crossings paginated", {}, () => press("ArrowRight"));
  const back = await press("ArrowLeft");
  const { published } = await state();
  check(
    "image crossings paginated",
    "ArrowLeft from the text after them returns to the image-only section",
    published?.spineIndex === 2 && !!back?.media,
    `${published?.spineIndex} ${at(back)}`,
  );
});
scenario("image-crossings-continuous", () =>
  // The image-only section's images are sized in vh, which in Continuous resolves against a
  // view sized to its content, so that section lays out at zero height; only the crossing counts.
  crossImages(
    "image crossings continuous",
    { readerViewMode: "continuous" },
    async () => {
      await scroll(450, 2);
      await settle();
    },
    { imageOnly: false },
  ),
);

scenario("close-reopen", async () => {
  // Paginated: a settled page.
  const label = "close and reopen paginated";
  await open("S11-vertical-rl-markers", { readerWritingMode: "vertical" });
  for (let i = 0; i < 4; i++) await press("ArrowLeft");
  const before = await firstVisible();
  const saved = await savedMatchesPublished("S11-vertical-rl-markers");
  check(label, "saves the published locator before closing", saved.ok);
  await closeApp();
  await launch();
  await evaluate(`__readerReal.open(${JSON.stringify(bookId["S11-vertical-rl-markers"])})`);
  const restored = await reopened();
  check(
    label,
    "reopens with the same first visible character",
    restored.first?.section === before.section && restored.first.offset === before.offset,
    `${at(before)} -> ${at(restored.first)}`,
  );
  const kept = await cdp.invoke("get_reading_position", {
    id: bookId["S11-vertical-rl-markers"],
  });
  check(
    label,
    "keeps the saved locator after reopening",
    kept?.spineIndex === saved.saved?.spineIndex &&
      Math.abs(kept.progress - saved.saved.progress) < 1e-9,
    `${JSON.stringify(saved.saved)} -> ${JSON.stringify(kept)}`,
  );

  // Continuous: closed right after a scroll stops, before its settle debounce.
  const continuous = "close and reopen continuous";
  const id = bookId["S05-flow-paginated"];
  const opened = await open("S05-flow-paginated", { readerViewMode: "continuous" });
  const warnings = await pageWarnings();
  await scroll(500, 6);
  // Closed as soon as the scroll stops, inside the 250 ms settle debounce.
  await evaluate("__readerReal.still()");
  const { point, settling } = await evaluate(
    "({ point: __readerReal.firstVisible(), settling: __readerReal.state().settling })",
  );
  check(continuous, "the scroll moved the reading point", after(point, opened.first), at(point));
  const closed = await closeApp();
  // How the close went, which tells a slow or failed save from a missed debounce.
  const closing =
    `closed ${settling ? "inside" : "after"} the settle debounce, exited in ${closed} ms` +
    (warnings.length ? `, page warned: ${warnings.join("; ").slice(0, 300)}` : "");
  await launch();
  // Read before the book opens again, so a position not saved is told from one not restored.
  const stored = await cdp.invoke("get_reading_position", { id });
  await evaluate(`__readerReal.open(${JSON.stringify(id)})`);
  const back = await reopened();
  // Within a few lines: the Reader's own first visible point may be a partly shown line apart.
  const near = (p) => p?.section === point.section && Math.abs(p.offset - point.offset) <= 400;
  const storedPoint = await evaluate(`__readerReal.locatorPoint(${JSON.stringify(stored)})`);
  // The saved locator is the Reader's own reading point, a few lines after the first partly
  // shown line (about 400 characters on the Release runner); a save made before the scroll
  // stopped would name earlier text.
  const savedNear = (p) =>
    p?.section === point.section &&
    p.offset >= point.offset - 400 &&
    p.offset <= point.offset + 1200;
  check(
    continuous,
    "saves where the scroll stopped",
    savedNear(storedPoint),
    `${at(point)} -> ${at(storedPoint)} ${JSON.stringify(stored)}; ${closing}`,
  );
  check(
    continuous,
    "reopens where the scroll stopped",
    near(back.first),
    `${at(point)} -> ${at(back.first)}`,
  );
});

/**
 * Where an element of a shown section lies in the page, and whether it shows in the reading
 * area: null when no shown section has it.
 */
const shownElement = (selector) =>
  evaluate(`(() => {
    const vp = document.querySelector(".reader-viewport").getBoundingClientRect();
    for (const v of __readerReal.sections()) {
      const element = v.document.querySelector(${JSON.stringify(selector)});
      if (!element) continue;
      const frame = v.frame.getBoundingClientRect();
      const r = element.getBoundingClientRect();
      const x = frame.x + r.x + r.width / 2;
      const y = frame.y + r.y + r.height / 2;
      return {
        section: v.index,
        x,
        y,
        shown: x > vp.left && x < vp.right && y > vp.top && y < vp.bottom,
      };
    }
    return null;
  })()`);

/** Clicks the shown link `selector` and waits for the Reader to settle. */
async function follow(selector) {
  const link = await shownElement(selector);
  if (!link?.shown) return false;
  await cdp.click(link.x, link.y);
  await delay(300);
  await settle();
  return true;
}

// A note reference and its link back, clicked in the section frame as a reader does.
scenario("internal-links", async () => {
  const book = "S20-note-links";
  for (const viewMode of ["paginated", "continuous"]) {
    const label = `in-book links ${viewMode}`;
    await open(book, { readerViewMode: viewMode });
    const clicked = await follow("#r1");
    const note = await shownElement("#p2-30");
    check(
      label,
      "a note reference shows its note",
      clicked && note?.shown && (await state()).published?.spineIndex === 2,
      JSON.stringify(note),
    );
    const saved = await savedMatchesPublished(book);
    check(
      label,
      "saves the note's place",
      saved.ok && saved.saved.spineIndex === 2,
      JSON.stringify(saved.saved),
    );
    const back = await follow("#back");
    const reference = await shownElement("#r1");
    check(
      label,
      "the note's link goes back to the reference",
      back && reference?.shown && (await state()).published?.spineIndex === 0,
      JSON.stringify(reference),
    );
    check(label, "stays in the Reader", (await state()).path.startsWith("/reader/"));
    const savedBack = await savedMatchesPublished(book);
    check(
      label,
      "saves the reference's place",
      savedBack.ok && savedBack.saved.spineIndex === 0,
      JSON.stringify(savedBack.saved),
    );
  }
});

// Another book opened while a scroll is still settling: the first book keeps where it stopped.
scenario("switch-mid-scroll", async () => {
  const label = "switch books mid-scroll";
  const opened = await open("S05-flow-paginated", { readerViewMode: "continuous" });
  await scroll(500, 6);
  // Switched as soon as the scroll stops, inside the 250 ms settle debounce.
  await evaluate("__readerReal.still()");
  const point = await firstVisible();
  check(label, "the scroll moved the reading point", after(point, opened.first), at(point));
  await evaluate(`__readerReal.open(${JSON.stringify(bookId["S20-note-links"])})`);
  const other = await reopened();
  check(label, "opens the other book", other.settled.settled && !!other.first, at(other.first));
  await evaluate(`__readerReal.open(${JSON.stringify(bookId["S05-flow-paginated"])})`);
  const back = await reopened();
  // Within a few lines: the Reader's own first visible point may be a partly shown line apart.
  check(
    label,
    "reopens the first book where the scroll stopped",
    back.first?.section === point.section && Math.abs(back.first.offset - point.offset) <= 400,
    `${at(point)} -> ${at(back.first)}`,
  );
});

async function resizeKeepsPoint(label, patch, move) {
  await open("S05-flow-paginated", patch);
  await move();
  await settle();
  // The point the scroll published, not the one before it.
  await evaluate("__readerReal.scrollSettled()");
  await settle();
  const published = (await state()).published;
  const point = await publishedPoint();
  let kept = true;
  let lost = "";
  let settledAll = true;
  for (const [width, height] of [
    [1100, 760],
    [1500, 980],
    [WIDTH, HEIGHT],
  ]) {
    await windows().command(`size ${app.pid} ${width} ${height}`);
    await delay(150);
    const settled = await settle();
    if (!settled.settled) settledAll = false;
    const now = (await state()).published;
    const shown = await pointVisible(point);
    // A rewrapped line may begin a little earlier; the point must never move forward.
    const forward =
      !now || now.spineIndex !== published.spineIndex || now.progress > published.progress + 1e-9;
    if (kept && (forward || !shown)) {
      kept = false;
      lost = ` at ${width}x${height}: ${JSON.stringify(now)}, shown ${shown}`;
    }
  }
  check(
    label,
    "each resize settles and the reader is not left busy",
    settledAll && !(await state()).busy,
  );
  check(
    label,
    "never moves the published locator forward and keeps its character shown",
    kept,
    `${JSON.stringify(published)} ${at(point)}${lost}`,
  );
  const saved = await savedMatchesPublished("S05-flow-paginated");
  check(label, "saves the published locator", saved.ok);
}

// Spreads wider than the window, as two volumes of one series ship them, show whole in every
// view, with the text size and maximum text widths that cut them off: one wide enough that the
// spread fills the reading area's height, one narrow enough that it fills the text's width.
scenario("wide-images", async () => {
  const views = [
    ["paginated single", { readerPageLayout: "single" }],
    ["paginated double", { readerPageLayout: "double" }],
    ["continuous", { readerViewMode: "continuous" }],
    ["semi-continuous", { readerViewMode: "semi-continuous" }],
  ];
  const book = bookId["S12-wide-spreads"];
  for (const maxWidth of [1300, 800])
    for (const [view, patch] of views)
      for (const index of [1, 2]) {
        const name = `wide images ${view} ${maxWidth} px ${index === 1 ? "in a paragraph" : "pre-paginated"}`;
        await setPreferences({
          ...DEFAULTS,
          readerFontSize: 25,
          readerLineHeight: 1.8,
          readerMaxWidth: maxWidth,
          readerMaxHeight: 1440,
          ...patch,
        });
        await startAt(book, index);
        await evaluate(`__readerReal.open(${JSON.stringify(book)})`);
        await reopened();
        const [shown] = await evaluate(`__readerReal.imageBoxes("spread", ${index})`);
        const inside = (inner, outer) =>
          !!inner &&
          !!outer &&
          inner.left >= outer.left - 1 &&
          inner.top >= outer.top - 1 &&
          inner.right <= outer.right + 1 &&
          inner.bottom <= outer.bottom + 1;
        const where = (r) =>
          r
            ? `${Math.round(r.right - r.left)}x${Math.round(r.bottom - r.top)} at ${Math.round(r.left)},${Math.round(r.top)}`
            : "none";
        check(
          name,
          "shows the whole spread inside the reading area",
          inside(shown?.image, shown?.frame) && inside(shown?.image, shown?.host),
          shown
            ? `image ${where(shown.image)}; frame ${where(shown.frame)}; host ${where(shown.host)}; body ${Math.round(shown.body)}`
            : "not displayed",
        );
      }
});

// A pointer lookup's match paints as selected text does: the same marks, in the same color.
scenario("lookup-paint", async () => {
  // Turned pages lie further along their section, where the marks have to show as well.
  for (const [book, viewMode, writing, turns] of [
    ["S12-wide-spreads", "paginated", "horizontal", 0],
    ["S13-forced-vertical", "paginated", "horizontal", 2],
    ["S13-forced-vertical", "paginated", "vertical", 2],
    ["S12-wide-spreads", "semi-continuous", "horizontal", 0],
  ]) {
    await open(book, { readerViewMode: viewMode, readerWritingMode: writing });
    for (let turn = 0; turn < turns; turn++)
      await press(writing === "vertical" ? "ArrowLeft" : "ArrowRight");
    const paint = await evaluate("__readerReal.lookupPaint()");
    const name = `lookup paint ${viewMode} ${writing}${turns ? " on a later page" : ""}`;
    check(
      name,
      "marks the match as the selection marks the same text",
      !!paint?.lookup.length && JSON.stringify(paint.lookup) === JSON.stringify(paint.selected),
      paint
        ? `${paint.text}: lookup ${paint.lookup.join("; ")}; selection ${paint.selected.join("; ")}`
        : "no text",
    );
    check(name, "shows every mark", !!paint?.lookup.length && paint.shows);
    check(name, "clears its marks with the match", !!paint?.cleared);
  }
});

scenario("resize-continuous", () =>
  resizeKeepsPoint("resize continuous", { readerViewMode: "continuous" }, () => scroll(500, 6)),
);
scenario("resize-semi-continuous", () =>
  resizeKeepsPoint("resize semi-continuous", { readerViewMode: "semi-continuous" }, () =>
    scroll(500, 6),
  ),
);
scenario("resize-paginated", () =>
  resizeKeepsPoint("resize paginated", {}, async () => {
    for (let i = 0; i < 4; i++) await press("ArrowRight");
  }),
);

// A phone turned sideways changes the page's size in one step, unlike a window being resized,
// and gives a section more pages: its last ones lie past its old end.
scenario("turned-phone", async () => {
  const size = async (width, height) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await delay(150);
    return settle();
  };
  try {
    for (const readerViewMode of ["paginated", "continuous", "semi-continuous"]) {
      const label = `turned phone ${readerViewMode}`;
      await size(412, 915);
      await open("S05-flow-paginated", { readerViewMode }, 1);
      // The first section's last page or screen.
      if (readerViewMode === "paginated") await press("ArrowLeft");
      else await evaluate("__readerReal.adapter().advancePage()");
      await settle();
      await evaluate("__readerReal.scrollSettled()");
      const point = await publishedPoint();
      const lost = [];
      for (const [name, width, height] of [
        ["sideways", 915, 412],
        ["upright", 412, 915],
      ]) {
        await size(width, height);
        if (!(await pointVisible(point)))
          lost.push(`${name}: ${JSON.stringify((await state()).published)}`);
      }
      check(label, "keeps the text being read", !lost.length, `${at(point)} ${lost.join("; ")}`);
    }
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await settle();
  }
});

scenario("rtl-documents", async () => {
  await turnsForward("rtl paginated horizontal", "S09-rtl-arabic-script", "ArrowLeft");
  // Each section spans several spreads, all to the left of its first.
  await open("S09-rtl-arabic-script");
  const second = await press("ArrowLeft");
  check(
    "rtl paginated horizontal",
    "turns to the first section's second spread",
    second?.section === 0 && second.offset > 0,
    at(second),
  );
  const vertical = await open("S09-rtl-arabic-script", { readerWritingMode: "vertical" });
  check(
    "rtl paginated vertical",
    "opens settled with text shown",
    vertical.settled.settled &&
      vertical.state.shown > 0 &&
      vertical.first?.section === 0 &&
      vertical.first.offset !== null,
    at(vertical.first),
  );
});

// A section set right to left on its body alone pages right to left through all its pages.
scenario("rtl-bodies", async () => {
  const label = "rtl bodies paginated";
  const last = await turnsForward(label, "S09b-rtl-bodies", "ArrowLeft");
  check(label, "turns through the first section's later pages", last?.section === 0, at(last));
});

// A contents jump to a chapter after a lone image page shows the image and the chapter's first
// page together, in either page progression, and reopening there keeps the place.
scenario("image-spread-jumps", async () => {
  for (const book of ["S30-rtl-image-spread", "S30-ltr-image-spread"]) {
    const label = `image spread jump ${book.slice(4, 7)}`;
    await open(book);
    const jumped = await evaluate('__readerReal.adapter().goToContentsEntry("toc.2")');
    await settle();
    const shown = await firstVisible();
    const markers = await evaluate("__readerReal.visibleMarkers()");
    check(
      label,
      "shows the image beside the chapter's first page",
      jumped && shown?.mediaSections?.includes(1) && markers.includes("[30-000]"),
      `${at(shown)} ${markers.join(",")}`,
    );
    const saved = await savedMatchesPublished(book);
    check(label, "saves the published place", saved.ok, JSON.stringify(saved.saved));
    await setPreferences(DEFAULTS);
    await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
    const again = await reopened();
    const reopenedMarkers = await evaluate("__readerReal.visibleMarkers()");
    check(
      label,
      "reopens on the same spread",
      reopenedMarkers.includes("[30-000]"),
      `${at(again.first)} ${reopenedMarkers.join(",")}`,
    );
    const kept = await cdp.invoke("get_reading_position", { id: bookId[book] });
    check(
      label,
      "keeps the saved place after reopening",
      kept?.spineIndex === saved.saved?.spineIndex &&
        Math.abs(kept.progress - saved.saved.progress) < 1e-9,
      `${JSON.stringify(saved.saved)} -> ${JSON.stringify(kept)}`,
    );
    // A later spread of the chapter reopens as itself.
    const forward = book.startsWith("S30-rtl") ? "ArrowLeft" : "ArrowRight";
    await press(forward);
    await press(forward);
    const later = await evaluate("__readerReal.visibleMarkers()");
    const laterSaved = await savedMatchesPublished(book);
    await setPreferences(DEFAULTS);
    await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
    await reopened();
    const laterAgain = await evaluate("__readerReal.visibleMarkers()");
    check(
      label,
      "reopens a later spread as itself",
      later.length > 0 && !later.includes("[30-000]") && laterAgain[0] === later[0],
      `${later.join(",")} -> ${laterAgain.join(",")} (${JSON.stringify(laterSaved.saved)})`,
    );
  }
});

// A book that forces its bodies vertical reads horizontally in Horizontal, page by page.
scenario("drop-capitals", async () => {
  // Where each dropped capital stands against its lines, in pixels, and how many lines it moves.
  const measured = () =>
    evaluate(`(() => {
      const doc = __readerReal.sections()[0].document, view = doc.defaultView;
      const context = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas").getContext("2d");
      const glyph = (node, at, style) => {
        const range = doc.createRange(); range.setStart(node, at); range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect(), size = parseFloat(style.fontSize);
        context.font = style.fontStyle + " " + style.fontWeight + " 100px " + style.fontFamily;
        const m = context.measureText("H"), all = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
        const baseline = box.top + (box.height * m.fontBoundingBoxAscent) / all;
        return { top: baseline - (m.actualBoundingBoxAscent * size) / 100, baseline, right: box.right };
      };
      const one = (id) => {
        const p = doc.getElementById(id), own = p.querySelector("span");
        const letter = own ? own.firstChild : p.firstChild, rest = own ? own.nextSibling : p.firstChild;
        const style = view.getComputedStyle(p), cap = own ? view.getComputedStyle(own) : view.getComputedStyle(p, "::first-letter");
        const big = glyph(letter, 0, cap), left = p.getBoundingClientRect().left, lines = [];
        for (let i = own ? 0 : 1; i < rest.length && lines.length < 6; i++) {
          if (!rest.data[i].trim()) continue;
          const g = glyph(rest, i, style), r = doc.createRange(); r.setStart(rest, i); r.setEnd(rest, i + 1);
          if (!lines.length || g.baseline > lines.at(-1).baseline + 4) lines.push({ ...g, left: r.getBoundingClientRect().left });
        }
        const moved = lines.filter((line) => line.left > left + 4).length;
        return { moved, top: big.top - lines[0].top, foot: big.baseline - lines[Math.max(0, moved - 1)].baseline,
          gap: lines[0].left - big.right, size: parseFloat(cap.fontSize) / parseFloat(style.fontSize) };
      };
      return { own: one("own"), letter: one("letter") };
    })()`);
  const fits = ({ moved, top, foot, gap }) =>
    moved >= 2 && Math.abs(top) < 1.5 && Math.abs(foot) < 1.5 && gap > 0.5;
  const shown = (value) =>
    JSON.stringify(value, (_, v) => (typeof v === "number" ? +v.toFixed(2) : v));
  for (const readerLineHeight of [1.3, 1.65, 2.2]) {
    await open("S31-drop-capitals", { readerLineHeight, readerFontSize: 20 });
    const { own, letter } = await measured();
    const label = `drop capitals at line height ${readerLineHeight}`;
    check(label, "a floated capital stands on whole lines", fits(own), shown(own));
    check(label, "a ::first-letter capital stands on whole lines", fits(letter), shown(letter));
  }
  await open("S31-drop-capitals", { readerBookFormatting: true, readerFontSize: 20 });
  const { own } = await measured();
  check(
    "drop capitals",
    "Book's formatting leaves the book's own size",
    own.size === 2.5,
    shown(own),
  );
  await setPreferences({ readerBookFormatting: false });
});
scenario("forced-vertical", async () => {
  const label = "forced vertical in horizontal";
  const last = await turnsForward(label, "S13-forced-vertical", "ArrowRight", {
    readerWritingMode: "horizontal",
  });
  const shown = await layout();
  check(
    label,
    "lays its text out horizontally",
    shown?.writingMode === "horizontal-tb",
    shown?.writingMode,
  );
  check(label, "turns through the first section's later pages", last?.section === 0, at(last));
});

// Assets named by paths other than their relative ones load, in the section and its stylesheet.
scenario("asset-spellings", async () => {
  const label = "asset spellings";
  const opened = await open("S14-asset-spellings");
  check(label, "opens settled", opened.settled.settled, at(opened.first));
  const assets = await evaluate(`(async () => {
    const doc = __readerReal.sections()[0]?.document;
    if (!doc) return null;
    const images = [...doc.images];
    await Promise.all(images.map((image) => image.decode().catch(() => {})));
    const style = (selector) => doc.defaultView.getComputedStyle(doc.querySelector(selector));
    const background = style(".framed").backgroundImage;
    const url = background.slice(background.indexOf("(") + 1, background.lastIndexOf(")")).replaceAll('"', "");
    const drawn = url && (await new Promise((resolve) => {
      const probe = new Image();
      probe.onload = () => resolve(probe.naturalWidth);
      probe.onerror = () => resolve(0);
      probe.src = url;
    }));
    return {
      images: images.map((image) => image.naturalWidth),
      width: style(".framed").width,
      background: drawn ?? 0,
    };
  })()`);
  check(
    label,
    "loads the section's images",
    assets?.images.length === 2 && assets.images.every((width) => width === 320),
    JSON.stringify(assets?.images),
  );
  check(label, "applies the stylesheet", assets?.width === "64px", assets?.width);
  check(
    label,
    "loads the stylesheet's image",
    assets?.background === 320,
    String(assets?.background),
  );
});

scenario("fixed-layout", async () => {
  for (const book of ["S01-fxl-prepaginated", "S02-fxl-legacy-ibooks"]) {
    const label = `fixed layout ${book.slice(0, 3)}`;
    const opened = await open(book, { readerViewMode: "continuous", readerFontSize: 24 });
    check(
      label,
      "is detected as fixed layout and turns pages",
      opened.state.fixedLayout === true && opened.state.continuous === false,
    );
    const shown = await layout();
    check(
      label,
      "keeps the page's own root font size",
      shown !== null && shown !== undefined && shown.rootFontSize !== "24px",
      shown ? shown.rootFontSize : "no section shown",
    );
    await press("ArrowRight");
    const { published } = await state();
    check(
      label,
      "ArrowRight turns to the next page",
      published?.spineIndex >= 1,
      JSON.stringify(published),
    );
  }
});

// The displayed fixed-layout pages, in reading order, each as its section and its side of the
// reading area's center: L ends there, R starts there and C is centered on it.
const FIXED_PAGES = `(() => {
  const area = document.querySelector(".reader-viewport").getBoundingClientRect();
  const center = area.left + area.width / 2;
  return __readerReal.sections().map((view) => {
    const frame = view.frame.getBoundingClientRect();
    const page = view.document.querySelector(".page").getBoundingClientRect();
    const left = frame.left + page.left - center;
    const right = frame.left + page.right - center;
    const side = Math.abs(right) <= 2 ? "L" : Math.abs(left) <= 2 ? "R" :
      Math.abs(left + right) <= 2 ? "C" : \`?\${Math.round(left)},\${Math.round(right)}\`;
    return view.index + side;
  }).join(" ");
})()`;

// Fixed-layout pages pair as their declared sides set them, read in either direction, from
// the book's start: a turn, a reopened book and a page opened directly all show whole spreads,
// each page against the spine, a page alone on its own side, and in a window too narrow for a
// spread, a single page centered. The book's own spreads apply whatever the page layout.
scenario("fixed-layout-spreads", async () => {
  const label = "fixed-layout spreads right to left";
  await open("S16-fxl-rtl-spreads");
  const shown = [await evaluate(FIXED_PAGES)];
  for (const key of ["ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowRight"]) {
    await press(key);
    shown.push(await evaluate(FIXED_PAGES));
  }
  check(
    label,
    "turns through spreads paired from the cover, alone on the left",
    JSON.stringify(shown) === JSON.stringify(["0L", "1R 2L", "3R 4L", "5R 6L", "5R 6L", "3R 4L"]),
    shown.join(" | "),
  );
  const saved = await savedMatchesPublished("S16-fxl-rtl-spreads");
  check(label, "saves the spread's first page", saved.ok && saved.saved?.spineIndex === 3);
  await setPreferences({});
  await evaluate(`__readerReal.open(${JSON.stringify(bookId["S16-fxl-rtl-spreads"])})`);
  await reopened();
  const reopenedPages = await evaluate(FIXED_PAGES);
  check(label, "reopens on the same spread", reopenedPages === "3R 4L", reopenedPages);
  await press("ArrowRight");
  await press("ArrowRight");
  const start = await state();
  const coverPages = await evaluate(FIXED_PAGES);
  check(
    label,
    "turns back to the cover and publishes it",
    coverPages === "0L" && start.published?.spineIndex === 0 && !start.busy,
    `${coverPages} ${JSON.stringify(start.published)}`,
  );

  const ltr = "fixed-layout spreads left to right";
  await open("S16lr-fxl-ltr-spreads");
  const cover = await evaluate(FIXED_PAGES);
  await open("S16lr-fxl-ltr-spreads", {}, 2);
  const partnered = await evaluate(FIXED_PAGES);
  check(
    ltr,
    "shows the cover alone on the right and a right page beside its left page",
    cover === "0R" && partnered === "1L 2R",
    `${cover} | ${partnered}`,
  );
  await windows().command(`size ${app.pid} 760 900`);
  await delay(150);
  await settle();
  const single = await evaluate(FIXED_PAGES);
  await windows().command(`size ${app.pid} ${WIDTH} ${HEIGHT}`);
  await delay(150);
  await settle();
  check(ltr, "centers a single page in a narrow window", single === "1C", single);
});

// A book with more sections than WebView2 loads frames in a page lays out whole, keeping only
// the sections near its reading point loaded.
scenario("many-sections", async () => {
  const book = "S17-many-sections";
  const frames = () => evaluate(`document.querySelectorAll("iframe").length`);
  // The end of the section before can lie above the scroll container, inside the viewport.
  const shownFirst = () => evaluate("__readerReal.firstVisible({ clipped: true })");
  for (const viewMode of ["paginated", "continuous", "semi-continuous", "vn"]) {
    const label = `many sections ${viewMode}`;
    await setPreferences({ ...DEFAULTS, readerViewMode: viewMode });
    await startAt(bookId[book], 600);
    const started = Date.now();
    // When the Reader is ready: its first page shows, while the rest of the book loads.
    await evaluate(`(() => {
      const started = performance.now();
      window.__readyMs = undefined;
      __readerReal.open(${JSON.stringify(bookId[book])});
      const poll = () => {
        if (__readerReal.adapter()?.ready) window.__readyMs = Math.round(performance.now() - started);
        else setTimeout(poll, 20);
      };
      poll();
      return true;
    })()`);
    const opened = await reopened();
    const readyMs = await evaluate("window.__readyMs");
    const first = await shownFirst();
    check(
      label,
      "opens settled at its saved section",
      opened.settled.settled && first?.section === 600 && first.offset < 40,
      `${at(first)} in ${Date.now() - started} ms`,
    );
    // The book's first chapter holds 1000 sections, which semi-continuous view lays out whole.
    if (viewMode !== "semi-continuous")
      check(label, "shows its first page within 3 s", readyMs <= 3000, `${readyMs} ms`);
    else
      console.log(
        `  (semi-continuous shows section 600, in a 1000-section chapter, in ${readyMs} ms)`,
      );
    const loaded = await frames();
    check(label, "keeps only the sections near it loaded", loaded > 0 && loaded < 300, loaded);
    const jumped = await evaluate('__readerReal.adapter().goToContentsEntry("toc.1")');
    await settle();
    const shown = await shownFirst();
    check(label, "opens a distant chapter", jumped && shown?.section === 1000, at(shown));
    if (viewMode !== "vn") {
      await scroll(500, 4);
      await settle();
      const next = await shownFirst();
      check(label, "the wheel moves on from it", after(next, shown), at(next));
    }
    const saved = await savedMatchesPublished(book);
    check(label, "saves the published locator", saved.ok, JSON.stringify(saved.published));
    check(label, "still keeps only the sections near it loaded", (await frames()) < 300);
    // A jump as soon as the book shows, while the rest of it still loads.
    await setPreferences({ ...DEFAULTS, readerViewMode: viewMode });
    await startAt(bookId[book], 600);
    await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
    await bookShown();
    const jumpStarted = Date.now();
    const reached = await evaluate('__readerReal.adapter().goToContentsEntry("toc.1")');
    const jumpMs = Date.now() - jumpStarted;
    await evaluate("__readerReal.still()");
    const landed = await shownFirst();
    // Semi-continuous view shows its long first chapter whole, so the destination is added
    // already; in the other views the jump waits until the load adds it.
    check(
      label,
      "opens a distant chapter while the book loads",
      reached && landed?.section === 1000 && (viewMode !== "semi-continuous" || jumpMs <= 3000),
      `${at(landed)} in ${jumpMs} ms`,
    );
    await settle(30000);
    if (viewMode === "semi-continuous") {
      // A chapter of 50 sections shows without the rest of the book read or laid out.
      await setPreferences({ ...DEFAULTS, readerViewMode: viewMode });
      await startAt(bookId[book], 1020);
      const opening = Date.now();
      await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
      for (let i = 0; i < 600 && !(await evaluate("!!__readerReal.adapter()?.ready")); i++)
        await delay(50);
      const shownMs = Date.now() - opening;
      await evaluate("__readerReal.still()");
      const shown = await shownFirst();
      check(
        label,
        "shows a later chapter's first page within 3 s",
        shown?.section === 1020 && shownMs <= 3000,
        `${at(shown)} in ${shownMs} ms`,
      );
      await settle(30000);
    }
    if (viewMode === "continuous") {
      // A wheel from the book's start while the rest of it loads always shows text.
      await setPreferences({ ...DEFAULTS, readerViewMode: viewMode });
      await startAt(bookId[book], 0);
      await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
      await bookShown();
      const center = await evaluate(
        `(() => { const r = document.querySelector(".reader-viewport").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      );
      const blank = [];
      let previous;
      let advancing = 0;
      for (let step = 0; step < 15; step++) {
        await cdp.wheel(center.x, center.y, 700);
        await delay(450);
        const shown = await shownFirst();
        if (!shown) blank.push(step);
        else if (previous && after(shown, previous)) advancing++;
        previous = shown ?? previous;
      }
      check(
        label,
        "a fast wheel while the book loads always shows text",
        !blank.length && advancing >= 12,
        `blank at steps [${blank}], ${advancing} of 14 steps moved on, last ${at(previous)}`,
      );
      await settle(30000);
    }
  }
});

scenario("large-archive", async () => {
  const label = "large archive";
  const book = "S18-large-archive";
  const archive = statSync(books.find(({ name }) => name === book).path).size;
  await startAt(bookId[book]);
  // Count the bytes the page receives from the book protocol, from the open on.
  const opening = async () => {
    await setPreferences(DEFAULTS);
    await evaluate(`(() => {
      const fetch = window.fetch;
      window.__bookBytes = 0;
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (String(args[0]?.url ?? args[0]).includes("komori-book"))
          response.clone().arrayBuffer().then((body) => (window.__bookBytes += body.byteLength));
        return response;
      };
      return true;
    })()`);
    const started = Date.now();
    await evaluate(`__readerReal.open(${JSON.stringify(bookId[book])})`);
    const opened = await reopened();
    const ms = Date.now() - started;
    let counted = 0;
    for (let i = 0; i < 100 && !counted; i++, await delay(100))
      counted = await evaluate("__readerReal.adapter()?.progressCounts?.total ?? 0");
    return { opened, ms, counted, bytes: await evaluate("window.__bookBytes") };
  };
  for (const time of ["first", "again"]) {
    const { opened, ms, counted, bytes } = await opening();
    check(
      label,
      `opens settled at the start of the book, ${time}`,
      opened.settled.settled && opened.first?.section === 0 && opened.first.offset < 40,
      `${at(opened.first)} in ${ms} ms`,
    );
    check(label, `counts the book's progress, ${time}`, counted > 0, counted);
    check(
      label,
      `receives its documents, not the archive, ${time}`,
      bytes > 0 && bytes < 1024 * 1024,
      `${bytes} of ${archive} bytes`,
    );
  }
  const next = await press("ArrowRight");
  check(label, "turns a page", after(next, { section: 0, offset: 0 }), at(next));
});

// Each displayed SVG page whose label starts with `label`, in section `index` or any: its
// drawing's box, its body's (a fixed-layout page's, scaled into its frame), its frame's, the
// reading area's host, and its first drawn text's styles.
const svgPages = (label, index = null) =>
  evaluate(`(() => {
    const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    const host = document.querySelector(".reader-viewport__host").getBoundingClientRect();
    return __readerReal.sections()
      .filter((view) => ${index} === null || view.index === ${index})
      .flatMap((view) => {
        const doc = view.document;
        const frame = view.frame.getBoundingClientRect();
        const shifted = (r) => box(new DOMRect(r.left + frame.left, r.top + frame.top, r.width, r.height));
        return [...doc.querySelectorAll('svg[aria-label^="${label}"]')].map((svg) => {
          const text = svg.querySelector("text.ink");
          const style = text ? doc.defaultView.getComputedStyle(text) : null;
          return {
            section: view.index,
            page: doc.documentElement.hasAttribute("data-komori-svg-page"),
            image: shifted(svg.getBoundingClientRect()),
            sheet: shifted(doc.body.getBoundingClientRect()),
            frame: box(frame),
            host: box(host),
            text: style && { fontSize: style.fontSize, fill: style.fill },
          };
        });
      });
  })()`);

const inside = (inner, outer) =>
  !!inner &&
  !!outer &&
  inner.left >= outer.left - 1 &&
  inner.top >= outer.top - 1 &&
  inner.right <= outer.right + 1 &&
  inner.bottom <= outer.bottom + 1;
const size = (r) => ({ width: r.right - r.left, height: r.bottom - r.top });
const where = (r) =>
  r
    ? `${Math.round(r.right - r.left)}x${Math.round(r.bottom - r.top)} at ${Math.round(r.left)},${Math.round(r.top)}`
    : "none";

// SVG content documents in the spine, as the IDPF "SVG in Spine" sample has them: each opens and
// shows whole on its own page, at its drawing's proportions and its styles applied, in every
// view, and reading on crosses them into the text after them.
scenario("svg-spine", async () => {
  const book = "S19-svg-spine";
  const scrollOn = async () => {
    await scroll(450, 2);
    await settle();
  };
  const views = [
    ["paginated single", { readerPageLayout: "single" }, () => press("ArrowRight")],
    ["paginated double", { readerPageLayout: "double" }, () => press("ArrowRight")],
    ["semi-continuous", { readerViewMode: "semi-continuous" }, scrollOn],
    ["continuous", { readerViewMode: "continuous" }, scrollOn],
  ];
  for (const [view, patch, forward] of views) {
    const label = `svg spine ${view}`;
    for (const [index, name] of [
      [1, "art"],
      [2, "drawn"],
    ]) {
      const opened = await open(book, patch, index);
      const [shown] = await svgPages(name, index);
      const { width, height } = shown ? size(shown.image) : { width: 0, height: 0 };
      check(
        label,
        `opens on the ${name} SVG page, whole inside the reading area at its proportions`,
        opened.settled.settled &&
          !opened.state.error &&
          shown?.page &&
          inside(shown.image, shown.frame) &&
          inside(shown.image, shown.host) &&
          Math.abs(width / height - 600 / 900) < 0.02 &&
          height >= 0.6 * size(shown.host).height,
        shown
          ? `image ${where(shown.image)}; frame ${where(shown.frame)}; host ${where(shown.host)}`
          : `not displayed: ${JSON.stringify(opened.state)}`,
      );
      if (name === "drawn")
        check(
          label,
          "styles the drawn text from its stylesheet instruction and its style element",
          shown?.text?.fontSize === "36px" && shown.text.fill === "rgb(34, 34, 34)",
          JSON.stringify(shown?.text),
        );
    }
    const opened = await open(book, patch);
    const seen = new Set([0]);
    let stuck = 0;
    let last = opened.state.published;
    for (let i = 0; i < 60 && !seen.has(3); i++) {
      await forward();
      const first = await firstVisible();
      const now = (await state()).published;
      // A short last section can be reached with the page before it still at the top.
      for (const section of [now?.spineIndex, first?.section, ...(first?.mediaSections ?? [])])
        if (section !== undefined && section !== null) seen.add(section);
      // A page counts once part of its drawing is in the reading area.
      for (const { section, image, host } of [
        ...(await svgPages("art")),
        ...(await svgPages("drawn")),
      ])
        if (image.bottom > host.top && image.top < host.bottom) seen.add(section);
      stuck = JSON.stringify(now) === JSON.stringify(last) ? stuck + 1 : 0;
      last = now;
      if (stuck >= 3) break;
    }
    check(
      label,
      "reads on through both SVG pages into the text after them",
      seen.has(1) && seen.has(2) && seen.has(3) && stuck < 3,
      `${[...seen].join(",")} ${JSON.stringify(last)}`,
    );
    const saved = await savedMatchesPublished(book);
    check(label, "saves the published locator", saved.ok, JSON.stringify(saved.published));
  }
  // On a double page the two SVG pages share a spread, which the first of them locates.
  const label = "svg spine contents";
  await open(book, { readerPageLayout: "single" });
  const jumped = await evaluate('__readerReal.adapter().goToContentsEntry("toc.2")');
  await settle();
  const { published } = await state();
  const [drawn] = await svgPages("drawn", 2);
  check(
    label,
    "a contents entry opens its SVG page",
    jumped && published?.spineIndex === 2 && inside(drawn?.image, drawn?.host),
    JSON.stringify(published),
  );

  // A fixed-layout book of SVG pages fills each page at the size it declares, in spreads.
  const fixed = "S19fx-svg-spine-fixed";
  for (const viewMode of ["paginated", "semi-continuous", "continuous"]) {
    const label = `svg spine fixed layout ${viewMode}`;
    const opened = await open(fixed, { readerViewMode: viewMode });
    check(
      label,
      "is detected as fixed layout and turns pages",
      opened.state.fixedLayout === true && opened.state.continuous === false && !opened.state.error,
      JSON.stringify(opened.state),
    );
    const spreads = [];
    let filled = true;
    let detail = "";
    for (let i = 0; i < 3; i++) {
      if (i) await press("ArrowRight");
      const pages = await svgPages("page");
      spreads.push(pages.map(({ section }) => section).join(" "));
      // Each page is scaled whole into its frame, meeting it on one side, and its drawing
      // covers the page.
      for (const { section, image, sheet, frame, host } of pages) {
        const { width, height } = size(sheet);
        const slot = size(frame);
        const fills =
          ["left", "top", "right", "bottom"].every(
            (edge) => Math.abs(image[edge] - sheet[edge]) <= 2,
          ) &&
          Math.abs(width / height - 600 / 900) < 0.02 &&
          (Math.abs(width - slot.width) <= 2 || Math.abs(height - slot.height) <= 2) &&
          inside(sheet, frame) &&
          inside(image, host);
        if (!fills && filled) {
          filled = false;
          detail =
            `page ${section}: image ${where(image)}; page ${where(sheet)}; ` +
            `frame ${where(frame)}; host ${where(host)}`;
        }
      }
    }
    check(
      label,
      "turns through its spreads from the cover alone",
      JSON.stringify(spreads) === JSON.stringify(["0", "1 2", "3 4"]),
      spreads.join(" | "),
    );
    check(label, "each SVG page fills its page at its declared proportions", filled, detail);
  }
});

scenario("import-cycle", async () => {
  const label = "import cycle";
  const opened = await open("S06-css-two-root-cycle");
  check(
    label,
    "opens settled",
    opened.settled.settled && opened.first?.section === 0,
    at(opened.first),
  );
  const first = await layout();
  check(
    label,
    "applies both mutually importing stylesheets",
    first?.paragraphWeight === "700" && first?.headingWeight === "900",
    JSON.stringify(first),
  );
  for (let i = 0; i < 60 && ((await state()).published?.spineIndex ?? 0) < 2; i++)
    await press("ArrowRight");
  const reversed = await layout();
  check(
    label,
    "reaches the section linking them in the other order, styled the same",
    (await state()).published?.spineIndex === 2 &&
      reversed?.paragraphWeight === "700" &&
      reversed?.headingWeight === "900",
    JSON.stringify(reversed),
  );
});

scenario("reduced-motion", async () => {
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    check(
      "reduced motion",
      "the page reports reduced motion",
      await evaluate(`matchMedia("(prefers-reduced-motion: reduce)").matches`),
    );
    await turnsForward("reduced motion paginated", "S05-flow-paginated", "ArrowRight");
    await scrollsForward("reduced motion continuous", "S05-flow-paginated", {
      readerViewMode: "continuous",
    });
  } finally {
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  }
});

// ---------- Library drop ----------
// The browser delivers a file drop from outside the page, as WebView2 does for Explorer, with
// File objects backed by the dropped files; Komori's page hands them to native code. Explorer's
// own drag source is left to the release check.
const fileStamp = (path) => {
  const { mtimeMs, size } = statSync(path);
  return `${size} ${mtimeMs} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
};

async function dropOnLibrary(files) {
  await evaluate("location.href = '/library'; true").catch(() => {});
  await delay(500);
  for (let i = 0; i < 100; i++) {
    const loaded = await evaluate(
      `document.readyState === "complete" && !!document.querySelector("main")`,
    ).catch(() => false);
    if (loaded) break;
    await delay(200);
  }
  await evaluate(probe);
  const data = { items: [], files, dragOperationsMask: 1 };
  const replies = [];
  for (const type of ["dragEnter", "dragOver", "drop"])
    replies.push(await cdp.send("Input.dispatchDragEvent", { type, x: 400, y: 300, data }));
  return replies.find((reply) => reply.error)?.error;
}

async function libraryCount(title, expected, timeout = 15000) {
  let count;
  for (const end = Date.now() + timeout; Date.now() < end; await delay(250)) {
    count = (await cdp.invoke("list_library")).filter((book) => book.title === title).length;
    if (count === expected) break;
  }
  return count;
}

scenario("library-drop", async () => {
  const label = "library drop";
  const before = [fileStamp(dropFiles.book), fileStamp(dropFiles.text)];
  const error = await dropOnLibrary([dropFiles.book, dropFiles.text]);
  check(label, "the browser accepts the file drop", !error, JSON.stringify(error));
  const imported = await libraryCount(dropFiles.title, 1);
  check(label, "imports the dropped EPUB once", imported === 1, `${imported} records`);
  const library = await cdp.invoke("list_library");
  check(
    label,
    "imports nothing else from the drop",
    library.length === books.length + 1,
    `${library.length} books`,
  );
  const againError = await dropOnLibrary([dropFiles.book]);
  check(label, "the browser accepts the second drop", !againError, JSON.stringify(againError));
  // The second drop's import has ended once its notice names the book already there.
  const told = await until(
    () =>
      evaluate(
        `!!document.querySelector(".library-notice")?.textContent.includes("1 already in your library")`,
      ).catch(() => false),
    15000,
  );
  check(label, "the second drop finds the book already in the Library", told);
  const again = await libraryCount(dropFiles.title, 1, 1000);
  check(label, "dropping it again adds no second record", again === 1, `${again} records`);
  check(
    label,
    "leaves the dropped files unchanged",
    fileStamp(dropFiles.book) === before[0] && fileStamp(dropFiles.text) === before[1],
  );
});

// ---------- monitor size ----------
// Only a display scaled away from 100% tells physical and logical pixels apart.
scenario("monitor-size", async () => {
  const label = "monitor size";
  const [status, width, height, dpi] = (await windows().command(`monitor ${app.pid}`)).split(" ");
  const scale = Number(dpi) / 96;
  const size = await cdp.invoke("get_reader_monitor_size");
  check(
    label,
    `the Reader's monitor size is the monitor's in logical pixels (scale ${scale})`,
    status === "ok" &&
      Math.abs(size?.width - Number(width) / scale) < 1 &&
      Math.abs(size?.height - Number(height) / scale) < 1,
    `${width}x${height} physical at ${dpi} dpi -> ${size?.width}x${size?.height}`,
  );
});

// ---------- display scale change ----------
// Needs two monitors with different scale factors; skipped otherwise.
async function monitors() {
  const [status, ...areas] = (await windows().command("monitors")).split(" ");
  if (status !== "ok") return [];
  return areas.map((area) => {
    const [x, y, width, height, dpi] = area.split(",").map(Number);
    return { x, y, width, height, scale: dpi / 96 };
  });
}

scenario("display-scale-move", async () => {
  const label = "display scale move";
  const all = await monitors();
  const pair = all.flatMap((a) => all.filter((b) => b.scale !== a.scale).map((b) => [a, b]))[0];
  if (!pair) {
    console.log("  skip display scale move: needs two monitors with different scale factors");
    return;
  }
  await windows().command(`move ${app.pid} ${pair[0].x + 40} ${pair[0].y + 40}`);
  const book = "S11-vertical-rl-markers";
  await open(book, { readerWritingMode: "vertical" });
  for (let i = 0; i < 4; i++) await press("ArrowLeft");
  const published = (await state()).published;
  const point = await publishedPoint();
  for (const monitor of [pair[1], pair[0]]) {
    const scale = `scale ${monitor.scale}`;
    await windows().command(`move ${app.pid} ${monitor.x + 40} ${monitor.y + 40}`);
    await delay(1000);
    const settled = await settle();
    const size = await cdp.invoke("get_reader_monitor_size");
    const logical = await windows().command(`monitor ${app.pid}`);
    const [, width, height] = logical.split(" ").map(Number);
    check(
      label,
      `the Reader's monitor size follows the monitor (${scale})`,
      Math.abs(size?.width - width / monitor.scale) < 1 &&
        Math.abs(size?.height - height / monitor.scale) < 1,
      `${logical} -> ${size?.width}x${size?.height}`,
    );
    const now = (await state()).published;
    check(
      label,
      `keeps the reading point (${scale})`,
      settled.settled &&
        now?.spineIndex === published.spineIndex &&
        now.progress <= published.progress + 1e-9 &&
        (await pointVisible(point)),
      `${JSON.stringify(published)} -> ${JSON.stringify(now)}`,
    );
  }
  const saved = await savedMatchesPublished(book);
  check(label, "saves the published locator", saved.ok);
});

// ---------- built WebView security ----------
const cspDirectives = (policy) =>
  new Map(
    policy
      .split(";")
      .map((directive) => directive.trim().split(/\s+/u))
      .filter(([name]) => name)
      .map(([name, ...sources]) => [name.toLowerCase(), sources]),
  );

scenario("built-csp", async () => {
  const label = "built CSP";
  const configured = cspDirectives(
    JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8")).app.security.csp,
  );
  // The policy the WebView received with the application document.
  let documentHeaders;
  const off = cdp.on((method, params) => {
    if (method === "Network.responseReceived" && params.type === "Document")
      documentHeaders = params.response.headers;
  });
  await cdp.send("Network.enable");
  await evaluate("location.reload(); true").catch(() => {});
  await until(async () => documentHeaders !== undefined, 15000);
  off();
  await cdp.send("Network.disable");
  for (let i = 0; i < 100; i++) {
    const loaded = await evaluate(
      `document.readyState === "complete" && !!document.querySelector("main")`,
    ).catch(() => false);
    if (loaded) break;
    await delay(200);
  }
  await evaluate(probe);
  const header = Object.entries(documentHeaders ?? {}).find(
    ([name]) => name.toLowerCase() === "content-security-policy",
  )?.[1];
  check(label, "the application document carries a Content-Security-Policy header", header);
  const effective = cspDirectives(header ?? "");
  // Tauri adds hashes and nonces for its own scripts and styles, and nothing else.
  const added = /^'(nonce-[^']+|sha(256|384|512)-[^']+)'$/u;
  for (const [name, sources] of configured) {
    const got = effective.get(name) ?? [];
    const missing = sources.filter((source) => !got.includes(source));
    const extra = got.filter((source) => !sources.includes(source) && !added.test(source));
    check(
      label,
      `${name} is the configured policy`,
      got.length > 0 && missing.length === 0 && extra.length === 0,
      missing.length || extra.length ? `missing ${missing} extra ${extra}` : "",
    );
  }
  const unconfigured = [...effective.keys()].filter((name) => !configured.has(name));
  check(
    label,
    "adds only script hashes and nonces",
    unconfigured.every((name) =>
      effective.get(name).every((source) => source === "'self'" || added.test(source)),
    ),
    unconfigured.map((name) => `${name} ${effective.get(name).join(" ")}`).join("; "),
  );
  // The policy is enforced: none of these reach the network or run. DevTools evaluation is
  // exempt from the eval restriction unless asked not to be.
  const reply = await cdp.send("Runtime.evaluate", {
    returnByValue: true,
    awaitPromise: true,
    allowUnsafeEvalBlockedByCSP: false,
    expression: `(async () => {
    const violations = [];
    const record = (event) => violations.push(event.effectiveDirective);
    document.addEventListener("securitypolicyviolation", record);
    let evaluated = false;
    try { evaluated = eval("true"); } catch {}
    const inline = document.createElement("script");
    inline.textContent = "window.__readerRealInline = true";
    document.body.append(inline);
    inline.remove();
    const fetched = await fetch("https://example.com/").then(() => true, () => false);
    const image = await new Promise((done) => {
      const img = new Image();
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = "https://example.com/komori-csp-check.png";
    });
    await new Promise((done) => setTimeout(done, 300));
    document.removeEventListener("securitypolicyviolation", record);
    return { evaluated, inline: window.__readerRealInline === true, fetched, image, violations };
  })()`,
  });
  if (reply.error || reply.result?.exceptionDetails)
    throw new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails).slice(0, 800));
  const enforced = reply.result.result.value;
  check(label, "eval is refused", !enforced.evaluated);
  check(label, "an injected inline script does not run", !enforced.inline);
  check(label, "a remote fetch is refused", !enforced.fetched);
  check(label, "a remote image is refused", !enforced.image);
  check(
    label,
    "each refusal is a CSP violation",
    ["script-src", "connect-src", "img-src"].every((name) =>
      enforced.violations.some((directive) => directive.startsWith(name)),
    ),
    enforced.violations.join(" "),
  );
});

// ---------- updater signatures ----------
// This build's updater asks a local server instead of the GitHub releases and trusts the same
// key as the release build, so it must refuse every installer this server offers.
const UPDATE_PORT = 47653;

async function offerUpdate({ version, signature, payload }) {
  let served = 0;
  const server = createHttpServer((request, response) => {
    if (request.url === "/latest.json") {
      const platform = { url: `http://127.0.0.1:${UPDATE_PORT}/installer` };
      if (signature !== undefined) platform.signature = signature;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ version, platforms: { "windows-x86_64": platform } }));
    } else {
      served += Buffer.byteLength(payload);
      response.end(payload);
    }
  });
  await new Promise((done) => server.listen(UPDATE_PORT, "127.0.0.1", done));
  try {
    const offered = await cdp.invoke("check_for_update").catch((error) => error);
    const installed = await cdp.invoke("install_update").then(
      () => "installed",
      (error) => String(error.message),
    );
    return { offered, installed, served };
  } finally {
    await new Promise((done) => server.close(done));
  }
}

scenario("update-signatures", async () => {
  const label = "updates";
  const configured = JSON.parse(readFileSync(join(here, "tauri.conf.json"), "utf8")).plugins.updater
    .endpoints;
  if (configured[0] !== `http://127.0.0.1:${UPDATE_PORT}/latest.json`)
    throw new Error(`The smoke build's updater endpoint is not port ${UPDATE_PORT}.`);
  // Let the page's automatic check (5 s after it loads) pass first, so it does not find these
  // updates: earlier scenarios reload the page, so wait from its last load, not from launch.
  const loadedAt = await evaluate("performance.timeOrigin");
  await delay(Math.max(0, Math.max(launchedAt, loadedAt) + 7000 - Date.now()));
  const fixture = JSON.parse(
    readFileSync(join(root, "scripts", "fixtures", "update-signature.json"), "utf8"),
  );
  const pid = app.pid;
  for (const [name, offer] of [
    ["an installer signed with another key", fixture],
    ["an unsigned installer", { ...fixture, signature: "" }],
    ["an installer with no signature", { ...fixture, signature: undefined }],
  ]) {
    const { offered, installed, served } = await offerUpdate(offer);
    if (offered?.version) {
      check(label, `${name} is offered as ${fixture.version}`, offered.version === fixture.version);
      // A download that failed would also end in a refusal; the signature is checked after it.
      check(
        label,
        `${name} is downloaded before it is refused`,
        served === Buffer.byteLength(fixture.payload),
        `${served} bytes`,
      );
      check(
        label,
        `${name} is refused`,
        installed.includes("failure.updateSignature"),
        installed.slice(0, 200),
      );
    } else {
      // A manifest without a signature is refused when it is read.
      check(label, `${name} is refused`, String(offered?.message).includes("failure.updateCheck"));
    }
  }
  check(label, "Komori keeps running after refusing them", alive(pid));
});

// ---------- window lifecycle ----------
// These bring the window forward (a second launch shows and focuses it), so they run last.
const windowState = async (pid) => {
  const [status, visible, iconic] = (await windows().command(`state ${pid}`)).split(" ");
  return status === "ok" ? { visible: visible === "1", iconic: iconic === "1" } : null;
};

async function until(condition, timeout) {
  for (const end = Date.now() + timeout; Date.now() < end; await delay(100))
    if (await condition()) return true;
  return condition();
}

/** Starts Komori again with the same identity; resolves its exit code, or null if it stays. */
function secondLaunch(timeout = 15000) {
  const child = spawn(exe, [], { stdio: "ignore", env: appEnv() });
  return new Promise((done) => {
    const timer = setTimeout(() => {
      child.kill();
      done(null);
    }, timeout);
    child.on("exit", (code) => {
      clearTimeout(timer);
      done(code);
    });
  });
}

/** Sends the native close and resolves how long the process took to exit, or null. */
async function timedClose(timeout) {
  const pid = app.pid;
  const started = Date.now();
  await windows().command(`close ${pid}`);
  const exited = await until(() => !alive(pid), timeout);
  const elapsed = Date.now() - started;
  cdp?.close();
  if (!exited) process.kill(pid);
  await delay(1500);
  return exited ? elapsed : null;
}

scenario("single-instance", async () => {
  const label = "single instance";
  const pid = app.pid;
  await evaluate("window.__readerRealFirst = true");
  const code = await secondLaunch();
  check(label, "a second launch exits", code === 0, `exit ${code}`);
  check(
    label,
    "the first instance keeps running with the same page",
    alive(pid) && (await evaluate("window.__readerRealFirst === true")),
  );
  await windows().command(`minimize ${pid}`);
  check(label, "the window is minimized", (await windowState(pid))?.iconic);
  const again = await secondLaunch();
  const restored = await until(async () => {
    const state = await windowState(pid);
    return state?.visible && !state.iconic;
  }, 5000);
  check(label, "a second launch restores the minimized window", again === 0 && restored);
  await windows().command(`place ${pid} ${WIDTH} ${HEIGHT}`);
});

scenario("close-to-tray", async () => {
  const label = "close to tray";
  const pid = app.pid;
  await cdp.invoke("save_startup_preferences", { changes: { minimizeToTray: true } });
  try {
    await evaluate("window.__readerRealPage = 'kept'");
    await windows().command(`close ${pid}`);
    const hidden = await until(async () => (await windowState(pid))?.visible === false, 8000);
    check(label, "closing hides the window and keeps Komori running", hidden && alive(pid));
    // Past the native close deadline, a hide must not turn into an exit.
    await delay(6000);
    check(label, "keeps running past the close deadline", alive(pid));
    check(
      label,
      "keeps the same page while hidden",
      (await evaluate("window.__readerRealPage")) === "kept",
    );
    const code = await secondLaunch();
    const shown = await until(async () => (await windowState(pid))?.visible, 5000);
    check(label, "a second launch exits and shows the hidden window", code === 0 && shown);
    check(
      label,
      "shows the same page again",
      (await evaluate("window.__readerRealPage")) === "kept",
    );
  } finally {
    await cdp.invoke("save_startup_preferences", { changes: { minimizeToTray: false } });
    await windows().command(`place ${pid} ${WIDTH} ${HEIGHT}`);
  }
});

scenario("close-deadline", async () => {
  const label = "close deadline";
  // The page acknowledges an ordinary close well before the native deadline.
  const acknowledged = await timedClose(15000);
  check(
    label,
    "an acknowledged close exits before the five-second deadline",
    acknowledged !== null && acknowledged < 4000,
    `${acknowledged} ms`,
  );
  await launch();
  // A page that cannot answer: its script stops in the debugger before the close. A pause
  // requested while the page is idle can be dropped (as by a navigation) and the page then
  // answers at once, so the page is paused by a debugger statement and seen to be paused.
  let paused = false;
  const stop = cdp.on((method) => {
    if (method === "Debugger.paused") paused = true;
  });
  const enabled = await cdp.send("Debugger.enable");
  await cdp.send("Runtime.evaluate", { expression: "setTimeout(() => { debugger; }, 0)" });
  const stopped = !enabled.error && (await until(() => paused, 10000));
  stop();
  check(label, "the page is paused before its window closes", stopped);
  const unanswered = stopped ? await timedClose(20000) : null;
  check(
    label,
    "a close the page never acknowledges exits at the native deadline",
    unanswered !== null && unanswered >= 4500 && unanswered < 12000,
    `${unanswered} ms`,
  );
  if (!stopped) await closeApp();
  await launch();
});

scenario("engine", async () => {
  for (const readerViewMode of ["paginated", "continuous", "semi-continuous", "vn"]) {
    await open("S05-flow-paginated", { readerViewMode });
    const shown = await evaluate("__readerReal.adapter().inspect().engine");
    check("engine", `${readerViewMode} is shown by the chosen engine`, shown === engine, shown);
  }
});

// ---------- run ----------
let failed = false;
try {
  await launch();
  check(
    "setup",
    "a new installation opens in its setup",
    await until(() => evaluate("location.pathname === '/setup'"), 10000),
  );
  await cdp.invoke("finish_setup");
  if (ownPages) await evaluate(`localStorage.setItem("komori.readerPages", "own"); true`);
  const database = new DatabaseSync(join(dataDir, "library.sqlite3"), { timeout: 15000 });
  database.prepare("INSERT INTO library_folders (path) VALUES (?)").run(booksDir);
  database.close();
  const imported = await cdp.invoke("scan_library_folders", { operationId: null });
  const library = await cdp.invoke("list_library");
  for (const book of books) bookId[book.name] = library.find((b) => b.title === book.title)?.id;
  const missing = books.filter((b) => !bookId[b.name]).map((b) => b.name);
  if (missing.length)
    throw new Error(
      `Not imported: ${missing.join(", ")} (${JSON.stringify(imported).slice(0, 400)})`,
    );

  for (const { name, run } of scenarios) {
    if (only && !name.includes(only)) continue;
    console.log(name);
    try {
      await run();
    } catch (error) {
      check(name, "runs", false, String(error?.stack ?? error).slice(0, 400));
      if (!app || !alive(app.pid)) await launch();
    }
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  if (app && alive(app.pid) && !args.includes("--keep-open"))
    await closeApp().catch(() => process.kill(app.pid));
  windowControl?.quit();
}

const liveAfter = [stamp(liveStore), stamp(`${liveStore}-wal`)];
check(
  "isolation",
  "the real library was not touched",
  liveAfter.every((v, i) => v === liveBefore[i]),
);
mkdirSync(reportDir, { recursive: true });
writeFileSync(join(reportDir, "latest.json"), JSON.stringify(results, null, 1));
const failures = results.filter((r) => !r.ok);
console.log(`\n${results.length - failures.length}/${results.length} checks passed.`);
process.exit(failed || failures.length ? 1 : 0);
