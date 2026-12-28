# Development workflow

## Sources of truth

| Source                      | Responsibility                               |
| --------------------------- | -------------------------------------------- |
| `AGENTS.md`                 | General agent workflow and repository rules. |
| Architecture/subsystem docs | Permanent contracts and decisions.           |
| Tests                       | Regression protection.                       |
| Code                        | Implementation reality.                      |

Each fact should have one home. Long-term behavior belongs in the authoritative docs and tests.

## Development cycle

small change → implementation → automated validation → real/manual validation when relevant → focused follow-up fix if needed → regression coverage.

Manual failures with real files outrank green synthetic tests: reproduce the problem, then improve both the implementation and its coverage.

Frontend tests wait with Testing Library's `findBy` and `waitFor`, or with `waitUntil` (`src/test/wait.ts`) where they wait on something other than the screen; all three share one 5 s budget, set in `src/test/setup.ts`, and a test checks that no test uses a bare `vi.waitFor`.

## Build and validation commands

- `pnpm install` installs the pinned dependencies.
- `pnpm tauri:dev` runs Komori with the Vite development server.
- `pnpm validate:task` runs formatting, lint, type, CSP, frontend and native checks with concise evidence, including clippy on the phone's native code (`--target aarch64-linux-android --lib`) when the Android target and `NDK_HOME` are present; elsewhere that check is reported as skipped.
- `.github/workflows/checks.yml` runs the same checks on GitHub for every pull request, every push to `main` and every release, the frontend, clippy and the Rust tests as three jobs on Windows, without secrets (clippy on all targets stands for `cargo check`); the phone's native code is left to the local check and the release's Android job.
- `pnpm validate:full` runs the same checks as the full local gate.
- `pnpm validate:release` additionally runs `cargo deny --workspace check` against `src-tauri/deny.toml` (licences that GPL-3.0 can include, crates.io only, RustSec advisories, each ignore with its reason) when cargo-deny is installed, reported as skipped otherwise, builds the frontend and runs the real-engine smoke test (`pnpm test:reader-real`) on synthetic EPUBs under an isolated app identifier, including the built WebView's effective CSP and the updater refusing installers not signed by the release key. With `KOMORI_READER_PAGES=own` it runs on Komori's own Paginated view instead of EPUB.js's.
- `pnpm android:dev` runs Komori on the connected Android device or emulator with the Vite development server; `pnpm android:build` builds the debug APKs for arm64 phones and the x86_64 emulator under `src-tauri/gen/android/app/build/outputs/apk/`. Both need the Android SDK and NDK (`ANDROID_HOME`, `NDK_HOME`) and a JDK (`JAVA_HOME`).
- A test build installs beside the release app on the same phone, as `app.komori.reader.test` named Komori Test, with its own data and pairing: build it with `KOMORI_TEST_BUILD=1` set (`$env:KOMORI_TEST_BUILD = "1"; pnpm tauri android build --debug --apk --target aarch64` in PowerShell, `--target x86_64` for the emulator), install it with `adb install -r src-tauri\gen\android\app\build\outputs\apk\universal\debug\app-universal-debug.apk`, and remove it with `adb uninstall app.komori.reader.test`. Without the variable, `pnpm android:dev` and `pnpm android:build` keep `app.komori.reader`. The Tauri CLI rewrites plain `applicationIdSuffix` lines in `build.gradle.kts`, so the test build sets it as `this.applicationIdSuffix`.
- `pnpm tauri:build` builds the release executable and the NSIS installer under `src-tauri/target/release/bundle/nsis/`.
- `pnpm tauri:release` builds the signed installer for a published release: `pnpm tauri:build`, then `node scripts/release-sign.mjs` (the Tauri signer alone, so the build never sees the key) and `node scripts/release-manifest.mjs`. It needs `TAURI_SIGNING_PRIVATE_KEY` (the private key or its path) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the environment, a version that matches in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and a `CHANGELOG.md` section for that version. It refuses to write `latest.json` unless the signature verifies against the public key in `tauri.conf.json`.
- `node scripts/check-release.mjs [--tag v<version>]` checks the built output: versions, GUI subsystem, bundled notices, paths, signing key and, after `tauri:release`, the signature and `latest.json`.
- Releases are made by `.github/workflows/release.yml`: pushing the tag `v<version>` builds, checks and signs on Windows and Linux in jobs that run at the same time (the checks of `checks.yml`, cargo-deny 0.22.3 pinned by checksum, the real-engine Reader test, the installer and the APK) and, once all of them pass, attaches `Komori_<version>_x64-setup.exe`, its `.sig`, `latest.json`, `Komori_<version>_android-arm64.apk` and `SHA256SUMS.txt` to a draft release; installed copies find it through `releases/latest` once the draft is published. The steps before and after are in `release-checklist.md`; `node scripts/release-books.mjs <folder>` writes its synthetic books and `node scripts/update-rehearsal.mjs build | serve <folder>` rehearses an update before publishing.
- `python scripts/vertical-marks-font.py` (needs `pip install fonttools`) redraws `src/features/reader/fonts/vertical-marks.ttf`, the marks of vertical text; run it after changing their shapes.
- Generated validation files are ignored under `artifacts/`; never commit them.

## Website

`site/` is the project's website: a landing page (`index.html`) and the user documentation (`docs/index.html`), as static files with no build step. `.github/workflows/pages.yml` publishes it to GitHub Pages at `https://yuu-4chan.github.io/komori/` whenever `site/` changes on `main`.

- Its download buttons ask the GitHub API for the latest release in the browser and fall back to the releases page, so a release needs no change to the site.
- The pages allow only their own files and, on the landing page, `api.github.com` (the Content Security Policy in each `<head>`): styles, scripts, fonts and images stay in `site/assets/`, with no inline styles or scripts.
- URLs are relative, because the site is served from `/komori/`.
- The site looks like the application, not like a product landing page: a floating rounded top bar (Features, Windows, Android, Docs, GitHub), a centered hero with the app icon, the name, its summary and the two download buttons side by side (the visitor's platform first and filled), then the Library on Windows with the phone over its corner. The hero is the page's only download place. Further down are group headings over a hairline, the other Windows screens as thumbnails that open large, and grouped panels with accent icon tiles for features. Each screenshot appears once on the page. Its text says what Komori does in plain words; headings are names (Features, Windows, Android, Themes), with no slogans.
- It wears the application's themes: Hojicha in light mode and Ember in dark mode until the visitor chooses one of the eight in the Themes section, which is remembered in the browser (`assets/theme.js` applies it before the page is drawn). Each theme is four colors in `site/assets/site.css`, copied from `src/features/appearance/appThemes.ts`, and the rest are mixed from them.
- The top bar's logo and the hero's app icon follow the theme's accent. `node scripts/site-brand.mjs` draws them from `src/brand/komori.svg` and the application themes into `site/assets/logo/` and `site/assets/icon/` (the logo on the app icons' tile, in the accent); run it after changing the logo or the themes. `site/assets/icon.svg`, the favicon, is the default app icon, copied by `node scripts/app-icons.mjs`.
- When a release changes what users see or do, update the documentation page and retake the affected screenshots in `site/assets/img/`.

The plain design guide is `design.md`; runtime design values remain in application themes, Reader themes, and CSS tokens.

## Local configuration

Machine-specific paths and private workflow steps belong in the untracked `docs/local-development.md`, never in tracked files or production configuration. Agents read it when it exists. A minimal one names the read-only test folders:

```text
EPUB: <path to a folder of EPUB files>
DICT: <path to a folder of dictionary ZIP archives>
```

Never copy these files into the repository, tests or fixtures.
