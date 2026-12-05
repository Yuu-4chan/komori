// Checks the phone APK's `.sig` as the phone does before installing it (`phone_update::verified`):
// signed by the key in tauri.conf.json, and naming this file in its trusted comment.
// Usage: node scripts/verify-apk-signature.mjs <apk>
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { verifySignature } from "./release-manifest.mjs";

/** Throws unless `signature` signs `data` with `pubkey` and names the file `name`. */
export function verifyApkSignature({ pubkey, signature, data, name }) {
  // The Tauri signer records no version for a file it signs alone: the name carries it.
  verifySignature({ pubkey, signature, data, version: undefined });
  const trusted = Buffer.from(signature.trim(), "base64").toString("utf8").split(/\r?\n/u)[2];
  const file = trusted
    ?.slice("trusted comment: ".length)
    .split("\t")
    .find((field) => field.startsWith("file:"))
    ?.slice("file:".length);
  if (file !== name) throw Error(`The APK signature names ${file ?? "no file"}, not ${name}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const apk = process.argv[2];
  const { pubkey } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).plugins.updater;
  verifyApkSignature({
    pubkey,
    signature: readFileSync(`${apk}.sig`, "utf8"),
    data: readFileSync(apk),
    name: basename(apk),
  });
  console.log(`${basename(apk)}: the signature verifies against the release key.`);
}
