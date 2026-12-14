import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  androidLibraries,
  fallbackText,
  licenseChoices,
  noticeTarget,
  thirdPartyNotices,
} from "./third-party-notices.mjs";

/** Source files under `directory` whose header says they are adapted from other work. */
const adaptedSources = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return adaptedSources(path);
    if (!/\.(rs|ts|tsx|mjs|js|css)$/u.test(name)) return [];
    const header = readFileSync(path, "utf8").split("\n").slice(0, 5).join("\n");
    return /adapted (and modified )?from/iu.test(header) ? [path.replaceAll("\\", "/")] : [];
  });

// Binaries must carry the notices of everything they bundle; the release build generates them.
describe("third-party notices", () => {
  it("reads SPDX alternatives in both the current and the older slash form", () => {
    expect(licenseChoices("MIT OR Apache-2.0")).toEqual(["MIT", "Apache-2.0"]);
    expect(licenseChoices("MIT/Apache-2.0")).toEqual(["MIT", "Apache-2.0"]);
    expect(licenseChoices("(MIT OR GPL-3.0-or-later)")).toEqual(["MIT", "GPL-3.0-or-later"]);
  });

  it("gives a package without a license file its declared license with a copyright line", () => {
    expect(fallbackText("MIT/Apache-2.0", "Ada", process.cwd())).toMatch(
      /^Copyright \(c\) Ada\n\nPermission is hereby granted/u,
    );
    expect(fallbackText("MPL-2.0", "Ada", process.cwd())).toMatch(/^Mozilla Public License/u);
    expect(fallbackText("LicenseRef-Unknown", "Ada", process.cwd())).toBeNull();
  });

  it("covers the bundled packages, crates and vendored material", () => {
    const notices = thirdPartyNotices(process.cwd());
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    for (const name of Object.keys(manifest.dependencies)) {
      expect(notices).toMatch(
        new RegExp(`^${name.replace(/[/.]/gu, "\\$&")} \\S+ \\(npm\\)`, "mu"),
      );
    }
    expect(notices).toMatch(/^epubjs 0\.3\.93 \(npm\) — BSD-2-Clause\n {2}modified by Komori/mu);
    expect(notices).toContain("Copyright (c) 2013, FuturePress");
    expect(notices).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(notices).toMatch(/^tauri \S+ \(crate\)/mu);
    expect(notices).toMatch(/^Lapis f4eb29b \(vendored\) — GPL-3\.0$/mu);
    expect(notices).toMatch(
      /^Font Awesome Free wikipedia-w icon 7\.3\.1 \(vendored\) — CC-BY-4\.0$/mu,
    );
    expect(notices).toContain("Copyright 2026 Fonticons, Inc.");
    expect(notices).toContain("https://creativecommons.org/licenses/by/4.0/");
    expect(notices).toMatch(/^Yomitan Japanese transforms 67db60d \(adapted\)/mu);
    expect(notices).toMatch(
      /^Yomitan English transforms and language transformer d3c54c1 \(adapted\)/mu,
    );
    expect(notices).toMatch(
      /^Yomitan German, Spanish, French and Korean transforms d3c54c1 \(adapted\)/mu,
    );
    expect(notices).toContain("Copyright (C) Microsoft Corporation. All rights reserved.");
    expect(notices).toContain("GNU GENERAL PUBLIC LICENSE");
    // The installer includes these Reader fonts.
    for (const family of [
      "Zen Old Mincho",
      "Klee One",
      "Noto Sans JP",
      "Noto Sans SC",
      "Noto Sans KR",
    ])
      expect(notices).toContain(`${family} google/fonts 9710da1 (font) — OFL-1.1\n`);
    // cargo metadata downloads every crate's source when none is cached, which takes minutes.
  }, 300_000);

  it("is written by the production build and shipped with the installer", () => {
    const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
    expect(scripts.build).toMatch(/vite build && node scripts\/third-party-notices\.mjs$/u);
    expect(scripts["tauri:build"]).toContain("--config src-tauri/tauri.release.conf.json");
    const release = JSON.parse(readFileSync("src-tauri/tauri.release.conf.json", "utf8"));
    expect(release.bundle.licenseFile).toBe("../LICENSE");
    expect(Object.values(release.bundle.resources).sort()).toEqual([
      "LICENSE",
      "NOTICE",
      "THIRD-PARTY-NOTICES.txt",
      "komori-thumbnails.dll",
      "reader-fonts",
    ]);
    // Explorer's thumbnail handler is built before the app and shipped beside it; its crates are
    // all the app's own, so the notices cover it.
    expect(release.build.beforeBuildCommand).toMatch(
      /^pnpm build && cargo build --release .*-p komori-thumbnails$/u,
    );
    // The build fetches the included Reader fonts before the installer takes them.
    expect(scripts.build).toMatch(/^node scripts\/reader-fonts\.mjs && /u);
    expect(release.bundle.resources.fonts).toBe("reader-fonts");
  });

  it("names every adapted source file in NOTICE and the notices", () => {
    const sources = [...adaptedSources("src-tauri/src"), ...adaptedSources("src")];
    expect(sources).toContain("src-tauri/src/dictionary/deinflect/ar.rs");
    expect(sources).toContain("src-tauri/src/dictionary/deinflect/el.rs");
    const notice = readFileSync("NOTICE", "utf8").replace(/\s+/gu, " ");
    const script = readFileSync("scripts/third-party-notices.mjs", "utf8");
    for (const source of sources) {
      const name = source.slice(source.lastIndexOf("/") + 1);
      // Named by path, or by file name in a list after one ("de.rs, es.rs and ko.rs").
      const named = new RegExp(`[ /]${name.replace(".", "\\.")}(?![\\w.])`, "u");
      expect(notice, source).toMatch(named);
      expect(script, source).toMatch(named);
    }
    expect(notice).toContain("JP-study");
  });

  it("lists the phone's crates and AndroidX libraries when Tauri builds for Android", () => {
    expect(noticeTarget("android")).toBe("aarch64-linux-android");
    expect(noticeTarget(undefined)).toBe("x86_64-pc-windows-msvc");
    expect(androidLibraries(process.cwd()).map(({ name }) => name)).toEqual(
      expect.arrayContaining(["webkit", "appcompat", "material"]),
    );
    const notices = thirdPartyNotices(process.cwd(), "android");
    expect(notices).toMatch(/^androidx\.webkit:webkit \S+ \(android\) — Apache-2\.0$/mu);
    expect(notices).toContain("Apache License\n                        Version 2.0");
    expect(notices).toMatch(/^jni \S+ \(crate\)/mu);
    expect(notices).not.toMatch(/^webview2-com \S+ \(crate\)/mu);
  }, 300_000);

  it("copies LICENSE and NOTICE beside the notices, into the frontend both apps embed", () => {
    const folder = mkdtempSync(join(tmpdir(), "komori-notices-"));
    try {
      execFileSync(process.execPath, [
        "scripts/third-party-notices.mjs",
        join(folder, "THIRD-PARTY-NOTICES.txt"),
      ]);
      for (const name of ["LICENSE", "NOTICE"])
        expect(readFileSync(join(folder, name), "utf8")).toBe(readFileSync(name, "utf8"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 300_000);
});
