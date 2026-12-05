import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { verifyApkSignature } from "./verify-apk-signature.mjs";

const fixture = JSON.parse(readFileSync("scripts/fixtures/apk-signature.json", "utf8"));
const signed = {
  pubkey: fixture.pubkey,
  signature: fixture.signature,
  data: Buffer.from(fixture.payload),
  name: fixture.name,
};
const release = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).plugins.updater;

describe("APK signature check", () => {
  it("accepts the APK its key signed under its own name", () => {
    expect(() => verifyApkSignature(signed)).not.toThrow();
  });

  it("refuses another key, changed bytes and another file name", () => {
    expect(() => verifyApkSignature({ ...signed, pubkey: release.pubkey })).toThrow(/another key/u);
    expect(() => verifyApkSignature({ ...signed, data: Buffer.from("apk bytez") })).toThrow(
      /does not match/u,
    );
    expect(() => verifyApkSignature({ ...signed, name: "Komori_1.2.4_android-arm64.apk" })).toThrow(
      /names Komori_1\.2\.3_android-arm64\.apk/u,
    );
  });
});

// The four places that spell the release files' names agree on them.
describe("release file names", () => {
  it("are the same in the workflow, the manifest, the website and the phone", () => {
    const workflow = readFileSync(".github/workflows/release.yml", "utf8").replace(/\r\n/gu, "\n");
    const site = readFileSync("site/assets/site.js", "utf8");
    const phone = readFileSync("src-tauri/src/phone_update.rs", "utf8");
    const manifest = readFileSync("scripts/release-manifest.mjs", "utf8");
    expect(workflow).toContain('"$nsis/Komori_${version}_x64-setup.exe"');
    expect(workflow).toContain('"release/Komori_${version}_android-arm64.apk"');
    const start = workflow.indexOf("- name: Check the APK's signature");
    const check = workflow.slice(start, workflow.indexOf("\n\n", start));
    expect(check).toContain(
      'node scripts/verify-apk-signature.mjs "release/Komori_${version}_android-arm64.apk"',
    );
    expect(check).not.toContain("SIGNING");
    expect(manifest).toContain("`Komori_${version}_x64-setup.exe`");
    expect(site).toContain('windows: "_x64-setup.exe"');
    expect(site).toContain('android: "_android-arm64.apk"');
    expect(phone).toContain('format!("Komori_{version}_android-arm64.apk")');
  });
});
