import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nsisMachine } from "./nsis-hooks.mjs";

const hooks = readFileSync("src-tauri/windows/installer-hooks.nsh", "utf8");
const classes = "Software\\Classes";
const epubClass = `${classes}\\Komori.EPUB`;
const thumbnailClass = `${classes}\\CLSID\\{926c88c4-506e-429b-808f-17c2be6eea16}`;
const handler = `${classes}\\.epub\\ShellEx\\{e357fccd-a995-4576-b01f-234630154e96}`;
const inproc = `${thumbnailClass}\\InprocServer32`;
const anotherHandler = "{11111111-2222-3333-4444-555555555555}";

/** A user's registry before Komori is installed: the class roots and, optionally, another app. */
function machine(registry = {}) {
  return nsisMachine(hooks, {
    registry: { [`${classes}\\CLSID`]: {}, ...registry },
  });
}

describe("installer hooks", () => {
  it("write Open with and the thumbnail handler, and remove every key they wrote", () => {
    const komori = machine();
    const before = komori.registry();
    komori.install();

    expect(komori.value(epubClass)).toBe("EPUB book");
    expect(komori.value(`${epubClass}\\DefaultIcon`)).toBe("C:\\Komori\\komori.exe,0");
    expect(komori.value(`${epubClass}\\shell\\open\\command`)).toBe(
      '"C:\\Komori\\komori.exe" "%1"',
    );
    expect(komori.value(`${classes}\\.epub\\OpenWithProgids`, "Komori.EPUB")).toBe("");
    expect(komori.value(`${classes}\\.epub`)).toBeUndefined();
    expect(komori.value(handler)).toBe("{926c88c4-506e-429b-808f-17c2be6eea16}");
    expect(komori.value(inproc)).toBe("C:\\Komori\\komori-thumbnails-1.0.0-1000.dll");
    expect(komori.value(inproc, "ThreadingModel")).toBe("Apartment");
    expect([...komori.files]).toEqual(["komori-thumbnails-1.0.0-1000.dll"]);
    expect(komori.value(thumbnailClass, "PreviousHandler")).toBeUndefined();

    komori.files.clear();
    komori.uninstall();
    expect(komori.registry()).toEqual(before);
    expect(komori.removedFolder).toBe(true);
  });

  it("keep another app's Open with entry, its .epub default and its thumbnail handler", () => {
    const komori = machine({
      [`${classes}\\.epub`]: { "": "Other.EPUB", "Content Type": "application/epub+zip" },
      [`${classes}\\.epub\\OpenWithProgids`]: { "Other.EPUB": "" },
      [handler]: { "": anotherHandler },
    });
    const before = komori.registry();
    komori.install();
    expect(komori.value(handler)).toBe("{926c88c4-506e-429b-808f-17c2be6eea16}");
    expect(komori.value(thumbnailClass, "PreviousHandler")).toBe(anotherHandler);
    expect(komori.value(`${classes}\\.epub`)).toBe("Other.EPUB");

    // An update installs again: the handler it replaced stays the one to put back.
    komori.uninstall({ update: true });
    komori.tick = 2000;
    komori.install();
    expect(komori.value(thumbnailClass, "PreviousHandler")).toBe(anotherHandler);

    komori.uninstall();
    expect(komori.registry()).toEqual(before);
  });

  it("leave a handler another app took back after Komori was installed", () => {
    const komori = machine();
    komori.install();
    const taken = nsisMachine(hooks, {
      registry: { ...komori.registry(), [handler]: { "": anotherHandler } },
    });
    taken.uninstall();
    expect(taken.value(handler)).toBe(anotherHandler);
    expect(taken.value(epubClass)).toBeUndefined();
    expect(taken.value(inproc)).toBeUndefined();
  });

  it("keep Open with and thumbnails through an update's uninstall", () => {
    const komori = machine();
    komori.install();
    const installed = komori.registry();
    komori.uninstall({ update: true });
    expect(komori.registry()).toEqual(installed);
    expect([...komori.files]).toEqual(["komori-thumbnails-1.0.0-1000.dll"]);
  });

  it("give each install a DLL name of its own while Explorer holds the earlier one", () => {
    const komori = machine();
    komori.install();
    komori.held.add("komori-thumbnails-1.0.0-1000.dll");
    komori.tick = 2000;
    komori.install();
    expect(komori.value(inproc)).toBe("C:\\Komori\\komori-thumbnails-1.0.0-2000.dll");
    expect([...komori.files].sort()).toEqual([
      "komori-thumbnails-1.0.0-1000.dll",
      "komori-thumbnails-1.0.0-2000.dll",
    ]);

    // Once Explorer lets go, the next install removes it.
    komori.held.clear();
    komori.held.add("komori-thumbnails-1.0.0-2000.dll");
    komori.tick = 3000;
    komori.install();
    expect([...komori.files].sort()).toEqual([
      "komori-thumbnails-1.0.0-2000.dll",
      "komori-thumbnails-1.0.0-3000.dll",
    ]);
  });

  it("never register the fixed DLL name when this install's name is already taken (B-5)", () => {
    const komori = machine();
    // A stale DLL of the same version and install tick that Explorer still holds.
    komori.files.add("komori-thumbnails-1.0.0-1000.dll");
    komori.held.add("komori-thumbnails-1.0.0-1000.dll");
    komori.install();
    const registered = komori.value(inproc);
    expect(registered).not.toBe("C:\\Komori\\komori-thumbnails.dll");
    expect(komori.files.has(registered.replace("C:\\Komori\\", ""))).toBe(true);
    expect(komori.files.has("komori-thumbnails.dll")).toBe(false);

    // So the next install's file copy never meets a DLL Explorer holds.
    komori.held.add(registered.replace("C:\\Komori\\", ""));
    komori.tick = 2000;
    expect(() => komori.install()).not.toThrow();
  });

  it("have Windows remove a DLL Explorer holds, and the folder, when it restarts", () => {
    const komori = machine();
    komori.install();
    komori.held.add("komori-thumbnails-1.0.0-1000.dll");
    komori.uninstall();
    expect(komori.afterRestart).toEqual(["komori-thumbnails-1.0.0-1000.dll", "C:\\Komori"]);
    expect(komori.value(inproc)).toBeUndefined();
  });

  it("carry an install under the former publisher over to the new key", () => {
    const komori = machine({ "Software\\Yuu-4chan\\Komori": { "": "D:\\Apps\\Komori" } });
    komori.run("KomoriAdoptLegacyInstall");
    expect(komori.value("Software\\Komori\\Komori")).toBe("D:\\Apps\\Komori");
    expect(komori.variable("INSTDIR")).toBe("D:\\Apps\\Komori");

    const fresh = machine();
    fresh.run("KomoriAdoptLegacyInstall");
    expect(fresh.value("Software\\Komori\\Komori")).toBeUndefined();
    expect(fresh.variable("INSTDIR")).toBe("C:\\Komori");
  });

  it("remove the former publisher's key after installing, and keep its other apps", () => {
    const komori = machine({
      "Software\\Yuu-4chan\\Komori": { "": "D:\\Apps\\Komori" },
      "Software\\Yuu-4chan\\Other": { "": "x" },
    });
    komori.install();
    expect(komori.registry()["Software\\Yuu-4chan\\Komori"]).toBeUndefined();
    expect(komori.value("Software\\Yuu-4chan\\Other")).toBe("x");

    const alone = machine({ "Software\\Yuu-4chan\\Komori": { "": "D:\\Apps\\Komori" } });
    alone.install();
    expect(alone.registry()["Software\\Yuu-4chan"]).toBeUndefined();
  });
});
