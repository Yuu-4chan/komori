import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  icoImages,
  namedSources,
  pathsIn,
  peSubsystem,
  peVersions,
  uninstallOrderProblems,
} from "./check-release.mjs";

/** A minimal PE image: DOS header, PE signature, subsystem and a fixed version resource. */
function pe(subsystem, [major, minor, patch]) {
  const bytes = Buffer.alloc(0x200);
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write("PE\0\0", 0x80, "latin1");
  bytes.writeUInt16LE(subsystem, 0x80 + 24 + 68);
  const info = 0x180;
  bytes.writeUInt32LE(0xfeef04bd, info);
  for (const offset of [8, 16]) {
    bytes.writeUInt32LE((major << 16) | minor, info + offset);
    bytes.writeUInt32LE(patch << 16, info + offset + 4);
  }
  return bytes;
}

describe("release checks", () => {
  it("read the PE subsystem and version", () => {
    expect(peSubsystem(pe(2, [1, 0, 0]))).toBe(2);
    expect(peSubsystem(pe(3, [1, 0, 0]))).toBe(3);
    expect(peVersions(pe(2, [1, 2, 3]))).toEqual({ file: "1.2.3.0", product: "1.2.3.0" });
    expect(() => peSubsystem(Buffer.alloc(0x100))).toThrow();
  });

  it("find absolute and source paths, not license text", () => {
    expect(pathsIn("see C:\\Users\\someone\\.cargo\\registry\\x.rs here")).toEqual([
      "C:\\Users\\someone\\.cargo\\registry\\x.rs",
    ]);
    expect(pathsIn("built in D:\\a\\komori\\komori\\src-tauri")).toEqual([
      "D:\\a\\komori\\komori\\src-tauri",
    ]);
    expect(pathsIn("from src-tauri/src/library.rs:42")).toEqual(["src-tauri/src/library.rs"]);
    expect(pathsIn("failed in src/features/reader/Reader.tsx")).toEqual([
      "src/features/reader/Reader.tsx",
    ]);
    expect(pathsIn("a) Disclaiming warranty s:\r\n\r\n (C) <year>")).toEqual([]);
    expect(
      pathsIn("modified in src-tauri/src/dictionary/deinflect.rs", [
        "src-tauri/src/dictionary/deinflect.rs",
      ]),
    ).toEqual([]);
  });

  it("allow every source path NOTICE and the third-party notes name", () => {
    const notes = [
      ...readFileSync("scripts/third-party-notices.mjs", "utf8").matchAll(/note: "([^"]*)"/gu),
    ].map((match) => match[1]);
    expect(pathsIn([readFileSync("NOTICE", "utf8"), ...notes].join(" "), namedSources)).toEqual([]);
  });

  it("read each image of an .ico file", () => {
    const ico = Buffer.alloc(6 + 32 + 5);
    ico.writeUInt16LE(2, 4);
    for (const [index, [size, offset]] of [
      [2, 38],
      [3, 40],
    ].entries()) {
      ico.writeUInt32LE(size, 6 + index * 16 + 8);
      ico.writeUInt32LE(offset, 6 + index * 16 + 12);
    }
    ico.write("abcde", 38, "latin1");
    expect(icoImages(ico).map((image) => image.toString("latin1"))).toEqual(["ab", "cde"]);
  });

  it("keep the uninstaller's removals after its running-app check", () => {
    const hooks = readFileSync("src-tauri/windows/installer-hooks.nsh", "utf8");
    // Tauri's template: the pre-uninstall hook, then the running-app check whose Cancel aborts,
    // then the files, and the post-uninstall hook at the end of the section.
    const template = [
      "Section Uninstall",
      "  !ifmacrodef NSIS_HOOK_PREUNINSTALL",
      "    !insertmacro NSIS_HOOK_PREUNINSTALL",
      "  !endif",
      '  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"',
      '  Delete "$INSTDIR\\${MAINBINARYNAME}.exe"',
      "  !ifmacrodef NSIS_HOOK_POSTUNINSTALL",
      "    !insertmacro NSIS_HOOK_POSTUNINSTALL",
      "  !endif",
      "SectionEnd",
    ].join("\n");
    expect(uninstallOrderProblems(hooks, template)).toEqual([]);
    const generated = "src-tauri/target/release/nsis/x64/installer.nsi";
    if (existsSync(generated))
      expect(uninstallOrderProblems(hooks, readFileSync(generated, "utf8"))).toEqual([]);

    // The order before 2.6.1: the removals in the pre-uninstall hook.
    expect(
      uninstallOrderProblems(
        hooks.replace("!macro NSIS_HOOK_POSTUNINSTALL", "!macro NSIS_HOOK_PREUNINSTALL"),
        template,
      ),
    ).toEqual([
      "NSIS_HOOK_PREUNINSTALL removes something before the running-app check",
      "NSIS_HOOK_POSTUNINSTALL does not unregister the thumbnail handler",
    ]);
    const hookFirst = template.replace(
      /( {2}!insertmacro CheckIfAppIsRunning[^\n]*\n)([\s\S]*?)( {2}!ifmacrodef NSIS_HOOK_POSTUNINSTALL\n.*\n.*\n)/u,
      "$3$1$2",
    );
    expect(hookFirst).not.toBe(template);
    expect(uninstallOrderProblems(hooks, hookFirst)).toEqual([
      "the uninstaller does not run the post-uninstall hook after its running-app check",
    ]);
  });

  it("build the thumbnail DLL where the installer takes it, whatever CARGO_TARGET_DIR says", () => {
    const config = JSON.parse(readFileSync("src-tauri/tauri.release.conf.json", "utf8"));
    const targetDir = config.build.beforeBuildCommand.match(
      /cargo build [^&]*--target-dir (\S+) [^&]*-p komori-thumbnails/u,
    )?.[1];
    expect(targetDir).toBe("src-tauri/target");
    const source = Object.keys(config.bundle.resources).find(
      (path) => config.bundle.resources[path] === "komori-thumbnails.dll",
    );
    // Resource paths are relative to src-tauri; the command runs in the repository root.
    expect(`src-tauri/${source}`).toBe(`${targetDir}/release/komori_thumbnails.dll`);
  });
});
