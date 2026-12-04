// Signs the built NSIS installer for the updater, bound to its version, and writes the `.sig`
// beside it. The build runs before this without the signing key in its environment, so no build
// script, proc-macro or package step can read the key; this step runs only the Tauri signer.
// Needs TAURI_SIGNING_PRIVATE_KEY (or TAURI_SIGNING_PRIVATE_KEY_PATH) and its password. Run after
// `pnpm tauri:build`, then `node scripts/release-manifest.mjs`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const installer = join(
  root,
  "src-tauri",
  "target",
  "release",
  "bundle",
  "nsis",
  `Komori_${version}_x64-setup.exe`,
);

if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH) {
  console.error("Set TAURI_SIGNING_PRIVATE_KEY (and its password) to sign the installer.");
  process.exit(1);
}
if (!existsSync(installer)) {
  console.error(`No installer for ${version}; run pnpm tauri:build first.`);
  process.exit(1);
}

const cli = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const result = spawnSync(
  process.execPath,
  [cli, "signer", "sign", "--app-version", version, installer],
  // The signer prints the signature and its public key; the `.sig` file is what is kept.
  { stdio: ["ignore", "ignore", "inherit"] },
);
if (result.status !== 0) {
  console.error("The Tauri signer could not sign the installer.");
  process.exit(result.status ?? 1);
}
if (!existsSync(`${installer}.sig`)) {
  console.error(`The signer wrote no ${installer}.sig.`);
  process.exit(1);
}
console.log(`Signed ${installer}`);
