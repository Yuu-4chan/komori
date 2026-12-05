import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Android recreates an activity for a configuration change it does not handle itself, and
// Tauri keeps its Back handler on the first activity, so Back would then close Komori.
const main = "src-tauri/gen/android/app/src/main";

/** Every element of an XML file, in order, with its attributes; comments left out. */
function xmlElements(xml) {
  const elements = [];
  const tag = /<([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*"[^"]*")*)\s*\/?>/gu;
  for (const [, name, attributes] of xml.replace(/<!--[\s\S]*?-->/gu, "").matchAll(tag))
    elements.push({
      name,
      attributes: Object.fromEntries(
        [...attributes.matchAll(/([\w.:-]+)\s*=\s*"([^"]*)"/gu)].map((m) => [m[1], m[2]]),
      ),
    });
  return elements;
}

const manifestElements = () => xmlElements(readFileSync(`${main}/AndroidManifest.xml`, "utf8"));

describe("Android activity", () => {
  it("handles font, display size and layout direction changes itself", () => {
    const manifest = readFileSync(`${main}/AndroidManifest.xml`, "utf8");
    const changes = manifest.match(/android:configChanges="([^"]+)"/u)?.[1]?.split("|") ?? [];
    expect(changes).toEqual(
      expect.arrayContaining([
        "orientation",
        "screenSize",
        "smallestScreenSize",
        "screenLayout",
        "locale",
        "uiMode",
        "fontScale",
        "density",
        "fontWeightAdjustment",
        "layoutDirection",
      ]),
    );
  });

  it("keeps Komori's data out of Android backup and device transfer", () => {
    const manifest = readFileSync(`${main}/AndroidManifest.xml`, "utf8");
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    const rules = readFileSync(`${main}/res/xml/data_extraction_rules.xml`, "utf8");
    for (const section of ["cloud-backup", "device-transfer"]) {
      const body = rules.split(`<${section}>`)[1]?.split(`</${section}>`)[0] ?? "";
      expect(body).not.toContain("<include");
      for (const domain of ["root", "file", "database", "sharedpref", "external"])
        expect(body).toContain(`<exclude domain="${domain}" path="." />`);
    }
  });

  it("shares only AnkiDroid's media and downloaded updates through its file provider", () => {
    // Every element under <paths>: one without `path` would share its whole folder.
    const paths = xmlElements(readFileSync(`${main}/res/xml/file_paths.xml`, "utf8"))
      .filter((element) => element.name !== "paths")
      .map((element) => [element.name, element.attributes.path]);
    expect(paths).toEqual([
      ["cache-path", "ankidroid/"],
      ["cache-path", "updates/"],
    ]);
  });

  it("asks for only the permissions it uses and exports only its launcher activity", () => {
    const elements = manifestElements();
    expect(
      elements
        .filter((element) => element.name.startsWith("uses-permission"))
        .map((element) => element.attributes["android:name"]),
    ).toEqual([
      "android.permission.INTERNET",
      "android.permission.REQUEST_INSTALL_PACKAGES",
      "com.ichi2.anki.permission.READ_WRITE_DATABASE",
    ]);
    const components = elements.filter((element) =>
      ["activity", "activity-alias", "service", "receiver", "provider"].includes(element.name),
    );
    expect(
      components.map((element) => [
        element.name,
        element.attributes["android:name"],
        element.attributes["android:exported"],
      ]),
    ).toEqual([
      ["activity", ".MainActivity", "true"],
      ["provider", "androidx.core.content.FileProvider", "false"],
    ]);
    expect(elements.filter((element) => element.name === "intent-filter")).toHaveLength(1);
    expect(
      elements
        .filter((element) => element.name === "action" || element.name === "category")
        .map((element) => element.attributes["android:name"]),
    ).toEqual(["android.intent.action.MAIN", "android.intent.category.LAUNCHER"]);
  });

  it("refuses plain HTTP in the release app", () => {
    const application = manifestElements().find((element) => element.name === "application");
    expect(application.attributes["android:usesCleartextTraffic"]).toBe("${usesCleartextTraffic}");
    const gradle = readFileSync("src-tauri/gen/android/app/build.gradle.kts", "utf8");
    const defaults = gradle.slice(
      gradle.indexOf("defaultConfig {"),
      gradle.indexOf("buildTypes {"),
    );
    const release = gradle.slice(gradle.indexOf('getByName("release")'));
    expect(defaults).toContain('manifestPlaceholders["usesCleartextTraffic"] = "false"');
    expect(release).not.toContain("usesCleartextTraffic");
  });

  it("reads every element and attribute, whatever the spacing", () => {
    expect(
      xmlElements(`<!-- <uses-permission android:name="x" /> -->
        <paths><cache-path name="all" />
        <files-path
          name="a" path = "b/"/></paths>`),
    ).toEqual([
      { name: "paths", attributes: {} },
      { name: "cache-path", attributes: { name: "all" } },
      { name: "files-path", attributes: { name: "a", path: "b/" } },
    ]);
  });

  it("launches with Komori's icon, not the Android project's placeholder", () => {
    const manifest = readFileSync(`${main}/AndroidManifest.xml`, "utf8");
    expect(manifest).toContain('android:icon="@mipmap/ic_launcher"');
    expect(manifest).toContain('android:roundIcon="@mipmap/ic_launcher_round"');
    // scripts/app-icons.mjs renders them into src-tauri/icons/android and copies them here.
    const rendered = "src-tauri/icons/android";
    const files = readdirSync(rendered, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(rendered.length + 1));
    expect(files).toEqual(
      expect.arrayContaining([
        join("mipmap-anydpi-v26", "ic_launcher.xml"),
        join("mipmap-xxxhdpi", "ic_launcher_foreground.png"),
        join("mipmap-xxxhdpi", "ic_launcher_background.png"),
      ]),
    );
    for (const file of files)
      expect(
        readFileSync(join(`${main}/res`, file)).equals(readFileSync(join(rendered, file))),
        file,
      ).toBe(true);
  });
});

// Gradle 9.6.1's official checksums (https://gradle.org/release-checksums/): the wrapper JAR in
// the repository, and the distribution the wrapper downloads, which it refuses on a mismatch.
describe("Gradle wrapper", () => {
  it("is Gradle's own JAR and checks the distribution it downloads", async () => {
    const { createHash } = await import("node:crypto");
    const wrapper = "src-tauri/gen/android/gradle/wrapper";
    const jar = createHash("sha256").update(readFileSync(`${wrapper}/gradle-wrapper.jar`));
    expect(jar.digest("hex")).toBe(
      "497c8c2a7e5031f6aa847f88104aa80a93532ec32ee17bdb8d1d2f67a194a9c7",
    );
    const properties = readFileSync(`${wrapper}/gradle-wrapper.properties`, "utf8");
    expect(properties).toMatch(/distributions\/gradle-9\.6\.1-bin\.zip\r?\n/u);
    expect(properties).toContain(
      "distributionSha256Sum=9c0f7faeeb306cb14e4279a3e084ca6b596894089a0638e68a07c945a32c9e14",
    );
  });
});
