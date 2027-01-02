# Komori architecture

This document describes how Komori is built and the contracts its subsystems keep. It is written for anyone changing the code: read the overview and the map first, then only the sections for the area you are working in. Code and tests are the final authority; when this document disagrees with them, the document is corrected.

## Overview

Komori is a Tauri 2 desktop application for Windows, also built for Android phones (see Android). The interface is a React and TypeScript application running in WebView2; everything that touches the filesystem, a database or the network is Rust in `src-tauri/`, reached through Tauri commands and events. The frontend never receives a private source path: books and dictionaries are referred to by Komori-owned IDs.

- **Library.** EPUBs are imported by reference, never copied or modified. Native code keeps the catalog, covers, reading positions, bookmarks, notes and reading sessions in `library.sqlite3` in the application-data folder.
- **Reader.** Komori's own renderer (`src/features/reader/`) reads a book, lays it out in pages or as a scroll, and owns vertical text, themes and the scanning used by lookup. Book files, covers and Reader fonts are served by native `komori-book`, `komori-cover` and `komori-font` protocols; book content is never given generic filesystem, network or database access, and runs under the application's Content-Security-Policy.
- **Dictionary.** Imported dictionary archives (Yomitan format) are parsed natively into their own `dictionaries.sqlite3`. Lookup (deinflection, longest-match scanning, term, kanji, frequency and pitch data) is native; the Reader popup and the Dictionary page render its results.
- **Anki.** Cards are built natively from saved templates and sent to AnkiConnect on the local machine.
- **Discord.** When the reader turns it on, the status of the book open in the Reader is sent natively to the Discord app on the same computer through its local IPC pipe.
- **Devices.** When the reader allows it, Komori PC serves its Library and dictionaries over the local network to phones paired with a code, and Komori on the phone opens, keeps and copies them (see Devices and PC link).
- **Preferences** (appearance, Reader, popup, startup, window and Anki settings) are validated records in the same database's `preferences` table, read and written only by native code.

## Repository map

```text
src/                    frontend (React, TypeScript)
  app/                  app-wide behavior: navigation, window lifecycle, autoscroll, WebView surfaces
  brand/                logo and app-icon palettes
  components/ui/        reusable primitives
  components/layout/    application shell and window controls
  features/<area>/      one folder per area: reader, library, dictionary, anki, appearance,
                        motion, statistics, backup, startup, updates, storage, selection, operations
  pages/                one component per route
  i18n/                 interface languages (messages/) and failure-code text
  mobile/               the phone's shell, Library, Settings and touch Reader (Android only)
  styles/               tokens, themes and the CSS for each area
src-tauri/              native application (Rust)
  src/                  one module per area; lib.rs builds the app and registers commands
  src/epub/, dictionary/, anki/, backup/, reader_fonts/, startup/
                        larger areas split into submodules
  thumbnails/           Explorer's EPUB thumbnail handler (Windows DLL), sharing src/epub/
  capabilities/         Tauri permissions for the main window
  vendor/               vendored third-party sources (the Lapis note type)
  tauri.conf.json       application config; tauri.release.conf.json is merged
                        for release builds, tauri.android.conf.json for Android
  gen/android/          the Android project, with Komori's Kotlin plugin
scripts/                build, validation, release and maintenance scripts (Node)
  reader-real/          real-engine Reader smoke test
docs/                   this documentation
```

## Baseline stack

- Tauri 2, Rust and WebView2 on Windows; Android System WebView on Android 10 and later
- React 19, React Router 7, TypeScript and Vite, with pnpm
- Komori's own EPUB renderer in the web view, without a renderer library
- SQLite (`rusqlite`) only for Komori-owned durable state
- plain CSS in `src/styles/`, built on the tokens in `tokens.css` and the themes in `theme.css`
- self-hosted Inter variable font (`@fontsource-variable/inter`) for application chrome
- Phosphor Icons for interface icons
- Vitest and Testing Library for frontend tests; `cargo test` for native tests

Do not add a large UI or state-management framework without a demonstrated need.

## Contents

- Application: Frontend boundaries, Native/backend ownership, Appearance preferences, Settings navigation, Animations, Shortcuts, Window size, Closing, Renderer recovery, Opening books from folders, Explorer thumbnails, Startup preferences, Updates, Backups, Discord status, Android, Devices and PC link
- Library: Library presentation, Book progress, Reading sessions, Statistics
- Reader: EPUB subsystem, Reading position, Reader presentation, Reader themes, Reader images, Reader find in book, Reader bookmarks, Reader notes, Reader Wikipedia, Reader lookup
- Dictionary and Anki: Dictionary subsystem, Anki cards
- Building and validation: Validation and builds

## Frontend boundaries

React Router owns URL-backed boundaries for Library, Reader, Dictionary, Statistics, and Settings. `AppShell` owns the persistent frame for Library, Dictionary, Statistics, and Settings: a top bar that is also the window's title bar (brand, the Library's search, Settings (`aria-current="page"` while open) and Add books on every page, and the window controls) and a floating bottom dock (Dictionary, Library, Statistics) over one scrolling main surface. The top bar comes first in the document, so Tab reaches it before the page, and the dock last. Reader is a separate full-window route with its own chrome, sidebar, viewport, and footer. It is code-split with `React.lazy`, so the renderer stays out of the startup bundle until a Reader route opens. One Suspense boundary holds all the routes: a router navigation is a transition, so while the Reader chunk loads the page being left stays on screen, and the Reader shows as soon as its chunk is ready. A boundary mounted with the Reader route would show its placeholder instead, which React keeps on screen for at least 300 ms, delaying the first book opened in each session by that much. Only a first render, such as a reload on a Reader URL, shows the placeholder. A page with nothing to show yet shows an empty state, never sample data.

The main window has no system frame (`decorations: false`, with the system shadow, so Windows still resizes it from its edges and maximizes it to the work area). The top bar is a `data-tauri-drag-region="deep"`: its empty parts drag the window and a double-click maximizes or restores it, while its controls keep their clicks. `WindowControls` draws minimize, maximize/restore (following `onResized`), and close with the Windows glyph font, flush in the top right; close goes through the normal close path. The Reader, outside the shell, has its own drag strip along the top and the same controls in the top right of its reading area, in the Reader theme's footer color. A modal dialog (`ConfirmDialog`, the font manager, the image viewer) makes the page behind it inert, so it renders `DialogCaption` in its own top layer: a 2rem drag strip along the top with the same controls on its right (light in the image viewer). Those controls are out of the dialog's Tab order and never take focus on click, so the dialog's focus trap and Esc stay as they are. A click on such a dialog's backdrop closes it only when the press began on the backdrop too (`useBackdropDismiss`), so a text selection or drag released outside keeps it open. Nothing renders outside the desktop application, nor on the phone, whose window has no title bar. The top bar's controls float as frosted glass once the main surface scrolls under them. The search, Settings and Add books are the same on every page. On another page the shell draws its own copy of the Library's search: typing in it (once an IME commits) opens `/library` with the text as navigation state (`librarySearchState`), and the Library starts searching for it with its field focused and the caret at the end; Add books there opens the Library and starts the import, so the Library shows its results. Add books runs the shared import (`libraryImport.ts`), which the Library's own empty-state action also uses; one picker opens at a time, and each finished import makes the Library list again. Theme choice lives in Settings. The search slot (`src/components/layout/shellSlots.ts`) keeps the same width on every page; the Library renders its own search there through a portal, and renders it in place outside the shell, as in tests. The dock marks the current destination with `aria-current`, an accent tint, and a larger icon. Another route opens the main surface at its top; the Library restores its own place (see Library presentation). At `820px` and below the brand hides and the search takes the bar's free width; the dock stays, with smaller items.

`AppearanceProvider` owns application theme, accent, and every Reader appearance setting, including the wheel step and lookup popup theme, dimensions, and corner radius, and applies one semantic CSS-token layer at the document root. These appearance preferences are saved natively (see Appearance preferences). In the desktop application the provider renders nothing until the saved preferences load, so a saved theme never flashes the default. A load that fails shows the defaults, and so does one that takes over 2 s. A late result still applies when nothing was changed. Changes made before the saved record is known are kept and nothing is written: they apply over the record once it loads (a failed load is retried on the next change), so a write never replaces saved preferences with unseen defaults and a late load never undoes a newer change. Otherwise each change is saved at once. A change made during a write is saved after it, and of several such changes only the latest is written. Outside the desktop application, as in tests, the provider has no store and renders the defaults at once.

A root error boundary (`src/app/AppErrorBoundary.tsx`) replaces the app with a Reload action when rendering throws, instead of leaving a blank window. Each lookup entry (Dictionary page and Reader popup) has its own boundary, so an entry whose imported data cannot be rendered shows a one-line failure in its place and the other entries stay. The Reader adapter's typed errors are not routed through these boundaries.

Accent tokens separate decorative base color from contrast-sensitive ink and action roles. User-selected accent values are mixed toward known light/dark anchors before they are used for text or button backgrounds, so custom colors do not silently make controls unreadable. Muted text tokens remain readable on their supported theme surfaces.

Brand presentation goes through `src/brand/BrandMark.tsx`, which draws the logo in `src/brand/komori.svg`. The logo is pixel art on a 32 by 32 grid whose own style mixes every shade from the theme's `--logo-base`. The app icons are the same drawing in fixed colours on a tile of four bands, one SVG each in `src/brand/icons/`. `node scripts/app-icons.mjs` renders the window, tray and executable icons from those SVGs, each size reduced from one large picture, and the default icon's Android launcher icons: legacy ones from the tile and adaptive layers (`adaptiveIconLayers` in `scripts/icon-art.mjs`: the tile's bands, and the drawing alone inside the safe zone) into `src-tauri/icons/android` and the Android project's `res`, which a test keeps identical; the NSIS installer uses `icons/icon.ico` too, and `scripts/check-release.mjs` checks both executables carry its images; replacing the logo changes no page layout.

Komori draws its own versions of WebView2's browser surfaces (`src/app/nativeSurfaces.ts`, hosted by `NativeSurfaces` in `src/components/layout/`). Each guarded document (the app, and each book section the Reader shows) holds an element's `title` aside while the pointer is over it and shows it in Komori's tooltip after 600 ms (on a touch screen, which has no hovering, while a press is held as long, disabled controls included, and for 1.5 s after the finger lifts, so the lookup's blocked + gives its reason on the phone); answers a right-click that no Komori menu took with Komori's text menu (Cut, Copy, Paste and Select all in a text field, Copy for selected text, nothing elsewhere; an open menu takes Escape and the arrow keys before any other key handler, so Escape closes only the menu); opens Komori's option list for a `<select>` (pointer, Enter, Space, F4 or Alt+arrow; arrows, Home/End, letters, Escape and Tab inside) and for a field's datalist suggestions (focus stays in the field; arrows and Enter choose), changing the real control so React and tests see a normal change (pressing an open select again dismisses its list without changing its value); and, after the app's own handlers, cancels browser shortcuts (Ctrl+F/G/H/J/N/O/P/R/S/U, F3, F5, F7, matched by the key's place under a non-Latin layout as WebView2 matches them; see Shortcuts), link and image drags, links, addresses or text dropped anywhere but a text field (dropped files still reach the Library), the native middle-button default (Komori owns autoscroll), and modified or middle clicks on links that would open a browser window. Popups for controls inside a modal dialog render inside it. Paste reads the clipboard natively (`read_clipboard_text`, Windows Unicode text, cut at 1M characters) because the web clipboard read shows WebView2's permission prompt. The window is built with WebView2's general autofill off, so no browser suggestion list appears under fields. Every enabled button, select and option shows the hand cursor unless a component chooses another. The color field's swatch opens Komori's picker (saturation and brightness square, hue bar, pointer and arrow keys, Shift for larger steps) instead of the system color dialog. Each surface opens inside the open modal dialog that holds the element it belongs to (the titled element, the pressed field), so it is never drawn under that dialog; a book section's lists are placed in window coordinates, and in the mirrored interface a list starts at its control's right edge. A chosen suggestion is set before its list closes. The right-click menus (`ContextMenu`) open toward the reading direction's end and below the pointer, flip to its other side where that side has no room, and close on Tab or when focus leaves them.

The root turns Android's blue tap highlight off (`-webkit-tap-highlight-color`, which inherits), for every control and tappable row. Reusable primitives live in `src/components/ui/`: `Button`, `IconButton`, `MenuButton`, `ContextMenu`, `ContextToolbar` (the Reader's right-click toolbar: a `role="toolbar"` row of icon buttons named by `aria-label` and `title`, centred just above its point, below it (or below the selection's foot) without room, kept 8 px inside the window; the arrows, Home and End move between buttons, Enter acts once after it closes, and Escape, Tab, a press elsewhere, a wheel, a resize or leaving the window close it and give focus back), `Select` (its name is text that labels the select by `aria-labelledby`, not a `<label>`, so a press on the name does not open the options), `SegmentedControl` (labelled as `ChoiceField`; text or icon choices, the Library's grid/list and Statistics' script choice included), `ToggleSetting` (a `role="switch"` row; disabled is `aria-disabled`, so focus stays on it while its save runs), `SettingsLoadError` (a card's one failure row with Try again), `RemoveButton`, `radioGroup` (arrow keys for a grid of radio choices), `useMenu`, `Stepper`, `TextField`, `ColorField`, `SelectionBox`, `Card`, `EmptyState`, `ConfirmDialog`, `NoticeClose` and `ErrorBoundary`. The shell's own parts (`AppShell`, `PageHeader`, `WindowControls` with `DialogCaption`, `NativeSurfaces`) live in `src/components/layout/`. New UI should reuse these before adding another.

The UI uses local React state for Library loading/import/relink/removal results plus Context only for appearance. It does not introduce a general-purpose client store. Library cards share a reusable accessible context-menu surface that supports pointer context-click, a visible actions button, keyboard navigation, and catalog actions. Missing/unreadable cards also expose a prominent relink action without requiring a context click. Destructive removal uses a focused confirmation dialog with explicit source-file safety copy. A reusable selection hook (`src/features/selection/useSelection.ts`) owns only selection mode and a set of stable IDs (Library catalog IDs, dictionary IDs), dropping IDs that are no longer listed; it supports card/row/checkbox toggling, Select all, Cancel/Escape, and ID-based bulk actions without coupling selection to removal. The Library and Settings → Dictionary sources both use it.

Outside selection mode, each Library card has a keyboard-accessible full-card Reader link at `/reader/:catalogId`; the existing actions menu also offers Reader entry. Selection mode removes that link and continues to toggle catalog-ID selection. The Reader resolves a direct route through the single-record `get_library_book(id)` lookup (no whole-catalog scan or cover backfill), keeps only a narrow projection of that catalog DTO in Reader state, and shows the cover thumbnail from the record's `coverUrl` after validating it (see the cover thumbnails under Native/backend ownership). Unknown IDs, missing/unreadable sources, and native resolution failures have distinct safe shell states. The route and Reader state contain no source path or filename. The unscoped `/reader` direct route remains an empty shell, but is not a shell navigation destination; readers enter books from the Library.

Use a real navigation abstraction for Library, Reader, Dictionary, Statistics, and Settings rather than ad hoc page-switching state.

## Native/backend ownership

Native code owns:

- filesystem access
- database access
- import operations
- security-sensitive capability boundaries
- durable application state

EPUB content must never gain generic filesystem, network, or database access.

The frontend reaches native code only through registered `#[tauri::command]` functions, whose arguments it names in camelCase. `scripts/command-contract.mjs` (run by `scripts/command-contract.test.mjs`) reads every command's parameters in `src-tauri/src` and the commands `generate_handler!` registers, and every call in `src` that names a command (`invoke` and wrappers such as `runBulkOperation`), and fails on a name no registered command has, on a key the command does not take, and, for a direct `invoke`, on a required parameter left out. An argument not written as object literals at the call is left unchecked (only `save_book_image`, which sends the image as the raw body). The results the Library and Reader read are checked through one fixture, `src/test/contract/results.json`: Rust tests serialize a Library book, a reading position, a bookmark and a note and compare them with it, and `results.test.ts` reads it with the frontend's own parsers and fails (in `tsc`) when the frontend's `LibraryBook` declares a key the fixture lacks or lacks one it has. Other results are not checked.

Library imports are references, not managed-file copies. Native code presents file pickers through Rust `rfd`, validates and reads selected EPUBs without writing to them, and stores each canonical private source path in `library.sqlite3` behind a stable Komori catalog ID. The versioned schema keeps the source reference unique and separate from the ID. Metadata and bounded raster cover bytes are Komori-owned derived data in that same database. The frontend invokes only `list_library`, `get_library_book`, `import_books`, the book-folder commands `list_library_folders`/`add_library_folder`/ID-scoped `remove_library_folder`/`scan_library_folders`, catalog-ID-scoped `relink_book`, catalog-ID-scoped `set_book_series`/`reset_book_series`/`edit_books`, `get_library_store_size`, catalog-ID-scoped `remove_book`/`remove_books`, the Reader's catalog-ID-scoped `get_reading_position`/`save_reading_position`/`save_book_progress`/`save_reading_session`, Statistics' `list_reading_sessions`/`list_library_kanji`/`edit_daily_activity`/`set_book_finished_date`/`set_book_completed_date`, Settings' `get_statistics_counts`/`delete_reading_sessions`, the Library's catalog-ID-scoped `mark_book_unread` and `mark_books_completed`, the catalog-scoped `list_bookmarks`/`create_bookmark`/`rename_bookmark`/`remove_bookmark`, `list_reader_notes`/`create_reader_note`/`edit_reader_note`/`remove_reader_note`, and `get_appearance_preferences`/`save_appearance_preferences`, the no-argument Reader background commands `get_reader_background`/`choose_reader_background`/`remove_reader_background`, the Startup commands (`get_startup_preferences`/`save_startup_preferences`, `get_startup_book`/`remember_last_book`, and the token-scoped `finish_window_close`), the Discord commands (`get_discord_preferences`/`save_discord_preferences` and `set_discord_activity`), the Backup commands (`get_backup_settings`/`save_backup_settings`, `export_backup`, `open_backup_file`/`open_snapshot`/`restore_backup`, `list_snapshots`/`create_snapshot`/`delete_snapshot`), and the dictionary commands `list_dictionaries`/`import_dictionaries`/`lookup_terms`/`lookup_kanji`/`remove_dictionary`/`remove_dictionaries`/`move_dictionary`/`set_dictionary_language`/`get_dictionary_store_size`; it receives catalog-safe metadata, availability, typed relink/removal outcomes, and a cover thumbnail URL on the `komori-cover` protocol, and the display paths of the book folders the reader chose, but no source paths, archive paths, discovery diagnostics, or generic filesystem capabilities.

Failures a reader can act on (a damaged or non-EPUB file, a missing book, a duplicate or unopenable book folder, a store from a newer Komori, a title, author or series name the catalog refuses, an unreadable volume number, more than 10,000 books at once) cross the native boundary as stable `failure.*` codes defined in `src-tauri/src/failure.rs`. The frontend shows them through `failureText` in `src/i18n/failure.ts`, which translates a known code into the interface language and passes any other text through unchanged; unexpected I/O and storage errors keep their English detail. `src/i18n/failure.test.ts` checks that every native code has an entry in every catalog.

At application setup, native code resolves `<app_data_dir>/library.sqlite3` once, migrates it to the current schema, and stores that private path in managed native state; neither setup nor `list_library` reads an EPUB. Books imported before the current cover resolver get their covers on the background startup thread, before missing thumbnails are built: each book is read outside any transaction and the results are saved 50 books per transaction, with the Library refreshing (`library-details-updated`) after each chunk that found covers. Every Library command reuses that exact resolved catalog location. Development and packaged builds with the same application identifier therefore use the same runtime location; automated tests pass explicit temporary database paths and never silently substitute a second live catalog. Legacy or unrelated SQLite files beside `library.sqlite3` are not treated as fallback catalogs.

Catalog identity is independent from the replaceable source reference. Each catalog load checks each source's file attributes (`std::fs::metadata`), without opening it: a missing file lists as missing, and a path that is not a file or cannot be queried as unreadable. Listing never opens an EPUB, so large Libraries list quickly without an antivirus scan per file; the Reader opens and validates a source before reading it. Missing and unreadable files remain visible with explicit statuses. Re-importing an already cataloged canonical source returns an `alreadyImported` result. So does a source another writer adds while the import reads the file: the insert skips a conflicting source path instead of failing. Relinking is scoped to one existing catalog ID: native code opens a single-file EPUB picker, validates the replacement's container and package structure (see Reader content access below) and reads its metadata before starting a transaction, rejects a canonical source already owned by another record, then updates only that row's private source reference and source-derived metadata/cover fields. The catalog ID, import timestamp, and dependent Komori-owned state remain attached to the same row. Cancellation and validation/read failures perform no catalog mutation. Catalog schema version 2 records a native-only cover-discovery diagnostic and resolver version. Resolver version 2 classifies successful resolution, no credible evidence, unsupported representation, invalid/unreadable targets, and safety rejection. Version 4 reads the coverless books of earlier releases once more, for those imported before their file was whole. Library loading retries coverless rows from older resolver versions, writes newly resolved derived cover data, and records the native diagnostic for unresolved rows.

Native EPUB drops (`src-tauri/src/library_drop.rs`) retain OS-selected paths in
one bounded native slot (at most 2,000 input items), filter any-case `.epub` files
and exclude directories. Windows uses WebView2's DOM file-drag events for Library
feedback and `postMessageWithAdditionalObjects` to transfer actual `File` objects.
The main window disables Wry's native drag takeover so these events reach the page.
The shared document guard prevents default file-drop navigation in the app and
displayed EPUB frames, and refuses dropped links, addresses and text outside a text
field, which the window would otherwise open as a page; Library listeners still receive events, and other routes
remain inert. The guard releases its listeners with each document's lifecycle.
The native receiver accepts only the fixed Library message from Komori's Library
route and origin (the configured dev origin only in development), casts additional
objects to `ICoreWebView2File`, and resolves absolute file paths natively. It never
accepts caller-supplied path strings or archive bytes. Other platforms retain the
main-window `WindowEvent::DragDrop` route. `library-file-drag` emits only enter/leave/drop, an
acceptance flag and a random drop UUID; no paths or filenames are in this event.
`import_dropped_books` takes that single-use ID and an operation ID, consumes it
within 30 seconds, and reuses the catalog write lock and read-only import pipeline.
A new staged drop replaces an unused drop; unknown, expired or reused IDs refuse without
catalog mutation. The Library subscribes only while mounted, clears its overlay on
leave/drop/blur, handles nested enter/leave events without flicker, reports an
unavailable File handoff, refuses drops during conflicting actions/dialogs, and shares the
shell import controller's progress, per-file outcomes and catalog refresh. Other
routes do not consume drops. Non-EPUB files are ignored, folders are not scanned,
and duplicate EPUBs retain the ordinary already-imported result.

Native title cleaning (`src-tauri/src/title_cleaning.rs`) embeds two lists.
`title-cleaning-words.txt` holds store, edition, bonus and sales words (Japanese and
English); a bracket pair holding nothing but listed words goes with its brackets. A
bracket kind opens with any of its forms and closes with any of them, half-width or
full-width as the Japanese IME types them, so (電子版), （電子版） and a mixed （電子版) all
go: round () （）, square [] ［］, curly {} ｛｝, angle <> ＜＞ 〈〉 (U+3008 and U+2329 forms)
⟨⟩, double angle 《》 ≪≫ «», and 【】, 〖〗, 〔〕, 〘〙 and ｟｠ each on their own. Kinds never
mix, so （電子版] stays, and an inner pair of the same kind is met on its own. Quotes such
as 「」 and 『』 are not brackets. The
words are compared folding full-width letters, digits and punctuation to half-width,
dropping spaces and ignoring case; words may follow one another directly or after
・ / + & , 、, and 付き, 付 or つき may follow a word, so 【BOOK☆WALKER限定 特典付き】
and （電子版・ＳＳ付き） go. A line starting with `*` is a label ending: brackets
holding one to twelve characters and the ending, such as (HJ文庫) or (カドカワBOOKS),
go too. Brackets holding a title's own words (＜キャバルリィ＞, （上）, 【朗報】) stay, and
so do listed words outside brackets (ゲーマーズ！). In `title-cleaning-list.txt`,
nonempty, non-comment lines are literal, case-sensitive substrings removed wherever
they occur, including the listed unbracketed text. A removed tag takes the space
before it when a space, closing punctuation or the end follows, so `A (GA文庫) B`
becomes `A B` and `Vol. 1 (LN): Title` becomes `Vol. 1: Title`; other text,
punctuation and whitespace remain. Removal repeats until stable, then trims outer
Unicode whitespace. No general title/author normalization is applied. An empty result
is null, using the existing Untitled book and filename fallback. The EPUB metadata
reader applies this before new imports, folder imports and relink store a title.
Catalog schema version 7 transactionally cleaned existing cached titles once. Since
then, the `title-cleaning` preference records the cleaning revision last applied
(`{"revision": 2}`): opening a catalog with an older or missing revision cleans every
cached title again in one transaction, including missing/unreadable books, by updating
only `books.title`, with no schema bump, so an older Komori keeps opening the catalog.
IDs, source references, import times, covers and dependent state stay intact; EPUBs
are not reopened or edited, and historical session titles are not altered. Changing
either list or the cleaning raises the revision.

Covers are stored inline, before `imported_at` and `cover_revision` in each row, so
reading a column after them walks the cover's pages. Opening the catalog creates the
index `books_imported` on `(imported_at DESC, id DESC, cover_revision)` without a
schema bump (an older Komori opens it unchanged): the Library list, the startup
details and thumbnail passes, and backup collection and restore matching read the
import order and cover revision from it. Cover presence is read
as `length(cover_bytes) IS NOT NULL`, which SQLite answers from the row header.

Book folders (`src-tauri/src/library_folders.rs`) are two additive catalog tables created without a schema bump: `library_folders` (an integer ID, the canonical folder path, when it was added; at most 64) and `library_folder_files` (every EPUB path a scan met, its source stamp, and whether it is or was in the Library). `add_library_folder` picks a folder natively through `rfd`, refuses one already added, and scans it at once; `list_library_folders` returns each folder's ID, display path (without Windows' verbatim prefix), availability, and how many Library books have their source in it; `remove_library_folder(id)` deletes the folder row, so its books stay, and forgets the met files under it that are no longer a Library book's source unless another folder still covers them, so adding the folder again imports books removed meanwhile; the frontend never passes a path. A scan (one at a time) walks each folder and its subfolders (not following links, 32 levels, 100,000 EPUBs across all the folders it walks; Stop ends the walk too, and it holds no catalog lock, which each import takes only for its own book; removing a folder waits for a running scan before it takes that lock) for `.epub` files of any case, read-only, and imports with the ordinary import only the files it has not met, or met as failed and changed since (size or modified time), so a book removed from the Library is not imported again, nor one already imported; a missing folder is skipped until it returns. A book imported while its file was still being written may have no cover, so after a scan Komori reads the folders' books without one again where the file's size or modified time is no longer what it was when read (`find_late_covers`), and saves the cover and the details it now has; a file that cannot be read yet is tried again on the next scan. The shell scans when Komori starts and the Library on every visit or reload (the phone's Library on its first showing in a session, after each sync and on a pull or Sync now); a scan that imported or failed shows the import notice, and imported books make the Library list again. Folders are not in backups, which hold no paths. Komori does not watch folders while it runs or remove books whose files left them.

On the phone a book folder is the link Android's folder picker (`ACTION_OPEN_DOCUMENT_TREE`, the plugin's `pickFolder`) grants, whose read permission Komori keeps; it is stored in `library_folders.path`, and a folder Android will not let Komori keep is refused as `failure.folderUnopenable`. A scan lists the folder through the plugin's `listFolder` (off the main thread; `.epub` documents of any case, 32 levels, 100,000 per folder), each as a document link under the folder (`…/tree/<folder>/document/<document>`) with its name, size and modified time; the met-file stamp is that size and time. New files are imported as picked documents are (`import_documents`, which recognizes a file the Library already reads under another link by its name and stamp), read through the folder's permission, so none of their own is kept. `list_library_folders` names a folder by its path on the phone's storage (the part of the tree's document ID after the volume), or the provider's name for it elsewhere, and reports it `unreadable` once its permission is gone and `missing` when the provider no longer finds it (`folderInfo`). The prefix the book count and removal use is the link with a slash, which covers the folder's documents and no sibling folder. Giving back permissions (`release_unlinked`, after a removal or an import) keeps every book folder's and the folder of every book read through one (`book_source::folder_of`), so removing a folder keeps its books readable, and the folder's permission goes once none of its books remain.

Removing a book deletes only its catalog row and row-owned derived metadata/cover bytes. SQLite foreign keys are enabled, so catalog-owned dependent rows such as the Reader position are deleted with the book; reading sessions are kept (see Reading sessions). Single and bulk operations accept Komori catalog IDs only; they never receive, return, delete, rename, move, or modify a source path. Bulk removal reports one result per requested ID so successful deletions persist while missing or failed records remain selected and receive precise frontend feedback.

Book and dictionary imports/removals, including adding or checking book folders,
accept an optional opaque UUID `operationId` for native `bulk-progress` events to
the main window. Events contain only that ID, `completed`, `total` (unknown until
selection/discovery finishes), and `phase` (`picking`, `discovering`, `processing`
or `reclaiming`). Every attempted item advances the count once, after its outcome,
including duplicates, missing IDs and failures. Folder scans discover and deduplicate
eligible files across all folders before publishing one total; already remembered
files remain skipped. There is no estimated percentage or source path in progress.

`src/features/operations/bulkOperation.ts` owns each invocation and its listener,
subscribing before invoking and allowing one tracked action per store. Its small
session snapshot survives page unmounts and retains the last outcome until a page has
shown it: once the last notice showing a finished outcome closes (the page is left),
the outcome is cleared, so it never reappears on later visits; an outcome finished
while no page showed it appears on the next visit. The shell's book import controller
(`src/features/library/libraryImport.ts`) keeps its result and error the same way:
they clear once the Library that showed them is left. Pages observe
it for pending controls/notices, reject stale counts/IDs/phases, reconcile final counts
from the returned item results, and refresh their lists after completion. Late list
responses cannot replace a newer refresh. Empty automatic scans and picker
cancellation retain the preceding outcome. Picker/confirmation cancellation keeps
existing behavior; an accepted deletion stays pending through reclamation.

Single and bulk book/dictionary removals return `{results, maintenance}` natively;
`results` keeps the single outcome or ordered item array, and `maintenance` is null
without a successful deletion, otherwise the existing typed compaction result.
The frontend APIs unwrap the item outcomes while the invocation snapshot retains
maintenance feedback. The Settings dictionary card reports the items of a removal it ran
itself, so the shared notice beside it then tells only a failed reclaim; a removal run
elsewhere keeps its item list there. Once any item is removed, the command compacts its store
once under its write lock, but only when its free pages reach 256 MiB and a tenth
of the database file, otherwise reporting `notNeeded` (the free pages are reused by
later imports). Catalog removals delete in transactions of 200 books, each book
under its own savepoint, so a refused deletion keeps the others and every book keeps
its own outcome. Catalog import/folder/removal commands share a catalog
write lock; dictionary mutations keep their existing write lock. Both stores'
compactions additionally share one native maintenance lock, so only one rewrite
uses temporary disk space at a time. Quitting hides the window and interrupts a
running compaction, which SQLite rolls back; once `VACUUM` is writing the store
back, which it cannot interrupt, quitting waits for it to finish, then exits. The catalog's
first open at startup is read-write (never creating it), so SQLite rolls back a
journal left by a write that a kill or power loss interrupted instead of refusing
to start. The catalog is in WAL mode with `synchronous = NORMAL`, so readers never wait for a
writer and a small save is one write; writers wait for each other up to 15 s
(`CATALOG_BUSY_TIMEOUT`), longer than a removal chunk or `VACUUM` holds the catalog, so a
position saved behind one is kept rather than refused. Its migrations and additive schema
checks run once per process, at the first open of the file (startup); later opens at the current
schema version only set the connection's pragmas. A compaction checkpoints the log before and
after `VACUUM`, so the sizes it reports are the file's. Reclamation failure keeps successful
deletions and surviving state, and explains that the next removal tries again (a
compaction rewrites the whole store). There is no manual compaction command; reclamation
happens only after removals.

The Tauri capability manifest (`src-tauri/capabilities/default.json`) grants the main window only the Tauri calls its pages make: event `listen`/`unlisten`, the app's `register-listener`/`remove-listener` (the phone's Back button), the window state it reads (`is-visible`, `is-focused`, `is-maximized`, `is-minimized`) and the custom title bar's `start-dragging`, `internal-toggle-maximize`, `minimize`, `toggle-maximize` and `close`. There is no `core:default`, so tray, menu, path, image, monitor and app-information commands are refused; Komori's own commands need no permission. `scripts/capabilities.test.mjs` derives the needed set from the Tauri API calls in `src/` and fails when the two differ. No generic frontend filesystem, network, database, dialog, or shell plugin is enabled.

Tauri counts a page of any registered protocol as local, with every command the main window has, so the main window shows only Komori's own pages: its navigation guard (`src-tauri/src/protocol_security.rs`) allows `http://tauri.localhost` (and `tauri://localhost`), the dev server in a development build, and `about:`, `blob:` and `data:` documents, and refuses Komori's protocols, other sites and local files (links leave through `open_external_link`). Every `komori-book`, `komori-cover`, `komori-font` and `komori-background` response carries `Content-Security-Policy: default-src 'none'; sandbox` and `nosniff`, which change nothing for the images, fonts and fetches the window loads, while a response shown as a document gets an opaque origin and runs nothing. `scripts/tauri.mjs` only ensures the standard Cargo bin directory is available before delegating to the official Tauri CLI; it does not add native capabilities.

Catalog schema version 6 adds `books.cover_revision` and `book_thumbnails` (one row per catalog ID, `ON DELETE CASCADE`: the revision it was built for, MIME type, bytes). `src-tauri/src/covers.rs` makes a book's thumbnail from its cached cover: a JPEG (quality 85) fitting 400x600 px with the cover's proportions, transparency drawn on white. A PNG, JPEG, WebP, or GIF cover already within those bounds is kept as it is, and a cover in a format the native decoders do not support (such as AVIF) keeps its original bytes for the webview to show. A cover over 12,000 px per side or 256 MiB decoded, or one that fails to decode, gets no thumbnail: the protocol answers 404 and the card shows the title cover, so the webview never decodes pixels Komori refused. Import and relink store the thumbnail in the same transaction as the record; relink and a cover backfill increment the revision. At startup a background thread builds every missing or stale thumbnail, newest imports first, so a Library from before thumbnails converts once; a request that finds none builds it at once.

The webview loads thumbnails as ordinary images from the read-only `komori-cover` protocol (`http://komori-cover.localhost/<catalog UUID>/<revision>` on Windows/Android, `komori-cover://localhost/...` elsewhere), which `list_library`/`get_library_book` return as `coverUrl` (null without a cover). The handler accepts only GET from the main webview and a path of exactly a catalog UUID and a decimal revision, with no query; it never names a file. It answers the current thumbnail with `nosniff`, cached for a year as immutable when the URL names the current revision and `no-cache` otherwise, and 404 for unknown or coverless books. A relink therefore changes the URL and the card shows the new cover. `src/features/library/coverUrl.ts` accepts only those two URL forms before any cover reaches an `<img>`, in both Library and Reader. `BookCover` shows the image as soon as it decodes, with no fade (the cover's plain color stands in), and the title cover when there is no cover or the image fails. WebView2 does not keep custom-protocol responses across a Library remount, but a built thumbnail is served in tens of milliseconds. The production CSP adds only `komori-cover:` and `http://komori-cover.localhost` to `img-src`; `data:` stays for the Reader's inert SVG images.

Book details are Komori-derived catalog data in two additive tables keyed by catalog ID with `ON DELETE CASCADE` (created without a schema bump, so an older Komori still opens the catalog). `book_details` (`src-tauri/src/book_details.rs`) holds a details version, the declared language (the first `dc:language`, normalized to a BCP 47 tag with ISO 639-1 where one exists, so `jpn` is `ja`; `und` names none), the shown language (the language alone, so `ja-JP` shows and groups as `ja`, except Chinese, which keeps its script as `zh-Hans` or `zh-Hant` from the tag's script or else its region, CN/SG/MY or TW/HK/MO; shown tags stored before are reduced when the catalog opens), the book's series and index (Calibre `calibre:series`/`calibre:series_index`, else an EPUB 3 `belongs-to-collection` of type series or no stated type with its `group-position`, prefixed `opf:` or not), and for Chinese, Japanese, and Korean books the character count, unique-kanji count, and the sorted kanji themselves (those of the book's own language), with the kanji of its paragraphs in another of the three languages (`other_kanji`, JSON by language, as `{"zh":"…"}`; none without), plus the source's size and modified time. `src-tauri/src/epub/details.rs` counts the text of every linear spine document the Reader shows (skipping `linear` values other than `yes` or empty, as the Reader's progress does; a document is read by its file name, `.xhtml`, `.html`, `.htm`, `.xml` or an `.svg` page, whatever its declared media type, as the Reader reads it) outside ruby annotations (`rt`) and hidden text, with numeric character references decoded and malformed markup tolerated (each document once however often the spine lists it, 512 MiB read for the book at most, every byte read counted whether the read succeeds or fails). A book the Reader refuses as too large, with a linear document over 2 MiB, more than 10,000 linear sections or more than 64 MiB of them as declared, has no count: characters are letters and numbers, as the Reader counts them; kanji are distinct CJK unified and compatibility ideographs, never Hangul. Each paragraph (the text between block elements and line breaks) has its own language: Japanese when kana are at least 5% of its CJK letters, else Korean when Hangul is half, else Chinese only when it has a character Japanese never writes (`ONLY_CHINESE`: frequent simplified forms Japanese writes otherwise, and Chinese pronouns and particles), since Japanese headings, names and addresses have no kana either. A paragraph whose language cannot be told goes with the language most of its document's told ideographs are in when that language has at least as many of the document's ideographs as the untold paragraphs, else with the book's (a bibliography's one Chinese title leaves its Japanese entries, which have no kana either, Japanese). A book's kanji are its language's paragraphs' and the untold ones; another language's are kept apart, so the Chinese translation of a Japanese book's afterword counts as Chinese. `lang` and `xml:lang` are not read: Japanese books with Chinese chapters still mark every document `xml:lang="ja"`. A book is CJK by the Reader's rule (CJK letters at least half of all letters, or any of them in a book that declares Chinese, Japanese, or Korean); then Japanese when kana are at least 5% of its CJK letters, else Korean when Hangul is half, else Chinese, and that text language replaces a declared language of another kind (exported metadata often keeps a default `en`, and some Japanese books declare `zh`); any Chinese tag, `yue`, `cmn`, `wuu` and `lzh` included, matches Chinese text and stays. Other books with text store their word count instead, as the Reader counts words, by one rule both sides follow (`src-tauri/src/epub/words.rs`, `src/features/reader/readingMeasure.ts`, with a shared case list `src/features/reader/wordCountCases.json` asserted by a Rust and a Vitest test): characters are letters and numbers (Unicode general categories L and N), and a word is a run of letters, numbers and marks (M, so a virama or tone mark stays inside its word) joined across an internal apostrophe or hyphen; Thai, Lao, Khmer and Myanmar runs, written without spaces, count the words ICU's dictionaries find (the Reader's `Intl.Segmenter`; natively ICU4X's `icu_segmenter` with only those four dictionaries, which agree with it on whole books (the review's Thai and Khmer books: 1,278 and 762 words on both sides), about 0.7 MB compressed; ICU4X can still split a run's last word differently, as `ดีมาก` at the end of a run, so a total may differ by a word in rare cases); the start or end of a block element or line break (`p`, `div`, `h1`-`h6`, `li`, `br`, table cells and the like) ends a word, while an inline tag such as a drop capital's `span` does not; ruby annotations (`rt`) and hidden text are not counted. Hidden text, one list in `src/features/reader/hiddenText.ts` that native code repeats, is the head, scripts, styles, templates, ruby fallback parentheses (`rp`), a video's or audio's fallback content, SVG `title`, `desc` and `metadata`, and any element marked `hidden` or with an inline `display: none`; a book's own stylesheets are not read, and `noscript` text counts, since book frames run no scripts. The Reader's progress count, book search, note capture and highlights, VN groups and the VN reveal skip the same text; natively a named character reference (`&amp;`, `&nbsp;`) separates words. A book's own author, `books.author`, is the first `dc:creator` labelled as one (`aut`, in EPUB 2's `opf:role` or an EPUB 3 `role` refining it), since books can list their illustrator first; without such a label, the first creator with no label, else the first. Details version 8 reads every book's package again for its author, and counts again only the books whose counts are older than `COUNTS_VERSION` (7), without touching sessions, notes or progress; a package that names no creator keeps the stored author. Import and relink store details in the record's transaction; at startup a background thread reads every book with no current-version details or whose source size or modified time changed (as when Calibre embeds new metadata), reading only file attributes to decide, and emits `library-details-updated` every 1.5 s of progress and at the end, which the Library answers by listing again. Bump `DETAILS_VERSION` to read every book's package again, and set `COUNTS_VERSION` to it to count every book again too. `book_series` holds a series set by hand from the Library (or none, as a null series), numbered in the order given, which overrides the book's own and survives relink; `set_book_series(ids, series)` accepts 1–10,000 UUIDs and a name of 1–200 characters (whitespace collapsed, no control characters) or null, and `reset_book_series(ids)` returns books to their metadata. `book_titles` and `book_authors` hold a title and an author set by hand from Edit…, shown instead of the book's own `books.title`/`books.author` everywhere the catalog lists a book (Library, Reader, title series, search, sort and groups, and newly saved reading sessions), never rewritten by title cleaning, kept through relink, and carried in backups as `manualTitle`/`manualAuthor` (a backup without them restores the book's own); `edit_books(edits)` takes 1–10,000 `{id, title?, author?}` in one transaction, all or none: a field left out stays, a value of 1–500 characters (whitespace collapsed, no control characters) is set, and a blank one or the book's own deletes the row. `rename_book_group(renames)` renames a series or author group: 1–10,000 `{id, series?, seriesIndex?, author?}` in one transaction, all or none; a series is set by hand under the cleaned name with the given number (0–1,000,000, or null) kept, and an author as `edit_books` sets one (a blank one is refused). The frontend (`groupRenames`) gives each book of a series group its shown number, and each book of an author group its author with the new name in place of the lead author. No table can gain rows for unknown IDs. `list_library` returns `title` and `author` (hand-set first), `titleManual`/`authorManual`, `ownTitle`/`ownAuthor` (only when hand-set), `language`, the shown `series`/`seriesIndex` (hand-set first, then the book's own, then from titles), `seriesManual`, `characters`, `uniqueKanji`, and `words`; the kanji list stays native for statistics. With `librarySeriesFromTitles` on, `src-tauri/src/title_series.rs` names a series for each book with neither its own nor one set by hand (a book set to no series by hand keeps none), whenever the Library lists and when the Reader looks up one book, from every title in the catalog and never stored. On the phone the titles of the paired PC's books it does not have (its saved listing) are read alongside the phone's, so a phone book named as the PC's volumes are joins the PC's series for them; a copy of a PC book (`pc_books`) takes the series and number the PC's listing gives it, whatever the phone's setting, so the phone groups and names it as the PC does; and the Reader's one book is looked up in the whole listing, which the phone's small catalog allows. Reading the PC's thousands of titles takes most of a phone listing's time, so the phone saves the names it gave (`phone-series` in the catalog's preferences) with a key of each book's names, own series and copy state, the setting, the listing's length and save time, and the app version, and reuses them while the key is the same. A title's last number (ASCII or full-width digits, with an optional decimal) is its volume and the text before it, cleaned as the Series dialog's suggestion is, the name; a title without one can end in a Roman numeral after a space or a numeral sign Ⅰ–Ⅻ, or begin with its number and a dot (`01. Fate/Zero`), and a title without any number can end in a part (`（上）`, `(下)`, `〈中〉`, `上巻`; 上/前 is volume 1, 中 2, 下/後 3), which a numbered title drops from its name too (`地味なおじさん、実は英雄でした（上）。05`). A name keeps a title's own `！`/`？` and a closing `＞`/`>` whose opening mark it holds (`IS＜インフィニット・ストラトス＞`, `ギブあっぷ！`). A title's shorter names are its name cut before a space or one of `～ 〜 ~ ※ ― — – : ：` (`たかがアイドル！～されど、やっぱり顔はいい～01` → `たかがアイドル！`). A name becomes a series once two such books share it with different volumes (a book's shorter name counts), or when another book already has a series by that name; a book whose name names no series can still join one its shorter name or an earlier number names, as a volume that series does not have yet, so a spin-off whose volume the series already has (`…ラブコメ～夢の彼女編～01`) stays apart. `seriesManual` stays false, so Series… sets one by hand over it and Reset returns to it.

Two more additive tables keep a choice made for one book, gone with it: `book_lookup_languages`, the lookup language chosen in the Reader (`set_book_lookup_language`; part of backups, not of the phone's sync), which comes before the book's own language and the language in Settings; and `book_completion_declined`, that the reader closed the question near the end (`decline_book_completion`; not in backups). `get_completion_offer` says whether to ask, never about a book marked completed or declined, and marking a book unread forgets the no. The Reader asks (`ReaderCompletionOffer`) once at most 500 characters or 250 words are left and at least 90% is read.

Reader content access starts with `prepare_book_content(id)`. Native code accepts only a Komori UUID catalog ID, looks up the private source reference in the catalog, opens it read-only, and validates its ZIP container and package document. The package must have a `package` root with `manifest` and `spine` children and at least one spine item naming a manifest item whose file is in the archive; import and relink require the same before any catalog change. This check (`epub::validate_archive`) does not run cover discovery, which belongs to import/relink/backfill; it runs once for each source version native code opens, before any entry is listed or served. It returns a typed `ready`, `unknown`, `missing`, `unreadable`, `invalid`, `tooLarge`, or `failed` result; only `ready` carries a URL containing the catalog ID. The frontend content service accepts only that exact Komori protocol URL and suppresses native error details. Only the renderer adapter calls the content service; Reader components receive a small Komori-owned mount result.

The URL uses the Komori-owned `komori-book` Tauri custom protocol (`http://komori-book.localhost/<id>/<stamp>` on Windows/Android, `komori-book://localhost/<id>/<stamp>` elsewhere). The stamp, 16 lowercase hex characters, names the source version (path, length and modified time, hashed with a key chosen for the run, so it reveals nothing about the source). Its asynchronous handler accepts only requests from the main webview with a Komori app origin and, on every request, re-resolves the ID in the catalog and reads the source's file attributes; a stamp that no longer names the current version answers 404, so a removed, relinked or changed source takes effect on the next request and never has its entries served under another version's numbers. Every response is no-store and no-sniff, with a restricted CORS origin. Three routes exist:

- `GET <url>` lists the archive's file entries as JSON `[name, size]` pairs, each entry numbered by its place in the list. Names are read as the Reader matches them (raw name bytes decoded as UTF-8 with replacement, a later duplicate taking the earlier one's place, folders left out) and sizes as declared. An archive with an encrypted entry, a compression method other than stored or deflate, or more than 100,000 entries is refused.
- `GET <url>/<n>` returns entry `n`'s bytes. An entry declared over 32 MiB answers 413; reading stops and answers 413 when the data exceeds its declared size, and 422 when it is shorter than declared, truncated or corrupt.
- `POST <url>` takes little-endian u32 entry numbers as its body (sent without a content type, so it needs no CORS preflight) and returns those entries, each framed by its u32 length, or by a too-large or damaged frame in its place. One bundle names at most 10,000 entries and 64 MiB of declared bytes.

Two commands read a book's chapters natively, given a content URL's ID and stamp and the chapters' entry numbers (`epub/section_text.rs`, called through `nativeMeasures.ts`). `measure_book_sections` returns each chapter's counted characters and words, its script letters, its page kind (image or text) and where each asked-for ID is: the counted units and raw UTF-16 units before it. `find_book_sections` returns whether a search query is in each chapter. The Reader's own reading is the rule, and native code gives the same answer or none. It answers none for a chapter the web view might read any differently: damaged markup, CDATA, a document type with declarations of its own, a named reference the document type does not declare, an SVG page, HTML that its parser would rearrange, or a document over 2 MiB. The Reader reads those itself, and every chapter when there is no native answer. Chapters are read on at most eight threads, within a bundle's limits.

Native code keeps the last four archives opened, each with its listing and one read-only source handle that reads entries positionally, and opens a source again when its version changes. There is no extraction directory or persistent copy to clean up. Production `connect-src` explicitly permits both platform URL forms. No protocol route accepts an archive entry path or arbitrary filesystem path.

This transport gives the renderer the entries it reads instead of the whole archive, so opening a book no longer takes longer with the archive's size: it transfers the container, package, navigation and linear documents, and the assets of the stylesheets and the shown sections. `nativeArchive.ts` is the archive over the listing. As a book opens, native code measures its linear documents in one request, which serves the spine preflight, the progress count and the image page pairs. The preflight reads only the documents native code left out, and still refuses a book over its limits or without a readable document. Linear documents are read ahead in bundles of at most 8 MiB and 1,000 entries, those the preflight reads before the book shows and the others just after, and later reads (display, search) reuse them for the book's session. The book's stylesheets are read ahead in one bundle as it opens. Any other entry is fetched on its own when it is read, and one read as text, such as the package document or a navigation document that is read again, is kept for the session within 16 MiB. The adapter requests only the exact catalog URL and what the archive serves under it. The protocol remains a Komori boundary, so the renderer changes neither catalog identity nor the native source reference.

Catalog schema version 3 adds `reading_positions`, one row per catalog ID with `ON DELETE CASCADE`. It stores only a renderer-neutral locator: spine index, optional 8-hex section fingerprint, and text progress in `[0, 1]`. Native code accepts only a Komori UUID and a bounded, validated locator, and upserts only while the catalog row exists, so a late save cannot recreate state for a removed book. An invalid stored row loads as no position. Relink leaves the row untouched; the Reader decides whether it still resolves in the new source.

## Appearance preferences

Install defaults apply only where no valid value was saved. Loading never writes
them into a record: native appearance loading still returns sparse validated
fields, and the frontend fills missing/invalid ones. Startup, backup and Anki
keep their native defaulting paths; Anki’s missing duplicate scope uses Collection
in native deserialization and the frontend. Valid stored choices (including former
defaults), legacy migrations, backup export and restore semantics stay unchanged.

Scrolling choices share the appearance record: `middleClickAutoscroll` is a boolean,
default `true`, and `readerChapterWheelThreshold` is an integer from 1 through 20
wheel steps, default 3. Native/frontend loads validate each independently, so old
or invalid stored fields use their defaults. Invalid native saves leave the record
unchanged; invalid frontend setters are ignored. Settings > General > Startup and behavior
holds the autoscroll switch; Reader Appearance does not repeat it. Page flow
exposes Chapter wheel threshold in Paginated and Semi-continuous view; the saved value survives view
changes and applies to every book without reflowing or remounting it.

The appearance record saves `readerWesternFont` and `readerAsianFont` independently
as `{ source: "preset", id }`, `{ source: "system", family }`, or
`{ source: "google", id }`. Both roles retain every former catalog option.
Defaults are Georgia (Western, a Windows font) and the included Noto Sans JP (Asian).
On Windows the book's font stack puts Times New Roman (`Komori Western Fallback`, local
faces limited to Latin, combining marks, Greek and Cyrillic) after the Western font and
before any Asian font, so letters the Western font lacks never come from an Asian font;
punctuation that Japanese text shares stays with the fonts it had. Georgia has none of the
Vietnamese letters (U+1EA0-1EF9) but has the combining acute, grave and circumflex, so the
browser would build a letter such as ố from Georgia's ô and a spacing acute beside it.
With Georgia chosen, its `Komori Western` faces leave out the combining marks and that
block, and the fallback comes right after them, so such a letter, precomposed or not, is
drawn whole by Times New Roman.

Vertical text (`vertical` in the font pair, set by the adapter from the Writing mode) adds
`Komori Vertical Marks` (`fonts/vertical-marks.ttf`, drawn by `scripts/vertical-marks-font.py`)
first in the stack: the dashes `—` `―` `─` `━`, `…` and `‥`, which Western fonts draw off the
column's center, with gaps between two, or lying across the column. Here each fills its em on
the center, in both text orientations. Every Reader face then takes the same metrics
(`ascent-override: 88%`, `descent-override: 12%`, no line gap), so kanji, marks and
side-by-side `!?` or digits share one center line whatever fonts are chosen. Windows' generic
Serif and Sans-serif choices are no faces of Komori's and keep their own metrics, so `!?` in
them can stand a little to the left. Horizontal text keeps each font's own metrics.
On the phone the Western default is the generic serif, and a saved Georgia, Segoe UI,
Yu Mincho or Yu Gothic choice reads as the role's default (`normalizeFontChoice`), so
neither role ever shows a Windows font as not installed.
When the computer has no Yu Mincho and it is the saved Asian choice, the Reader reads
with the included Zen Old Mincho (`useAsianFontFallback`); the saved choice stays Yu
Mincho, and nothing is downloaded. Native/frontend validation
accepts only preset/curated IDs or one bounded family name, never CSS, a URL or a
path. Missing/invalid choices default independently; invalid setters/saves do not
mutate preferences. Unavailable saved choices remain valid across computers.
When a new field is absent, legacy Group 1 migrates to Asian and Group 2 to Western,
retaining its exact preset ID. A present new field takes precedence, even if invalid;
it never silently resurrects an old choice. The next save persists the migration.
The old allowlisted fields remain readable for compatibility with old records.

Each role's font is an editable dropdown (`ReaderFontControls.tsx`). Its arrow
opens only fonts that show as themselves: the role's own Komori presets that are
installed (Asian: Yu Mincho, Yu Gothic and the local Noto Japanese, Chinese and Korean
families; Western: Georgia, Segoe UI and the bundled Inter; both: the generic serif and
sans serif), a local Noto preset only while its Google family is unavailable; the
role's included and downloaded Google families; imported faces; and `On this
computer`, without the families listed above it. The chosen font is always listed.
The installed list is read as the dropdown mounts. Native `list_system_fonts` enumerates Windows GDI families (dropping
vertical aliases and unsafe names), sorted and without duplicates, once per run;
150 matching installed families are shown at a time. Typing edits the family
directly: Enter or leaving applies a valid whole name, including an unavailable
name; Escape cancels. Arrows and Enter also choose suggestions. Native
`check_system_font` checks exact installation without mistaking fallback for it and
returns validated GDI full face names, weights and styles for local Reader aliases.
Unavailable saved choices stay selected with fallback feedback. Chrome keeps Inter.

On the phone the font fields take no typing (read-only, no keyboard) and a tap opens the
list, since a keyboard would cover the fonts below and closing it closes the list.
The adjacent + on either row opens `ReaderFontManager`, a floating modal with
search, local Import fonts (not on the phone, which has no picker for font files by path), and one collection at a time: Asian fonts, Western fonts
(it opens on the row's own) and, while there are any, Added fonts with their removal;
an import that adds fonts shows that tab. Each static weight has its own
Download/Remove action; variable faces show their supported weight range and download
once for that range. An included weight shows as included, with no action. Pickers
never download. The shared `googleFontCatalog.json` defines 93 families (45 Asian,
48 Western), including Klee One 400/600, Zen Old Mincho 400/500/600/700/900, Noto
Japanese, Simplified and Traditional Chinese, Hong Kong and Korean serif/sans families,
and Western serif/sans choices. `scripts/update-reader-font-catalog.mjs` reproduces
paths, weights, exact sizes, font hashes and OFL hashes from Google Fonts commit
`9710da1eacb3be272583c3224dcb70f9da6eadbb`, leaving out a file over 32 MiB and a family
without an `OFL.txt` or a regular (or variable) file. Existing IDs/hashes remain valid.

The installer includes one file of five families, marked `bundled` in the catalog:
Zen Old Mincho 400, Klee One 400 and the variable Noto Sans JP, SC and KR. Their OFL
licenses are committed in `src-tauri/fonts/<id>/OFL.txt`; `scripts/reader-fonts.mjs`,
run first by `pnpm build` (and, allowed to fail offline, by `pnpm tauri:dev`), fetches
each `font.ttf` beside it from the pinned commit and verifies both hashes. The release
configuration ships that folder as the `reader-fonts` resource, and the third-party
notices carry its licenses. Native lists an included file as available and `bundled`
when the resource folder (or, in a development build, `src-tauri/fonts`) holds it with
matching size and hashes, serves it from there with the same verification, does
nothing on its download, and refuses its removal; the frontend takes the included
files as available before the first listing, so a book shows them at once.

Komori lists the Reader's fonts as it starts. A book is laid out only once its fonts are
known: that listing, the system faces of its chosen fonts and, for a saved Yu Mincho,
whether the computer has it. It opens in the weights and faces it keeps, rather than in
others it would lay itself out again from a moment later; a book whose fonts are not known
within 1 s opens without them and takes them when they are. A font chosen while reading
lays the open book out again.

`reader_fonts.rs` deserializes that same owned catalog. WinHTTP (on the phone, Komori's reqwest client) fetches fixed
HTTPS paths on `raw.githubusercontent.com` only, refuses redirects, uses timeouts
and a 32 MiB font/16 KiB license cap, and verifies size and both hashes before
atomic publication under `<app_data_dir>/reader-fonts`. Native writes are serialized.
Included files are only read.
Only fixed owned files are removed; reparse points/symlinks are refused and known
partial directories are cleaned at startup. Failure keeps a download retryable.
Each restart listing verifies bytes/licenses. Removal retains the saved choice
and triggers fallback/reflow; downloading again makes the selected family usable.

`import_reader_fonts` opens a native multi-file TTF/OTF picker, reads each source
without writes (100 MB / 100,000,000 bytes each; 128 managed imported faces maximum), validates its
sfnt face with `ttf-parser` and extracts a bounded family, weight/range and style.
Collections, compressed webfonts and invalid files are refused. Valid files are
copied atomically to `upload-<SHA-256>/font.ttf`; identical imports deduplicate.
Partial failures report failed imports while retaining successes; cancellation
retains existing fonts. Imported choices persist as `{source:"uploaded", id}`,
where id is a lowercase SHA-256, independently validated on load/save and in the
adapter. Listings reparse/hash-check owned files; a removed choice falls back.
All imported weights/styles of a selected family feed its Reader alias. Fonts
are never installed into Windows. Managed fonts remain outside portable backups;
restored selections require importing/downloading on that computer.

Native commands accept bounded family names, fixed font IDs or imported hashes,
and an opaque operation UUID; no source path or caller URL crosses IPC. Progress
is scoped to the operation/face and its pinned size. `readerFonts.ts` owns one
pending action/listener across panel unmounts, ignores obsolete progress/list
results, and validates listed metadata and exact owned URLs. The existing Reader
presentation queue handles availability/weight changes without remounting; each
downloaded static weight or variable range gets its own `@font-face`, and layout
waits for the actual selected weight. Each role has an independent Weight dropdown:
managed static faces contribute only their available weights; variable ranges
contribute 100-step choices within their bounds plus their exact endpoints.
Imported normal faces of the selected family are grouped, with italic faces used
when that family has no normal face. Missing managed resources disable the weight
control. Presets/system fonts retain the 100–900 menu; Windows/CSS chooses supported
local faces and glyph fallback. Generic fallback families remain platform-owned.
`readerWesternFontWeight` and `readerAsianFontWeight` persist whole CSS weights
1–1000 (default 400). An absent role migrates the valid legacy shared
`readerFontWeight`; a present invalid role defaults independently. The legacy field
remains readable. Availability resolves a saved unsupported preference by CSS
matching order without overwriting it, so a re-added face restores that preference.
The adapter maps script-specific face aliases onto the book's CSS weights: static
faces select real files/local names and variable instances pin their `wght` axis.
Publisher numeric/relative/inline emphasis contributes actual computed weights,
without splitting text nodes or changing locations/ruby. The existing queue reflows
weight/resource changes at the retained anchor, including late section documents.
The read-only main-webview `komori-font`
protocol accepts only exact catalog ID/hash paths or `/uploaded/<hash>.ttf`,
re-verifies bytes, refuses methods/queries, and uses `nosniff`. Every served path
names the SHA-256 of the only bytes it serves, so a served font is cached as
immutable; a refusal or missing font is `no-store`, since it may be downloaded later.
Section documents asking for a font file at the same time, as every section does when
the font changes while reading, would each fetch and decode their own copy (about
2 GB for a Japanese font's two weights in a book of 43 sections). So the adapter
(`fontFiles.ts`) loads each file once in the main page, from Komori's URL on the PC and
from a blob URL fetched once on Android (whose WebView neither caches nor shares
Komori's responses), before giving the sections their rules, and keeps that face until
no shown font pair names the file; the sections then reuse the loaded copy. CSP
`font-src` allows only `'self'`, `data:`, `blob:` and this protocol, no network origin;
network capabilities are unchanged.
Google OFL licenses stay beside their unmodified fonts. Source/license references
are in `real-data-and-safety.md`.

The appearance record saves Reader-only `readerPopupDefinitionSources`, `readerPopupFrequencySources`, `readerPopupPitchSources`, and `readerPopupPronunciationSources` independently. Each is `{ mode: "all" }` (legacy/default), `{ mode: "none" }`, or `{ mode: "selected", ids: [...] }`. IDs are unique positive safe integers (at most 128 per role); an empty explicit list is valid. Native and frontend validate each stored role independently, omit invalid roles on load, and reject invalid saves/setters without mutation. Explicit IDs survive reorder and the retirement of the global enable switch. Removed IDs stay unavailable and never select a reimport's new ID. All uses every eligible imported source, including new imports; None and empty/unavailable explicit choices never fall back to All. These preferences do not change standalone Dictionary or global order.

The appearance record stores the complete Reader lookup trigger preferences, validated independently on native/frontend load and native save. Booleans `readerPopupShiftLookup`, `readerPopupKeyboardShortcut` and `readerPopupClickLookup` (Mouse click) default to `true`; `readerPopupMouseSelection` and `readerPopupHoverLookup` default to `false`. `readerPopupShortcutPreset` accepts `shift-enter` (default), `alt-x`, or `ctrl-space` (on the app's page a focused control or text field keeps the key; Settings and Keyboard shortcuts name them with one table of translated key names, `shortcuts.keyShiftEnter`…); `readerPopupMouseTrigger` accepts `left`, `double`, `shift-right`, or `middle` (default; a middle press on readable text scans it in the window's capture phase, ahead of autoscroll and popup closing, and suppresses its auxclick; on blank space autoscroll proceeds); `readerPopupCloseBehavior` accepts `escape-outside` (default), `outside`, or `persistent`; `readerPopupHoverDelay` (Scan delay) accepts integer milliseconds from 0 through 1200, default 0; `readerPopupScanLength` 1–64 characters, default 16; `readerPopupMaxResults` 1–64, default 5; `readerPopupChildLevels` 0–20, default 5 (0 turns child popups off); `readerPopupReadingPosition` accepts `beside` (default) or `above`. Missing/invalid stored values fall back independently. Native saves reject an invalid record without mutation; frontend setters ignore invalid fields. Settings saves each choice immediately, keeping Mouse selection independent. The phone's touch choices are stored with them: `readerTapLookup` and `readerTouchPageTurns` default to `true` and `readerVolumePageTurns` to `false`; Komori PC ignores all three. A stored `readerLookupDisplay`, from when the phone had a lookup sheet, is dropped on load.

The appearance record stores `readerPopupShowPitch` and `readerPopupShowFrequency`, independent booleans defaulting to `true`. Native saves reject non-boolean values; native/frontend loading drops missing or invalid values independently, retaining enabled legacy defaults. The retired `readerPopupPitchBeforeDefinitions` field is ignored and omitted from subsequent saves. Settings > Reader popup saves Show pitch and Show frequency immediately. Show pitch hides/restores each headword's Pitch row. Show frequency hides/restores the term and kanji frequency boxes under the headword (a common word's stars beside the headword stay). Lookup results, source-name visibility, independent definition disclosures, frequency expansion, and book mount stay intact without another lookup. Standalone Dictionary always retains its frequency and pitch metadata in its existing layout. There are no placement controls.

The appearance record stores `readerPopupShowDictionaryNames`, a boolean defaulting to `true`. Native saves reject non-boolean values; native/frontend loading drops missing or invalid values independently, preserving enabled legacy defaults. Settings > Reader popup saves Show dictionary names immediately. It controls only visible frequency source names in Reader popups, including kanji frequencies; pitch sources show only in each pattern's tooltip. Hidden names remain accessible text, with source tooltips retained; metadata values, row/pattern order, pitch marks, tags, frequency expansion, and definition source headings/state stay intact; a Pitch row pattern drops its visible sources but keeps them in its spoken phrase. Toggling it does not repeat lookup or remount the book. Standalone Dictionary metadata always keeps its source names.

The appearance record also stores `readerPopupEnabled`, a boolean defaulting to `true`. Native saves reject non-boolean values; native/frontend loading drops a missing or invalid value independently, so legacy records keep lookup enabled. Settings > Reader popup saves each change immediately. The record also stores `readerPopupVoiceAction`, a boolean defaulting to `true`, with the same independent legacy/invalid loading and native non-boolean rejection. The Voice action toggle hides pronunciation buttons only in Reader lookup entries; reenabling restores them as they were. Removing a button stops its active playback through the shared pronunciation cleanup. Standalone Dictionary controls remain available regardless of this preference.

Catalog schema version 4 adds `preferences`, one JSON record per name. `src-tauri/src/appearance_preferences.rs` owns the `appearance` record: `theme` (Light, Dark, Sakura, Matcha, Hojicha, Midnight, Ember, Forest preset IDs, or `custom`), `accentColor` (`#rrggbb`), `readerWheelStep` (10–2000 px in steps of 10), `readerFontSize` (8–72 px), `readerLineHeight` (1–3 in steps of 0.05), `readerFontWeight` (100–900 in steps of 100), `readerParagraphIndent` (0–20 em in steps of 0.5), `readerParagraphMargin` (0–200 px in steps of 2), `readerPageMargin` (0–400 px in steps of 4), `readerLetterSpacing` (−10–60 whole px) and `readerWordSpacing` (−20–120 whole px), validated independently, `readerMaxWidth` and `readerMaxHeight` (100–1,000,000 CSS px in steps of 10; live control limits come from the current monitor), `readerPageLayout` (`single` or `double`), `readerWritingMode` (`horizontal` or `vertical`), `readerTextOrientation` (`mixed` or `upright`), `readerHideFurigana` (a boolean), `readerMinorImages` (a boolean), `readerBlurImage` (a boolean), `readerViewMode` (`continuous`, `semi-continuous`, `paginated`, or `vn`), `readerSidebarPinned` (a boolean), `readerTheme` (a preset's ID, or the ID of one of the custom themes), and `readerCustomThemes` (at most 32 custom Reader themes, each `{ id, name, background, text, highlight, selection, footerText }`: a lowercase UUID unique in the list, a name of 1–40 characters with no surrounding whitespace or control characters, and five `#rrggbb` colors; anything else a stored theme carries is dropped, so a theme is never CSS). A save naming a custom theme not in the list is rejected. When loading, each stored custom theme is kept on its own, the first of a repeated ID and the first 32 only, and a chosen custom theme that was not kept is left out. Native code rejects a save with any invalid field and leaves the stored record unchanged. It validates each stored field on its own when loading, so a missing, invalid, or unknown field is left out and unreadable JSON loads as nothing saved. The frontend applies its default for anything left out, including records saved before a field existed. The older `readerWheelSpeed` field is ignored. The record also stores `readerPopupWidth` (320-1200 px) and `readerPopupHeight` (200-1200 px), each in steps of 20; missing or invalid saved fields default independently to 480 x 440 px. Settings > Reader popup exposes editable steppers; dimensions are requested sizes and placement still clamps or shrinks to fit the reading area. The record also stores `readerPopupTheme` (`reader`, `application`, `classic`, `paper`, `night`, or `custom`), default Reader theme. Missing or invalid saved choices default independently; invalid saves are rejected without changing the record. The record also stores `readerPopupRadius` (0-28 px in steps of 1), default 18 px. Missing or invalid stored radii default independently of palette and dimensions; invalid saves leave the record unchanged. The record also stores `readerPopupFontSize` (8-48 whole px), default 15 px, and `readerPopupLineHeight` (1-3 in steps of 0.05), default 1.6, each defaulting independently. The text size zooms the popup's content (`--popup-zoom`, the size over 15 px), so headwords, chips and definitions keep their proportions; the line height spaces the definitions. The record also stores `readerPopupStyle` (`standard`, default, or `dictionary`) and `readerPopupFont`, a font choice validated as the Reader's Asian and Western fonts are (a preset, a valid system family, a known Google family, or an uploaded font's ID), default the included Zen Old Mincho (`{ "source": "google", "id": "zen-old-mincho" }`); each defaults independently, and invalid saves leave the record unchanged. New preferences need no schema change. `src/features/appearance/appearancePreferences.ts` mirrors this validation and holds the defaults: Hojicha application theme, `#b8743c`, wheel step 100 px, 16 px, line height 1.65, font weight 400, paragraph indentation 1 em, paragraph margin 0 px, maximum text width and max height of the monitor Komori opens on (4000 px each when it cannot be read), double pages, Horizontal writing mode, Mixed text orientation, furigana shown (`false`), images unblurred (`false`), paginated view, a floating Reader sidebar (`false`), the Hojicha Reader theme, and no custom themes. No Reader setting defers to a book's own or an automatic value: every one is the reader's choice, or its default, for every book. One structured `readerPopupCustomPalette` stores `{ background, text, accent, border, tag }`, five `#rrggbb` colors, initially Classic’s colors. Native/frontend loading drops the entire palette when any color is missing or invalid while keeping other preferences independently; unknown properties are dropped. Invalid saves leave the record unchanged. Frontend colors normalize to lowercase. A missing palette, including when Custom is selected, uses the initial palette. Selecting another palette preserves the saved custom colors.

The appearance record stores `interfaceLanguage`: `en` (default), `ja`, `zh-CN`, `zh-TW`, `ko`, `de`, `es`, `fr`, `it`, `pt-BR`, `ru`, `nl`, `pl`, `sv`, `nb` (Norwegian Bokmål), `da`, `fi`, `el`, `tr`, `ar`, `hi`, `th`, `vi` or `id`. Chinese ships in Simplified (`zh-CN`) and Traditional (`zh-TW`, Taiwan wording) characters. Native (`src-tauri/src/interface_text.rs`, `LANGUAGES`) and frontend (`src/i18n/languages.ts`) validate it like the other fields: an invalid save is rejected without mutation and a missing or invalid stored value loads as English. Settings > General's Appearance card starts with an Application language row; each language is named in itself. `src/i18n/i18n.tsx` is the only message lookup. `src/i18n/messages/en.ts` is the source catalog, and every user-visible string, accessible name, notice and error shown to the reader is a key in it; the other catalogs hold the same keys and placeholders, a missing key falling back to English. Plurals use `key_one`/`key_other` with `Intl.PluralRules`, plus `key_many` for French, Spanish and Italian, `key_few`/`key_many` for Russian (whose `key_one` also holds the count, 21 книга) and Polish, all six forms (`key_zero` to `key_other`) for Arabic, and `key_other` alone for Thai, Vietnamese and Indonesian; Brazilian Portuguese counts zero as plural, French as singular, and `{name}` placeholders format numbers in the language. Dates, numbers, relative times, lists, language names and sorting use `Intl` with the interface language. Each catalog is written in its language's own words, not translated word by word from English: a phrase that reads as one unit is one message, never a template that slots a translated word into another (each Settings category has its own heading, `settings.<id>Title`, so Brazilian Portuguese reads Configurações Gerais, not Configurações de Geral), and a count-only phrase whose word agrees with the number is written as a label (Adicionados: 3) where the language needs it. Titles that name something (page, Settings category, card, section, panel, list and dialog titles: General Settings, Startup and Behavior, Réglages Généraux, Общие Настройки) are in title case in every language written with capital letters, articles, conjunctions and short prepositions staying lowercase after the first word; row labels, descriptions, messages and questions (Remove this book from Komori?) stay in sentence case, and Japanese, Chinese, Korean, Arabic, Hindi and Thai have no capitals. Language names are capitalized as labels; inside a sentence they go through `inSentence`, which writes them in lowercase where the language does (Brazilian Portuguese, Spanish, French, Italian, Russian, Polish, Swedish, Norwegian, Danish, Finnish, Greek, and Vietnamese's tiếng), so a sentence never opens with one in those languages. Latin-script languages (German, Spanish, French, Italian, Brazilian Portuguese, Dutch, Polish, Swedish, Norwegian, Danish, Finnish, Turkish, Vietnamese, Indonesian) compact counts use K/M/B/T with localized decimals (23K, 12,3M) and write the short units as two letters and a stop (Ch./Wo. in English, Ze./Wö., Te./Wo., Zn./Sł., Kr./Kt.) and write durations in each language's own units, with a non-breaking space between number and unit (4 Std. 13 Min., 4 h 13 min, 4 u 13 min, 4 t 13 min, 4 godz. 13 min, 4 sa 13 dk, 4 giờ 13 phút, 4 j 13 mnt; Brazilian Portuguese joins them, 4h 13min, and English keeps 4h 13m); Russian, Greek, Hindi and Arabic keep their own compact forms (12,3 млн, 12,3 εκ., 15.64 लाख, 1.56 مليون; Hindi groups as 12,34,567), Thai's are K/M, and these write units and durations in their own script (симв., χαρ., अक्षर, ตัว, حرف; 4 ч 13 мин, 4ώ 13λ, 4घं 13मि, 4 ชม. 13 น., 4س 13د). Arabic formats with Western digits (`ar-u-nu-latn`) and Thai dates keep the Buddhist year. On Windows, Arabic and Thai interface text uses `Komori Arabic` (Segoe UI at 118%, whose Arabic letters are otherwise about 70% of Inter's x-height) and `Komori Thai` (Leelawadee UI at 106%, instead of the Tahoma fallback), `local()` faces limited to their script by `unicode-range`; Hindi names Nirmala UI. Where these fonts are missing (Android) the system font draws the script. Japanese and Chinese (both scripts) catalog text joins counts, Latin names and placeholders to surrounding text without added spaces; Korean retains normal word spacing and attaches count suffixes and grammatical particles. Right to left, the interface mirrors through logical CSS (`inset-inline-*`, `margin-inline-*`, `padding-inline-*`, `text-align: start/end`) and `--inline-sign` (-1 under `:root[dir="rtl"]`, flipping sideways transforms such as switches and the hidden Reader sidebar); Back, previous and next arrows and row chevrons carry `flip-rtl`; carousel offsets count from the row's start and its arrows, card arrow keys and the Statistics calendar's arrow keys follow `inlineSign()` (`src/i18n/direction.ts`). Imported text (titles, authors, chapters, bookmarks, search results, dictionary entries) is `unicode-bidi: plaintext`, so it takes its own direction (short labels such as titles, authors and series still align with the mirrored layout); percentages shown by code use `percentLabel` (42%, Turkish %42, Arabic with LRM marks around % so it stays beside digits that follow Arabic words, as its catalog writes); the book itself, positioned overlays, scroll bars and color pickers stay physical. Imported text is untouched. Components read the translator with `useI18n()`; code outside components uses `i18n()`. Notices that outlive a render keep a key or a function, so they follow a later language change. `AppearanceProvider` wraps the app in `I18nProvider` and sets `document.documentElement.lang` (and `dir`: `rtl` for Arabic, `rightToLeftLanguages`, else `ltr`) before paint, so a saved language that loads within 2 s applies on the first frame (a slower load shows English first and applies the saved language when it arrives, unless the reader changed it meanwhile) and CJK text gets its fonts and line breaking. A change re-renders in place: nothing remounts, and the Reader keeps its book, place and panels. Native text the reader sees follows the saved language: the tray's Show Komori and Quit items (relabelled at once on a save or restore) and native dialog titles, file-type filters and the default backup file name. Book and dictionary content, imported names, Anki field data and native diagnostic details (which stay English) are not translated.

The appearance record also stores `appIcon`, one of the sixteen icons in `src/brand/appIcons.ts` (`twilight` by default), validated natively against `src-tauri/src/app_icon.rs` (`APP_ICONS`, which a test keeps equal to the frontend list) like the other fields. Settings shows each icon's SVG; `node scripts/app-icons.mjs` renders every one to `src-tauri/icons/app/<id>.png` (128 px, embedded in the executable, and copied to the website's `site/assets/icons/`, which a test keeps identical) and the default as the executable's full icon set. Native applies the saved icon at startup, on every saved appearance change and after a restore: Tauri's window icon plus the big icon (`WM_SETICON`, `ICON_BIG`) that Alt+Tab shows, the tray icon and, on Windows, Komori's shortcuts. The Windows 11 taskbar draws a running app with the icon of the shortcut that stands for it (its pin, or the Start menu entry), not the window's, so `src-tauri/src/app_icon/shortcuts.rs`, on a worker thread, writes the chosen icon as `app-icons\<id>-<hash>.ico` in the data folder (`app_icon::ico`: 32-bit bitmaps at 16–128 px and a 256 px PNG; the name follows the content, so Windows' icon cache never keeps an older picture, and other icon files there are deleted) and points every `.lnk` whose target is this executable at it: in the Start menu's Programs folder and one folder below it, on the Desktop, and among the taskbar pins (`Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar`). The default icon points them back at the executable; a shortcut whose icon is any other file is left alone, and an unchanged one is not rewritten. A choice made in Settings or by a restore then makes the taskbar read them again: the changed shortcuts get a rename notice and, two seconds later, a change notice (`SHChangeNotify`), and when none of them is a pin the main window takes a passing AppUserModelID for five seconds and gives it up, leaving its taskbar group and coming back to it. At startup nothing is refreshed, so an update that recreated the shortcuts gets the icon back from the next start. The executable itself keeps the built-in default.

Application colors are defined in `src/features/appearance/appThemes.ts`. Eight presets supply Background (the page behind everything), Surface (cards, panels, sheets, menus, popovers, dialogs and the Reader's side panel), a field tone, Text, and their own accent, which the app shows while the preset is chosen (`resolveAppAccent`). Each preset also has a logo color (`logo`, the `--logo-base` token the brand mark draws with), which is its accent; only the custom theme's logo color differs from its accent. One custom application theme is stored as `appCustomTheme: { version, base, background, surface, text, logo, fields? }`, with `#rrggbb` colors (a save without `logo` takes the default `#b8743c`); the saved `accentColor` is its accent, edited with its other colors. Light or dark follows the Background's lightness everywhere (`themeBaseOf`: `data-theme`, `color-scheme`, the phone's status-bar icons); the editor has no Base, and `base` is still written from that lightness so older versions and backups can read the theme. `fields` is a field and chip tone kept from a theme made before version 2, dropped when Background or Surface changes; otherwise fields and chips are mixed from Surface. A theme saved without `version` (when Background colored the window and Surface the page, cards mixed from them) is migrated once on load (`legacyCustomTheme`): its Surface becomes the Background, its old card color the Surface and its old field color `fields`, so it keeps its look (a Background whose lightness disagreed with its Surface's no longer constrains the text, since it no longer shows); `version` 2 marks it. Native and frontend validation drop unknown fields and reject invalid saves (another version, or `fields` without a version). The custom theme initially uses Hojicha’s colors: Background `#fbf7f1`, Surface `#fdfbf9`, field tone `#f6f0e7`, Text `#34291f` and accent `#b8743c`. Settings has no separate accent picker. Surface, text, and border tokens derive centrally from these colors; the app fills its window without an inset outer frame. Reader book colors stay separate.

The appearance record also stores `libraryView` (grid/list), `librarySort` (recent/added/title/author/progress/characters/words; a saved retired `pages` loads as nothing saved), `librarySortReversed`, `libraryGroupSort` and `libraryGroupSortReversed` (the group pages' own sort, from the same choices), `libraryFilter` (all/reading/completed/not-started), `libraryGroup` (none/series/language/author), and `libraryCardSeries`, `libraryCardLanguage`, `libraryCardKanji`, `libraryCardLastRead` booleans, `libraryCardSize` (the narrowest a grid card may be: 100–480 px in steps of 10), and `librarySeriesFromTitles` (series from numbered titles, read natively as the catalog lists). Defaults are grid, title, normal direction (for the Library and group pages alike), all books, no groups, Series, Unique kanji, Language and Last read on, 180 px cards, and series from titles on. Missing/invalid stored values use those defaults.

The appearance record also stores how reading statistics are recorded (`src/features/statistics/statisticsPreferences.ts`): `statisticsEnabled` (boolean, default true), `statisticsSessionStart` (`auto` (default), `first-read`, or `manual`), `statisticsJumpLimit` (0–100,000 whole characters or words, default 5,000; 0 never ends a session), and `statisticsIdleMinutes` (0–120 whole minutes, default 5; 0 never stops counting); and the Statistics page's choices: `statisticsRange` (`today`, `month` (default), `custom`, `all`), `statisticsChart` (`time` (default), `characters`, `words` or `speed`) and `statisticsKanjiScript` (`ja` or `zh`; absent shows the script with more kanji). Each is validated on its own like the other preferences; native saves reject invalid values without mutation. Settings > Statistics saves each at once; the page saves its range, chart and script when they are chosen.

## Settings navigation

Settings uses a category-navigation layout with nine sections (`/settings?section=<id>` opens one), in one continuous list: General, Storage, Shortcuts, Reader popup, Dictionary, Statistics, Anki, Discord and Devices. Three groups, Application (General, Storage, Shortcuts), Reading (Reader popup, Dictionary, Statistics) and Integrations (Anki, Discord, Devices), are `role="group"` lists for screen readers, with no separate look. The `section` values `appearance` and `library` open General, and `backup` opens Storage. The current category has its icon and heading (its own message per category, General Settings) above its cards; its description shows only in the navigation. Its navigation button is `aria-current="page"`, and each button is described by its description line. The page puts its own search in the shell's top-bar slot. It searches `settingsIndex` (`src/features/settings/settingsSearch.ts`), the message key of every row by section, by the labels of the interface language without case, width or Latin and Greek accents; its test checks the index against the sections, so a new row is added there too. Where a row shows only while a switch is on, as the animations' do, the switch is marked in its place (`switchOf`). A chosen result opens its section, and its row, found by its label once the section shows it, is scrolled to, focused and marked (`data-found`) for two seconds. Navigation writes the section URL, follows URL/history changes without remounting Settings, and preserves other query parameters. The sticky sidebar scrolls independently in short windows, keeping every category and Komori's version reachable; compact widths place the navigation above the cards. Choosing a compact category scrolls its heading below the title bar into view, including an already-active category, while keeping keyboard focus on its navigation button; on roomy widths a category visit scrolls only when the previous section left the new heading above the view, and the sticky sidebar scrolls itself to keep the chosen category visible, including one opened by URL. General holds Appearance (the application theme gallery and custom theme editor with its accent), Library (one grouped box: Card size, a Book folders header row with secondary Add folder and Check for new books, then a row per folder or the empty row) and Startup and behavior (Launch at startup, Start in tray, Restore last book, Remember window size and position, Minimize to tray, Check for updates automatically, backed by the native startup store (see Startup preferences), and Middle-click autoscroll, then the Updates row) and Animations (see Animations). Storage holds Disk space (the Library and dictionary sizes, read again after each removal), Backup (Automatic local backups, Frequency, Keep, then Export, Import and Create snapshot rows) and Snapshots (one grouped box with a row per snapshot: date, kind, size, with Restore and confirmed Delete at the standard button size); an import or snapshot restore opens a preview dialog and changes nothing until Restore is confirmed, then reports the restored books and sessions and names books not in this Library (see Backups). Shortcuts lists grouped bindings and their current availability, with the configured Reader lookup shortcut (see Shortcuts), every context's table on the same fixed columns (28 / 38 / 34 %). Reader popup holds, in order, Reader lookup popup (behavior and content switches), Lookup appearance (popup themes, custom colors, width, height, corners, reading position), the real preview, Dictionary cards (Term, Frequency, Pitch sources), Lookup triggers and Scanning and results. Dictionary links to Reader popup and keeps import, per-row selection/removal and ordering. Statistics holds Reading sessions (Record reading statistics, Session start, Jump limit, Stop counting after) and Recorded statistics, with how many sessions Komori holds and two confirmed deletions done natively: statistics of books no longer in the Library (disabled when there are none) and all reading statistics; books, progress and positions are never deleted there. Discord holds Discord status (see Discord status). Devices holds Allow phones to connect, the address, port and pairing code, and the paired phones (see Devices and PC link). Every setting is a row of a rounded grouped list (`.settings-list`): switches (`ToggleSetting`, its description read as the switch's accessible description), fields (`.settings-field`: label and `.settings-field__hint` on the left, the control centered on the right, at the row control height `--control-height-row` in a column up to 14rem wide; a font picker is such a row too, its status and hint under its label and its + a bordered button of the field's height) and actions (`.settings-row`, its buttons at the same row control height, a lone one at least the control column's width, so Delete and Delete all line up with the steppers above them); stepper units are short and read as words (`16 characters`, `0 ms`, `5 min`), never wrapping and never cutting the number, and a unit too long for the column goes in the hint instead (Jump limit counts characters or words); each card has its own icon; extra detail opens from a `.settings-disclosure`. Anki's connection port and key, deck, note type and duplicate choices (with Include child decks as a switch) are rows too, its field contents stay one table, and like every other card it saves each change by itself (see Anki), its saving, saved and failure status at the card's end. Appearance and Reader preferences save immediately through the existing native appearance store.

## Animations

`src/features/motion/` holds the Windows app's optional animations; the phone has its own motion and uses none of them. The appearance record saves them as `animations`, each field validated on its own: `enabled`, `turns` (`slide`, `fade`, `none`), `books` (`page`, `cover`, `fade`, `none`), the switches `drag`, `scrolling`, `pages`, `popup`, `cards`, `covers`, `statistics` and `themes`, all on by default, and `duration`, 50 through 1000 ms, default 220. `enabled` is absent until the reader chooses, and Komori then does as Windows' "Animation effects" does (`prefers-reduced-motion`), also when it is switched while Komori runs; a choice holds over Windows. `motionSettings.ts` keeps what plays now for the code outside React and marks the root element with it (`data-motion`), which the styles read and which lifts the reduced-motion rule. Without the mark nothing animates and every path is the plain one.

- Page turns, opening and closing books, changing pages and changing themes (`transitions.ts`) are View Transitions: the browser moves pictures of the old and new screen over the real one, which has changed already, so nothing in a book is moved or measured midway. A newer one ends the running one at once. What the moving pictures show takes no clicks until they end, as the browser skips it in hit testing: the book's text during a turn, and the cover a book closes into. `useMotion` holds the old route until the browser has its picture, at most 500 ms. A captured surface with a `backdrop-filter` needs its own `border-radius` on its `::view-transition-group`, which draws the glass.
- A paginated page follows a mouse drag begun beside the text or on a picture (`pageDrag.ts`); a drag on text selects. The page is turned at once under a held picture, and turned back if it is let go too early.
- Scrolling (`glide.ts`) spreads each wheel or arrow step over the next frames in whole pixels, adding up to the step exactly. In Komori's own pages it takes the wheel only where the browser does not smooth it itself, with Windows' effects off; a touchpad stays the browser's.
- The Library's cards (`library.ts`) slide to their new places after a sort or filter, compared by book because the list is drawn anew, and each cover fades in the first time it loads. `numbers.ts` counts Statistics' tiles up, and `popup.ts` has the lookup popup grow from its word.

## Shortcuts

Every shortcut letter is read through `shortcutKey` (`src/app/shortcutKey.ts`): a Latin
layout keeps its own letters (AZERTY's A key gives Q), and under any other layout
(Russian, Greek, Arabic, Thai, Hindi and the like) a letter key stands for the Latin
letter at its place on the keyboard, as native Windows shortcuts match it. Reader,
Library, selection and lookup shortcuts and the browser-shortcut guard all use it.

Ctrl+A (or Meta+A) keeps native select-all in text inputs, textareas and editable
text, including descendants and read-only text fields. Elsewhere the shared
document guard cancels page/book select-all after Komori's handlers, in both the
application and every EPUB document published through the renderer adapter;
ordinary book-text selection and lookup are retained. While Library selection is
active, it replaces the selection with every stable ID in the current searched,
filtered and grouped collection, including unrendered virtual rows/carousel cards.
Settings > Dictionary sources selection selects every installed ID in native
order, including sources disabled for lookup. Collection keys accept exactly Ctrl
or Meta, without Shift/Alt, composition, repetition or an already handled event.
They apply from that collection or its selection toolbar, or the unfocused page;
other focused Settings/shell controls, editable text, selects, menus, listboxes
and open modal dialogs never change the background selection. Source-policy
dialogs retain their existing manual choices and Apply/Cancel behavior. Escape
and Library Delete keep their existing actions within the same collection scope.

`src/components/ui/SelectionBox.tsx` shares the Library's rounded box, accent check,
focus outline and disabled treatment across native checkboxes/radios and existing
choice indicators (Library menus, application themes and Komori select options).
The real input covers the box for pointer use and keeps native keyboard/label
behavior. Dictionary maintenance, popup role choices, Series and Anki child-deck
choices use it without changing their eligibility, persistence or action policies.

`src/features/reader/shortcuts.ts` shares command bindings between dispatch and
Settings > Shortcuts (`/settings?section=shortcuts`). The reference groups Library,
Reader, lookup, popup, gallery and control keys, including the saved lookup preset
and enabled states. Ctrl+F in Library focuses search. The application shell owns
Ctrl+D/S/G for Dictionary/Statistics/Settings from Library and each of those pages;
Ctrl+B returns to Library from Dictionary, Statistics and Settings. A shortcut to
the current page keeps its existing state. In the Reader, A (Appearance), G (Images), Ctrl+B
(Bookmarks) and N without a selection (Notes) each open their panel, showing a hidden sidebar,
and a second press returns to the contents with the sidebar still shown. S shows the contents
from any panel; on the contents it hides and shows even a pinned sidebar, which reopens on the
contents. B saves a quick bookmark, R goes to the last bookmark, N with a selection creates a
note, Ctrl+F focuses Find, and P starts, pauses and resumes the reading session.

Commands accept exact modifiers, with no composition, repeat, handled events or
editable targets. Reader commands also work while a button or link is focused (such
as a sidebar or Appearance control just clicked), whose own keys are only Enter and
Space; selects, menus, listboxes, comboboxes and dialogs keep their keys. Identical dispatch is attached to EPUB documents. The topmost
lookup owns Alt+E (existing Add action), Alt+B (existing Browser action only) and
Alt+wheel down/up (next/previous expression, clamped). Expression navigation scrolls
the popup's own body to the entry's beginning, including when the previous entry
is taller than the viewport; it never scrolls an ancestor or book. The active entry
has a screen-reader status without a visible indicator line.
Pointer/focus also chooses the active expression. Disabled/missing Anki actions
stay unavailable and their shortcuts never bypass native readiness, duplicate,
pending or failure handling. Alt+E or Alt+B pressed while the popup is still
looking up (its body `aria-busy`) or the active entry is still checking Anki waits,
for up to 10 s, until that button is ready and then presses it; a button left
disabled for another reason, a missing Browser action once the check ends, a newer
popup or the popup closing ends the wait, and a newer press replaces it. Popup wheel handling consumes the event before book
scrolling/turning, including when focus remains in the EPUB.

Escape dismisses an open gallery/dialog, deepest dismissible lookup or floating
sidebar first. With Reader/book focus (a Reader button or link included; text
fields, menus, listboxes and dialogs keep their own Escape) and no such dismissal, the first press shows
an accessible floating warning in the Reader theme's colors ("Press Escape again to return to library."); a separate second press within 1,800 ms returns
through the existing Library navigation and reading-state lifecycle. Timeout,
another key/action, pointer/wheel input, focus loss, book change and leaving the
Reader clear the warning. Held Escape never confirms.

Plain Escape in the Library, Dictionary or Reader search field (`searchEscape`)
releases its focus, even when empty, and goes no further. Library search also
clears its query; Dictionary and Find in book keep their query and results, and
Find hands focus to the book without arming the Library return.

On Windows the main window swallows the bare-Alt `SC_KEYMENU` command
(`src-tauri/src/alt_menu.rs`). Komori has no menu bar, but releasing Alt after a
short Alt+wheel would otherwise enter Windows' invisible menu mode, which eats
ordinary wheel input until Alt is pressed again. Alt+Space and every other window
command stay native.

## Window size

`src-tauri/src/window_size.rs` owns the main window's size and place. Remember window size and position defaults on; when off, setup ignores the saved record and opens at the configured default without restoring maximization, and every resize/close write, including an already queued write, is skipped. The previous record stays unchanged. Turning it on resumes saving on the next resize or close. The configured window is not created automatically (`create: false`); at setup native code reads the `window` record in `preferences` and creates the window from its configuration at the restored inner size in logical pixels, maximized if it was maximized, so the window never shows at another size first. A saved size below the configured minimum (960x640) opens at the minimum. A saved size larger than the work area of the screen holding the saved position (in logical pixels at that screen's scale), or of the primary monitor (where the window is centered) when no position is saved or it is on no screen, an unknown work area, or a missing, unreadable, or invalid record opens at the configured default of 1440x900; a saved maximized state is kept even then. The default and the minimum are each made no larger than that work area (in logical pixels), so on a small or highly scaled screen (1080p at 150% or 200%) the first window and its title bar fit. After the window moves to another monitor or its scale changes, the minimum becomes the configured one again or that monitor's smaller work area. Native code records the inner size on each window resize and saves it once the size has settled for 500 ms and again when the window closes. While maximized, the record keeps the size from before, so un-maximizing after a restart returns to it, and a minimized window leaves the record unchanged. The record also keeps the window's outer position in physical pixels, saved with the size; the window reopens there unless less than 120x40 px of its top edge would show on any screen's work area, and then opens centered. A record without a position opens centered. The frontend has no window-size command.

## Closing

Tao runs the event loop through a hidden top-level window, "Tao Thread Event Target", on the main thread. While Komori's window is minimized, Windows' main-window heuristics (`taskkill` without `/F`, `Process.CloseMainWindow`) pick that hidden window, and its default `WM_CLOSE` handling would destroy it, after which the event loop never wakes to exit and closing Komori's window leaves the process running without a window. `src-tauri/src/event_target.rs` subclasses the hidden window at setup so a `WM_CLOSE` sent to it is posted to Komori's main window instead, which then closes through Komori's normal path.

`src-tauri/src/window_lifecycle.rs` owns that path; a pure decision state (close requested, frontend acknowledged, deadline elapsed, tray Show and Quit, second launch, deciding flush, hide, show and focus, or exit) is unit-tested apart from Tauri, and the single-instance callback goes through it. Minimize to tray defaults off, so closing (`WM_CLOSE`, `SC_CLOSE`, or the custom title bar), whether shown, maximized or minimized, saves and exits (see the flush rules under Reading position: a write that fails keeps the window closing and is logged, not retried). When on, closing hides the same window and keeps its Reader mounted, with a native tray icon. Clicking the icon or its Show Komori menu action shows, un-minimizes and focuses the window; Quit always saves and exits. Only one Komori runs at a time (`tauri-plugin-single-instance`, registered first): opening it again, from a shortcut, the pinned button or the executable, even while it waits hidden in the tray, shows, un-minimizes and focuses the running window the same way, and the second process exits without opening the catalog. The tray is prepared before enabling the choice, so a failed tray creation cannot strand a hidden window. Disabling the choice removes the icon and shows the window. Start in tray is its own choice: while it is on, Komori opens with its window hidden (`create_main_window` creates it invisible) and the tray icon shown, so closing still follows Minimize to tray. The icon shows while either choice is on; when the tray cannot be created at startup, the window is shown instead. `installWindowLifecycle` asks whether the window is visible and reports it hidden, so the Reader pauses its session and Discord shows nothing until the tray shows the window; the phone, which has no tray and whose window Android never reports visible, is not asked. Window size is saved on the native close request when its preference is on. Native prevents the close and sends a one-time `komori-window-closing` token; `src/app/windowLifecycle.ts`, installed before React mounts, pauses hidden reading time and awaits registered position, progress, session, note, appearance and startup writes before `finish_window_close` acknowledges that token. Only the matching pending token hides or exits; repeated closes share it, and Quit upgrades a pending hide. A 5 s native deadline closes even if the webview is unavailable. Logoff and shutdown save the same way: `src-tauri/src/session_end.rs` subclasses the main window, and on `WM_QUERYENDSESSION` native saves the window size and sends the same `komori-window-closing` flush under a token that leaves the window as it is, then waits for its acknowledgment for at most 4 s (within Windows's five seconds before it lists an app as holding up the session) while dispatching messages, and lets the session end; a close already in flight is the flush it waits for. A cancelled logoff (`WM_ENDSESSION` with `FALSE`) reports a visible window visible again. Sleep needs nothing. Showing emits `komori-window-visible`, so hidden time never counts even when WebView2 still reports a visible document.

## Renderer recovery

On Windows, `src-tauri/src/renderer_recovery.rs` watches the main WebView's `ProcessFailed` event. When the renderer process ends (`RENDER_PROCESS_EXITED` or `FRAME_RENDER_PROCESS_EXITED`: a crash, running out of memory, or ended while hung), WebView2 would replace the page with its own error page; Komori reloads its page instead. A second failure within 60 s of that recovery opens the Library (`/library` on the page's origin), and a third within 60 s leaves WebView2's page, so a page that keeps failing cannot reload forever; a failure a minute after the last recovery reloads again. Writes the frontend had not yet sent are lost with the renderer. A renderer that only stops responding (`RENDER_PROCESS_UNRESPONSIVE`) and other processes' failures are left alone. The decision is a pure state unit-tested apart from WebView2.

## Opening books from folders

On Windows the installer offers Komori for `.epub` in Explorer's Open with (`src-tauri/windows/installer-hooks.nsh`: the current user's file class `Komori.EPUB`, listed under `.epub\OpenWithProgids`), so Open with, and a double-click once the reader has chosen Komori, start `komori.exe "<path>"`. The installer never sets the `.epub` default, so installing never changes which app opens EPUBs; an update keeps the entry, and uninstalling removes the class and its Open with entry, and the `.epub` and `OpenWithProgids` keys when nothing else is left in them, and leaves other apps' entries alone. `src-tauri/src/opened_files.rs` reads the launch's arguments: after the program, the first argument that is not a switch and names an existing `.epub` file (any case; a relative one from the launch's folder). That path goes only to `ReaderArchives::open_file`, which gives it a random UUID for this run (the same path keeps its ID); the frontend never sends a path. `resolve` looks an ID up among these files before the catalog, so `prepare_book_content` and `komori-book` serve the book read-only with the same validation, stamps and limits as a catalog book, and the catalog never learns of it. The ID waits until `take_opened_file` hands it out once. A launch naming a book shows the window even when Start in tray is on. A second launch's arguments reach the running Komori through the single-instance callback, which registers the book, emits `komori-open-file` to the main window and then shows and focuses it like any second launch.

The frontend's initial `/` route takes a waiting book before the last book and opens `/reader/file/<id>`; while Komori runs, `onOpenedFile` (installed in `App`) takes it on the event and navigates there. `get_opened_file(id)` reads its title, author and shown language from the package (the file name when it has no title or cannot be read; `null` for an ID this run did not open). `ReaderPage` builds an available identity with `opened: true` and no cover, and gives the Reader no position, bookmark or note store, so the book opens at its start. `ReaderShell` skips the last book, reading sessions (recording is off), the statistics hovers and the Anki card's book link for it; Discord still shows it. The Asian font check (`font_supports_book`), which reads a Library book's language and kanji from the catalog, reads them from the file itself for an opened book, so a saved font without its script is replaced as for a Library book. Nothing about it is written. The phone has no such route.

## Explorer thumbnails

On Windows, Explorer shows an EPUB's cover as its thumbnail through `komori-thumbnails.dll` (`src-tauri/thumbnails`, a workspace member built only for the installer). It is a COM in-process server (`DllGetClassObject`, `DllCanUnloadNow`, class `{926c88c4-506e-429b-808f-17c2be6eea16}`) whose provider implements `IInitializeWithStream` and `IThumbnailProvider`; Explorer runs it in its own thumbnail process and hands it the file as a stream, which it reads in place through `Read`/`Seek` without copying the book. It finds the cover with the Library's own source files, included by path: `epub/package.rs` (container and package document), `epub/cover.rs` (cover discovery and its limits) and `epub/xml.rs`, so a book shows the cover the Library shows, within the same search limits; the DLL also stops searching 3 s after it starts, as Explorer waits on it. The image is decoded with the Library's limits (12,000 px a side, 256 MB), fitted within the size asked (at most 2,560 px) keeping its shape, drawn on white where transparent, and returned as a 32-bit top-down DIB with `WTSAT_RGB`. A book with no cover, a broken archive or image, or a panic inside the DLL returns an error, so Explorer keeps the icon.

The NSIS hooks (`src-tauri/windows/installer-hooks.nsh`) register it for the current user after installing: the DLL, bundled as `komori-thumbnails.dll`, is renamed `komori-thumbnails-<version>-<tick count>.dll` (with `-1` to `-9` after it when a stale file has that name), a name no other install uses (Explorer's process keeps a loaded DLL open, so an install never replaces a file in use, and a file uninstall leaves for Windows to delete at the next restart is never the registered one; earlier ones are deleted when they can be), `HKCU\Software\Classes\CLSID\{class}\InprocServer32` names it (Apartment), and `HKCU\Software\Classes\.epub\ShellEx\{e357fccd-a995-4576-b01f-234630154e96}` names the class, so it applies whichever app opens `.epub` files. Windows takes one thumbnail handler per extension: another app's handler found there is kept as the class key's `PreviousHandler` and put back on uninstall, unless that app has taken the extension back since. Both steps send `SHCNE_ASSOCCHANGED`. An update's uninstall step leaves the registration alone; uninstalling deletes the DLLs, and one Explorer still holds is deleted when Windows restarts (`Delete /REBOOTOK`, with the install folder after it). The Open with and thumbnail removals run in the post-uninstall hook, after the uninstaller's "Komori is running" check, so cancelling there leaves both in place; `scripts/check-release.mjs` checks that order on the generated `installer.nsi` and that the installer installs the thumbnail DLL, and `scripts/nsis-hooks.test.mjs` runs the hooks against a model registry and install folder: every key and value they write, what install, update and uninstall leave, and the DLL names. The release configuration builds the DLL before the app (`beforeBuildCommand`, always into `src-tauri/target`, so `CARGO_TARGET_DIR` cannot move it away from the path the bundle takes) and bundles it as a resource. `cargo test -p komori-thumbnails` checks the cover and its limits, and loads the built DLL with `LoadLibraryW`, without registering it, to make a bitmap through COM and see it unload; its ignored `real_books` test runs a folder of books (`KOMORI_THUMBNAIL_BOOKS`) through the DLL and saves each thumbnail.

## Startup preferences

`src-tauri/src/startup.rs` owns the validated `startup` preferences record: `launchAtStartup` (default false), `restoreLastBook` (true), `rememberWindowSize` (true), `minimizeToTray` (false) and `startInTray` (false). Missing or invalid stored fields use their own defaults. Settings > General loads through `get_startup_preferences` and saves one changed boolean at a time through `save_startup_preferences`; controls wait for native confirmation, with load retry and write failure feedback. The frontend never receives or supplies an executable or registry path.

On Windows, `startup/launch.rs` reads the real current-user `Software\Microsoft\Windows\CurrentVersion\Run` value of this copy of Komori and its matching `Explorer\StartupApproved\Run` value. An absent entry or a Windows-disabled approval reports off regardless of the cached preference. Enabling writes the quoted current executable and removes only Komori's approval value so Windows enables the entry; disabling removes only these two values. The value is named after the app identifier: the release app's is `Komori`, any other copy's (a test or portable build) `Komori (<identifier>)`, so one copy never reads or overwrites another's entry. At startup, a copy other than the release app whose own executable is registered under `Komori`, as every copy once was, moves that entry and its approval to its own name, once; a `Komori` entry that starts another executable is left as it is. An unrelated startup choice never rewrites the launch entry. A failed registry or catalog change restores the exact previous value types and bytes, reporting a rollback failure explicitly. Startup choices are in backups; restoring an enabled launch choice registers the executable performing that restore.

After a catalog book becomes Reader-ready, `remember_last_book` keeps its UUID in the native `last-book` preferences record even while Restore last book is off. On the initial `/` route, `get_startup_book` returns it only when restoration is on, its catalog row exists, and its private source is a readable file by the Library's attribute check. A missing, removed, invalid or unavailable record opens the Library, without substituting an older book; a failed read or a read taking over 2 s also opens the Library. A book opened from a folder whose hand-over from native arrives after those 2 s still opens in the Reader, since native hands it over only once. The Reader then uses its normal saved locator and source-validation fallback. Direct routes stay unchanged. The application-root Library import controller scans book folders at startup even when the destination is the Reader, retaining its results for the next Library visit. The last book ID is runtime state and is not in backups.

A new installation opens in its setup. Creating the catalog (`initialize_catalog`, schema version 0) writes the native `setup` preferences record; a catalog that already existed never gets one, and it is not in backups. While the record is there, the initial `/` route opens `/setup`, after a book opened from a folder and before the last book. `SetupPage` (outside the shell, with its own drag strip and window controls) has three steps: the application language, the system's own chosen as it opens where Komori has it (`systemInterfaceLanguage`), and the application theme; Look up words while reading (Reader popup), with the lookup language and its starter dictionaries while it is on; and the book folders. Each choice is the setting itself, saved as it is made. Skip setup and Done remove the record (`finish_setup`) and open the Library; closing Komori before then opens the setup again at the next start. A new catalog gets a second record, `reader-hint`, the same way: while it is there the first book the Reader opens shows `ReaderHint` (looking a word up, when the popup and its Shift or tap trigger are on, and opening the menu, unless the sidebar is pinned), and closing it or a first lookup removes the record (`end_reader_hint`). On the phone Back returns to the step before, and from the first sends Komori to the background.

## Updates

`src-tauri/src/updates.rs` checks the project's GitHub releases through `tauri-plugin-updater` (rustls). A check times out after 30 s and the installer's download after 15 minutes, failing as `UPDATE_CHECK` or `UPDATE_INSTALL`, so a connection that stalls never leaves either pending. The endpoint (`https://github.com/Yuu-4chan/komori/releases/latest/download/latest.json`) and the minisign public key are fixed in `tauri.conf.json`; the frontend supplies no URL and has no updater plugin permission. `requireSignedVersion` makes the updater refuse a signature whose signed version differs from the version the manifest announces, so a manifest cannot pair a new version number with an older signed installer; no insecure-transport, invalid-certificate or downgrade allowance is set. `src-tauri/tests/updater.rs` runs the updater with this configuration in a windowless app against a local server (the one change: plain HTTP): an update signed by another key is refused, the same update downloads once its key is trusted, and announced as another version it is refused again. Test binaries ask for Common Controls 6 as the app's manifest does (`build.rs`), or Windows cannot load one that builds an app. `check_for_update` returns null or `{version, currentVersion, notes}` (release notes trimmed to 20,000 characters) and keeps the found update natively; `install_update` installs only that kept update (`failure.updateGone` otherwise), downloading it, verifying its signature, running the NSIS installer in passive mode and exiting. Before installing, the frontend awaits the same pending writes as closing (`flushPendingWrites`).

The phone has no updater plugin (`tauri.android.conf.json` sets `plugins.updater` to null), so its `check_for_update` and `install_update` (`#[cfg(mobile)]`) read the same endpoint and public key from the base `tauri.conf.json` compiled in (`phone_update::shipped_setting`). A check fetches `latest.json` (rustls, Mozilla's roots, 30 s) and offers its version only when it is a newer semver than the app's; the version is kept natively. Install downloads that release's `Komori_<version>_android-arm64.apk` and its `.sig` (the address derived from the endpoint, HTTPS only, 15 min), and uses the APK only when the minisign signature verifies with the updater's key and its trusted comment names that very file (`file:<name>`), so an older signed APK cannot stand in. It is written to the cache's `updates` folder (as `.part`, renamed when complete; the folder is emptied at each start) and handed to Android's installer through the plugin's `installApk` (a `FileProvider` link under `cache/updates`, `REQUEST_INSTALL_PACKAGES`). While Komori may not install apps, `installApk` opens Android's Install unknown apps page for Komori and the command answers `failure.updateAllow`, so the dialog stays for Install to be tapped again. Android then installs only over an APK signed with the same certificate. The release workflow signs the APK with the updater key (`tauri signer sign`), and the release holds the `.sig`. 2.1.0 has no updater, so the first phone update is from 2.2.0.

The startup record's `checkForUpdates` (default true, in backups) makes `UpdatesProvider` check once, 5 s after launch; a failed automatic check stays silent. Settings > General's Updates row shows the version or the check's state and a Check for updates button (Show update once one is found), and reports manual failures. A found update opens a dialog with its version, the release notes rendered as plain headings and bullet lists, Later, and Install and restart (on the phone, Install, with the version the phone has).

`pnpm tauri:release` builds the installer as `pnpm tauri:build` does, then `scripts/release-sign.mjs` signs it with the Tauri signer alone (`tauri signer sign --app-version <version>`, with `TAURI_SIGNING_PRIVATE_KEY` and its password), so no build script, proc-macro or package step runs with the key in its environment; Vite passes only `VITE_` and `TAURI_ENV_` variables to the frontend. Then `scripts/release-manifest.mjs` checks that `package.json`, `tauri.conf.json` and `Cargo.toml` agree, that `CHANGELOG.md` has a section for the version and that the installer's signature verifies against the configured public key for that version (the same key, installer and signed-version checks the updater makes), and writes `latest.json` with that section as the notes. The signing key and its password come only from the environment (locally) or the release workflow's secrets; `*.key` is ignored by Git, and tests and `scripts/check-release.mjs` fail if a key appears in a tracked file or the release output. `scripts/tauri.mjs` builds with `--remap-path-prefix` for the repository and the Cargo home, so executables name no build-machine path. `.github/workflows/release.yml` runs on a `v<version>` tag as parallel jobs. The checks of `pnpm validate:release` are `checks.yml` (called without secrets), a cargo-deny job and a real-engine Reader job (`scripts/release-workflow.test.mjs` fails when one is missing or the draft does not wait for a job). A Windows job builds the installer: `pnpm tauri:build` without the secrets, `scripts/release-sign.mjs` in a step of its own that alone receives them, `scripts/release-manifest.mjs`, `scripts/check-release.mjs` (the same test fails when any other step or a whole job holds the signing key), while an Ubuntu job builds the arm64 APK with `pnpm tauri android build --apk --target aarch64`, signed by `src-tauri/gen/android/app/build.gradle.kts` from `KOMORI_ANDROID_KEYSTORE_FILE` and `KOMORI_ANDROID_KEYSTORE_PASSWORD` (the keystore decoded from a secret into the runner's temporary folder and deleted after), and checks it with `apksigner` and `aapt2` (signature, `app.komori.reader`, the release version, not debuggable); once every job has passed, a last job writes the notes and SHA-256 sums of the installer and APK files and makes a draft GitHub release with the installer, its signature, `latest.json`, the APK and the sums; publishing the draft releases the update. Without the keystore variables a local release APK is unsigned. `docs/release-checklist.md` lists the owner's manual release checks. The installer's uninstaller offers to delete Komori's application data and removes the Launch at startup value; an update keeps both.

## Backups

`src-tauri/src/backup.rs` owns backups of Komori's own data. A backup is a JSON file (`.komoribackup`, `{ format: "komori-backup", version: 2, createdAt, komoriVersion, preferences, dictionaries, books, sessions }`) holding the `appearance` record (only its valid fields), the Anki configuration (without its AnkiConnect key, which a restore keeps as saved on this computer, so a backup shared for help never hands it out), the backup settings, the saved startup and Discord choices, every catalog book with its catalog ID, source file name and size, title and author, its hand-set series (a null name is No series), position and progress with their saved times, and bookmarks/notes with their IDs (version 2; a version 1 backup names none and is still read, and Komori 2.6.0 and earlier, which read only version 1, call a version 2 backup `newer`), and every reading session with its book ID, kept title and `finishCleared`. The Reader background image (`reader_background` in the catalog) is not in a backup, and a restore keeps this computer's. `dictionaries` lists the installed dictionaries as `{ id, title, revision }` (none when the dictionary store cannot be read), because dictionary IDs are local to each installation. It never holds EPUBs, dictionary content, source paths, covers, details, the window size, or the Anki request journal. Export reads the catalog in one read transaction and writes through a native save dialog, to a `.partial` file renamed into place. Backups and snapshots share one 256 MiB limit: a backup that would serialize larger is not written (export reports it failed, and a restore whose snapshot cannot be written is refused), and import reads at most that much. Import picks a file natively (or names a snapshot by ID), and refuses without changes a file that is not JSON with the Komori format marker (`foreign`), a later version (`newer`), or anything Komori would not have saved, including unknown fields (`damaged`). A valid backup becomes a preview (books, how many match this Library, the unmatched titles, places, bookmarks, notes, sessions, which settings it replaces: appearance, Anki, startup, Discord and backup settings, each named only when the backup holds it) held natively behind a one-time token; the frontend never sees a path. The preview names only non-zero contents, and words a backup with no books or no matching books as such rather than as zero counts. Books match by catalog ID, then source file name and size, then file name, title and author, then title and author; after the catalog ID each step needs exactly one unmatched book on each side to fit, so an ambiguous book stays unmatched and the preview names it; each catalog book matches once. `restore_backup` first saves a `restore` snapshot (refusing if it cannot), then in one transaction replaces the appearance record (removing it when the backup lacks it, so defaults apply) and the Anki record (keeping this computer's when the backup lacks it, as a backup made where Anki was never set up has none; when the backup lists its dictionaries, the popup's Term, Frequency and Pitch source selections and each Anki mapping's `{{dictionary:N}}` placeholders and tag dictionaries are pointed at the dictionary installed here with the same title and revision when exactly one dictionary on each side has them, and the others are cleared: removed from a selection, which then selects nothing rather than All, and removed from templates and tag dictionaries; a backup without the list restores its IDs as they are), the backup settings, and each matched book's hand-set series, position, progress, bookmarks and included notes with the backup's, including their absence (each bookmark and note keeps the backup's ID unless another row here has it, so a paired phone's sync knows it as the same item; an older backup's take new IDs); sessions are added by ID, the backup's version replacing the same session, moved to the matched book, and those of unmatched books keep their title as removed books. Books the backup lacks are untouched. The restore also starts a new sync generation (`sync::restored`): every paired phone's next sync merges as a first one, so neither side deletes what the other holds, and on the phone what the last sync saw is forgotten. When startup choices are present, the native restore also applies the Windows launch entry and tray choice, refusing the restore if the entry cannot be changed and rolling it back if the catalog restore fails. A backup made before Startup choices leaves them unchanged, and one without Discord choices (written only once they were saved, so older Komori versions still read the backup) leaves those unchanged; restored Discord choices apply at once. Afterwards the frontend reloads the appearance record (`reloadAppearance`); General reads the restored startup choices when opened.

Version-1 backups include an optional `notes` array per book, with validated locator, passage, body and timestamps. Current exports always include it. An absent array in an older backup leaves existing notes untouched; a present array replaces exactly the matched book's notes, including an empty array clearing them. Restored notes receive fresh UUIDs; unmatched books stay untouched. Snapshots use the same contract and retain the notes from before a restore.

Snapshots are backup files in `<app data>/backups`, named `<kind>-<Unix ms>.komoribackup` with kind `automatic`, `manual` or `restore`; commands accept only such an ID. The `backup` preferences record holds `automatic` (default true), `frequency` (`daily`, `weekly` or `monthly`: 1, 7 or 30 days) and `keep` (3, 7 (default), 14 or 30), each validated on its own; invalid saves are refused. A background thread checks 30 s after startup and then hourly, and saving the settings checks at once: when automatic backups are on and the newest automatic snapshot is at least the frequency old (or dated in the future), it takes one. The newest `keep` automatic snapshots and 3 `restore` snapshots are kept; manual ones stay until deleted. The `backup-status` record (`src-tauri/src/backup/copies.rs`; not in backups) keeps when an automatic backup last failed since the last good one, the second folder, when a copy to it last succeeded or failed, and the names of the snapshots copied there. The folder is chosen in a native picker (`choose_backup_folder`; Windows only) and never given by the frontend; every automatic or manual snapshot is copied to it, and only the copies Komori listed are removed from it, as many kept as the Keep setting. Import backup and a snapshot's Restore are disabled while the preview loads, so the restore dialog takes its opener explicitly (`ConfirmDialog`'s `returnFocus`) and cancelling it returns focus there.

## Discord status

`src-tauri/src/discord_presence.rs` owns the validated `discord` preferences record: `enabled` (default false), `showBookTitle`, `showBookProgress`, `showChapterProgress` and `showReadingSpeed` (each default true). Missing or invalid stored fields use their own defaults; the `showBrowsing` choice of older records and backups is read and ignored. Settings > Discord loads through `get_discord_preferences` and saves one changed choice at a time through `save_discord_preferences`; the four parts are disabled while the status is off, and controls wait for native confirmation, with load retry and write failure feedback. The choices are in backups.

The Reader reports its open book through `set_discord_activity(reading)` (`useDiscordPresence`): `{ book, title, bookProgress, chapterProgress, readingSpeed, position }`, the texts already in the interface language (`45%`, `Chapter 30%`, `31,200 Ch./h`; the speed only once a session has read a minute while statistics are on), when the book is ready, whenever its progress changes and every 15 s for the speed, and `null` when the book closes, stops being ready, or the window goes to the tray (`watchWindowVisibility`). Native code refuses an invalid book ID or position and unknown fields, makes each text one line, and cuts the title at 128 characters and each part at 64.

A native worker thread holds the Discord connection and decides what shows; the frontend never sees the pipe. The status shows only while a book is being read: while the status is on and a book was reported and its position changed within 60 minutes, it opens the first of `\\.\pipe\discord-ipc-0` to `-9` that accepts Komori's handshake (client ID fixed in the module), and looks again every 30 s while Discord is closed or after the pipe fails. The status shows Komori's icon, loaded by Discord from the repository on GitHub at an address that carries Komori's version (Discord keeps showing its old copy of an image whose address stays the same), with the hover text Komori; clicking it opens Komori's website (`https://yuu-4chan.github.io/komori/`). The first line is the title (quoted when one character, as Discord needs two), or Reading when the title is hidden or empty; the second joins the chosen parts with a middle dot and is left out when none is shown; the elapsed time counts from the book opening or from reading again after 60 minutes without. With no book reported, or once the reported position has not changed for 60 minutes, the worker clears the status and closes the pipe, so Discord shows nothing of Komori; a report with the same position, such as the speed refresh, is not reading. Reading is a native word in the interface language (`interface_text`), read again at most once a minute. A changed status is sent at most every 15 s (Discord accepts five in 20 s); a status Discord refuses keeps the connection. Turning the status off clears it and closes the pipe, and exiting Komori closes it, which clears it too.

The phone has no Discord status: the worker, its preferences commands and the activity commands are registered only on the PC (`cfg(desktop)`), and on Android `useDiscordPresence` reports nothing.

## Android

The Android build is the same application with the identifier `app.komori.reader`, for Android 10 (API 29) and later; `tauri.android.conf.json` holds its own configuration. Native Android code is behind `cfg(target_os = "android")` (`cfg(mobile)`) and the frontend's behind the build-time `import.meta.env.TAURI_ENV_PLATFORM === "android"` (`isAndroid` in `src/app/platform.ts`), so the Windows bundle carries no mobile module. The PC-only crates (`rfd`, single instance, updater) are not Android dependencies: on the phone `file_dialog.rs` stands in for `rfd` with pickers that answer as if closed, and commands for features the phone does not offer yet answer a typed failure. The phone keeps its own `library.sqlite3` and preferences, so appearance and Reader settings are saved per device.

`src-tauri/gen/android` is the Android project. Its `KomoriPlugin.kt`, reached only through `android.rs`, offers the system document picker for EPUBs (one or several) and for dictionary ZIPs (several), read-only descriptors for the documents it granted and for the APK's uncompressed assets (the bundled Reader fonts), the window insets, showing and hiding the system bars, the bars' icon color, whether a selection is the book's (`BookSelection`), writing text to the clipboard, and sending Komori to the background. Its calls wait for Android's main thread, so they run only from commands and worker threads.

Books on the phone are linked, never copied. `book_source.rs` opens and reads the metadata of every book source: a file path on the PC, and on the phone the `content://` document the picker granted, whose read permission Komori persists. Import, duplicate detection, details, covers and progress run the PC's pipeline on the opened file. Android hands a file over under another link once its media index learns of it, so a picked document whose name, size and modification time match a book that still reads them is already imported. A source that is not a regular file is refused at import, since Android serves some cloud documents only as a stream and an EPUB needs random access. A document that is moved or deleted lists as missing; Relink opens the picker for one document. After a removal or relink, `keep_only` gives back the permission of every document the catalog no longer links, as Android limits their number. Document links stay native-only, like paths. Android's WebView passes no request bodies, so the Reader's `komori-book` bundle is read with `GET /<id>/<stamp>/bundle/<numbers>` there.

Dictionaries on the phone are imported from the ZIPs `pick_dictionaries` returns. Their read permission is not persisted: the picker's grant lasts while Komori runs, and `PickedArchive` opens each document's read-only descriptor once (`DictionaryArchive::read`) through the PC's transactional importer, its progress and its results; nothing links the archive afterwards. Starter dictionaries download on the phone through `http.rs`, Komori's reqwest client (rustls with ring), with the PC download's bounds: 10/15-second timeouts, the 600-second transfer, the 128 MiB cap, one allowed redirect, then the same verification. Android's own certificate store needs Java set up from the app, so on the phone the client checks certificates against Mozilla's roots (`webpki-root-certs`); word audio uses the same client, so it works on the phone too.

The frontend's phone parts live in `src/mobile/` and are loaded lazily from `App.tsx` and `ReaderShell.tsx`:

- `MobileShell` is the frame: the page scrolls under the status bar's inset (and never zooms: the viewport is `user-scalable=no`, so a pinch does nothing), and the floating dock (Dictionary, Library, Statistics) sits above the gesture bar, except in Settings. Its scroller outlives the pages, so `useScrollMemory` keeps each history entry's and each path's scroll position while Komori runs (across the Reader too): a page reached forward opens at its top, Back (a POP) returns to where that entry was left, and the dock (navigation state `{ dock: true }`) or the Reader's Back (`libraryReturn`) to where that path was left, following a page still listing its books until it is tall enough, the reader scrolls, or 3 s pass. Tapping the dock item of the page already open (its path, no search) scrolls it smoothly to the top instead of navigating; from a group's page the Library item goes to the Library. In the Library (`/` and `/library`, a group's page too), the dock steps below the screen's edge (`mobile-dock--away`, `inert`) once the reader's own scrolling (after a touch or wheel, so a page returning to where it was left does not count) has gone 24 px down, and comes back after 12 px up or at the top; each page opens with it. The Library's search is sticky under the status bar, taking the dock's shadow once the books scroll under it (a scroll-driven animation on its wrapper, so the field's focus ring still shows). A sheet is at most 640 px wide, centred on a wider screen. While any `MobileSheet` is open the root is marked `data-sheet-open` and the scroller stops scrolling. A sheet takes the focus as it opens and gives it back to what had it as it closes; everything under the latest sheet in sight (the page and older sheets, not what opened after it, such as a confirmation from it) is inert, so neither a tap that gets through nor TalkBack reaches it, and a sheet hidden for a moment (Contents while an image it opened is viewed) leaves the page usable. A sheet follows a finger swiping it down, from anywhere in it where nothing under the finger is scrolled down, and closes past a quarter of its height (at most 120px) or on a quick flick; a shorter swipe returns it. `PageHeader` renders the phone's header through `mobileHeader.ts` (the brand, the title and the gear to Settings); Settings' header has Back instead. `MobileSystem`, on every route, watches the safe area, handles Back, and flushes pending writes when Komori goes to the background, where Android may end it without warning.
- The system bars' icons are drawn dark over a light page and light over a dark one, from Komori's own theme rather than Android's dark mode: the application theme in `MobileShell`, the Reader theme in the Reader.
- `watchSafeArea` keeps `--safe-area-*` at the status bar, display cutout and gesture bar as they are now, and `--stable-area-*` at them as they are with the bars shown, from the plugin's inset events.
- Android's Back closes what opened last, a sheet or menu (`useBackCloser`, which remembers the dialog on top as each opened) or a dialog (as Escape does): a dialog opened over a sheet (a note's editor over Notes) closes before the sheet, and a sheet or menu opened from a dialog (the finished day's calendar) before the dialog. Then it goes back a page; from the Library it sends Komori to the background. The activity handles font, display size, layout direction and the other screen changes itself (`configChanges`), since Tauri keeps its Back handler on the first activity and Back in a recreated one would close Komori. After the process is killed, reopening Komori opens the last book through the startup state.
- `MobileLibraryPage` shows search, Add books, Continue reading (the Library's first group: every book in progress among the books shown, most recently read first, as a carousel like each group's (`BookCarousel`): a heading with its count and a caret that opens the group's own page, `/library?group=reading`, where the amount read stands beside the count, over the Library's grid tiles in one row that scrolls sideways, the first 20 then See all; searching and filtering narrow it as any group), and the books under a heading naming the place shown (All, unpaired), with their count beside it (characters and words are in Statistics), then the books as the PC's Library chooses them (`MobileLibraryView`, from the appearance record's Library choices, which are the phone's own): the Library view button at the heading's end opens a sheet of chips for the place (paired), the status filter, grouping by series, language or author, the sort and Reverse order, and grid or list, each saved at once, and is marked while a status, place or grouping narrows the books; a status other than All hides Continue reading, as a search does. Grouped, each group is a carousel, as on the PC: a heading naming the group with its count and a caret, which opens the group's page (`groupPageLink`, the PC's `/library?group=<section key>`), over its books in one row that scrolls sideways, the first 20 then See all; the groups follow the sort and each group's books the group sort. Each carousel stays where it was scrolled sideways for the session, as on the PC (`libraryCache.rowOffset`, counted from the row's start), through scrolling out of the rendered rows and back, a book and other pages. A group's page has the group's name with a back button in the header; on a series or author group a double tap (or double click) on the name renames the group in place (`MobilePageHeader`'s `onRename`): the phone's books through `rename_book_group`, the PC's through `rename_pc_group` (`POST /v1/library/rename`, which also renames their copies here; an older PC answers as another version), then the page follows the new name. Below it are only its books in that order, without Continue reading or the PC's status, and Android's Back returns to the Library (`useBackButton` compares the path with its search). The grid is three covers to a row on a phone and, on a wider screen such as a tablet's or an e-reader's, as many tiles at least 132 px wide as fit (`gridColumns`, following the width as the screen turns), the list one row per book with its cover beside the title, author and progress; beside each book's percentage are the characters or words read and in all (`readTotalLabel`), on their own line under a tile's bar. Only the rows within about a screen of the view are rendered (`useVirtualRows`, as on PC, a carousel one row), so a PC Library of thousands of books shows and scrolls at once. A tap opens a book, and a missing book offers Relink and Remove. A long press (Android's `contextmenu`, which then leaves its click unanswered) selects a book or a group heading's books (Continue reading's too) (`useSelection`); while selecting, taps select or leave books and a heading selects or leaves its group, the header becomes Done, the count and Select all or Clear, sticky at the top of the page, Back ends selecting, and a bar of icons where the dock is (each action's name is its accessible name and title, so all of them fit a phone's width) offers what applies to the books selected: Information while one book is (`BookInfoSheet`: its cover, title, author, series, language, characters or words, unique kanji, progress with the count, last read and date added; the series opens its page), Series… (the PC's `SeriesDialog`, which also renames or removes a series), Edit… (the PC's `BookEditDialog`), Mark as completed when any can be (asking the finished day as on the PC), Mark as unread when any has progress or a last read time (after asking, one book or several), Keep on this phone for the PC's, and Remove, which asks first: while a chosen PC book has a copy here, a switch, Also remove from the Library, shows, and while it is off the dialog asks about removing the books from this phone, the copies leaving (`removePcCopies`) with the phone's own books, the other PC books untouched; otherwise the phone's books and the PC's leave their Libraries as the PC's question says, one after another; removing only PC books asks to remove them from the Library on the PC (named), and whenever PC books leave its Library the question first says they go there with their progress, bookmarks and notes. Information, a missing book's sheet, Remove and Edit… show their books as listed now, so a sync, pull or folder scan underneath updates them, and each closes once its book is gone (the missing book's sheet also once its file is found, Edit… once any of its books goes). Mark as completed, Mark as unread and Remove act on the phone's own books here and on the PC's books on the PC (`change_pc_books`, see Devices and PC link); each ends selecting and lists the Library again, and a PC that does not answer keeps the PC's books selected with the reason. `MobileSettingsPage` has General (interface language, application theme, Restore last book (the native startup record's `restoreLastBook`, so the phone opens on the Library when it is off); the phone's cards are as tall as their rows, not the PC's card height), Library (the PC's book folders card, with Add folder, Check for new books and a row per folder with Remove, then Automatic series; see Book folders), Reader popup, Dictionary, Anki, Statistics, Sync (see Devices and PC link) and About (Komori's mark, version and release date (`VITE_RELEASE_DATE`, which `vite.config.ts` sets from the last commit's date unless the build sets it), the Updates row and Check for updates automatically (see Updates), and a GitHub row that opens the project's page in the browser); Statistics is the PC's recording card (Record reading statistics, Session start, jump and idle limits) without its recorded statistics to delete, and its row names the session start, or Statistics off; the Anki row names AnkiDroid and the saved deck under its label, and the Sync row the paired PC or Not paired. Restore last book and Check for updates automatically (`StartupChoice`) are read from the native startup record: one that cannot be read says so beside Try again, and one that cannot be saved goes back and says so under its label, as the PC's General does. Reader popup is the PC's settings without what a lookup by touch has no use for: the triggers, the preview, and the popup's width, height and corners. Anki is the PC's Anki settings with AnkiDroid in place of the connection (see Anki cards). Dictionary is the PC's lookup language, starter dictionaries, sources and word audio, without the keyboard hint for moving a row. The phone's settings show each card's heading but not its description or the rows' hints, and an import's progress without the note that large dictionaries take a minute. Dictionary and Statistics are the PC pages with the phone's header and spacing. On the phone (inside `MobileHeaderContext`) the Dictionary page searches from the keyboard's search key, without a Search button, and puts the keyboard away so the results show; its sources are a row of chips under the search (All sources and each matching dictionary, with their counts) in place of the side list. Statistics puts its range beside Reading activity, with the month or day fields under it, draws a compact calendar, and leaves out the right-click hint. Paired with Sync with PC on, it counts the books the Library's All lists (`mobileStatisticsSource`, through `StatisticsSourceContext`): the phone's and the PC's from its last listing (listed then, as the Library lists it, when there is none yet this session or saved), each copy of a PC book once, as the PC's; its kanji are the phone's with the PC's (`list_pc_library_kanji`: the PC's as `GET /v1/library/kanji` sends them, saved for when it does not answer, merged with the phone's own without its copies of PC books; per script the books and each kanji's books add up, and a kanji is completed when either side completed a book with it). Unpairing forgets the saved kanji with the listing. The custom theme editor puts Base and Start from above their controls, as the color fields have it, with Base across the card. The phone draws no scroll bars (Android's WebView ignores `scrollbar-width`, so `::-webkit-scrollbar` is hidden), and a strip of the page's surface keeps the status bar clear of the scrolling page. Android's keyboard shrinks only the visual viewport, so `watchKeyboard` (`src/mobile/system.ts`) publishes the height it covers as `--keyboard-inset` and marks the root `data-keyboard` while it is open (a few pixels of rounding are not a keyboard); an open dialog or sheet then sits above it and scrolls within the room left (a tall sheet shortens to it), and a page pads its bottom to the keyboard's height plus 1rem, so its last rows scroll up above it. A Reader tool's name stays on one line, its size reduced to fit the tile (down to 9px) when a language's name is longer.

On the phone the Reader renders `MobileReader` in place of the sidebar, window controls, scrollbar, reading status and footer. Touches reach it from the viewport and from each book document (`touchRef`). While the Reader popup is on, a tap on text looks it up: `lookupAt` asks the renderer adapter to scan at the point (`SelectionWatch.scanAt`) as the always-on `tap` trigger, with the popup's scanning settings, and only within the page: the book's frames run on under the margins with text the page hides, so a tap there scans nothing. A frame counts only where it is shown: visible, inside every ancestor that clips it, since a chapter shown alone squeezes its neighbours' views to no width while their frames keep their whole size over the page, and inside the `inset()` clip path a VN group's view hides the text before the group with, so a tap on the blank page above a group scans nothing. Tap a word to look it up (`readerTapLookup`, on by default) turns that off; a long press still offers Look up. A tap on blank space, or on text those settings refuse, falls to the page's zones. In paginated and VN views a tap in the left or right 20% of the page turns a page in the direction the page progression gives (`forwardArrow`), and a tap in the middle, on the clock or on the footer shows the controls; in continuous and semi-continuous views, which have no pages, a tap anywhere shows the controls; a handled tap cancels its click, and taps on links or with a selection are left to the book. A tap that closed a lookup (a press within 300 ms before it) does nothing more. In paginated and VN views a mostly horizontal swipe of at least 40 px turns a page; in VN view a swipe that reads on first shows the rest of an appearing group, and a group of vertical text wider than the page scrolls sideways under the finger and turns only from the edge it was at when the touch began. Continuous and semi-continuous views scroll, and the scroll is reading (`scrolledNatively`). Semi-continuous view turns to the neighbouring chapter by a swipe of at least 40 px along the scroll axis that reads on from a chapter edge the chapter was already at when the touch began (`chapterEdge`), so a fling that reaches the end only stops there. At a chapter's edge, in semi-continuous view and in paginated view on a chapter's last or first page, the chapter turns after Chapter swipe threshold swipes in a row toward the neighbour (`readerChapterWheelThreshold`, the PC's wheel steps; 1 by default on the phone, so one swipe turns it); a swipe the other way or one that does not reach the edge starts the count again. In VN view, while the group's text still appears, any tap but one on the side that turns back only shows the rest of it, as a click does on the PC (`vnStep`), since the words not shown yet are blank page; once it all shows, a tap on a word looks it up, the forward side reads on and the back side turns back, both at once even while text appears, a tap elsewhere on the group shown (its box, with 12 px of slop: `vnGroupAt`) reads on as a click on it does on the PC, whatever Tap to turn pages says, and blank page beside it shows the controls as in paginated view. Book documents draw no tap highlight, so a press shows no box over the paragraph. Tap to turn pages (`readerTouchPageTurns`, on by default) off makes every tap that looks nothing up show the controls; swipes still turn pages and chapters, as they do with it on. Volume keys turn pages (`readerVolumePageTurns`, off by default) makes volume down read on (VN view's read on, which first shows the rest of an appearing group, else the next page) and volume up turn back, while the book alone shows; a press with the lookup open closes it as Back does, and over the controls, a sheet or a dialog, or with the setting off, the keys change the volume. Page Up, Page Down, the arrow keys and Space, which e-readers' page buttons and page turners send, turn pages as on the PC; `MainActivity` gives the webview focus on such a key when it has none, as it has none until something is touched; Android then focuses the page's first control, the skip link, where the Reader takes the keys as on the book (`focusRestsOnBook`). `MainActivity` asks the page about each volume key press as the key goes down (`window.komoriVolumeKey`, registered by `onVolumeKey`) and changes the volume itself (`adjustSuggestedStreamVolume`, showing Android's volume panel) for any press the page leaves. The status and navigation bars show with the controls and hide while reading, and the book is inset by `--stable-area-*`, so neither re-lays it out. The status at the top and the footer at the bottom are pills like the PC's (the page's color at 84% over a blur, with a hairline border) and follow the Reader footer choices: the clock and the session time (on by default on the phone, `defaultReaderFooter`), then in one line the book's position, its percentage, the chapter's position, `Chapter N%` and the reading speed, in that order; with none chosen they do not show. While statistics are recorded, the top pill has a play or pause button (Start counting, Pause counting) between the clock and the session time, toggling the reading session as P does on the PC, its tap its own click and not one showing the controls; in Manual session start the pill shows for it even with the clock and session time off. Both are the PC's size (12 px text, 30 px high). When the footer's widest form (each number as the book's total, the speed five digits) does not fit on one line, it takes two: the book's values on the first, the chapter's and the speed on the second, and the book's bottom inset grows by a line whether or not the footer shows; the choice changes only with the settings, the book or the screen, never while reading. The controls cover nothing but two rows where the reading pills were (which hide while they show, whatever the footer choices): at the top Back to the Library, the title's pill and Search; at the bottom Appearance, the chapter's pill with the book's percentage, and a bookmark toggle (matching saved places with the store's nine-decimal progress); both pills open Contents (the Chapters sheet) and a tap anywhere else hides the controls. Each is a round button or a pill drawn and colored as the reading pills are, in the theme's footer text color. Contents holds the book, the Images, Bookmarks and Notes tiles (Search has its own button), its contents as a line of read, current and later chapters, and at the bottom the current chapter with its percentage and a position slider that previews its chapter and count while dragged, and when released jumps there and returns to the book. The Appearance sheet, with the book visible behind it, has the Reader themes as a row, then the PC's Appearance panel (`ReaderAppearancePanel` with `touch`, its props built once in `ReaderShell` for both) without its heading, Theme and Background image sections (Android has no path picker), Pages, Maximum text width, Reader max height, Wheel step or status hints, with Chapter wheel threshold as Chapter swipe threshold (swipes, default 1 on the phone), then a Touch section with Tap a word to look it up, Tap to turn pages and Volume keys turn pages. Lookups show in the PC's popup by the word, with the width, height and corners Settings > Reader popup sets, always above or below the word as for horizontal text (below one high on the screen, above one low on it), since the narrow screen leaves no room beside a vertical line; Back closes the deepest popup.

The controls' Search button and the top of the Chapters sheet open Search and Images, Bookmarks and Notes: the PC sidebar's panels (`ReaderShell` builds their props once for both) in tall sheets under their title and Close, without the panels' own headings. A jump from Bookmarks, Notes or Search that succeeds returns to the book. The image viewer is the PC's, full screen within the safe area over the Images sheet, its controls one row of 36 px round buttons and its arrows 32 px, which stays mounted but hidden (`MobileSheet`'s `hidden`) so its list and requests last; Back closes the viewer, and its jump to an image's page returns to the book. The Images sheet's cards measure whether they are near the view against the sheet's own scroller (`.mobile-sheet`, as the PC's against the sidebar's), so the sheet rising into place leaves none it shows unloaded. Notes says it saved a note, as there is no sidebar to show it in, and its empty list says to long press text; after a removal it never focuses its search field, which would take the next Back.

A long press is Android's: `nativeSurfaces` leaves `contextmenu` alone on the phone, so Chromium selects the word with its handles everywhere, and text fields keep Android's own toolbar. The WebView selects from the gap between characters nearest the finger, so a press on the far half of a word's last character would select the next word, which in Japanese is most presses on that half. A selection the page sets itself has no handles, so the finger is moved instead: once a finger has been on the book for 120 ms (no quick tap or swipe lasts that long) and `longPressShift` finds it there, `movePress` has `MainActivity` cancel the touch and start it again on the near half of the same character, and shift the rest of that touch as much, its moves and lift included. Over the book Komori's toolbar replaces Android's: each touch tells `KomoriPlugin` whether it started in a book document (`ownBookSelection`), and while it did, `MainActivity.onWindowStartingActionMode` answers Chromium's floating action mode with `QuietActionMode`, an empty mode that keeps the WebView's callbacks (and so its handles) but shows nothing; a focused text editor always gets Android's. `MobileReader` follows each book document's `selectionchange` and draws Note, Highlight, Copy, Look up and Search beside the selection as icons only (when the selection starts on a saved passage, as a long press on a highlight or note selects, Note becomes Edit note, which opens that passage's note in the editor rather than adding another, and Delete takes Highlight's place and removes that passage, as the PC's note menu does, `noteAtPoint` at the selection's first line), above it when there is room and otherwise below Android's handles. A touch on the toolbar does not clear the selection it acts on. Note opens the PC's note editor for the selection, Highlight saves it as a highlight and says so, Copy copies it and says so (on the phone `copyText` writes through Android's clipboard with `copy_text`, as the WebView refuses `navigator.clipboard` writes), Look up opens the lookup popup for it as the PC's text menu does, and Search opens the Search sheet and searches the book for it (`ReaderSearchPanel`'s `searchFor`). Each clears the selection; the toolbar hides with the controls, a sheet, or a page turn.

## Devices and PC link

Komori PC serves its Library and dictionaries to paired phones from `src-tauri/src/devices.rs`; the phone's side is `pc_link.rs` (Android only) through the shared client in `devices/client.rs`. Both speak `devices/protocol.rs`, version 2 (2 added syncing): a phone and a PC of other versions refuse each other (`otherVersion`). Within a version, the sync answers the phone reads pass over fields it does not know (Komori 2.6.0 and earlier refuse them), so a newer PC may add one an older phone can do without; one an older phone would misread (2.3.0 refuses any) is sent only to a phone that names it in the `Komori-Reads` request header, which an older PC ignores, and a field either side must not miss needs a new version. The requests the PC reads refuse unknown fields, and so do a session's own record, adjustment and device, which the Reader and backups send too, so a field added to one of them needs a new version. The reading state syncs through `src-tauri/src/sync.rs`. A phone that names `syncState` in `Komori-Reads` on its hello learns, from a PC that reads it, `syncState: true` (told only to a paired phone's token); only then does it send the pull's `sessionDigests` and the push's `mark` and `bases`, which a PC on 2.6.0 or earlier refuses, and only to a phone naming it does the PC add the pull answer's `state`.

**The PC.** Settings > Integrations > Devices (`DevicesSettings`) shows Allow phones to connect (default off), the PC's address on its network (a UDP route to a documentation address, nothing sent), the port (default 7461, 1024 to 65535; committed on leaving the field or Enter), the pairing code while it listens (in its place, once pairing stopped after too many wrong codes, Pairing stopped after too many wrong codes under the row's label), New code, and the paired phones with when each last synced (else last connected) and Remove, which asks first (Unpair from {phone}?, as the phone's own Unpair asks). It reads and saves through `get_devices`, `set_devices_allowed`, `set_devices_port`, `new_pairing_code` and `remove_device`, each answering the whole view, and lists again on `devices-changed` when a phone pairs, connects or unpairs itself. The `devices` preferences record holds `allowed`, `port` and each phone's ID, name, token hash, pairing time, last connection and last sync; `devices-self` holds the PC's own device ID, made the first time a phone syncs, which its sessions carry on phones; `devices-identity` holds the PC's self-signed certificate and key, made the first time phones are allowed. Neither is in backups. While phones are allowed a native thread listens on every interface over TLS 1.3 with that certificate, at most 32 connections at once and 8 from one address (more are closed). Each connection has 10 seconds from being accepted for its TLS handshake and whole request, so one that sends slowly or not at all loses its place; only a paired phone's large sync body may take longer, with a 20-second wait per read. Writes have a 60-second timeout; a taken port shows Port N is in use by another app and the listener does not start. Turning it off or changing the port stops the listener and joins its thread.

**Pairing.** The PC shows a six-digit code (shown as two groups of three) made when it starts listening. `POST /v1/pair/start` takes the phone's SPAKE2 message and name (64 characters at most) and holds one pending pairing per address for 2 minutes (a start from another address never replaces it; at most 32 at once, after which a start answers 503 `busy`); `POST /v1/pair/finish` takes the phone's proof of the shared key over the fingerprint of the certificate the phone saw, so a phone that met another certificate fails as a wrong code would. A wrong proof answers `wrongCode` after a second. Wrong proofs are counted per address: an address's fifth stops its pairing alone, so another host on the network cannot keep a phone from pairing, and the twentieth from all addresses together stops every pairing (shown as Pairing stopped after too many wrong codes); until New code (or allowing phones again) makes a new code, those `pair/start` and `pair/finish` answer 403 `pairingLocked`, so the code cannot be guessed from the network. A pairing replaces the code too. The PC answers its own proof, a 32-byte token, the phone's device ID and its name, and keeps only the token's SHA-256. `GET /v1/hello` tells anyone only the protocol the PC speaks; it names the PC only to a paired phone's token, and gives no Komori version. The phone keeps the PC's name, the certificate fingerprint, the token and the device ID, and from then on accepts no other certificate (`notThePc`).

**Requests.** Every other request carries the token as a bearer token, or answers 401 `notPaired`: `GET /v1/library` (the available books with their catalog IDs, title, author, file name, size, cover revision, progress, last read time, series, language, and characters and words when counted, never a path), `GET /v1/library/kanji` (the Library's kanji per script, as its Statistics counts them), `GET /v1/books/<id>/cover` (the thumbnail), `GET /v1/books/<id>/file` (the EPUB as it is, streamed), `GET /v1/dictionaries`, `GET /v1/dictionaries/<id>/pack` (one dictionary written to a temporary SQLite pack with the store's schema version, streamed, then deleted; the PC holds each pack open so that no one else can delete it, without delete sharing on Windows and with an advisory lock elsewhere, and the Devices start removes the `komori-pack-` files no running Komori holds, which a Komori closed or stopped mid-copy left), `GET /v1/fonts` (`{ fonts }`: each Google or added Reader font the PC's appearance record chooses and the PC has, once, with its roles `asian`, `ja`, `ko`, `zh-Hans`, `zh-Hant`, `western` or `popup`, its family and its files' IDs and sizes; a PC before it answers 404, which the phone takes as none), `GET /v1/fonts/<google|uploaded>/<id>/<font.ttf|OFL.txt>` (a Google weight's file or license, only while both pass the catalog's check, or an added font's file; 404 otherwise), `POST /v1/library/change` (`{ change, ids, completedAt? }`: `completed`, `unread` or `remove`, with Completed's finished day in Unix milliseconds (left out for now), at most 1,000 catalog IDs, each a UUID or 400 `malformed`; it marks the books completed or unread, or removes them from the Library as the PC's Library does, their files untouched, emits `library-details-updated` and answers the IDs it changed) `POST /v1/library/rename` (`{ renames }`: 1–1,000 `{id, series?, seriesIndex?, author?}` as `rename_book_group` takes them, a name or number it refuses answering 400 `malformed`; it emits `library-details-updated` and answers the IDs it renamed) and `DELETE /v1/device` (the phone unpairing itself). A paired phone's last connection is saved at most once a minute.

**Syncing.** The phone drives every sync (`sync_pc`, one at a time; pairing, unpairing and `resolve_pc_conflict` wait for a running sync, and a sync whose pairing is gone when it ends writes nothing here); the PC only answers, and with no phone paired nothing changes for it. The phone says hello, then `POST /v1/sync/pull` names the PC books it holds and gets their places (position and whole-book progress, with when each changed), bookmarks, notes, every session and the names of the devices that read them. It merges, and `POST /v1/sync/push` sends the places with the place each expects, the bookmarks, notes and sessions the PC lacks, and the deletions (with the sync state, also the hash each of those items had on the PC at the pull, `bases`, none for one it lacked: the PC neither writes nor deletes one that changed there since, and answers it among `refusedItems`, so an edit made on the PC during a sync is never overwritten; the next sync merges it as changed on both sides); the PC answers which places it did not take (`refused`) and which bookmarks and notes it did not store (`refusedItems`, left out when empty and for a phone that does not name it in `Komori-Reads`, as 2.3.0 does not: such a phone counts them as stored, as it always did), notes the phone's last sync and emits `library-details-updated`; the phone then writes its side and the record, leaving a bookmark or note edited, added or deleted here since the merge as it is for the next sync. An item the record has that neither side has any more is forgotten, and one recorded as both sides hold it now is not written again. With the sync state, the pull sends the digest of the phone's sessions of each book (`session_digest`: each session's ID and hash, books as the PC names them, with each book the record has sessions of), and the PC answers only the sessions of books whose digest differs, naming those books (`sessionBooks`); the phone merges those books' sessions against the record's sessions of each book (each session is recorded with its book; a record from before that compares every session once), and records as held a book whose digest still matches its sessions here, so a sync moves what changed rather than the whole reading history. Each push carries a new random `mark`, which the PC keeps for that phone in its catalog (`sync_marks`) in the push's transaction and answers in the next pull's `state`; the phone keeps the last one (`sync_state`, with the one pending while a push is out). A mark the phone did not leave means the catalog is not the one it last synced with: a restore left a new one for every phone (device `''`), or the catalog file was put back from an older copy. The phone then forgets its record before merging, so the sync combines both sides as a first one and nothing is deleted on either side. Numbers cross as JSON exactly (`serde_json`'s `float_roundtrip`), as a place is taken only where the expected one is the very place held. A bookmark or note either side did not store (its book holds 1,000 there, or the place is bookmarked already) is left out of the record, so it stays where it is and is offered again. Sync bodies, only from a paired phone, may be larger than other requests. A PC book's copy on the phone has the PC's catalog ID (copies from before syncing map through `pc_books`), so its bookmarks, notes and sessions share IDs on both sides; books added on the phone stay there, but their sessions sync. The merge is three-way against what the phone recorded at the last sync (`sync_books`: each book's place; `sync_items`: a hash of each bookmark, note and session): a side that differs from the record changed, an item the record has but a side lacks was deleted there and is deleted on the other, and with nothing recorded (a new pairing; unpairing forgets the record) both sides are combined and nothing is deleted. Places compare as the reader sees them: the same section and whole-book progress (without one, within 0.001 of the section) are one place, so opening a book, which saves its place again as that screen lays it out, is not reading it. A place goes to the side that did not change, written compare-and-set on both sides so reading during a sync keeps its place; when both changed, the phone keeps a conflict (`sync_conflicts`) and the Reader asks Continue from, the PC's chapter, percent and time or This phone's, the later marked; the choice (`resolve_pc_conflict`) is written here and goes to the PC on the next sync, while Back or tapping outside asks again next time. A note edited on both sides is kept twice (the PC's keeps its ID, the phone's becomes a new note at its place, its ID derived from the note and the phone's text so a sync cut off after the push makes the same note again); a bookmark renamed on both takes the PC's name, and one place bookmarked on both sides becomes the PC's bookmark. Likewise a note on each side under its own ID, neither in the record, with the same place, passage and body is one note, the PC's (the phone drops its copy), so a restore from a backup that named no IDs does not leave every note twice. A session keeps the version of the device that read it. `sync_pc` answers the link with Last synced, whether the phone's books changed, whether it sent the PC anything (`sent`), and the books whose place it moved; it emits `library-details-updated` and the frontend `komori:pc-synced`, and an open Reader goes to a moved book's new place. A PC book opened or kept on the phone for the first time syncs once its copy is made, so it opens at the PC's place. The phone syncs while paired with Sync with PC on: on start, on going to the background (after its writes are saved, within the seconds Android still lets it reach the network, so the PC has the place read last) and on returning to the app, on leaving the Reader (after its writes are saved), on pull to refresh in the Library, and with Sync now; a failed automatic sync says nothing.

**The phone.** The `pc-link` preferences record holds the address, port, Sync with PC (on after pairing), and the pairing. Settings > Sync (`MobileSyncSettings`) has Sync with PC; Connection with Address, Port and Pairing code (entry boxes without sample values, so an empty one reads as empty; the labels share one column, so the boxes start and end together, and a long label wraps within it), which pairs through `pair_pc` (saving the address and port first) or shows Paired; whether the PC answers (`check_pc`: a hello alone, since only this phone's token brings the PC's name, so a PC that forgot this phone answers `notPaired` without listing anything), with Try again, and while connected Last synced and Sync now; Dictionaries on the PC, each with what it holds and its size, On this phone (same title and revision) or Copy (`copy_pc_dictionary`, with its progress; the pack downloads to a `pc-dictionary-` file in the cache, removed once imported, and any a copy cut short leaves behind is removed when Komori next starts); Fonts on the PC (`MobilePcFonts`), each Reader font the PC reads with that Komori owns, a Google download or an added font (presets and the computer's own fonts stay on the PC), by family with where the PC uses it (Asian font, a language's books, Western font, Reader popup) and its size, On this phone once the phone has its files and uses it in those places, else Copy, which brings over the files the phone lacks (`copy_pc_font`; each Google weight checked against the pinned catalog with its license, an added font against its own hash, then kept as a download or an added font is) and chooses it in the same places with one appearance change (`setReaderFontRoles`); a PC that cannot list them shows no fonts; and Unpair this phone after asking. A paired phone saves a changed address or port with `set_pc_address`, so it follows the PC without pairing again. Failures are said in words (`pcErrorKey`): not answering, not the paired PC, unpaired by the PC, other version, gone, wrong code, pairing stopped on the PC. A copied dictionary is imported under the store's write lock with the next position, and a title and revision already here is not copied again. A pack must be plain data: one holding anything but the store's own tables (a view, trigger, virtual table or other table) is refused, and the counts and roles the Dictionary page shows are taken from the rows copied, not from the pack.

While paired with Sync with PC on, the Library lists the PC's books with the phone's own, one list sorted by title, under a heading naming the place shown: All, On this phone (the phone's own books and the PC books kept here) or On PC, chosen in the Library view sheet, which lists the three with their counts (saved as `libraryPlace` with the other Library choices; unpaired, or with Sync with PC off, the Library is the phone's books alone). A PC book's copy here (`fromPc`, from the `pc_books` table) is listed once, as the PC's book, with the later of the two places; a copy of a book the PC no longer lists stays as the phone's while its file is here. The phone keeps the PC's listing (`list_pc_library` saves it in the catalog's preferences, `src-tauri/src/pc_listing.rs`) and every PC cover, served on `komori-cover`'s `pc/<id>/<revision>` from the cache (one file per book and revision): a cover not there yet answers at once without an image, so the WebView's requests never wait for the PC, and one task downloads the missing covers one at a time (so the phone never needs more than one of the PC's connections for them), first those shown since (the latest first, the last 64 remembered), then the listing's in order, emitting `pc-cover` with the book and revision as each arrives, when the Library loads that cover again (`pcCoverArrivals.ts`). Covers the listing no longer names are removed; while the PC did not answer in the last 20 s a missing cover is not asked for, and a PC that stops answering ends the downloads until the next listing. `pcSession` (`src/mobile/pcLibrarySession.ts`) keeps the listing and whether the PC answered for the session: the Library shows the saved listing (`cached_pc_library`, from the phone alone) at once, read while the pairing is (`usePcLinkState`, settled even when it cannot be read), and shows no books until it has the phone's books, the pairing and, while paired, the saved listing (none when none is saved yet, so the phone's books never wait for the PC), at most 2 s, so the books never appear in steps; it lists the PC again behind it on its first showing in a session unless a listing ran already (later showings keep the listing), a listing already running doing; after a sync that sent, took or moved something (`sent`, `changed`, `moved`) it lists again, once more after a listing already running; after a sync that did none of these, as on most starts and returns, only by the two-minute rule; pulling down or Sync now lists again whatever the sync did. A pull is a touch at the page's top whose first 10 px go more down than sideways; one that goes sideways first, as a swipe along Continue reading does, never pulls however it drifts after. Nothing shows loading meanwhile. The phone's own books are listed whole (`list_library`) on the Library's first showing in a session, after an import, a pull or Sync now, a sync that changed them (`changed`, also while the Library is not shown), a pairing change, or books' details read in the background; any other showing keeps the last listing (`libraryCache`) and reads again only the books the Reader opened since (`libraryCache.touch`, `get_library_book`, which on the phone answers the record as listed), so returning from a book never lists thousands of books again. Above the books the PC's status row, one box whatever it says, says Connected · Synced … with a green dot and a Sync now button once the PC answered, Disconnected · Synced … with a red dot and Try again (the same small button as Sync now) until it answers, while it is still asked too, keeping the books. The status (its dot, text and chevron) opens Settings > Sync; once the PC has not answered, that page says why and what to do (the reason is also the row's title and the status's description). Requests to the PC give up after 10 s (hello), 30 s (listings and covers) or 120 s (sync), so nothing waits forever. Each PC cover has a badge: a check when kept on this phone, a filling ring while saving, otherwise Keep on this phone. A tap opens a PC book (`open_pc_book`: downloaded to the cache unless a copy is here, then opened as the phone's own catalog record); the badge or Keep on this phone for the books selected keeps it (`keep_pc_book`: in the app's data folder, moved from the cache when it is there); Remove from this phone removes the copy here (`remove_pc_book`), keeping its record and progress; the copies are then read again from the saved listing. Mark as completed, Mark as unread and Remove send the books' IDs to the PC (`change_pc_books`, in requests of at most 1,000; an older PC that lacks the request answers 404, read as another version): the phone syncs first when a copy is here, so what was read here is not lost, and again after marking; Remove also removes each copy here, file and record, and lists the PC's Library again. Badges hide while selecting. Downloads go through a `.part` file and report `pc-transfer` progress about every percent. Opening a book drops other books' cached copies that are not kept. Settings > Sync's Storage shows what the books from the PC (kept and cached) and the covers take on the phone (`pc_storage`), with Clear for the covers (`clear_pc_covers`), which download again when shown. Unpairing tells the PC to forget the phone when it answers, deletes the files of the books copied from it, the saved listing, the cover cache and the sync record, and keeps the address and port; each copy keeps its catalog record (place, bookmarks and notes), unlisted while unpaired, so pairing the same PC again (the same certificate) combines both sides on the first sync and sends what had not synced. Pairing another PC deletes those records (`pc-link`'s `former` names the PC they came from).

## Library presentation

Authors display their full text with normal wrapping and breaks within an
unbroken name when needed, without ellipsis or a line limit. The shared Library
card applies this to grid/list, grouped collections and Continue reading (which
keeps grid cards). Cards/virtual rows grow to fit; cover proportions, muted author
typography, title limits, progress, actions and selection remain unchanged.

The Library page (its level-1 heading visually hidden) is one Library section. Under the Library's title, summary and toolbar comes Continue reading, the Library's first group whenever a book in progress is among the books shown (`READING_GROUP`, a section `LibraryPage` puts before the others): every unfinished book read past its start (`hasReadingProgress`; a book only opened, say to look at its illustrations, stays out), most recently read first, as a carousel like any group's, in the Library's view, with its count, what was read of its characters and words, and See all opening its own page, `/library?group=reading`, which follows the group pages' sort. Searching and filtering narrow it as they narrow any group, and it leaves when none of its books match. An All books heading then heads the ungrouped books; grouped, the groups' own headings follow. Continue reading stays while selecting, so a book chosen there or below keeps its place (its card is chosen in both, and Shift+click in Continue reading ranges over its own books); a group's page has none. The Library section's title has a one-line summary (books, or `N of M books` while searching or filtering, then the characters the books shown hold across every counted CJK book and the words of every other counted book, so a search or filter counts only what it shows), with the toolbar beside it: Filters, Group, Cards, Sort and its direction, and the grid/list segmented control last. Search, in the shell's top bar, matches every query word against title, author, series, and filename, ignoring case; Escape in the field clears it and releases its focus. Grid/list, status filters, grouping, card detail toggles, sorting and reversal persist; the query is local. Under each card's progress bar, with its percentage, is what the Reader counted (`current / total` characters for Chinese, Japanese, and Korean books, words for the rest); a book not yet opened shows `0 / N characters` (CJK) or `0 / N words` from what Komori counted at import. Cards show optional chips for Series (its name only), Language (an English display name from `Intl.DisplayNames` for the language alone, and Chinese Simplified or Chinese Traditional for `zh-Hans`/`zh-Hant`, `languageName`), Unique kanji (`漢` and the count), and Last read. The Series and Language chips open their group's page (`groupPageLink`), above the card's open link and out of its Tab stop; on that group's own page, or while selecting, they only show and a click selects the card, and Ctrl/Cmd+click or Shift+click on one selects as on the rest of the card. Unique kanji and Last read only show. Groups follow the chosen sort and its direction (`groupBooks`): Title orders them by name, Recently opened by their latest opening (groups never opened after the rest, by latest import), Date added by their latest import, Progress by their books' mean progress (groups with nothing opened last), and Characters or Words by their counted books' total (uncounted groups last); ties go by name. Within every group the books follow the group pages' own sort and direction, so a carousel shows its books as its See all page does (a series's own numbers do not reorder it); ungrouped, the books follow the Library's sort. Group by Series heads each series so, with No series last; a series or author group's name, on its heading or its page's title (`GroupName`), is renamed in place by a double click (Enter or leaving the field saves, Escape keeps it; No series, Unknown author, languages and Continue reading keep theirs), for all the group's books whatever the search and filters show (`rename_book_group`); a name another group has joins the two, the Library lists again, a group's page replaces its URL with the new key, and a failure shows as a notice; Group by Language heads each language by its display name with Unknown language last. Sort by Characters puts the longest counted CJK books first and Sort by Words the longest word-counted books (both counted at import, so unopened books sort too), books without that count after them; reversing reverses only the counted ones. Grid cards in a row are as tall as its tallest, their progress bar and count at the bottom, so they line up whatever the title, author and chips take. Settings > Library saves the card size, which sets the grid's narrowest card (`--library-card-min`); each row shares its remaining width among its cards, and carousels use the same width. Each group's heading shows its books and, when it has counted books, their characters and words (`9 books · 1.6M characters · 240K words`). Grouped, each group is one carousel: its books in one sideways-scrolling row, with See all beside its heading and previous/next arrows floating over the row's edges, centered on the covers, that move by the cards that fit; each arrow shows only while the row can move that way, which opens the group's own page, `/library?group=<section key>` (`series:<name>` or `language:<tag>`, empty after the colon for books without one). That page keeps the Library's search, filters, Cards and view, without Continue reading or Group, and has a Sort and direction of its own, shared by every group page and saved apart from the Library's, so changing either leaves the other alone: a Library back link above the group's name and summary, then only its books as one collection in the carousel's order. Escape (outside text fields, menus and dialogs, once selecting has ended) and Alt+Left also go back to the whole Library. Each group page starts at the top and leaves the Library's saved scroll position alone, so returning shows the Library where it was left. A carousel renders only the cards within one visible width of its view; list cards in a carousel are two grid cards wide, with progress under the details.

A card's actions menu offers Mark as completed for an unfinished book with a count (the Reader's, or Komori's from import, `canMarkCompleted`), as does the selection bar for the chosen books: a dialog (`MarkCompletedDialog`, its Mark as completed focused, so Enter takes it) asks the day they were finished in a Finished row with the Statistics calendar (`DayPicker`, today by default, from 2000 to today), then `mark_books_completed(ids, completedAt)` (local noon of that day) moves each one's progress to its end in the units last counted, keeping when it was last read and its saved position, so it lists as completed and leaves Continue reading; books not yet counted stay as they are. The book stays completed while it is read on: the Reader still opens at the saved position and its footer shows where it is, but the progress it saves stays at the end until Mark as unread. Statistics counts it as finished on the day it was marked (see Statistics). It also offers Mark as unread for a book with saved progress or position: after confirmation `mark_book_unread` deletes its position and progress rows, so it lists as not started and reopens at the start, and marks its recorded sessions so they no longer count it as finished; reading time stays. The Library lists again afterwards.

Each collection of cards (Continue reading, the Library's books, each group's carousel) is one Tab stop (`src/features/library/cardRoving.tsx`): the card last focused, or the first one rendered, holds it with its open link (its selection box while selecting), and the arrow keys move between the cards in the order shown, keeping to the same control: Left/Right by one book, Up/Down by a grid row (by one in the list view, not at all in a carousel). The row holding the card with keyboard focus stays rendered wherever the view scrolls, and a card a relayout draws anew (another column count) takes the focus back on the same control; focus moved away on purpose is let go. When a carousel's focused previous/next arrow goes at the row's end, focus moves to the other arrow, or to the row's card. On a focused card Space selects it (focus moves to its box) and Shift+F10 or the context-menu key opens its actions under the actions button. The corner box, the actions button and Relink are out of the Tab order; the box and the actions button show while the card has keyboard focus. Selecting: each card's corner box (top left, showing on hover or focus like the actions button on the right, and always while selecting), a Ctrl/Cmd+click on a book, Space on a focused card, or a Shift+click starts it (Ctrl/Shift+click selects instead of opening). While selecting, a click or Ctrl/Cmd+click flips one book and makes it the anchor, Shift+click adds every book shown between the anchor and it, Ctrl+A selects every shown book, Delete asks to remove the selection, and Escape ends selecting. The actions float above the dock in a frosted bar rendered on the document body (count, Select all, Clear, Series…, Remove, Done), so they stay at hand however far the Library scrolls. Series… opens a dialog: a name (suggesting the Library's series, starting from the one the selection shares or, without one, the name its titles begin with, less volume numbers, volume words such as `Vol.`, `Ep.` or `第`, parts such as `（上）`, trailing separators, and an opening bracket it never closes with any bonus note before it (`購入特典『`): `Cat Tales 1` and `Cat Tales 2` start from `Cat Tales`; the title series cleans names the same way, by a shared case list `src/features/library/seriesNameCases.json` asserted by a Rust and a Vitest test) numbered 1, 2, 3… in the order shown, No series, or each book's own metadata; saving lists again and ends selecting.

The Library section always lists every matching book, like Calibre's library, and renders only the rows near the view. `LibraryCollection` lays out grid rows of as many columns as the responsive card width fits (measured from a hidden probe with the grid's tracks in either view) or one book per list row, or one row per group, its heading above its `LibraryCarousel`; `useVirtualRows` positions each row at its offset in a list as tall as all of them and renders the rows within one screen above and below the scroll container's visible area, so their covers are loaded before they show. Rows measure themselves, headings keeping their own typical height; a row above the view that changes height scrolls by as much, keeping the books in view in place, and each layout's typical row height is kept for the session. A remembered place names the row at the view's top by its first book (`libraryRows`), so it is found at any column count, and when the layout changes (a resized or maximized window, another card size) the row holding that book is scrolled back to the same distance from the view's top. A restored or relayout-kept place keeps naming that book until the reader scrolls (wheel, pointer, touch or a key), so a run of relayouts never drifts to an earlier row's first book. Where layout cannot be observed (no `ResizeObserver`, as in tests) every book renders in normal flow. Cards stay memoized, so scrolling renders only rows entering the range. `libraryCache` keeps, for the session, the last listing, each Library page's place (the whole Library and each group's page), each group carousel's sideways offset, and the Library page shown last: returning to the Library shows it at once, where it was left, while it lists again. A place is the row at the top of the view (by its lasting key: group, or group and first book) and how far above the view it begins, with the plain offset while the list's top is still in view; a restore puts that row back and holds it for 1.5 s (until the reader scrolls, presses or types) while covers, measured rows and Continue reading above the list settle, so a book opened from deep in the Library, which then joins Continue reading, leaves the books around it in place. The Reader's Back to Library returns to the Library page the book was opened from (a group's page included) with `libraryReturn` state, which restores that group page's place; See all still opens a group's page at its top. Selection mode keeps ID-based Select all over the shown books, removal confirmation, partial failure, relink, and Reader entry behavior over the whole matching collection. Filters/Cards/Sort use labelled radio/checkbox menus with the shared menu behaviour of `MenuButton` (`useMenu`): focus opens on the checked choice (or the first item), arrow/Home/End navigation, Escape dismissal and focus return; Tab and outside clicks dismiss. A group page renamed to an author name that lists several authors (`A & B`) follows its books to the group of the first one (`renamedGroupKey`).

Native `book_progress` is an additive catalog table keyed by catalog ID with cascade removal. `save_book_progress(id, { unit, current, total })` accepts characters/words (the Reader's two units) and integer counts satisfying `0 <= current <= total <= 1,000,000,000`, with a positive total; unknown IDs cannot create rows. Source EPUBs remain read-only. Library DTOs add nullable `progress` and `lastReadAt` (the later saved position/progress timestamp); corrupt progress loads as absent. Existing positions count as opened until progress is recounted on next Reader open. Reaching the final page records completion, and retreating updates the latest position again. `useReaderRenderer` saves positive-total progress through its catalog-bound store, throttled to two seconds with ordered writes and flush on unmount; position saves keep their existing contract.

## Book progress

Sidebar Contents shows each destination's start offset beside its title (for
example `4,400 ch.`, or `words`), with the offset against the whole-book count
(`4,400 / 20,000 ch.`) as the entry's accessible description. The adapter publishes
locations after its existing linear-spine character/word count, excluding ruby
annotations, without navigating or exporting destinations. Section starts and
resolved fragments share the same measure as progress; aliases retain the same
start. Captions remain independent of reflow, view mode and the current chapter.
Counting is explicit until completion; unresolved fragments, non-linear or
unreadable destinations, non-navigable groups and books with no counted text show
Location unavailable. Navigation keeps its existing fallback behavior. Captions
are accessible descriptions of the original chapter-labelled jump buttons.
Disposal/book switches discard late count publications.

The optional `onProgressChanged` callback publishes a path-safe `ReaderBookProgress` `{ unit, current, total, chapter }` in readable units. `src/features/reader/readingMeasure.ts` defines them. Readable text is every text node of a section body except ruby annotations (`rt`) and hidden text (`hiddenText.ts`), so furigana is not counted. A character is a Unicode letter or number code point, so whitespace, punctuation, and symbols are not counted either. A word is a run of letters, numbers, and marks, with internal apostrophes or hyphens joining it into one word. Each book gets one unit, `characters` when Han, Hiragana, Katakana, or Hangul make up at least half of its letters, or when the package declares Chinese, Japanese, or Korean (`ja`, `ko`, `zh` and the other Chinese tags, read as native code normalizes them: `ja-JP`, `ja_JP` and `jpn` alike, in either case) and the book has any such letters, so an English licence does not make a short Japanese story a book of words; otherwise `words`. These counts agree with Calibre and ttu-reader for Japanese books. The reading-position locator keeps its own raw text measure, so saved positions are unaffected.

The adapter counts every linear spine section, and publishes the count after the first page is displayed. A section native code measured as the book opened takes its numbers from there. The adapter parses each other section from the native archive through `book.document(section.url)`, independent of the displayed sections, and yields to the event loop between sections, so page turns never wait on the count. VN view parses every section, since its groups need the documents. What the count reads from each section (its counted text, page kind and asked-for anchors) is kept for the last four books of the session by content URL, which names the source version, so a book reopened unchanged is counted without reading its sections again. It counts both units and the script letters in the same pass, then chooses the unit. `total` is the linear sum. `current` is the linear units before the displayed section plus the units before the first displayed character, or `total` on the book's final page, the same end condition that disables advancing. The view reports where the page starts and ends: the first word that begins on the page and the last that ends on it, found by halving through the section's text. It splits text into words only at spaces, so in text without spaces, such as Japanese, a paragraph that began on an earlier page reports its own start, and one that continues on a later page its own end. When the first rendered character from the reported start, or the last before the reported end, lies outside the reading area, the adapter moves the point within that text node to the first character rendered inside the reading area, or just past the last. A text node's characters before the reading area lie on one side of it and those after it on the other, so that character is found by halving (`displayedTextOffset`), in a few dozen measurements however long the paragraph: measured one character at a time, a long Japanese paragraph held each opening and turn for over a second on a phone. A page holding no text of its own, such as an illustration after a section's last paragraph, has its start reported in that paragraph on the previous page; when no character of that text node from the reported start is inside the reading area, the page start is the first character or image after it, in reading order and skipping ruby annotations, rendered inside the reading area. A point reported correctly, as in spaced text, is kept. That first character is also the saved position and the reading point reflows keep. That document can differ slightly from the parsed one, so its units scale to the counted section length. The displayed document's readable text is read once and kept until its text changes, so counting the text before each page edge does not walk the section again. A page's location is reused for the rest of the task that found it, while its pages lie unchanged. A point with nothing counted before or after it maps exactly to the section's start or end. Without a resolvable place, the locator's text fraction estimates the position. A non-linear section adds nothing to `total`, and while it is displayed `current` is the linear units before it. Progress is published once the count completes and then with each settled turn or contents jump; a revision counter keeps a count completion from overwriting a newer turn. A section that cannot be read counts as empty. A book with no counted units publishes nothing and reading continues. Disposal stops the count.

`chapter: { current, total }` uses the same unit. A chapter is the text between consecutive navigable contents destinations, taken in reading order rather than contents order. Nested entries are included. During the count, each destination in a linear section resolves to the units before its section start or fragment anchor. A missing anchor uses its section start, and choosing such an entry opens that start. Destinations in non-linear or unknown sections are skipped. Entries that resolve to the same position share a chapter, which includes image-only entries followed by counted text. Text before the first destination is its own chapter. A book with no usable destination uses each linear section with counted text as a chapter. The current chapter is the last one that starts on or before the displayed page, including one that starts on it. A chapter whose start is at the page end also starts on the page when its heading is displayed there, that is, when the anchor's first character, or its element box without text, is rendered within the reading area. A heading holding only an image can be the page's last content, with the chapter's text on the next page. Its `current` is the chapter units before the first displayed character, so it is 0 on a chapter's start page. Its `current` becomes `total` once the page end reaches the next chapter's start, or on the book's final page. A chapter that fits on one page therefore shows 100%. A page with no counted text at a section end belongs to the chapter that starts there.

In semi-continuous view, the current chapter is the one shown, the progress chapter holding the shown chapter's start, so text-less pages at its end, such as illustrations before the next chapter's destination, count as its end rather than the next chapter's start, and the next chapter's heading is never displayed.

The chapter also carries `entryId`, the session-local ID of the contents entry that begins it, so the sidebar can mark it. Several entries can share one chapter start, such as image-only sections, a part and its first chapter, or a missing anchor at its section start. Those are ordered by reading position (spine index, then raw text before the anchor, then contents order), and the current entry is the last of them at or before the displayed section, or the first when all of them come after it. After a successful contents jump, the jumped entry is published instead, including when the count completes on that page, until the next settled turn. Text before the first destination and the linear-section fallback have no `entryId`.

The Reader footer is the bottom-center pill over the reading area. It shows `current / total Ch.` (or `words`) and `floor(current / total × 100)%` for the book, then the chapter's `current / total` and `Chapter N%`, in the order and separated by its dot. Reader Appearance's Reader footer card independently saves Reading position, Percentage, Chapter position and Chapter percentage as native booleans `readerShowReadingPosition`, `readerShowPercentage`, `readerShowChapterPosition` and `readerShowChapterPercentage`; book position and percentage default to true, chapter position and percentage to false. Missing/invalid stored values fall back independently; native deserialization rejects non-boolean saves without mutation, and frontend setters ignore invalid fields. Groups with no visible values and the all-hidden pill are absent, as are unavailable chapter counts. The footer is absent until the count is ready. The Reader's status (such as "Reader ready") is announced as a visually hidden status. At `640px` and below, the pill stacks the book and chapter values on two rows. Numbers are formatted in the saved interface language (`useI18n`). The section measurements behind the footer are computed per open book; the book's `current / total` is saved as book progress (see Library presentation) and the import-time counts as book details.

The same card saves independent `readerShowClock` and `readerShowReadingTime` booleans, defaulting to true and false respectively and following the same validation. They appear in the upper-center pill once the book is ready, with a dot only when both are shown. Clock shows local 24-hour hours/minutes, refreshed each second while enabled and the document is visible; hiding the app suspends its timer, returning refreshes immediately, and disabling, book changes or unmount remove it. Neither pill uses a live region for ticking values. Accessible labels identify each value. While a presentation reflow is active, the layout-status pill temporarily takes the upper pill's place. All six visibility choices affect only Reader chrome: no adapter presentation, reflow, navigation, lookup or progress calculation changes, and existing space around the book remains reserved. Reading time shows the current reading session's active time (see Reading sessions) with seconds, as `12m 05s` or `1h 02m 05s`, refreshed each second while shown and the document is visible; a new session starts at `0m 00s`. While reading statistics are off there is no session: the pill has no play/stop button and no time read (only the clock, if shown, or nothing), and the speed is hidden. `P` starts and pauses counting anywhere in the Reader or the book except in fields, dialogs and menus. While statistics are on, the upper pill also holds the session's play/stop button (Start counting, Pause counting; `aria-pressed` while counting) between the clock and the time read, as on the phone; with the Manual session start the pill shows it even with the clock and the time hidden. Clicking it returns focus to the book. On the PC, while statistics are recorded, resting the pointer anywhere on the upper pill for 250 ms (or focusing its button from the keyboard) shows a panel centered below it (`ReadingStatsPanel`, `role="tooltip"` described by the button), and resting on the lower pill shows the same panel centered above that pill (`useStatsHover`); it stays until the pointer leaves the pill and its panel for 200 ms. Such a pill shows the hand pointer and darkens slightly under the pointer, and the button and time then have no native tooltip. Refreshed each second, it shows This session (active time with seconds, units read, speed), This book (the footer's whole-book percentage, and over the book's saved sessions from `list_book_reading_sessions` with the live session in place of its own last save, keeping any Statistics correction: time, sessions, days read, units read in the book's unit and speed; each `—` until those sessions load, and for good if they cannot, never the live session alone) and To finish (units left, and the time they take at the session's and at the book's speed; `—` without a speed, which needs a minute read). The same card's Reading speed toggle saves `readerShowReadingSpeed` (default false, same validation) and shows the current session's speed as the lower footer pill's last group, after the chapter values, in the order: units read forward per hour of active time, as Statistics computes it, in the book's unit (`31,200 Ch./h` or `14,400 Wo./h`), refreshed each second while shown and the document is visible. It is absent until a minute was read, so a new book hides it again, and the pill shows with speed alone once it is present.

## Reading sessions

`src-tauri/src/reading_sessions.rs` owns `reading_sessions`, an additive catalog table (no schema bump) keyed by a session UUID. Sessions outlive their book's removal: each save stores the book's title (`book_title`, its title or file name), so Statistics still names a removed book, until Settings deletes them. The first version's table, which cascaded and kept no title, is rebuilt once into the current one with its titles filled from the catalog. `finish_cleared` marks sessions of a book marked unread since. A session stores its Unix-millisecond start and end, active milliseconds, unit (characters/words), units read, and the book's position at its start and end with the book's total. `save_reading_session(id, session)` accepts a Komori UUID and a validated session (start from 2000 on, end at or after it and within 31 days, active time at most the span and a day, units within the book-progress bounds, no unknown fields) and inserts only while the book exists; saving the same session again updates it but cannot move it to another book or start. `list_reading_sessions` returns every well-formed session oldest first (corrupt rows left out) with its `bookTitle` and `finishCleared`; `get_statistics_counts` returns the sessions and those this device read (and their books) no longer in the Library; `delete_reading_sessions(orphans)` deletes those this device read of books no longer in the Library, or every session, returning how many; `mark_book_unread(id)` deletes a catalog book's position and progress and sets `finish_cleared` on its sessions in one transaction (false for unknown IDs); `mark_books_completed(ids, completedAt | null)` sets each counted catalog book's `book_progress` to its total in one transaction (the saved total and unit, else `book_details` characters or words) without touching `updated_at`, and sets its additive `completed_at` to the day given (Unix milliseconds, from 2000 to a day ahead), else keeps the one it has, else now, returning the IDs marked; `set_book_completed_date(bookId, completedAt)` changes that day for a book whose progress is at its total (false otherwise or out of range), which keeps it completed too; while `completed_at` is set, `save_book_progress` saves the Reader's count at its total (the Reader's newest total and unit), and Mark as unread clears it with the row. The Library lists it as `progress.completedAt`; sync and backups carry it, left out when unset; `list_library_kanji` groups the counted kanji of `ja` and `zh` books, and of other books' `ja` and `zh` paragraphs (see Book details; a book counts once in each script it has kanji in), into each kanji's book count and whether a completed book (saved progress at its total) contains it, most widespread first. The frontend validates both answers again (`statisticsApi.ts`). Reading positions and book progress are unchanged by sessions. The additive `device` column names the device that read a synced session (none: this one), and `reading_devices` keeps the names synced with them (`list_reading_devices`); backups keep both. `list_book_reading_sessions(bookId)` lists one book's sessions the same way (none for an invalid ID). The additive `finished_at` column holds the day a reader set a book as finished (local noon, from 2000 to a day ahead), on the book's latest session only: `set_book_finished_date(bookId, finishedAt | null)` clears it from the book's sessions and, given a time, sets it on the latest one and clears that session's `finish_cleared`, in one transaction, returning every session (null for an invalid ID, a time out of range, or a book without sessions); the Reader's later saves keep it, and marking the book unread clears it. Sync and backups carry it, left out when unset so other sessions' hashes and older files are unchanged.

`ReadingSessionTracker` (`src/features/statistics/readingSession.ts`) measures one session; `useReadingSession` runs them for a ready book in the Reader while `statisticsEnabled` is on (off, no tracker runs and nothing is saved). The session start mode decides when one counts: Auto from the book's opening, First character read from the first forward move (its start is where that move began, its start time that moment), Manual only between `P` presses (paused, it counts neither time nor reading; reading while paused is skipped, not counted later). `P` pauses and resumes a session in every mode; a session paused with `P` stays paused across forward moves and jumps until `P`. A move further than the jump limit from the last position, forward or back, by any means, counts nothing: it saves and ends an automatic session, and the next forward move starts a new one; it pauses a manual session. A new limit applies from the next session. Active time accrues from one-second ticks while the native window is focused and shown; on Android, where Tauri reports the window as never focused, while the page is visible. Time since the last forward move (or a pause or the start) stays provisional: once that shown time passes `statisticsIdleMinutes`, it is dropped from the session and its end returns to that move, so time away never lowers the speed, and counting stops until the next forward move or the play/stop button, which shows Start counting meanwhile (on the phone too) and then goes on with the same session; the session is saved again at once, even when that leaves nothing to record, so an earlier save of the dropped time does not stay, and a session left with no time and nothing read (by the stop, not by a Statistics correction) counts nowhere; a pause keeps it; a minimized window (WebView2 keeps `visibilityState` visible, so the native window's minimized state is asked on each resize) or a hidden document adds nothing, and a gap between ticks over 5 s is skipped. Native focus loss counts the focused fraction up to the event and flushes immediately. Time away, unfocused, hidden, minimized or in the tray, is skipped however long it lasts: it never nears the idle limit, and returning goes on with the same session, without changing a pause or a waiting first-read session. A session ends, saved as it is, and the next begins from its last position, counting as it did (`now` from that moment, or paused, or at the next forward move): at local midnight, or on returning after it (a session paused with `P` across midnight ends when it counts again); and when `save_reading_session` answers `false` (refused). So no session spans two local days or reaches native code's 31-day or 24-hour limits, and only then does the Reader's session time start again from zero. A save that fails is written again by the next flush, and at close a failed write is tried once more before the close reports it could not save everything. Focus is native-window-wide, so moving between chrome and book iframes never pauses reading; an initial probe cannot overwrite a newer focus event. Background input/navigation counts no time or units and establishes a baseline for subsequent reading. Units read count forward moves from where reading began or last jumped: going back and reading again counts once, a contents, bookmark, search or image jump or a reflow (`progressJumped` from `useReaderRenderer`) starts counting afresh, and one forward step over 5,000 units (a scrollbar drag) is a jump; such a jump before anything was read moves the session's start position to where it landed, so reopening a finished book and jumping to chapter 1 records a session from the beginning. Turns, Komori's wheel and arrow scrolling and its scrollbar are reading moves, and so is the browser's own scrolling of a continuous book by a sideways or Shift wheel (`scrolledNatively`), the natural gesture across a vertical book's lines on a touchpad or tilt wheel, and on the phone a finger on a continuous book, which the WebView scrolls. A session is saved once it has a counted book and has read something or been active for 30 s: every 30 s while it changes, when the window hides, on page hide, and when the book closes, changes, or stops being ready.

Daily activity corrections use the additive `units_adjustment` and
`active_adjustment` columns, defaulting to zero for existing sessions.
`edit_daily_activity(edit)` accepts a book UUID, local midnight start/end bounds,
the existing characters/words unit, replacement daily totals and the displayed
totals/session count. Native code checks that the bounds are the starts of two
following system-local days (whole seconds where the local date changes, the second
the next date), so a day whose midnight a clock change skips (Beirut, Cairo) starts
where the calendar starts it, at 01:00; then whole amounts from 0 to 1,000,000,000 and time from 0 to 24 hours,
then checks the current day's sessions of that unit in an immediate transaction (a day read
in two units, after a recount or on devices that count the book differently, is edited one
unit at a time; the other unit's sessions are left as they are). Unknown days, a day with no
session in that unit, and stale totals/counts are refused without mutation. Removed books'
retained sessions can still be corrected. The replacement totals are distributed
proportionally across the day's sessions with exact integer totals (when a prior
total is zero, the first session receives that measure). Only measurement offsets
change: timestamps, positions, start/end/total units, session IDs/counts and finish
markers stay original. Listing returns the original session and bounded offsets;
Statistics uses their clamped sum for time, volume, speed, shading and streaks,
while started/finished counts retain their original checkpoint semantics.
Subsequent Reader saves retain offsets and add new measured reading; a unit change
clears incompatible offsets. Deleting sessions removes their corrections too.
Backups/snapshots include validated offsets; older backups restore zero offsets.

## Statistics

The Statistics page lists the Library, the sessions and the Library's kanji, and answers `library-details-updated` by listing again (only the latest listing answers, and what is shown stays until the new list arrives). `statisticsCache` keeps what it showed last while Komori runs, per `StatisticsSource`, so opening the page again shows it at once while it lists again; deleting statistics or restoring a backup forgets it. Loading and failure are explicit (Try again); a kanji failure fails only the character explorer. While reading statistics are off, an honest note above Reading activity says Komori records no new sessions, keeps what was recorded, and links to Settings > Statistics. A range menu (Today, Month, Custom range, All time; `MenuButton`) sets the Reading activity cards and Books read. Month shows a calendar month, this one at first, with a month field beside the menu (`MonthPicker`, in the day fields' style: a year's months, back to the first session's month and up to this one, the arrows moving by a month or a row and Page Up and Page Down by a year); the Daily activity calendar follows it, the month's first day chosen (today in this month). Custom range shows From and To day fields beside the menu (`DayPicker`; the last week, today included, at first; To no earlier than From and no later than today), each day counted whole, and the calendar follows its last day. Reading activity's description names the range: the month, or the days as the interface's language writes a date range (one day alone when they are the same). The range is saved (`statisticsRange`); the month and the custom days start again from this month and the last week when the page opens (`rangePeriods`). The page follows the local day (`useToday`): at local midnight, and when the window is focused or shown again, Today, the chosen calendar day (when it was today), a Month range on this month and a Custom range ending today move on to the new day, as do the streak and the date fields' last day. On the phone the month field or the day fields sit under the Reading activity heading: reading time (`<1m` for some reading under a minute), sessions, characters read, words read (only while the Library has a book counted in words or the range read words), average characters (or words) per hour over the active time of sessions in that unit (shown after a minute), and books finished (a session reaching the book's total from before it, unless the book was marked unread since; a finished day the reader set counts instead, on that day, for a book whose sessions never reached its end too; a book the Library shows completed, its progress at its total as Mark as completed or a jump to the end leave it, with neither counts as finished on the day it was marked completed (`progress.completedAt`), else when its progress was last saved (`lastReadAt`, else its last session's end, else its import): `libraryCompletions`) with books started (a session from position 0 that read something). Sessions of removed books count everywhere and show by their kept title, with a title cover and `Removed from Library`. Today compares with yesterday, a month with the month before it, and a custom range with as many days just before it (vs the period before). Sessions belong to the local day they started on. The Daily activity calendar shows the range's month (the week starting on the interface language's first day, as `Intl.Locale` week info gives it, else a table: Sunday in English, Hindi, Indonesian, Japanese, Korean, Brazilian Portuguese, Thai and Traditional Chinese, Saturday in Arabic, Monday in the rest; a Month range's month, a custom range's last day's, else this one), with no month switcher of its own, each day shaded by its reading time (none, under 15, 30, 60 minutes, more); the month is one Tab stop (the inspected day, else today, else the 1st), moved by the arrows a day or a week at a time and by Home/End to the month's ends; focusing or choosing a day (never hovering) shows its time, characters, words and sessions, each device's time when more than one read it (this device first: This PC or This phone, then the others by time; the Sessions note then says Phone and PC), and up to three books read with their covers (a book read in two units, characters and words never added together, shows once per unit, as Books read does); a book only another device has shows that device's name instead of Removed from Library. Library overview counts books (and those imported this month), the words of word-based books Komori counted (at import, else the Reader's total; absent from a Library with no word-based book), the CJK characters counted at import, completed books, and the current streak of days read (to today, or yesterday while today has none) with the month's best. Language breakdown is a donut of CJK characters by language (every Chinese language's tag, `yue`, `cmn`, `wuu`, `lzh` too, counts as Chinese, as native code counts its text; the Reader picks their fonts the same way, `chineseScript`) with the other languages' book counts; Completion overview is one dot per book, completed first; the character explorer shows Japanese or Chinese kanji (the script chosen is saved, `statisticsKanjiScript`) with their book counts, completed books' kanji in green, searchable by any character typed, 48 at first with Show all, each opening its Dictionary search. Books read shows the books the range's Books finished counts (`summarize`'s `finishedBooks`) as their covers (removed books by their kept title), the last finished first and sixteen until Show all; choosing a cover opens a popup (a modal dialog, closed by Close, Escape or the backdrop, returning focus to the cover) with its title, author, progress and its totals over all its sessions: time read, sessions, characters or words read, speed per hour (after a minute), days read (the local days its sessions began on) and the date its last session ended (— for a book never read in Komori), then a Finished row with a day field (`DayPicker`): a button naming the day in the interface's language (the day set, else the start of the last session that read the book to its end, else the Library's completion, else Not set) with a calendar icon, both answering the pointer, which opens a month calendar under it (above it without room below; the week starting as the activity calendar's does, today outlined, the day shown filled). The calendar moves by month with its arrows, and from the keyboard by a day or a week (the arrows), a month (Page Up, Page Down) and to the week's ends (Home, End), focus following into other months; days before 2000 or after today cannot be chosen. Escape, or Android's Back, closes it (not the popup) and returns to the button; a month arrow at the first or last month stays focusable and does nothing (`aria-disabled`), as do the month field's year arrows, as does a choice; a click outside closes it. Choosing a day saves it at once (a failure says so in the row) and Statistics recounts; while a day is set, a reset button goes back to the sessions' day. A finished day is kept on the book's sessions; a book completed in the Library without a session (its totals at zero) keeps it in its progress instead (`set_book_completed_date`), Statistics then listing the Library again, and has no reset. A PC's book shown on the phone without sessions shows its day as text. The day, chosen or shown, is bold as the totals are. The section is absent when the range finished no book. No placeholder metrics are shown: empty ranges and Libraries say so. A metric tile's hint wraps to a second line before it is cut short.

Right-clicking a daily book row, or its keyboard-accessible Edit button, opens a
floating modal editor for that captured book/day. Whole characters or words and
minutes (fractional minutes allowed, rounded to milliseconds) have visible bounds
and validation; an unchanged displayed time preserves the exact stored duration.
Save disables editing/dismissal while pending. Cancel, Escape and backdrop dismiss
without invoking native code; focus returns to the row's Edit button.
A calendar day is chosen by a click or by focus (the arrow keys), never by hovering, so
moving the pointer across the calendar or uncovering a cell when the modal closes leaves the
selected day and the returning focus.
Failures keep the draft and previous statistics without exposing native diagnostics. A
stale save refreshes the displayed sessions and asks the reader to cancel/reopen.
A successful save returns the committed session listing, refreshes every affected
daily/range/volume/speed/streak calculation and announces success; obsolete load
responses cannot replace it. Daily books still preview three rows; Show all books
makes the remaining recorded books editable. Editing stays available while new
statistics recording is disabled.

## EPUB subsystem

`src/app/autoscroll.ts` owns middle-click autoscroll for Library, the Dictionary page and Reader,
including EPUB iframe input. It shows an origin marker and scroll cursor; moving
outside a 12 px dead zone scrolls in the pointer's direction, faster the farther the
pointer goes with no ceiling; sub-pixel distance carries between frames so slow speeds
move evenly.
Each axis scrolls the nearest ancestor that scrolls that way (`autoscrollTarget`): over a Library carousel the row takes the sideways part and the page the up and down part; the Dictionary page its nearest scrolling list (results, sources or a wide table) the same way. Reader
uses the adapter's reading axis and direction in scrolling views and queued page
turns in Paginated view, including the chapter wheel guard. Semi-continuous view
turns to the neighbouring chapter only after the same threshold of wheel steps at
the shown chapter's scroll edge; scrolling within the chapter resets the count. Buttons, links, editable fields, menus,
dialogs, sidebar and lookup controls retain their input and do not start book
autoscroll. A second click, Escape/key input, wheel, context menu, pointer
cancellation, window blur/hide/resize, disable, route/book/view change, failure or
disposal cancels the session and pending autoscroll turns. Holding the middle
button while moving ends the session on release. Cancellation clicks are consumed
so they cannot open a book or activate the control underneath. Each section's
listeners/styles are released when its document leaves the rendition. WebView2's
native middle-button default stays suppressed by the document guard because
Komori owns the complete scrolling session.

In Paginated view, the adapter reports laid-out chapter edges through
`advanceChapter`/`retreatChapter`, including spine edges on text-less pages and
counted authored chapter starts within a section. `WheelNavigationQueue` keeps
ordinary page turns at one page per wheel step, with fine touchpad movement
accumulated. At a settled chapter edge, fresh movement in one direction must reach
the saved threshold before one crossing is queued. A step is 100 px of browser
wheel delta, three lines or one page; normal mouse steps count once even under
display scaling. Input queued before arriving at an edge is discarded there;
input during the boundary crossing cannot queue another move, and excess movement
does not carry into the next chapter. Direction reversal, explicit navigation,
book/view/layout/threshold changes and cleanup reset the partial count and queue; 700 ms
without input resets the partial and edge counts, while whole steps still waiting behind a
slow turn stay queued. Arrows and explicit Contents/bookmark/search/image
navigation bypass this guard. Continuous and semi-continuous wheel behavior stays
unchanged. No EPUB location or CFI crosses the adapter boundary.

Rounded scrolling surfaces use shared scrollbar styling: `.scroll-safe` insets
the scrolling box inside its rounded parent using `--scroll-radius`; independently
rounded scrollers inset both track ends by that radius. The lookup body and floating
Reader sidebar use the shared inset, so horizontal and vertical thumbs remain
inside the corners, including compact layouts and a changed popup radius.

Reader UI depends on the small Komori-owned `ReaderRenderer` contract in `src/features/reader/renderer.ts`, not on the renderer's own types or state. Its lifecycle is `mount(host, signal, onPageTurnsChanged, onContentDocument?, onContentsChanged?, position?, onProgressChanged?, presentation?, onSelectionChanged?): Promise<ReaderMountResult>` and idempotent `dispose()`. The optional selection callback reports the reader's text selection as a path-safe `ReaderSelection` (see Reader lookup). The optional DOM-document callback lets the Reader attach input handlers inside isolated EPUB iframes without taking on the renderer's types. The optional contents callback publishes the book's authored table of contents as a path-safe `ReaderContentsEntry` tree: label, session-local ID, `navigable` flag, children, and an optional counted `location` (`{ current, total, unit }` or null). The mount result is path-safe `ready`, `missing`, `unreadable`, `invalid`, `tooLarge`, or `error`, so the shell can distinguish native content outcomes without seeing the renderer's objects. The contract also exposes `advancePage()` and `retreatPage()` for one displayed page in logical reading order, plus availability and normalized forward-arrow state, `goToContentsEntry(id)` for an authored contents destination, `setPresentation(presentation)`, and `scrollBy(distance)` for a continuous or semi-continuous book (see EPUB subsystem). `useReaderRenderer` owns one instance per selected catalog ID, reports empty/loading/result, page-turn, contents, current-entry, navigation-failure, and book-progress state, serializes turns, contents jumps, and presentation changes as one navigation queue, aborts pending work, disposes, clears the host, and ignores late completion after unmount or book switch. Disposal releases every frame, listener and blob URL and drops the adapter's document anchors, so a closed book leaves nothing the window can reach. No book source, renderer location or renderer object enters Reader component state; bookmark state contains only the bounded Komori DTO described below; the Komori locator passes from the adapter to the position saver without entering component state.

`src/features/reader/epubRenderer.ts` is the adapter between that contract and Komori's own book and views, in `src/features/reader/engine/`. It prepares content by catalog ID, lists the archive at the returned Komori protocol URL, opens the book from it, then mounts a view in the existing Reader viewport, each section in an isolated iframe. Without a usable saved position, it opens the first displayable linear spine section in authored order. A spine cover, title, image, notice, or contents page is retained; package cover metadata never creates a synthetic reading page. The book's own CSS remains in the iframe; Komori's Inter typography stays in application chrome. Scripted EPUB content is disabled.

`EpubBook` (`epubBook.ts`) reads the book. It finds the package through `META-INF/container.xml` and reads its metadata, manifest, spine, landmarks and guide (`epubPackage.ts`), keeps every spine item's place, a missing or damaged one included, and parses a document each time it is asked for. An archive entry is found by its decoded path (`bookPaths.ts`), else by the name as written, which may itself hold a percent sign. A section about to show is loaded once: its document runs the adapter's hooks, which style it, and is kept, so a change of style changes the kept documents and a section shown again is serialized from its own.

`BookAssets` (`bookAssets.ts`) gives a section's markup the blob URLs of the images, fonts, media and stylesheets it names, made when a section or stylesheet that names them is first shown and kept until the book closes. A stylesheet is rewritten with the URLs of the files and imports it names. A reference is resolved against its own document or stylesheet, so a path spelled other than relative to that file (calibre conversions write `../OEBPS/images/a.jpg` from inside `OEBPS/`) still loads. Only attributes that hold addresses, CSS `url()` and `@import` are rewritten: a file's name in the book's text stays as written. An asset that is missing, damaged or refused is left out alone.

`PagedView` (Paginated) and `ScrolledView` (Continuous, Semi-continuous and VN) show the sections. Positions, search, notes, lookup and styling are the adapter's, the same in both. The views tell it when a section shows (`rendered`) and when the place shown changes (`relocated`).

- In `PagedView`, each section shown has a frame the size of the reading area (a fixed-layout page, of its page), sandboxed without scripts, and its columns are scrolled inside it. The sections shown lie end to end on a strip that a turn moves by one spread. A shown page fills whole spreads, so no page of an odd-length chapter is passed over. The section's root carries `data-komori-pages`, so the layers that draw notes, selections and matches show past the frame's first page.
- The sections before and after the spread are laid out while the reader reads, out of sight, and turning to one only changes which frames show. Android readies only the next one. A change of style, size or direction lets go of them, and a section with sound or video, or one laid out in another direction, is loaded when it is reached. The adapter is told only of sections shown. The shown sections' pages are counted again as soon as their size changes, as when a phone is turned, so the reading point is found even past the old last page.
- The page stays in sight until the one after it is ready, through a jump or a rebuilt spread too.
- A place in a section, as the engine reports it, is the way to its element and the characters before it, however notes or search marks split the text. It is never saved: `ReaderLocator` is.
- In `ScrolledView`, every linear section has a place from the start, in one scrolling element, and only those near the reading area hold a frame: a book opens at any section without loading those before it, and a book of any length keeps few frames. A chapter view also lays out the whole shown chapter, for an exact scroll length, and readies the chapters beside it; one of more than 60 sections lays out only its first and last ones besides those in view.
- A place takes its section's real length once laid out, and keeps it after its frame is let go. Until then its length is guessed: the section's share of the counted text at the measured sections' length per character, or a reading area's length for a picture page. So the scrollbar's thumb can shift a little as sections are measured.
- Every change of length goes through one rule (`hold`): the first section in view that shows text keeps its place. Text in view never moves while sections around it load. One the reader dragged into keeps how far through it they are as it loads.
- Nothing out of sight loads until the book shows. A change of style or size first lets go of the sections out of sight, so only what is in view is laid out again at once. A section with sound or video, or with text selected in it, is never let go.
- `inspect()` on the adapter tells which sections are shown and how far the pages are scrolled, for the real-engine smoke test.

Broken EPUB tolerance is limited to defects observed in real published books. Native
package inspection retries an undeclared `dc` prefix by adding the standard Dublin
Core namespace to an unprefixed package root, then requires strict XML again.
The adapter's `epubTolerance.ts` applies the same package correction; for XHTML it
removes an identical adjacent duplicate XHTML namespace on the HTML root and
exactly sixteen trailing `U+0010` padding characters after a complete document;
for NCX it moves a simple fragment written after the `src` attribute's closing
quote inside that quote. Every repair must produce valid XML. Other unknown
prefixes, mismatched tags and conflicting attributes in a package or contents file are not
guessed or reconstructed. Valid documents take the original parsing path, except a chapter
whose root names no namespace: it is well-formed XML but no web page, so it is read as the
XHTML it is written as.

A spine chapter that is still no valid XHTML (an `&nbsp;` without a document type, mismatched
tags, a file cut short) is read by the HTML parser (`salvageXhtml`), which finds all the text
the file holds; elements closed as XML closes them (`<a id="n"/>`) get their end tags first,
which HTML would otherwise not see. A chapter named `.html` or `.htm` always takes the HTML
parser (`parseEpubHtml`), after `<script/>`, `<style/>`, `<title/>` and the other elements
whose content HTML reads as plain text get theirs: Kobo's books close a script so in every
chapter, and the whole page would become its text. Nothing else of such a chapter changes, so
places saved in it stay.

Before displaying a book the adapter checks every linear spine document through
the native archive, without section styling or publishing reading state.
OPF, NCX, XHTML and HTML reads (a chapter named `.html` or `.htm`, of any case, is
parsed as HTML) are capped at 2 MiB of UTF-8, with the declared entry
size checked before reading; spine preflight is capped at 10,000 sections and 64 MiB of
declared uncompressed content. A spine document that is damaged, missing from
the archive or holds no text or picture that can be read is shown as a one-line "This
chapter could not be shown." page (in the interface language, its root marked
`data-komori-unreadable`) so the rest of the book stays readable; a book with no
readable linear document returns `invalid`, exceeded adapter bounds return
`tooLarge` (an oversized chapter still refuses the book), and cancellation/book
switches discard late results.
An unreadable optional navigation document resolves to the existing empty
contents state. A book closed while it opens or begins to render lets go of its
frames and URLs, and what was still loading ends without throwing or logging
errors. Import
continues to validate the package and extract metadata; a cataloged book whose
chapters are all damaged receives the honest Reader refusal when opened. Failed opening
does not overwrite its position or progress. All corrections are in memory:
the native protocol still serves original bytes, and the source is never changed.
Invalid-book feedback recommends another copy or an EPUB editor followed by
Library relinking; it does not expose archive paths or parser diagnostics.

A link in a book to another place in it is followed by the adapter. An http(s) link opens
in the default browser through native `open_external_link` (see the Dictionary page's
links), after the Reader's own click handling, so a click on a VN page still finishes the
reveal. A click on a link of any kind (below), an image or a saved passage inside one
included, is the link's: it opens neither the image viewer nor the passage's menu, and on
the phone a tap on one turns no page (`bookLinkOf` in `bookLinks.ts`). A link to
anything else outside the book (`mailto:`, an app's scheme, `javascript:`) does
nothing: the section frame neither follows it nor looks for it as a chapter. An SVG link
written with `xlink:href` and an image map's `area`, which hold no `a[href]`, follow
the same rules: a web link opens in the browser, another outside link does nothing, and a
link to another place in the book (resolved against the section's `base`) jumps there as the
book's other links do; the section frame never follows one itself.

In Komori's own window, outside links are `ExternalLink`s (`src/features/dictionary/ExternalLink.tsx`:
glossary links and the Lapis dialog's source and license links), which open in the default
browser through `open_external_link`. A window-level guard in `nativeSurfaces.ts` does the
same for any other plain click on an http(s) link to another origin, so no click replaces
Komori's window with a web page; a test fails on any `<a href="http…">` in the source.

A JPEG, PNG, GIF, WebP or AVIF image in the spine, as picture books and comics have, is a
page that shows it alone (`engine/imagePage.ts`); in a fixed-layout book the page takes the
image's size. The opening check does not read it, and one the archive lacks is an unreadable
page. A spine item of a type no page can show, such as JSON, is the first of its manifest
fallbacks that one can (`shownFallback`), and an image reference to such a file, such as a PSD,
shows its fallback image. A link to a document the spine repeats leads to its first place, while a saved place, a match or
an image in one of its copies shows that copy: the views are given the section's number. A
fixed-layout page is clipped to the size its viewport declares.

An SVG content document in the spine (a file named `.svg`, as in the IDPF "SVG in Spine"
sample; the adapter goes by the file name's extension, so an `image/svg+xml` item named
otherwise is read as its extension says) is read as strict SVG, with no repair and within the same 2 MiB; one whose root
is not an SVG `svg` element is invalid. `svgPage.ts` then shows it as an XHTML page
holding its drawing: the body holds the root `svg` alone, and the head its first title,
a viewport of its declared size (its `viewBox`, else a pixel `width` and `height`), a
stylesheet link for each CSS `xml-stylesheet` instruction that is not an alternate, and
its own CSS `style` elements, in that order. The page keeps the document's address, so
its stylesheets and images resolve and are replaced from the archive as an XHTML
section's are, and locations, bookmarks and notes address the page. Its SVG `title`, `desc`,
`metadata` and `script` elements are left out, so they are neither shown nor counted (an
XHTML `script` or `style` inside a `foreignObject` stays, and its text counts);
the text the drawing draws is the page's text and counts in progress. In a reflowable
book an SVG page is an image page whatever text it draws: in every view it fits the page
by its `viewBox` as an image-only page does, and it shares a double-page spread as
image-only sections do (see Reader images). A continuous view opened or jumped to an
SVG page shows its drawing from the top rather than from the first text it draws: a
reading point at an `svg` element is measured by the element's box, as an image's is.
In a fixed-layout book the page's size is taken from its viewport, and the drawing
fills the page: the body has no margin and the `svg` takes its whole size, in a cascade
layer the book's own styles outrank.

For an OPF that declares `primary-writing-mode` as `vertical-rl` or `vertical-lr`, the adapter promotes that declared mode to each displayed XHTML document root before it is laid out, including sections reached from the contents. A section's axis is read from its root rather than from a vertically styled body. Without this narrowly scoped correction, a vertical body with a right-to-left spine can inherit CSS `direction: rtl` and begin short lines at the bottom of the viewport. The correction preserves the book's declared mode; a chosen writing mode replaces it (see Reader presentation).

The Reader has no visible Previous/Next buttons. The turn direction follows the book's progression, or a chosen writing mode; the adapter publishes Komori's availability and normalized forward-arrow direction. Horizontal LTR uses Right to advance; RTL or declared vertical-rl uses Left, as does a paginated horizontal section that sets itself right to left (see Writing mode). Vertical wheel down advances and up retreats regardless of page direction. Reader input is scoped to content and excludes interactive and internally scrollable surfaces. `src/features/reader/navigationInput.ts` measures wheel movement in wheel steps: 100 px of delta, the delta the browser reports for one mouse wheel step (three lines in line mode, one page in page mode). An event of at least half a step is a mouse wheel's, and counts as its whole steps and at least one, so a step a display scale makes slightly larger still counts once. In paginated view each wheel step turns one page. Steps that arrive during a turn wait and turn one after another as each turn finishes, and a step in the other direction drops the waiting ones. Finer movement, such as a touchpad's, turns a page for each whole step's worth built up in one direction. The adapter completes a turn once the new page shows and its location is published, and disables turns during reflow. A turn within a section, or to one already laid out, moves the strip at once; a turn into another section, or to another fixed-layout page or spread, waits for it out of sight while the page left stays where it is, and the two change in one frame. A retreat across a section's boundary shows the last page of the section before. A turn whose section cannot be read leaves the page as it is. The renderer's locations stay inside the adapter. A section takes the pages its content reaches, measured from the body's start along the columns (from the body's right edge in right-to-left columns), less a pixel for rounding, so a full last column or an overhanging glyph never adds an empty page between sections.

Continuous, semi-continuous and VN views stack the book's sections in one scrolling element, where each linear section has its place from the start (`ScrolledView`, above). A book shows once the section of its reading point is laid out: in continuous view with the sections in view beside it, in semi-continuous view with those its chapter needs, and in VN view with that section. Those within a reading area's length of the text in view load as it scrolls; once the reader rests, those up to four lengths away do too (two on Android), one at a time, nearest the text shown first, and sections more than twelve lengths away (four on Android) are let go, except two on each side of those in view, those the shown chapter needs or has beside it, and the section the book was last asked to show. The scroll length is the whole book's from the start, a chapter view's its chapter's, and a contents jump, a window resize or a turn into another chapter waits only for the sections it shows. The reading point is not found while a section in the reading area is still loading. A turn, jump or reflow waits at most 1.5 s for sections to load. While it opens, the book lays out and moves to the reading point unseen (the host is transparent and inert until the Reader is ready), so its text does not jump behind the message "Loading the first readable section."; and a "Laying out the book" pill, like the footer's, appears at the top of the reading area once a reflow, a presentation change's or one after the host's size changed (a window resize, a pinned sidebar), has taken 300 ms, until it finishes. Input waits for both. A change of view mode between pages and a scroll makes a new view, keeping the book and its loaded section documents; continuous, semi-continuous and VN share one. A continuous book scrolls along one axis for all its sections: down for horizontal text and right to left for vertical text. A chosen writing mode sets the axis, and the Reader always chooses one (Horizontal or Vertical, see Writing mode). With no chosen mode, which only the adapter's callers can ask for, the axis comes from the package's `primary-writing-mode`, else from the book's first linear section with text (of its first eight), read once, as the book opens or when a chosen mode is first removed, and never while a mode is chosen (a presentation change made during the read waits for the same read, and only the latest one is applied): that section and its stylesheets are written into a hidden sandboxed frame, which runs none of its scripts, and its root's computed writing mode decides. Every section's root then takes the book's mode, while the elements inside keep their own, so a vertical book's horizontal cover page and a horizontal book's one vertical section (a poem, a colophon) scroll with the rest. Fixed-layout books always turn pages. In reflowable continuous view, the adapter limits raster and SVG images to the scrollable reading area's width inside the section body's side padding, which holds horizontal text's margin, and to its height, before section layout and again as each section is shown. It refreshes those limits after a writing-mode or window-size change, while preserving each image's proportions; other paginated illustrations and fixed-layout pages keep their book sizing. Standalone illustrations and image headings share the logical spacing rules described under Reader images in every reflowable view. Fixed-layout pages keep the book's sizing and spacing. A book is fixed-layout when its package declares `rendition:layout` `pre-paginated` or, declaring no layout, its iBooks display options declare a fixed one; its pages also keep their own font size, line height, font weight, paragraph indentation and spreads, whatever the Reader's choices.

A window resize or a change of presentation lays only the sections in view out again at once, in place; those out of sight are let go first and load again as they are needed, at lengths guessed anew. The reading area's size is kept until it resizes, and only a section that has just shown is registered for lookup, blur, furigana and notes. A section that cannot be read takes no room, and is tried again only when the book is asked to show it. Contents jumps scroll to their section's place without clearing the others. The scroll element's own scrollbar is hidden: the Reader draws its own (`ReaderScrollbar`) along the reading area's right edge, below the window controls, or along its bottom edge when vertical text scrolls sideways, so a narrowed or shortened text column never leaves a scrollbar floating mid-window. It follows the adapter's `scrollMetrics()` (axis, right-to-left, position, scroll length, size in view) through `watchScroll`, which reports scrolls and changes of the scroll length; dragging the thumb moves the book with `scrollToPosition`, proportionally, and pressing the track pages 90% of the view toward the press. A right-to-left book's thumb starts at the right end. The wheel over it scrolls the book as anywhere in the Reader. The browser's scroll anchoring is off: only the `hold` rule above keeps the text in view in place, at the moment a section changes length, so a reading point measured in between, as the Reader publishes it, never lies in a section before the text in view.

`scrollBy(distance)` scrolls a continuous book along its reading order, and the page-turn availability's `scrollAxis` tells the Reader that the book scrolls and in which axis. The Reader sends it the Wheel step distance for each mouse wheel step, and finer movement in proportion, and each arrow press, repeating while the key is held: Down and the forward arrow read on, Up and the other arrow read back, by a tenth of the reading area, at least 40 px. `advancePage()` and `retreatPage()` scroll 90% of the reading area. `scrollBy` returns false, without scrolling, when a semi-continuous book is already at its chapter's end reading on, or its start reading back, and another chapter follows or precedes it; the Reader then turns a page in its navigation queue.

Semi-continuous view scrolls one chapter at a time. A chapter is the text between consecutive navigable contents destinations in linear sections, as in Book progress: it begins at the book's start or at a destination, a missing anchor begins it at its section's start, destinations with no counted text between them share a chapter that begins at the first of them, a destination with no counted text after it begins none, and without destinations each linear section with counted text begins one. The adapter finds the starts once per book from each section's document, in the background, in the same single read of every section as the book-wide count; in VN view that read also finds each section's groups. In a book of more than 400 linear sections that native code did not measure whole, that read starts once the book shows, and the book opens with the chapters around its reading point unless it was read earlier in the session. A book whose sections are not all read within half a second opens, and a restore or jump shows its chapter, with the chapters found from the reading point's section and its neighbours alone (the starts in the last section at or before it that a chapter starts in, and in the first one after it; a reading point outside the linear reading order, as a note a link leads to, takes those of the linear section before it, so a long book's opening never waits for the whole book's chapters), so the first page does not wait for every section to be read. The whole book's starts then replace them, keeping the chapter shown and the text in view in its place, even where the whole book's chapter begins earlier (a picture with its own contents entry just before it), and a turn past the shown chapter waits for them. VN view does the same with the reading point's section's groups and the next section's first. Each chapter is laid out whole before it shows (one of more than 60 sections, its first and last ones and those in view), and it shows only the chapter holding the reading point: every section outside it is collapsed to nothing along the reading order (`max-height` or `max-width` 0), a section the chapter ends within is cut off at the next chapter's anchor, and a section it begins within is shifted by a start margin of the lead less the length before its anchor (`margin-top`; for vertical text `margin-right`, or `margin-left` left to right) so the text before its anchor lies beyond the scroll's start, where it cannot be reached. An anchor is measured at the earliest of its element box, first character and ruby annotation boxes, so both the heading and its furigana show whole. The first section receives two base-font em of clearance along the reading axis; a clip path excludes preceding chapter content while retaining that lead. Later sections in the same chapter receive no added clearance. The scrollbar spans only the chapter, and its length does not change while reading it. A section still rendering where the chapter begins or ends stays collapsed until it is rendered, and a section's resize applies the clips again, keeping the text in view in place by the part of each section shown. `advancePage()` and `retreatPage()` scroll like continuous view, except at the chapter's end (or start), where they show the next chapter from its start (or the previous one from its end). Restores, contents jumps, reflows, and changes of view mode show the chapter holding their point, and a point with no text before it in its chapter shows the chapter from its start. A point with only blank space before a chapter's start, as a section's own start before its first block, is held by that chapter rather than the one before it. The reading point, footer, and current entry are found only within the shown chapter, and the book's start and end are the first chapter's start and the last chapter's end. Switching between continuous and semi-continuous view keeps the rendition and its layout.

The Reader shell attaches key/wheel listeners to each displayed section document and releases those of documents no longer shown when the next section arrives, so long sessions do not retain old section DOMs. On unmount, Back, catalog switch, or failure, the adapter aborts the protocol fetch, destroys its book and view with their listeners, revokes the blob URLs made for the book's files, and clears its host. A section still loading is released as it arrives, so an old iframe cannot remain in the Reader. The production CSP permits `blob:` only for renderer images, styles and fonts and for word audio (`media-src blob:`), with `font-src 'self' data: blob: komori-font: http://komori-font.localhost` for embedded and managed Reader fonts; `connect-src` remains restricted to the Komori content and font protocols (the phone fetches each Reader font file once and gives the book's sections a blob URL of it, as Android's WebView neither caches Komori's responses nor shares them between sections and copies each through the app's small Java heap; once the sections show a new font pair, the blob URLs of files it does not name are revoked), and `object-src 'none'` blocks plugin content in EPUB documents. There is no asset-protocol allowance. `scripts/check-csp.mjs` in `validate:task` requires those directives, each directive at most once and each with exactly its expected sources, and rejects wildcards, `unsafe-eval`, broad schemes, and added script sources.

Native EPUB package inspection lives outside the Library catalog service. Its cover resolver ranks evidence rather than selecting an arbitrary image: EPUB 3 `cover-image`, EPUB 2 cover metadata, package guide cover references, then exact cover-named manifest items. Only a book with none of these falls back to its first spine page, and only when that page is a picture alone (an image and at most 80 characters of text), as Kindle Create books have. A candidate may resolve directly to sniffed raster bytes or through an XHTML/HTML/SVG wrapper image. Archive paths are normalized within the package, percent-decoded with a raw fallback, and matched case-insensitively only after an exact lookup. Native EPUB code (package, structure check, cover, text counts and the thumbnail DLL) finds entries through one name table per opened archive, which holds both the zip crate's name and, as the Reader reads it, the raw name as UTF-8, so a book zipped with UTF-8 names but without the UTF-8 flag (read as code page 437 by the zip crate) keeps its package, chapters and cover; a later duplicate name replaces an earlier one. Independent explicit candidates are tried in order so a malformed declaration does not mask another valid declaration. One cover search is bounded: each target is tried once (by href, and by archive entry when different hrefs name one), only the first 8 candidates of each kind of evidence and the first 16 distinct images of a cover page are tried, an entry whose first 16 bytes are no image is read only up to the 2 MiB document limit (and not at all where only an image will do), and the whole search decompresses at most 64 MiB, every byte read counted whether the read succeeds or fails. XML/document reads are bounded at 2 MiB and cover images at 32 MiB; cached raster payloads stay within 4 MiB, a larger cover file being re-encoded as a JPEG of at most 2400×3600 px under the image decode limits (a cover given as a `data:` URI is not re-encoded: over 4 MiB decoded, it is refused); raw SVG documents are not passed to the frontend.

Conceptual boundary:

```text
Reader UI
  ↓
Komori Reader/Renderer service
  ↓
Renderer adapter interface
  ↓
Renderer adapter
```

The Reader sidebar's Contents section shows the actual EPUB navigation labels and hierarchy, or an honest empty state when the book has no usable navigation document. Authored hrefs are resolved relative to the navigation document inside the adapter and kept in an adapter-owned map keyed by session-local entry IDs; entries without an href or with external links are shown as non-navigable labels. An entry without a label, such as a part titled with an ideographic space, shows its own entries in its place. An EPUB 3 book's navigation document lists its contents; when that document is missing or unreadable, leads nowhere in the book, or names a file the book cannot open (as an editor's unfinished placeholder does), and the book's EPUB 2 NCX leads to more places in the book, the NCX lists the contents, its hrefs resolved relative to the NCX. Only spine documents can be shown. A converter such as Calibre can drop a book's own cover page from the spine, add its own cover page there, and leave the contents pointing at the dropped page. An entry whose document is outside the spine therefore opens the declared cover page (the EPUB 3 `cover` landmark, else the EPUB 2 guide `cover` reference) when that page is in the spine and the entry's document shows one image and no readable text. Any other entry outside the spine is a non-navigable label. A resolved cover entry takes part in chapters and current-entry marking like any spine destination. Selecting an entry displays its section and, for a fragment, the rendered anchor's own position so vertical books land on the heading rather than the section start. The anchor is measured from its first character; when it has no text, such as a heading holding only an image or an empty element, a continuous view measures its rendered element box and the paged views the point at the anchor's start. A jump whose section or anchor cannot be found shows a path-safe message asking for another chapter; a completion from a previous book is ignored. Contents navigation is disabled while a turn or reflow is pending; entries use `aria-disabled` rather than `disabled`, so the chosen entry keeps focus during the jump. The entry of the chapter being read is marked with `aria-current="location"` and the existing current-entry style. It follows the book progress (see Book progress) as pages turn and once a book opens or resumes. A successful jump marks the chosen entry immediately, even before the count, and it stays marked until the next settled turn. Nothing is marked for text before the first destination, or in a book without usable contents. When the sidebar shows the contents, the marked entry is scrolled to the middle of the list, without taking focus; the tree does not expand to it. After a successful jump, the shell moves focus to the Reader content region (`#reader-main`) so page-turn keys work immediately, unless the reader has already moved focus elsewhere; a floating sidebar then hides unless the pointer is over it, and always in the compact layout. A failed jump leaves focus on the entry. The reading area has no focus ring; the sidebar precedes it in the document, so Shift+Tab returns to the contents tree.

The sidebar's sun button ("Reader appearance", `aria-pressed`) opens the in-reader Appearance panel in place of the contents, the book's card, the tool tiles and the progress card, until the back arrow or a second press returns to them. Focus then returns to the sun. The panel has no introduction or explanatory hints (only live status and errors). Each section is a small muted title over a rounded box of rows, each setting's name on the left and its control on the right: Theme (see Reader themes), Background image (an Image row with Choose/Replace and Remove, Blur background and its level), Typography (Book's formatting, Western font and weight, Asian font and weight, Font size, Line height, Paragraph indentation, Letter spacing, Word spacing), Page flow (View mode's four choices at full width, then Writing mode, Pages (Single/Double, paginated horizontal only), Text orientation, Paragraph margin, Page margin, Maximum text width, Reader max height, Wheel step, the VN steppers in VN, and Chapter wheel threshold in Paginated and Semi-continuous view), Reader footer, Text behavior (Text justification, Pretty text wrap, Hide furigana, Hide furigana style) and Images (Blur image, Blur mode). A control that cannot change what is shown is hidden until it can: Text orientation in vertical writing mode only, the fonts, Line height, Paragraph indentation, Letter spacing, Word spacing, Paragraph margin and Text justification while Book's formatting is on, Wheel step in Continuous and Semi-continuous only, Hide furigana style while Hide furigana is on, Blur mode while Blur image is on, Blur background while an image is chosen, and its level while it is on. Switches are the shared switch rows (`role="switch"` with `aria-checked`). When the sidebar's content is at most 300 CSS px wide, each control drops under its name.

The Reader fills the window, with no top or bottom bar; its heading ("Komori Reader") is visually hidden. The reading area covers the window and keeps `--reader-pill-space` (3.5rem) free above and below the book's pages, so the centered footer pill never covers text. The reading area takes the Reader theme's page, text, and footer colors (`--reader-page`, `--reader-ink`, `--reader-footer-text`, set on it by the Reader) in both application themes, and keeps a light color scheme even in dark Reader themes, so the book's iframe stays transparent over one continuous page (see Reader themes). Only the sidebar follows the application theme. The sidebar's top bar holds round buttons only: the back arrow ("Back to library" to the Library, or "Back to reader controls" inside a panel) on the left, the sun (Reader appearance) and the pin on the right; the panel's name is visually hidden. Below the book's card and tool tiles, which show only with the contents, the contents mark every entry before the current one in flattened reading order as read (`data-progress="read"`) and the current one as `current`; a card along the bottom shows the current chapter's label and whole read percentage (`Chapter N% read`) and the book's position with the `Book progress` bar, once the book is counted. The application's light/dark theme is chosen in Settings, not in the Reader.

The sidebar is floating by default: the inset rounded card over the book, `clamp(410px, 28vw, 490px)` wide (`clamp(380px, 38vw, 440px)` below 1200px). It starts hidden whenever the Reader opens, so a book opens immersed even with the pointer in the middle of the window, and hides when the pointer leaves it, when Escape is pressed (focus then moves to the reading area), when a page is turned from the book while neither the pointer nor focus is in it, and when focus moves on to the book. An 18px strip along the window's left edge shows it on hover or tap, and keyboard focus entering it shows it. The pin ("Pin reader sidebar" / "Unpin reader sidebar", `aria-pressed`) keeps the same bounded card visible and moves the reading area beside it. At `1080px` and below there is no room to read beside it: a saved pin is set aside, the sidebar floats and hides as an unpinned one does, and the Pin button is not shown; wider again, the saved pin docks it. The choice is saved as `readerSidebarPinned`, so the Reader opens as it was left.

The adapter observes its host's size itself. When a window resize or the Reader's own layout, such as a pin or unpin, changes it, the adapter waits 150 ms for the size to settle, lays the pages out again at the new size, and shows the page holding the first character of the last settled page, like a presentation change, then publishes the new position. That point is kept from before the change, since the view already shows other text at the new size, and a presentation change made before the size settles keeps it too. Consecutive size changes keep the same point until the next turn or jump, so resizing back and forth returns to the same page, in paginated and continuous views alike. Only that reflow publishes while it is due: a scroll that settles before it publishes nothing.

## Reading position

The contract's `ReaderLocator` is `{ spineIndex, sectionKey?, progress }`: the spine position, an FNV-1a fingerprint of that section's href, and the fraction of the section's text characters before the first displayed character. Text progress is independent of window size, fonts, and pagination, and contains no path or CFI. `mount` takes an optional `ReaderPositionBinding` whose `initial` promise supplies the saved locator. `onLocationChanged` is called after a page turn, contents jump, presentation change, host-size reflow (including after a window resize), or continuous scroll has settled. Initial display does not publish.

On mount, the adapter restores a locator only when its spine item exists and, when the locator has one, its fingerprint matches. It displays that section and then the page containing the saved character. Otherwise, or if display fails, it quietly opens the authored start. The page is found from the box of the target character, or of the element after the point where there is none, such as a contents anchor that is a heading holding only an image; the strip then moves once, by whole pages, however long the section. Contents fragment jumps and reflows find their page the same way. Every element transitions all its properties by default, so the application's reduced-motion rule makes transitions instant (0 s) rather than 1 ms: any positive duration would apply a section's size a frame late.

In continuous view, the reading point is the first character, or image, at least half inside the reading area, found from layout across the displayed sections in reading order, and the page end is the point just after the last one. A section's top-level blocks and a text node's characters follow each other along the reading order, so the search starts at the section's first block that reaches the reading area, found by halving, and finds the first and last characters of a text node partly in view by halving too: a scroll stop deep in a long section, or in a paragraph that is one long text node, takes a few hundred measurements rather than one for each character before it. The page start of a paginated page with no text of its own is found the same way. After scrolling has stayed still for 250 ms, the point publishes like a turn's, ending a jumped entry's marking and the kept reflow point, unless it is the point already published, as when the adapter keeps the text in place. A window or host resize that starts within those 250 ms of a scroll by the reader (wheel, keys, autoscroll or the scrollbar) publishes that scroll's point first, so the reflow keeps it rather than the point settled before the scroll; the Reader's own scrolls, as while a book opens, keep the point they are placing. The book's start and end are shown when the first linear section's start, or the last one's end, is in view. Contents jumps, restores, and reflows scroll their point to the start of the reading area, and again once the sections around it are laid out. A locator's text fraction is found again at the earliest place with that much text before it. Where only collapsible whitespace (spaces, tabs, line breaks) or markup lies there, as between blocks, the point is the next image (`img`, `svg`, `image`, or `video`) or character in reading order, so an image found again from its fraction, such as a heading holding only an image or an illustration after a section's last paragraph, is that image rather than the text after it. An image directly followed by a character, as in running text, has that character's fraction and yields to it. When the first visible text starts just after an image but has the same text count as the image, the adapter saves a small affinity within the fraction, then restores the text after the image; an image that is at least half in view keeps its exact fraction and restores to the image. A point in collapsed whitespace that remains, such as a reflow's kept point, is measured at the next element, in both views.

`src/features/reader/readingPosition.ts` owns locator validation, the catalog-ID-bound `readerPositionStore` over the two native commands, and `ReaderPositionSaver`. `ReaderPage` creates the store alongside the renderer factory for the selected catalog ID. `useReaderRenderer` creates one saver per mount. A position is written promptly, later writes are throttled to one per second with the latest position winning, writes run in order, and duplicates of a saved position are skipped. A position stays pending until its write succeeds: the store rethrows native failures, and the next update or flush retries the position (no retry timer), even when it repeats. Disposal on Back, book switch, or unmount flushes a pending position to the same catalog ID and ignores later locations. A failed or unreadable load opens at the authored start and holds every place and progress save, so the place that could not be read is never overwritten. A notice at the top of the Reader says the saved place could not be read, with Try again: a read that succeeds shows the saved place, kept as a sync's place is, or, when nothing is stored, simply ends the hold; a read that fails again keeps the notice and the hold. Opening the book again reads it again too. Native window closing flushes these savers, and the appearance saver, which keeps a failed choice pending the same way, before hiding to tray or quitting; a flush that reports unsaved work is logged without details and the window closes anyway; hiding keeps the current Reader mounted and showing it again keeps its place. Before either flush, a continuous scroll that has not settled yet publishes where it stopped (`settlePosition`), a continuous page turn that has scrolled but not settled included, unless another navigation or a reflow is under way, so a close right after scrolling saves the place shown. A book reopened at a saved position keeps that position, and its book progress, as saved until the reader moves (a turn, scroll, scrollbar, contents, bookmark, search, image or slider jump, or a location in another section, as a link in the book leads to): a reflow, or the same place laid out on another screen, saves nothing, so a synced PC or phone does not take opening a book for reading it. A place a sync brought (`goToPosition`) is kept the same way. A book opened for the first time saves where it opens, as before.

## Reader presentation

VN is the fourth saved Reader view (`readerViewMode: "vn"`). Reader Appearance >
Page flow uses a compact two-column view choice and exposes `readerVnParagraphs`
(1–20 whole paragraphs, default 1) and `readerVnTextSpeed` (0–200 graphemes/second,
default 40; 0 is instant). Native/frontend loads validate each independently;
invalid setters/saves preserve prior preferences. Count and speed survive view,
book and application changes through the existing appearance record and backups.

The EPUB adapter reuses its continuous layout and bounded-section clipping for VN.
`vnGroups.ts` identifies authored paragraph blocks (`p`, list items, leaf containers,
and indivisible tables/preformatted blocks), retaining ruby and inline glyph images;
an element whose text is hidden (`hiddenText.ts`) is never a block.
Headings and authored chapter anchors restart grouping: at the block holding an anchor, or at
the first block inside or after it, so an anchor that wraps its chapter or stands empty
between paragraphs counts, and an ID in any script is matched decoded. Images, image-only blocks and
whole figures (with their captions) always form a group of their own, so a group shows
either text or an image, never both.
Groups never cross a linear spine section. Image-only sections appear whole.
Bare mixed container text or more than 20,000 blocks in a section uses a whole-section
fallback with an honest notice; derived navigation is capped at 100,000 groups: past the cap each further section shows
whole, with the same notice, rather than the book being refused.
Fixed-layout books keep their original pages and show a VN-unavailable notice.
The paragraph count is an upper bound when a section/chapter ends sooner.

VN shows only the group containing the reading point. The group spans its first
block's text, ruby and images through its last block's, so furigana before its first
line show and blank paragraphs, margins or the next group's ruby never do; every other
section collapses. A group shorter than the reading area is centered along the reading
order (vertically in horizontal text, horizontally in vertical text) by a lead before
its clipped section, with a clip path hiding what the lead would bring back into view;
the clipped-start measurements already account for both. A clipped section's view never
scrolls itself: a selection handle dragged past the clip would scroll it to text outside
the group, so a scroll there returns it to its start, and a selection reaching past the
group's first or last block is cut back to the group (keeping the end being dragged as its
focus), or cleared when none of it is in the group; a new group shown checks the
selection the same way, so one made in the group before goes with it. A group narrower than the
reading area is also centered across the reading order (horizontally in horizontal
text, vertically in vertical text): its section moves by the distance from the middle
of the group's text, ruby and images to the area's middle, measured from where the
section starts before any move. Its lines keep their authored alignment to one another,
so a group as wide as the area stays in place. The host box is sized and centered by
Maximum text width and Reader max height. Any reflow (including a max
width/height change, which first refits images to the new area) measures the group
again. Long groups start at the area's start and scroll along the
chosen writing axis before arrows/wheel/autoscroll cross to the neighbouring group;
backward crossings show the previous group's end. Contents, search, bookmarks,
notes, images, resume, count changes and resize/reflow use the existing kept anchor
and show its group; a jump to a section's start shows the section's first group, even
when blank space comes before its first block. Whole-book and authored-chapter statistics retain their existing
text counts and jump rules; changing reveal speed or completing a reveal publishes
no reading position or extra progress. No new locator or source mutation is needed.

`vnReveal.ts` uses CSS Custom Highlight ranges to mask unrevealed text in place,
without inserting wrappers, changing the DOM text, altering layout/CFIs or delaying
images. Unicode grapheme boundaries keep surrogate pairs/combining sequences intact;
ruby text remains in its authored DOM. Hidden text (`hiddenText.ts`) and furigana the Reader
hides are never waited on; shown furigana is revealed with its text. A plain click in the book (a tap on the phone), Space, or a text selection/lookup completes the reveal without
navigation; once all of a group's text shows, a plain click or Space reads on as the
forward arrow does (a held Space does not repeat). A click that closes or opens a lookup
(Mouse click lookup with the left or double click), or follows a link, never reads on. A VN book shows a pointer
cursor, since a click always reveals or reads on. The mask is applied whenever a group's clip is (a turn,
a destination, a newly rendered section or a reflow), so a group never paints whole
before its reveal starts and the Reader's reveal state is published at once. Arrows and
Space pressed while focus stays on a control of a floating sidebar that hid as the
pointer left it go to the Reader viewport instead. Speed changes retain the
amount already revealed, as does a reflow of the same group; a new group starts a new
reveal. Hidden windows pause the timer; book/view changes and disposal remove masks
and timers. Missing Highlight support or more than 100,000 reveal graphemes displays
text immediately with honest feedback. Image-only sections never wait for a reveal.

Reader Appearance places a Background image card after Theme, with native Choose /
Replace, Remove, retry feedback, a saved Blur background switch and a Background
blur level stepper. The switch is
the independent boolean `readerBackgroundBlur`, default false; native/frontend
loads drop invalid values independently and saves/setters refuse invalid values.
`readerBackgroundBlurLevel` saves an independent whole-pixel radius from 0 through
40 (default 16), including while blur is off. Native/frontend validation drops
invalid stored levels alone and refuses invalid saves/setters. Zero keeps the
image clear. The blur is the tint's backdrop filter, not a filter on the image, so the
image keeps its size and framing with blur on or off. Neither control changes the Images card's spoiler blur. The background
applies to every
book and all Reader views/writing modes, including loading/empty/error surfaces.

`reader_background.rs` owns one `reader_background` catalog row containing a new
opaque UUID revision and normalized PNG bytes. Its no-argument native commands
`get_reader_background`, `choose_reader_background`, and `remove_reader_background`
never accept or return source paths. The native picker accepts PNG, JPEG, WebP,
GIF and BMP; native code checks signatures, reads at most 32 MiB, refuses dimensions
over 8192 px or 32 megapixels, limits decoding to 128 MiB, and fits the image within
2560 × 2560 px while retaining proportions/transparency. Animated files use their
first frame. Re-encoding removes source metadata and bounds the managed PNG to
28 MiB. Source files remain read-only and are not needed after selection.
One native change runs at a time; decoding completes before an atomic row replacement
under the catalog write lock. Cancellation/failure retains the old image. Replacement
and removal release the old blob and revoke its URL; SQLite can reuse freed pages
and the next automatic compaction after a removal can reclaim them. No extracted/staging files exist.
The image is local managed state, omitted from portable backups; restoring a backup
leaves it intact while restoring the blur preference with other appearance settings.

The main-webview read-only `komori-background` protocol accepts only an exact
UUID path without queries, rejects foreign supplied origins/referrers and non-GET
requests, and serves only the current bounded PNG with `nosniff` and `no-store`.
CSP permits only its scheme and Windows localhost origin in `img-src`; no generic
filesystem or network capability is added. `backgroundResource.ts` retains a shared
operation across panel/Reader unmounts, validates exact owned URLs, ignores stale
image error callbacks and lets failed loads retry or replace/remove the image.

`ReaderBackgroundSurface` uses an inert, noninteractive image underneath the
Reader shell, including behind the pinned sidebar card. Cover fitting fills the window; a 90% Reader
theme overlay preserves text readability, and the chosen blur level is the overlay's
backdrop filter over the image. Loading or failed images fall back to the theme. Theme changes recolor
the overlay; resource and blur changes never enter the adapter presentation queue,
alter layout, remount the book, navigate, dismiss lookup or write a reading position.
The iframe, authored book images, sidebar, footer and lookup retain their behavior.

The sidebar uses application surfaces, borders, spacing and shared controls: the
round top bar; the book's card, a 7.5 x 10.5 rem cover beside the title, author and series
name (only when the book has one, from the Library's series, without a number); four
equal floating tiles under it (Images, Bookmarks, Notes, Search, each an icon over its
name, which is also its accessible name); then the contents; and, along the bottom, a
card with the current chapter's label and read percentage over the book's
`current / total Ch. · N%` and its progress bar once the book is counted (see
`design.md`, Reader sidebar). A panel (Appearance, Images, Bookmarks, Notes, Search)
renders alone under the top bar, without the book's card, the tiles or the bottom card,
so it has the sidebar's whole height; the top bar's back arrow returns to the contents
and focus to the panel's tile (or the sun). The tiles precede the panels in the document, so
Shift+Tab from the book still reaches the last contents entry. The contents show under
a small "Chapters" label as a timeline that fills the remaining height and scrolls by
itself: one row per entry marked read, current or unread, with the title on the left
and its start (`5,250 ch.`) on the right; the full `current / total` location stays the
entry's accessible description. Appearance,
Search, Images, Notes and Bookmarks share one panel heading. Visiting a panel starts
at its heading; session filters, saved preferences, keyboard actions, pinning and
focus return keep their behavior. Theme swatches show three to a row when the sidebar
content is at most 350 CSS px wide. The sidebar clips rather than hides its overflow,
so revealing a control never scrolls the sidebar itself. Floating scrolling stays
inset inside the rounded sidebar.

The sidebar has the same bounded, rounded card dimensions when pinned or floating:
14 px insets, 86% height with a 600 px minimum/960 px maximum, fitting shorter windows.
Pinning reserves the card width plus 28 px by moving the reading area's left edge,
rather than padding its contents; all pills and lookup coordinates therefore use
that area's actual bounds. At 1080 px and below the sidebar floats over the full-width
reading area. The Reader theme/backdrop fills the window behind the card, without
a full-height application-colored strip. Visibility, saved pinning, focus and
panel navigation keep their behavior.

`hangingIndentLayout.ts` adapts the Japanese EPUB `vrtl`/`hltr` convention when
the chosen writing direction differs from the authored root class. Numeric
`h-indent-N`/`h-indent-Nem` classes (0–20) move their authored top/left padding
onto `padding-inline-start` in an owned CSS layer. Returning to the authored mode
or removing the explicit choice removes that layer, so a vertical book's em
indent does not appear as a large horizontal subchapter gap. Authored blank
paragraphs, scene breaks, margins, text/ruby, anchors and DOM/CFIs remain intact;
fixed-layout books ignore the rule with the other reflowable presentation choices.

Number-only subchapters in those hanging-indent wrappers keep their authored
spaces and negative text indent, but lose the duplicated inline padding when
the writing direction changes. Detection reads the single paragraph's text,
including publisher whitespace outside it; prose hanging indents keep their
padding. An owned attribute selects the numbered wrappers without XML-escaped
CSS combinators. The style and attribute survive section serialization and are
removed when the authored direction returns; text, elements and CFIs stay intact.

Reader Appearance's Text behavior card saves `readerTextJustification` and
`readerPrettyTextWrap` as independent native booleans, both defaulting to false
to preserve existing publisher composition. Missing or invalid stored values
fall back independently; non-boolean native saves reject without mutation and
invalid frontend setters are ignored. `ReaderPresentation` carries the optional
`textJustification` and `prettyTextWrap` choices on mount and through the existing
serialized presentation queue. False or absent restores the book's own alignment
or wrapping independently; fixed-layout pages ignore both.

`paragraphLayout.ts` applies justification (`text-align: justify` with
`text-align-last: auto`) and pretty wrapping (`text-wrap: pretty`) to reflowable
prose `p` elements in both writing modes and every reflowable view. Centered authored
headings, their descendants and image-only blocks keep their composition. One
early important CSS layer overrides publisher rules; affected inline declarations
retain their original values, order and priorities for independent restoration.
Heading/image marks are applied before these inline overrides. The XHTML style
and markers survive section serialization; cached, displayed, newly loaded and
stale late-rendered sections receive the current choices. Text, ruby annotations,
font sizes and source resources are unchanged.

Paragraph changes reflow through the existing kept reading anchor, update progress
and navigation, and dismiss active lookup and pending scans whose geometry is
stale, without remounting the book. Equal choices are no-ops. Pretty wrapping is a
browser request, not a guaranteed composition algorithm: support and results
depend on the WebView, text and writing mode, particularly vertical text. When
CSS support reports it unavailable, publisher wrapping remains and the panel
shows that limitation while retaining the saved choice.

`ReaderPresentation` carries an optional `fontPair` containing the Western/Asian
choices and the available downloaded IDs. `fontChoices.ts` generates an Asian
`@font-face` alias restricted to CJK/Hangul/kana/Bopomofo/compatibility ranges;
other characters use the Western choice. Missing glyphs/families fall through the
other choice, then system serif. Generic choices use system fallback. The included
Inter asset and curated files get owned face names. No EPUB text, ruby, sizes or
source resources are rewritten. The adapter's earlier important layer and inline
family restoration override publisher composition only on reflowable pages.
Cached, displayed and late sections receive current choices; font loads wait at
most 1.5 s before layout. Changes to choices or downloaded availability reflow at
the kept reading anchor, dismiss stale lookups and update progress/navigation in
all views and writing modes. Equal choices are no-ops, font changes never recreate
the book/rendition, and fixed-layout books ignore them. Optional adapter
Group 1/2 fields keep their ordered behavior for older saved records.

`ReaderPresentation` (`src/features/reader/renderer.ts`) is `{ fontSize, lineHeight?, fontPair?, fontFamilyGroup1?, fontFamilyGroup2?, fontWeight?, paragraphIndent?, paragraphMargin?, letterSpacing?, wordSpacing?, textJustification?, prettyTextWrap?, sideMargin?, maxWidth?, pageLayout?, maxHeight?, writingMode?, textOrientation?, hideFurigana?, furiganaStyle?, blurImage?, blurMode?, textColor?, selectionColor?, highlightColor?, viewMode?, vnParagraphs?, vnTextSpeed? }`. `fontSize` is the book's base font size in CSS pixels, from 8 to 72 px in steps of 1 px, default 16 px. `lineHeight` is a multiple of the font size, from 1 to 3 in steps of 0.05, default 1.65. `fontWeight` is the weight of the book's normal text, from 100 to 900 in steps of 100, default 400. `paragraphIndent` is the first-line indentation of the book's indented paragraphs in em of each paragraph's font size, from 0 to 20 em in steps of 0.5, default 1 em. `paragraphMargin` is the space before and after each paragraph along the text's block direction in CSS pixels, from 0 to 200 px in steps of 2 px, default 0 px. `maxWidth` limits each page’s text width in CSS pixels; `pageLayout` selects Single or Double (default). `sideMargin` is an adapter-only option; the Reader never sends it. `maxHeight` is the tallest the reading area may be in CSS pixels, from 100 to 1,000,000 px in steps of 10 px, defaulting to the monitor's height; live controls stop at the current monitor size and requested sizes fit the available area. `writingMode` is `horizontal` or `vertical`, default `horizontal`. `textOrientation` is `mixed` or `upright`, default `mixed`. `hideFurigana` and `blurImage` are booleans, default `false`. `textColor`, `selectionColor`, and `highlightColor` are `#rrggbb` colors from the Reader theme (see Reader themes); anything else is ignored. `viewMode` is `continuous`, `semi-continuous`, `paginated`, or `vn`; absent, pages turn, which is the default. The other fields are described in their own sections below. `src/features/reader/presentation.ts` owns the ranges and defaults, and the native preferences validation repeats the ranges. Each is one saved preference, so every book opens with them, and the Reader passes every current preference field. The adapter still treats an absent field as the book's own (or the automatic margins, or the full height), which only its tests use. `mount` takes the current presentation, so a book opens with it without a second layout. A change while a book opens applies once it is ready, and a change during a turn or jump applies after it; the latest presentation wins, and turns and jumps wait for the reflow. A jump or turn asked for while the adapter moves the book on its own (following a new reading-area size or pairing image pages) waits for that work to end instead of failing as if its destination were broken; one asked for during another navigation is still refused. Each styled section root records the presentation it was styled with. A section is serialized when it starts to load, so one serialized before a change can finish loading after it; the adapter styles such a section again as it loads and as it shows, before it is measured.

The Appearance panel's steppers step from the chosen value by their step and stop at their limits; none has a book or automatic value or a Reset button. Each stepper's value, between − and +, is also a text field labelled with the stepper's label, with its unit (px, em) beside it. Clicking into the field selects the value, so typing replaces it. Enter or leaving the field applies the typed number, rounded to the stepper's step and kept within its range, like a button press, and the field then shows the applied value; the stepper's own unit and a decimal comma are accepted. Escape, or an empty or non-numeric entry, returns to the current value without a change, and an Escape that cancels an entry does not also hide the floating sidebar. A hidden live region still announces each value, its unit as a word (`16 px`). Line height offers 1–3 in steps of 0.05, default 1.65.

The adapter sets the size in pixels as the font size of each section's root element, at every size including the default, so it replaces any root size the book sets itself. The book's relative sizes (em, rem, %) follow it; text the book sizes in absolute units (px, pt) does not. A chosen line height is set on the root element as an important declaration, and one injected rule has the body and every element but ruby annotations (`rt`, `rp`) inherit it, overriding the book's own line heights; each element's spacing is then the multiple of its own font size. An absent line height removes the override and restores any root line height the book set itself. `dropCaps.ts` keeps dropped capitals in step with a chosen line height: in a displayed section with horizontal text, once its fonts are in, a floated capital at the start of its paragraph (its own element or a `::first-letter`, at least 1.8 times the text's size) is sized over whole lines, as many as the book's own size comes closest to and at least two, with its top on the first line's capitals and its foot on the last line's baseline. Without a chosen line height the book's own drop capital stays. The adapter styles a section when the book loads it, before layout. It also styles the section documents the book has kept for later display, and the displayed documents. A change then measures the displayed text at once and displays the page containing the reading point in the same way as a restore. The reading point is the first character displayed before the change. Consecutive changes keep the same point until the next turn or contents jump, so they do not creep backwards, whichever of family, size, line height, weight, indentation, paragraph margin, maximum text width, page layout, and max height changes, and a jumped entry stays current. The new position then publishes like a turn, so book progress, the current entry, and page turns reflect the reflowed page.

Each font role has its own Weight select (see Reader fonts). A chosen role weight moves the book's weights by the same distance from normal (400), so available heavier faces preserve emphasis: at 700, normal text requests 700 and bold 1000. `bolder` and `lighter` keep following the text around them. Weights stop at CSS's 1–1000, and how many visible steps a book shows depends on the faces its fonts have; at 900 nothing can be heavier. The adapter reads each section's stylesheets from the archive once per book, following `@import` (within its media, ending cycles), and its style elements, keeping each font-weight and text-indent declaration's selector, `!important`, and enclosing `@media`/`@supports`. It then appends one style element after the book's own that sets the root weight, shifts the elements browsers make bold themselves (`h1`–`h6`, `th`), and repeats each of the book's weight rules, shifted, with the same selector, so the book's specificity and order still decide between them. Inline weights are shifted in place, keeping their own value to restore. At 400 the book's own weights stay as they are. An absent weight removes the style element and restores the inline weights, leaving the book untouched. A section is serialized once its rules are read, so it lays out at the chosen weight.

The Paragraph indentation stepper shows the indentation in em. It offers 0–20 em in steps of 0.5, with a default of 1 em, the usual indentation of both Japanese and English books.

The Page flow card offers Single and Double pages only in Paginated view with the
Horizontal writing mode. The saved choice remains independent of view and writing
mode and defaults to Double. Horizontal Double shows spreads from 800 CSS px
of available width; narrower areas fit one page. Single disables horizontal spreads.
Vertical text has no double pages: it uses the existing vertical pagination axis,
one column a turn, whatever the saved choice, and image pages show one a turn too. Page changes use the existing
kept-anchor reflow and lookup invalidation without replacing the book or rendition.
Fixed-layout books retain authored composition and their own spreads whatever
the choice: two pages a spread from 800 CSS px of available width, unless the book
declares `rendition:spread` none. The adapter groups the pages into spreads from
the book's start by the sides they declare (`page-spread-left`, `page-spread-right`
or `page-spread-center`, with or without the `rendition:` prefix, and
`rendition:spread-none` as the center), read left to right or right to left as the
book's progression sets. The first page is a recto: it stands alone on the
spread's second side (the right in a left-to-right book, the left in a
right-to-left one) unless it declares the first or the center, as the
cover of a Japanese fixed-layout book often declares the center. A page that declares the second
side stands alone there, one that declares the center stands alone in the middle,
and any other page shares its spread with the next unless that one starts a
spread itself. Showing a page (opening the book, a contents entry, a resize)
shows its whole spread, and a turn shows the next or previous spread, with no
scrolling. A page outside the reading order shows alone in the middle. Each page is
scaled to fit its share of the reading area; a spread's pages are set
against the spine, the left page's spare width before it and the right page's
after it, a page alone in the middle or a single page is centered, and every page is
centered vertically.

Maximum text width limits each page's physical
text width, including vertical text, and centers a capped reading host. Paginated
horizontal Double allows two requested page widths; other modes use one. Requested
widths fit the available area after sidebar and window changes. Horizontal Double
falls back to one capped page below the 800 px spread threshold, including narrow
requested widths; container growth restores the spread when it fits. Reflowable pages
keep the Page margin on their left and right (the column gap holds two, at most a
quarter of a page each), and a capped host is each page's width plus its two margins.
Covers/illustrations retain proportions and center within their own page. Continuous
views keep their existing manager, scroll direction and chapter behavior.

The Page margin stepper follows Paragraph margin in the Page flow grid. It offers
0–400 px in steps of 4, default 40 px, saved as `readerPageMargin` and passed to the
renderer as `sideMargin`. Horizontal pages take it from the gap between columns; vertical
sections and continuous horizontal text pad their body's left and right by it (at most
a quarter of the view's width), and a continuous vertical book insets its reading area
by it. A change reflows in place to the kept reading point. Fixed-layout books ignore
it. The legacy `readerSideMargin`, saved before Maximum text width, still only migrates
to a text width.

Maximum width and Reader max height store integer CSS pixels from 100 through
1,000,000 in steps of 10. A new install defaults them to the monitor Komori opens on
(`get_reader_monitor_size`, rounded up to a 10 px step), or 4000 when it cannot be
read; a saved value always wins. The durable bound permits values
from larger monitors to remain valid on smaller ones. Native
`get_reader_monitor_size` reports only the containing monitor's width and height
in logical/CSS pixels (physical size divided by scale). Controls refresh on move,
resize and scale changes, rounding the monitor limit up to a 10 px step so it can
be filled. When the monitor cannot be read, the steppers accept up to 1,000,000; fitting still works.
The host centers a shorter height inside the existing footer clearance. Stepping
height down from beyond the area's height jumps just below its current height, and
stepping width down from beyond the width each page's text takes (the renderer's
`readingTextWidth`: the reading area over its pages, less their margins) jumps just below that;
a typed value applies directly and supersedes a pending measured step.

Appearance records without maximum width convert a valid older
`readerSideMargin` to `roundTo10(1200 - 2 * margin)` CSS px (1120 for the old
40 px default). This stable conversion does not vary with the monitor at restart;
explicit width takes precedence, and an invalid explicit width uses the default.
Subsequent frontend saves omit the retired margin. Native loading retains it only
when no width field exists, for frontend migration and older backups. Invalid
width/height fields drop independently; invalid native saves reject the record
without mutation. Single/Double accepts only the two saved IDs. Other preferences
and reading locators remain unchanged.

The Writing mode choice offers the Horizontal, the default, and Vertical. The chosen mode applies to every reflowable section of every book: the adapter sets it on the section's root as an important declaration, where the section's axis is read, and one style element has the body and every element in it inherit it, replacing the modes the book sets, declared in its package or set only in its CSS. Its rules are important declarations in a cascade layer, which outrank the book's own however specific, so a book that forces its body vertical (`html.vrtl body { writing-mode: vertical-rl !important }`) still reads horizontally, page by page, in Horizontal. An absent mode removes both and restores any root mode set inline before, such as a declared one. Pages follow the displayed mode: Horizontal reads and turns left to right (Right advances), in Single or Double pages as chosen, and Vertical right to left (Left advances), paging by height one column at a time. The adapter gives the view that page direction instead of the book's own progression; without it a right-to-left Japanese book shown horizontally would run its text right to left. A paginated section whose body runs right to left, as its own `dir="rtl"` on the root or on the body alone makes it, has its columns run right to left whatever the progression, so it reads and turns right to left (Left advances) from its first page in Horizontal or in a horizontal book's own mode: as each section is laid out, the adapter takes the progression from the section body's own direction and gives the root the body's direction (the root scrolls the columns, and one running the other way would leave every page after the first out of reach); the next section without its own direction returns to the mode's progression. Vertical reads such a section's root and body from the top (`direction: ltr`), since lines and pages that run upwards cannot be paged; the elements inside keep their own direction. A section's axis is taken as it is laid out first, so a change of mode styles the loaded sections, lets go of those shown, displays the section of the kept reading point again, and then shows the page holding that point like any reflow. In continuous view, the reading area's side inset (present only while the book scrolls vertical text horizontally) and the scroll axis are set for the new mode and the reading area is measured again before the section is shown, so the new sections span the reading area as when the book opens in that mode rather than keeping the old mode's width. Fixed-layout books ignore a chosen mode.

The Text orientation choice, below Writing mode, offers the Mixed, the default, and Upright. Mixed lays Latin letters and digits sideways in vertical text, and Upright stands every character upright. A chosen orientation applies to every reflowable section of every book: one style element sets it as important on the root, the body, and every element in it, replacing the orientations the book sets, including upright or sideways runs its CSS sets; an absent orientation removes it. It only affects vertical text, so horizontal sections, including a vertical book shown Horizontal, lay out as before. The book's own `text-combine-upright` runs (tate-chū-yoko) stay combined. The axis is unchanged, so a change reflows in place to the page holding the kept reading point, like a size change. Fixed-layout books ignore a chosen orientation.

Hide furigana remains off by default. When on, Text behavior shows a Hide furigana
style dropdown: Hide, Faint, On click and On hover or click. The
appearance record stores `readerFuriganaStyle` as `hide` (legacy/default),
`partial`, `toggle` or `full`, independently of `readerHideFurigana`. Native and
frontend loads discard missing/invalid styles independently; invalid native
saves preserve the record and invalid frontend setters do nothing. Existing saved
hide switches keep their behavior. Turning the switch off preserves its style;
backups and restores include the style with appearance, and older backups use Hide.

Hide removes `rt`/`rp` from layout with `display: none`. Faint keeps readings at
35% opacity, revealing them on hover, keyboard focus or click. On click reserves
their space but hides them until clicking or pressing Enter/Space on their ruby
base, with another activation hiding them again; a ruby inside a link or button,
whose click follows it, shows instead on hover or while the link has keyboard
focus. On hover or click reserves their space and
reveals on hover/focus or activation; an activated Faint or On hover or click reading stays
revealed for that book session. Enabled styles hide fallback parentheses. Off
restores the authored presentation. Fixed-layout books ignore every style.

`src/features/reader/furigana.ts` owns per-ruby reveal state, keyed by section and
occurrence, inside the EPUB adapter. Loaded section documents and displayed
iframes receive the same style and reveal state; revisiting/re-rendering keeps
reveals until the book closes, without persisting them. Interactive ruby bases
have accessible button semantics; original attributes return on Off/Hide.
Ordinary reveals consume only their click/key, so they cannot also trigger lookup,
notes or VN advancement. Text selection, modified lookup gestures and authored
links retain their actions; ruby inside links/controls does not become a button.
Listeners are released for discarded documents and on disposal. Changing between
Off and the space-preserving styles, or revealing an individual reading, does not
reflow, navigate or publish progress. Entering/leaving enabled Hide reflows to the
kept reading point. Base text and annotations stay in the DOM, so counts,
chapters, search, selections and saved positions still exclude annotation text.
Source EPUBs are never modified and no new readings are generated.

The Images section follows Text behavior. Blur image defaults off. Blur mode offers All (legacy/default) and
After contents, saved independently as allowlisted `readerBlurMode` values `all` and
`after-toc`. Native/frontend loads drop invalid or missing modes independently;
invalid setters are ignored and native saves leave the stored record unchanged.
The choice remains saved when blur is off.

All affects every raster image, video and outer SVG in reflowable book content.
After contents leaves images through the authored contents page clear. The adapter
requires usable navigable contents, then resolves the EPUB 3 ToC landmark, EPUB 2
guide ToC reference, or in-spine EPUB 3 navigation document, in that order. Only
linear spine destinations qualify; labels and filenames are never guessed. A
fragment uses the end of its containing nav/doc-toc or target element within the
section; an absent or unresolved fragment uses that section's end. Without an
identified page, All applies and the panel explains the fallback. Fixed-layout
books retain unblurred images and the panel explains that exception. The adapter's
`getImageBlurBoundary()` exposes only available/unavailable/fixed-layout status.

Affected images act as focusable reveal toggles: a primary unmodified click, Enter
or Space reveals or reblurs one occurrence, with a stable accessible name,
`aria-pressed` state, action hint and inset keyboard focus indicator. Pointer reveals have no added outline; the keyboard indicator uses the system highlight color inside the image box. These actions consume book
links/lookup activation on the image while blurring is enabled; modified clicks
and surrounding text keep their existing behavior. A video is a reveal toggle only while
blurred: once revealed it has its own attributes back and takes its clicks and keys, so it
plays; a click never blurs it again. Each occurrence uses its spine
index and media ordinal, so repeated resources reveal independently. Adapter-owned
reveals survive turns, contents/bookmark/search/image jumps, resize, font and view/
writing-mode changes, and blur off/on or scope changes during the same open-book
session. They reset on disposal, book change or restart and are never persisted.
Listeners leave discarded documents and are removed on disposal. Original image
accessibility attributes return when it leaves the blur scope or blur is disabled.

One early important CSS layer applies a 20 px filter only to affected unrevealed
media, with outer SVGs blurred once. Cached sections are styled before serialization;
displayed and late-rendered sections are refreshed from the current session state.
Blur/scope/reveal changes alter no layout, scroll, progress or saved position and
never navigate or remount. Gallery thumbnails and the viewer remain clear.

Every image alone on its line is centered along the inline axis in every reflowable section of every book, horizontally in horizontal text and vertically in vertical text, with no setting. The adapter marks a section from its markup when the book loads it, before layout, in displayed and kept documents alike. A block (such as `p`, `div`, `section`, or `body`) whose only content is images, however they are wrapped, such as `<p><span><img></span></p>`, centers its lines with no first-line indentation, and those images take auto inline margins, which center the ones the book displays as blocks. An image directly between blocks, with only whitespace or line breaks beside it, takes auto inline margins too. Images in running text or ruby stay inline, and images in headings are left to heading centering. `img` and outer `svg` elements count as images. One style element, added only to a section with such images, holds the important rules. Character sizing, illustration gaps and horizontal image-only page fitting follow Reader images. The marks change no text, so book progress, chapters, and saved positions are unchanged. Fixed-layout books are not marked.

Every chapter heading, text or image, is centered along the inline axis in every reflowable section of every book, with no setting, instead of where the book's CSS places it (Japanese books usually indent a heading a few em from the line's start through a wrapping `div`). A link in the book to another place in it jumps there as a contents entry does (`followInBook`, which takes it to `goToDestination`); with the Reader's handler (`setLinkHandler`), the Reader runs it through `goToLink` as one of its own jumps: refused during another navigation, it moves the kept place, does not count as reading, and a presentation chosen meanwhile applies after it, so a book's own contents page works in the chapter-at-a-time and VN views, which show the chapter the place is in. A chapter heading is the block that a contents entry's anchor begins, with no text before the anchor in it: the anchor element itself when it is a block or `h1`–`h6`, the heading right after an empty anchor such as `<a id="toc-1"/>`, or otherwise the anchor's nearest block. An empty block anchor (`<h4 id="toc"></h4>`, `<p id="toc"><br/></p>`) marks the block after it only when that block's text reads as the entry's label: contents labels and text are compared after NFKC with whitespace and ruby readings removed, either containing the other. An entry that opens a section without an anchor, or whose anchor is the `body`, marks the section's first `h1`–`h6` with content (passing over calibre's empty `<h1>`) when no text comes before it, or, without one, the block of the section's first text when that reads as the entry's label (`<p>あとがき</p>`). A block with no text or image, or with more than 100 characters, is not a heading, and headings no contents entry begins, such as a right-aligned signature, keep the book's placement.

Section breaks between a chapter's parts are centered the same way, in every section whether or not a contents entry begins in it: a block of at most 64 characters, outside tables and lists and holding no other block, image or link, whose text without readings is only a row of up to nine symbols (`◇`, `＊＊＊`, `◆◇◆`, `※`, `†`), or only a section number (`7`, `７`, `001`, `三`, `Ⅱ`, `IV`, `第2節`, up to two decorating marks either side such as `－３－` or `《２》`) that is an `h1`–`h6` or has nothing but blank blocks or a heading before it in its parent. A number after text, such as a countdown line, a reply number `＞＞８` or a colophon code, and a contents link or table cell keep the book's placement. Ideographic spaces at either end of a text heading's single line (`　　　　　７`) do not collapse, so its first-line indentation becomes the spaces after it less those before it (`--komori-heading-lead`), centering its text. The adapter knows the contents before any section loads and marks each section from its markup when the book loads it, before layout, so displayed and kept documents carry the marks. The heading and every block around it that holds nothing else get one important style that outranks the book's rules: centered lines (`text-align: center`, `text-align-last: auto`), no `text-indent`, and auto inline margins with no inline padding, so a wrapper's start margin and a hanging indentation do not push it off center while a heading narrower than its line is centered too; its images take auto inline margins. Only the actual text-title block takes a 1.1 layout scale; wrappers are not scaled again, so publisher font sizes and the title/subtitle hierarchy remain relative. Image titles are not enlarged. Weight stays the book's; image-heading gaps follow Reader images. The style is not read back as the book's own indentation, and presentation changes retain the existing reading anchor.

A chapter-name image often draws its title on one side of a larger blank image, such as a vertical title at the top of a page-tall strip. For each heading `img`, the adapter reads the image file from the archive while the section loads, finds the content's bounds against the background shared by its four corners (within 32 per channel, transparent pixels counting as background, measured at up to 1024 px on the long side), and keeps the share of the image by which the content is off center, horizontally and vertically, as custom properties on the image. Along the inline axis only, horizontally in horizontal text and vertically in vertical text (a section root in vertical text is marked `data-komori-vertical`), the heading style translates the image by that share of its own size and clips away the blank part moved past its edge, so the drawn title sits centered where the box already is. Translation and clipping change no layout, so pages, progress, and positions are unchanged. An image with corners of different colors, no content, content less than 1% off center, or that cannot be read or decoded keeps its content where it is. Each image file is measured once per open book.

The Paragraph margin stepper leads the Page flow grid, before Maximum text width. It offers 0–200 px in steps of 2, default 0 px. The margin applies to every reflowable section of every book: one style element sets `margin-block-start` and `margin-block-end` on every `p` as important declarations, so it lies above and below paragraphs in horizontal text and to their right and left in vertical text, and adjacent paragraphs are that far apart. Headings and other blocks keep the book's own spacing. An absent margin removes the style element. The axis is unchanged, so a change reflows in place to the page holding the kept reading point, like a size change. Fixed-layout books ignore it.

Book's formatting, the Typography box's first row, is a switch saved as `readerBookFormatting` (default off; a missing or non-boolean value reads as off). While it is on, the Reader passes `undefined` for the fonts and font pair, Western weight, line height, paragraph indentation, paragraph margin, letter and word spacing, and false for justification, so every book keeps its own fonts, line height, weight, indentation, paragraph spacing, letter and word spacing and alignment; font size, margins, maximum width and height, theme colors, background, view mode and writing mode stay Komori's. The rows it takes over are hidden, and their chosen values stay saved, so turning it off restores them. No notice says the Asian font was replaced while it is on. It reflows in place like any other presentation change.

Letter spacing and Word spacing steppers follow Paragraph indentation in the Typography grid. They offer −10–60 px and −20–120 px in whole pixels, default 0 px, saved as `readerLetterSpacing` and `readerWordSpacing` and passed to the renderer as `letterSpacing` and `wordSpacing`. 0 keeps the book's own spacing; any other value applies to every reflowable section of every book through one style element first in the head, whose important declarations in a cascade layer (`@layer komori-text-spacing`) replace the book's own spacing on the body and every element in either writing mode. Ruby annotations (`rt`, `rp`) keep normal spacing beside their base, and combined upright text (tate-chu-yoko) ignores spacing as CSS requires. Word spacing changes only spaces between words, so it leaves Japanese text unchanged. The axis is unchanged, so a change reflows in place to the page holding the kept reading point in every view, like a size change; returning both to 0 removes the style element. Fixed-layout books ignore them.

The Wheel step stepper follows Reader max height in the Page flow grid. It sets how far one mouse wheel step scrolls a continuous book, 10–2000 px in steps of 10, default 100 px, a browser's own step. It is saved as `readerWheelStep`; it is an input preference rather than part of `ReaderPresentation`.

The View mode choice offers Continuous, Semi-continuous, Paginated and VN above Writing mode (VN is described above). Paginated, the default, turns pages as described above, for every reflowable book whatever `rendition:flow` its package declares; fixed-layout books keep their own layout. A change keeps the reading point: paginated view shows the page holding it, and continuous and semi-continuous view scroll it to the start of the reading area. A view takes its size from the host as it is made, so the adapter sets the host's inset for the new view before rendering the book again; paginated pages after a continuous vertical book are then as wide as the host rather than as the inset reading area, which would hide their last lines. Semi-continuous view takes margins like continuous view. In continuous view, horizontal text takes the margin as each section body's left and right padding, as on a page; without one, it is padded by a twelfth of the width. Vertical text scrolls horizontally, so its margin is the reading area's own left and right inset, where the text scrolls in and out: the adapter sets `--reader-side-inset` on its host, which the Reader's stylesheet applies as padding of at most a quarter of the width. Without a margin, it is inset by 20 px, as a vertical page's sides are.

A chosen indentation changes how far the paragraphs the book indents are indented; the book still decides which ones. Every positive indentation the book sets becomes the chosen one: the adapter repeats each of the book's text-indent rules, in order, in one style element after the book's own, with the same selector, so the book's specificity and order still decide between them. Zero, negative (hanging), and relative values such as `inherit` are repeated unchanged. Japanese books usually indent a paragraph by beginning it with an ideographic space (U+3000) rather than with CSS. A `p` whose readable text (without ruby annotations) begins with one is marked, and an important rule sets its text-indent to the chosen indentation less 1 em, so the space and the text-indent together make the chosen indentation; at 0 the space hangs outside the line. Only the first space counts, and a paragraph within a selector the book gives a hanging indentation is not marked. Paragraphs that begin with dialogue brackets, and other unindented paragraphs, stay unindented, and a book that indents nothing is unchanged. Positive inline indentation is replaced in place, keeping its own value to restore. The text itself never changes. An absent indentation removes the style element and the marks and restores inline indentation.

## Reader themes

The Reader theme colors the book surface and the Reader's own surfaces; the rest of the application keeps its own application theme. The sidebar takes the Reader theme's Background and Text as a theme's page and text, and its Text as the accent and logo too, so nothing in it keeps the application theme's colors (`readerPanelTokens`): its panel lifts a little from the page (toward white on a light one, toward the text on a dark one), the derived tokens keep AA contrast as any application theme's do, and it has the light or dark shadows, popup shadow and `color-scheme` of its page. The tokens the style sheets derive from the accent at the root (`--accent-strong`, `--accent-hover`, `--surface-selected`, `--border-accent`, `--text-selection`, `--focus-ring`) are set from it as well, since a custom property computed at the root does not follow an override below it. Filled buttons (`.button--primary`, `.button--danger`) take `--button-fill`, `--button-fill-hover`, `--button-fill-text` and `--button-fill-shadow` where a scope sets them, else the accent's action color: the Reader's are its text mixed 20% (28% on hover; 12% and 18% on a light page) into the panel, with the text, kept readable on both, as their label and no glow, since a fill of the text itself would glare. `ReaderShell` provides these colors through `ThemeScope` (`src/components/ui/themeScope.ts`), and what the Reader opens in a portal wears them, marked `data-theme-scope`: `ConfirmDialog` (removals and other confirmations), `ContextMenu`, `ContextToolbar`, `ColorField`'s picker, the font menu and the Fonts dialog, and on the phone every `MobileSheet` the Reader opens (Chapters, Appearance, Images, Search, Bookmarks and Notes), whose rows take the panel's surfaces; the phone's selection pill keeps the application's colors, as its draft draws it. The tooltips, select lists, suggestion lists and text menus `NativeSurfaces` draws for any element read them from the nearest `data-theme-scope` around that element, or from the nearest element that owns the colors without wearing them (`useThemeScopeOwner`, `themeScopeOf`): the Reader shell, so a menu for the Wikipedia card's text is in them too. Floating notices (a font changed for the book's language, Escape again for the Library) and the way back after a far jump float in the Reader theme's colors too, translucent over the page with a soft shadow, easing in: a notice is a centered note, and the way back is a capsule with Back to <percent>% and Dismiss as two segments split by a hairline. `src/features/reader/readerThemes.ts` holds 15 presets: Paper, Sepia, Night, Sakura, Matcha, Hojicha (the default), Solarized, Nord, Gruvbox, Rosé Pine, Tokyo Night, and Catppuccin Latte, Frappé, Macchiato, and Mocha. A preset's footer text is its text mixed 62% toward its background. Custom themes add a name and their own Background, Text, Highlight, Selection, and Footer text colors. Missing Highlight in an older saved theme loads as its saved Selection color; subsequent Selection edits leave Highlight alone. Explicit invalid Highlight values discard the stored theme, and saves require all five valid colors. Each preset has its own Highlight default.

The Appearance panel's Theme section shows the swatches four to a row: the presets, a swatch for each custom theme (its colors and name) in the order they were made, and the Custom swatch last. Each theme swatch is pressable (`aria-pressed`). Custom creates a theme from the shown theme's colors, named "Custom N" with the first free N, and chooses it; at 32 themes it is disabled. While a custom theme is chosen, one list of rows edits it below the swatches: Theme name, then the color fields (a swatch opening Komori's color picker beside a HEX field, the shared `ColorField`), each label on the left and its control in the same right-hand column. Right-clicking a custom swatch, or Shift+F10 or the menu key on it, opens its context menu, whose Delete theme deletes it after asking in the shared `ConfirmDialog`; presets have no menu and the editor no delete button. A typed color applies once it is a whole `#rrggbb` value, and a typed name once it is valid; leaving a field with anything else returns it to the current value. Deleting the chosen theme returns to Hojicha, with focus on Hojicha's swatch. Highlight edits the saved passages' marks independently of Selection, which also paints pointer lookups' matches.

The Reader resolves the chosen theme (Hojicha when it is unknown) and sets its page, text, and footer colors on the reading area; a continuous book's scrollbar takes the text color too. It passes text, selection, and saved-passage colors to the renderer as `textColor`, `selectionColor`, and `highlightColor`. The adapter adds one style element to every reflowable section when the book loads it, before layout, and a change restyles the displayed and kept documents without a reflow, as Blur image does: nothing is displayed, cleared, resized, scrolled, or published. Its rules sit in a cascade layer (`@layer komori-colors`), whose important declarations outrank the book's important ones whatever their specificity. They set the text color on the root and every element, replacing the colors the book sets in its stylesheets and inline (only an inline `!important` color would win), tint links (`a[href]` and everything in them) 40% toward blue so they stay distinguishable, make the book's own backgrounds transparent, except those of images, so the text keeps its contrast on the page, and set Selection on the selection's and pointer lookups' marks (the browser's own `::selection` stays transparent) and Highlight on the saved-passage marks, independently. Without colors, the style element is removed and the book keeps its own. Fixed-layout books ignore the presentation colors, though the reading area around them takes the theme.

## Reader images

The Images command opens the Book media panel and image-card stack. The
adapter's `listImages(signal)` reads original linear spine documents in reading
order and publishes only session-local IDs, bounded plain alt text, authored
chapter labels and real section ordinals. Each `img` or outer SVG occurrence is a
place, including repeated uses of one resource; nested SVG is not counted twice.
An `img` whose raster is at most 4 px on either side (the 1 × 1 spacer Calibre conversions
put on every page, or a drawn line) is left out.

The panel lists the Illustrations or All images (`readerMinorImages`, off by default, saved
with the appearance record), a two-way choice shown only for a book that has both kinds. The adapter marks as
`minor` every place after a picture's first, and a picture whose longer side is under 300 px
(an icon), is at least three times its shorter (a chapter's title drawn as a strip), or is
under 600 px while the book shows it three times or more (the ornament between scenes); a
larger picture shown again, such as a map, stays listed once. A drawing that only frames one
picture counts as that picture. Sizes come from the headers of files up to 128 KiB, each read
once, in a few requests; a larger file, or one whose size is not known, is taken for an
illustration. The switch shows only in a book that has both kinds, and a book of minor images
alone lists them. An image opened from the page browses the list the panel shows, or every
image when the panel leaves that one out.

An image's chapter label is the last contents entry at or before it: an entry in its own
section whose anchor precedes it, else the last entry of the nearest earlier section, so
an illustration page with no entry of its own reads as the chapter it follows. An image
before every entry shows its section ordinal. The list holds at most 500 illustrations and 500 minor images; discovery stops at 2,000
spine sections or 32 million document characters, with explicit partial/failed-section feedback. A book's images are read
once while it stays open: a later opening of the panel takes over the same list and IDs,
which then end with that opening, unless a section could not be read. Empty, loading and
failure states and Load the images again never substitute placeholder content.

`loadImage(id, size, signal)` resolves resources only inside the adapter's current
archive. External, data, blob and escaped paths are refused. ZIP metadata is checked
before decompression: section/SVG documents are limited to 2 MiB and one image's
combined raster resources to 16 MiB. Raster signatures are sniffed. Inline and
referenced SVG is rebuilt from an inert drawing subset without authored CSS,
scripts, active attributes or external references. What the book's own styles say of a
shape's drawing (`fill: none`, stroke, opacity) is read from its document's stylesheets and
`style` attributes (`drawingStyles`) and written on the copy as plain attributes; no rule is
applied and nothing a rule names is loaded. Up to eight embedded images
must resolve to archive raster bytes. A drawing whose width or height is missing or
a percentage (Calibre's `width="100%" height="100%"` cover page) takes its size from
its viewBox, since out of its page it would otherwise draw at 300 × 150, stretched
when its `preserveAspectRatio` is `none`. Unsupported drawings or undecodable images
show explicit failure with retry. At most three image reads/decodes run together;
decoding is bounded to ten seconds and rejects dimensions above 40 million pixels
or 20,000 pixels on either axis. Only adapter-owned blob URLs cross the UI boundary.
Thumbnails are WebPs (quality 0.9, PNG where the webview cannot encode WebP) fitting
1024 × 768, preserving proportions and supporting dense displays: a phone takes
seconds to encode an illustration as PNG and about a tenth of a second as WebP. The
adapter keeps the thumbnails it made, by section and position in the book, up to
24 MiB, least recently shown dropped first, until the book closes, so a card
scrolled back into view or a list opened again shows its thumbnail without reading
or encoding it again. Raster thumbnails never upscale; rebuilt SVG drawings
render at that thumbnail bound even when their intrinsic box is tiny. The viewer
retains the sniffed raster bytes or rebuilt inert SVG after bounded decoding, with
the original dimensions and embedded raster detail; it does not flatten SVGs or
downsample large rasters to 4096 px. The existing input byte, pixel, axis, drawing
complexity and concurrency bounds remain enforced. No authored SVG reaches UI state.
Embedded SVG rasters are decoded and checked against the same dimension bounds
before rebuilding the drawing, including drawings with a tiny intrinsic box.
Cards request thumbnails only near the sidebar's viewport and release them when
they leave it. Viewer changes release the previous image. The adapter owns and
revokes every generated URL; panel/book changes and disposal reject obsolete reads
and jumps, and disposal aborts decodes and revokes remaining resources.

The native modal viewer keeps the dark overlay, centered fitted image,
side arrows, location caption and Go to location. It adds labelled Close, zoom
(50–400% in 25% steps), clockwise rotation and reset controls. The side arrows sit as the
book's pages turn: in a book whose pages turn leftward (right to left, or vertical) Next is on
the left, its caret pointing left, and first in focus order; the mirrored interface puts
Previous on the right. Left/Right (the arrow toward Previous goes back) and the
mouse wheel (down for the next image, one per wheel step, a touchpad's finer movement
once a whole step has built up) browse without wrapping; +/− zoom, Ctrl+wheel zooms,
R rotates, and 0 resets; a two-finger pinch on the image zooms it (50–400%, as the buttons) around the point between the fingers, the one zoom a phone allows. Zoomed images larger than the stage pan by drag, scrollbar or
wheel instead of browsing. Escape, Close and a click on the overlay return focus to the image card.
Tab stays within the dialog. Browsing, transforms and closing never navigate,
reflow or remount the book or write reading state. Opening dismisses lookup and
queued wheel turns; book input and new lookup reports wait while the viewer is
open. Blur image applies only to the book, so the viewer can inspect its artwork.

An image opened from the sidebar's Images panel, when the window has room beside the
book (as pinning needs), opens the same viewer docked beside the sidebar instead: a
non-modal dialog filling the window behind the floating sidebar (above the book, below the
sidebar), its image centered in the space beside the sidebar and its own window controls in
place of the Reader's, with no backdrop or Tab trap, while the sidebar and its image cards
stay shown and usable. The card of the image shown is marked
current (`aria-current`); clicking another card shows its image in the same viewer, and
focus moves to Close on opening and on each card chosen. Escape from the viewer or the
sidebar, and Close, close it and return focus to the card shown last, unless focus had
already moved elsewhere; leaving the Images panel or hiding the sidebar closes it. An
image opened from the book, or from the panel in a narrow window, opens the modal viewer
above.
`goToImage(id, signal)` is the explicit position-changing action: it joins the
existing navigation queue and resolves the actual rendered image occurrence in
every view/writing mode. A successful jump closes the viewer, publishes normal
resume/progress and hands focus to the book; a failure keeps the viewer available
with a retry message. No image bytes or source EPUB are exported or modified.

The toolbar and captions reserve their own space; the remaining measured area
fits the complete portrait or landscape image at its original aspect ratio. Side
arrows stay inside the available width in narrow windows. Rotated artwork centers
in a canvas sized to its rotated bounds; zooming changes only the display size.
Boundary arrow keys keep the current transforms. An unmodified primary click on
an unblurred book image opens the same carousel at that occurrence, including
repeated resources and outer SVGs. The adapter resolves its displayed section and
ordinal against original archive discovery, never the rendered resource URL.
An open gallery's active discovery is reused so its card IDs and requests stay valid.
Blurred occurrence toggles retain their reveal/reblur interaction. Direct-open
requests cancel on replacement, viewer closing, book change and disposal; failed
or bounded-out occurrences show honest feedback without navigating.

For reflowable horizontal paginated sections with a maximum text width or adapter side margin, the
adapter uses the width inside one page's margins as the image/SVG width limit (`pageInnerWidth`:
the layout's page width less its gap). With two pages across that is the column's width;
with one page across its column width is the whole page, margins included, which ran wide
illustrations off the page's edge and onto the next.
A page's own image limit subtracts the margins from that width a second time,
which shrinks illustrations to one pixel at a large margin. The adapter corrects
only that width limit; fixed-layout image sizing stays unchanged.

Reflowable image layout lives in `bookImageLayout.ts`. Explicit publisher character
images (`gaiji` / `gaiji-*` / `gaiji_*`, `glyph`, `inline-character`,
`text-image`, inline wrappers with those classes, or images within ruby) use a
one-em inline box with contained artwork, zero margins/padding and middle alignment.
This follows the surrounding text size in both writing modes. Illustration dimensions
alone never classify an image as a character. Text, ruby and resource attributes stay
unchanged; only the adapter's derived DOM is styled.

Continuous and semi-continuous vertical sections use their measured content width,
with half a pixel more than the rounded measurement. They do not round up to
page-width intervals: chapter text, first illustrations and adjacent image sections
join without unused page space. Horizontal section sizing and fixed pages retain
their own sizing and the existing kept-position and chapter-clipping lifecycle. One scrolling element has one axis,
so with no writing mode chosen (the Reader always chooses one) the book is vertical when its package declares
`primary-writing-mode` vertical or, without one, its first linear section with text is vertical,
read once at open: every section's root then becomes `vertical-rl`, a horizontal one included,
and the book scrolls right to left. Otherwise every root is `horizontal-tb`, a vertical one
included.

Standalone illustrations and image-only headings use block image lines with one
1.5-em logical gap between consecutive images and after their outermost image-only
wrapper (or after an unwrapped image before a caption/text block). Nested wrapper margins/padding and inline baseline space cannot add another
gap. The gap follows the reading direction: below horizontal images and left of
vertical images, in every reflowable view. Running-text illustrations keep their authored
placement. Horizontal image-only pages, including covers, fit the actual column or
scroll area inside the body's side padding (the margin) with auto raster dimensions; an SVG
box uses its viewBox proportions. A wide spread is never wider than the text between the
margins, so neither side is cut off.
In paginated views, a text-free section centers its cover or illustration on both
axes inside one page, including one column of a horizontal spread. Its original
wrapper remains in place, and a wrapper the publisher sizes to the whole page centers the
image inside it too; its blocks stack along the block axis as in text, so blank
paragraphs before or after the image (as light novels put around a spread) take no room
beside it; its extra image gap is suppressed, and fitting leaves
room for page padding. Text the section's markup hides (`hidden` or an inline
`display: none`, such as a cover's hidden "Cover" label) does not count as text, nor does
what a drawing holds but never draws, such as the book's `<title>` in Calibre's covers.
In a horizontal double-page spread, consecutive image-only sections (one image, no
readable text, or an SVG spine page) share spreads two by two in reading order, one
image a page, rather than each filling one side beside a blank page. A cover stays
alone: the first page of the reading order (a book whose declared cover lies outside
it opens on its cover art there)
and the cover page the book declares (contents landmark or guide). An odd last page of a
run shares its spread with the first page of the text section after it, a new chapter's
included; that text then takes an odd number of pages, so the two sections
end on a whole spread, and opening a point in it shows the spread that holds it. An image
page left without a partner (a cover, or the book's last page) centers on the whole spread
instead of filling its left side beside a blank page. The pairs come
from the book-wide count. When native code measured every linear section, they are known
before the first page is drawn; otherwise image pages show alone until the count finishes. Then,
and after any change of spread (Single pages, a window too narrow for two pages), the shown pages
are paired or separated again. Turning forward from a pair's first page, back to its second, or
opening either shows both, as a fixed-layout spread shows its two pages; each
view is exactly one page wide, even when the measured content passes a fractional
page width. Continuous fitting reserves the common gap, or in semi-continuous view the
chapter's two-em lead when that is larger, so an image page at a chapter's start shows
whole with its lead; continuous vertical covers and fixed-layout pages retain the
renderer's image sizing.
Serialized/cached/displayed and
late sections refresh limits through the existing kept-position reflow lifecycle.

## Reader find in book

The sidebar's Find in book command and Ctrl+F from non-interactive Reader content
open the approved Search panel. A labelled query, Whole book / This chapter
choices and Find submission support pointer and keyboard use, with accessible
initial, searching, no-match, failure/retry and bounded-count states. Queries are
trimmed literal text, case insensitive through Unicode simple case folding, at
most 256 Unicode characters; regular expressions and persistent indexes are absent.
Results show the authored chapter label of the last contents entry at or before the
match, or its section ordinal when none precedes it, and escaped plain-text excerpts with the matched text marked. At most 100 results are returned;
100+ means more exist, not an exact total. Excerpts contain at most 160 Unicode
characters, including truncation marks. Searches are explicit submissions; editing
the query or changing scope cancels the previous search and its result jumps.

`ReaderRenderer.searchBook(query, scope, signal)` reads original linear spine
documents through the adapter's existing archive access. Its temporary per-section
text map joins inline text and ruby bases, separates blocks (`TEXT_BLOCKS` in
`bookSearch.ts`: paragraphs, headings, sections, list items, definition terms and
descriptions, table rows, cells and captions, figure captions, details summaries
and the like) and line breaks, and
excludes ruby annotations (`rt`) and hidden text (`hiddenText.ts`, as the progress count),
so text a book hides inline, a media fallback or an SVG title is never a result.
Renderer-injected styling never becomes searchable. Search reads at most 4 million
UTF-16 units per section and 32 million per request, failing safely rather than
silently reporting a partial book. It yields between sections and stops once an
additional match proves the result limit. Native code first says which sections hold the
query (`find_book_sections`), and a section it finds nothing in is not read. This chapter snapshots the actual chapter
at submission using the existing authored chapter boundaries, including anchors
within one spine section and chapters spanning several sections.

Only session-local match IDs, labels, section numbers and excerpt text cross to UI
state. The adapter retains offsets and expected text for the current search;
`goToSearchResult(id, signal)` rejects obsolete IDs and cancelled requests, verifies
the original and displayed text, and resolves the match's first character across
inline/ruby markup. It uses the existing navigation queue and point-display logic
in paginated, continuous and semi-continuous views and both writing modes. A jump
dismisses lookup/highlights, publishes resume/progress, and hands focus to the book
under the contents-jump rule. The match it lands on is marked in the selection color
(rounded boxes behind the text in the layer note highlights use, `paintMarks`, whose
`div` carries `data-komori-search-marks`) for 3.5 s, fading out over its last
second, so the eye finds it on the page; the next search jump replaces it.
A floating sidebar that covers the marked match (or any floating sidebar in a compact
layout) steps aside after the jump, keeping its results. Failure retains result focus. Query/scope changes,
panel closure, another book and disposal cancel pending resolution and suppress
late success, focus and position publication. A movement already applied before
cancellation is not rewound. Appearance and bookmarks remain intact; no archive
path, CFI or persistent search data reaches components or native storage.

## Reader bookmarks

Catalog schema version 5 adds `bookmarks`, keyed by a native UUID and catalog ID
with `ON DELETE CASCADE`. The catalog-scoped `list_bookmarks`, `create_bookmark`,
`rename_bookmark`, and `remove_bookmark` commands use only Komori-owned data and
never access a source file. Each book holds at most 1,000 bookmarks. Optional
labels are trimmed plain text of at most 80 Unicode characters; excerpts are
adapter-derived plain text of at most 160, with no control characters in either.
Invalid stored locators are omitted. Unknown or removed catalog IDs cannot create
dependent rows; rename/removal also require the owning catalog ID.

`ReaderBookmarkLocator` extends the resume locator with a required section
fingerprint and a 64-hex SHA-256 `contentKey`. The adapter hashes the original
archive section document, independently of injected presentation and generated
resource URLs. It captures the currently displayed text fraction, including the
initial reading place, without moving the book or changing selection. Native
creation rounds the fraction to nine decimal places and atomically returns the
existing bookmark for a duplicate locator, retaining its label. The existing
resume locator and its fallback behavior are unchanged.

The sidebar's Bookmarks command opens the Saved places panel with real
labels, excerpts and location captions. A caption, like a note's, names the last
contents entry at or before the place and how far into the book it lies, from the
adapter's `locatorOffset` (the locator's text fraction in the counted book); until
the book is counted, or before its first entry, it shows the section ordinal and
the fraction within it. It precedes Contents so
Shift+Tab from the reading area still reaches the last contents entry. The panel
offers Save current place with an optional label, inline Rename with Save/Cancel
and Escape, and Remove, which asks first in the shared `ConfirmDialog`; loading, empty, save/duplicate and retryable failure states
are accessible. B from non-interactive Reader or book content saves an unlabeled
place and gives floating, live feedback after native confirmation (including
duplicates and failures). Ctrl+B opens the list without creating a bookmark. R goes
to the most recently saved bookmark of the book.
Repeated presses, editing fields and pending navigation are excluded. Bookmarks
remain manageable when the source cannot be opened.

`bookmarkStore` owns catalog-bound IPC and DTO validation; `useBookmarks` discards
loads and mutation results from an obsolete store or unmounted Reader. Captures
and bookmark jumps use `useReaderRenderer`'s navigation queue with turns, contents
jumps and presentation changes. Only the adapter resolves saved locations. Before
moving, it requires the same spine section, href fingerprint and original-content
hash; a mismatch after relink shows an unavailable-location message and performs
no fallback jump. Unresolved bookmarks stay renameable/removable. Successful jumps
publish resume/progress and hand focus to the book using the contents-jump rule;
failed jumps retain button focus. Jumps invalidate lookup and pointer highlights
like other navigation. Capture, jump and storage responses after disposal/book
change are ignored; the adapter clears its per-book fingerprint cache on disposal.

## Reader notes

`src-tauri/src/reader_notes.rs` creates the additive `reader_notes` table in a
schema-6 catalog, without a version bump. Each native UUID belongs to one catalog
book (`ON DELETE CASCADE`) and holds a bookmark locator, selected passage, note
body, and creation/update times. At most 1,000 notes belong to a book. Passage and
body are plain text of at most 4,096 Unicode characters each, without leading or
trailing whitespace (native refuses untrimmed text rather than trimming it); the passage
is nonempty, and an empty body makes a highlight;
LF and tab are allowed, other control characters are refused. The catalog-scoped
`list_reader_notes`, `create_reader_note`, `edit_reader_note` and
`remove_reader_note` commands validate IDs, text and the canonical bookmark
locator. Invalid stored rows are omitted, unknown books cannot gain notes, and
editing/removal requires both owner and note IDs. Relinking retains the notes.

N captures the current selection through the adapter and opens a Save/Cancel
editor with focus in its text field; Save stays off while the note is empty. Capture clones selected DOM fragments, omitting ruby annotations and hidden
text (`hiddenText.ts`, as search reads the section, so a highlight finds its passage again),
retaining paragraph breaks without truncation. The
locator records the selection's start in original section text and its original
content hash. Empty, oversized or changed selections, navigation, book changes
and disposal refuse capture. The Notes sidebar uses real passage/body cards with
section/fraction captions, Jump, Edit and Remove (asking first in the shared
`ConfirmDialog`, as the saved passage menu's Delete does); loading, pending, failure and
retry states remain explicit. Note bodies wrap in full, preserving line breaks and
breaking long words within the card instead of using bookmark-label ellipsis.
Source-unavailable notes remain editable/removable;
an unresolved jump uses the bookmark hash check and never substitutes a place.
`useNotes` ignores obsolete loads and mutation completions, serializes saves, and
registers pending writes with window closing. Successful jumps publish the usual
resume/progress and return focus to the book.

Notes search is an immediate literal substring match over both full saved bodies
and passages, using Unicode lowercase and ignoring query-edge whitespace. An empty
or whitespace-only query shows all notes. Clear empties the query and returns focus
to the search field; the panel reports visible/total counts and distinguishes an
empty collection from no matches. Creation order (the default) preserves the native
oldest-first list, whose timestamp ties use ascending UUID; new notes append.
Reading order uses ascending spine section, text fraction, then UUID as a stable
tie independent of body edits or list refresh. Neither view changes stored rows,
locators or reading positions. Mutations immediately recompute results; filtered
jump/edit/remove actions target the note's ID, retaining full cards and feedback.
If a mutation removes the last visible card, focus returns to search.

`useNotes` owns the query and order above the conditionally mounted panel. They
survive panel visits, appearance/navigation changes and note reloads for the same
book store. A book/store change or leaving Reader discards them; returning to a
book starts with an empty query and creation order. No preference is persisted.

Saved note passages are painted in the book with the Reader theme's Highlight
color, independently of Notes search/order and lookup paint. The adapter checks
the saved section fingerprint and original-content hash, then resolves the passage
only at its saved start fraction, matching paragraph/line whitespace (optional
between any two characters, so a passage captured across table cells, `pre`, `aside`
or a block's own text resolves too) and excluding
ruby annotations and inactive content. Changed or unresolvable passages receive
no substitute highlight. Saved passages paint as padded, rounded marks in one
layer appended to the section's root element, outside the body, behind the text and
without pointer events; pieces on one line join into one mark, and the layer repaints
after every reflow. This preserves book markup, layout and browser selection. A
highlight is a note whose body is empty; the frontend, `reader_notes` and backups
accept an empty body or a valid note text. Book images are copied as PNG through the
web clipboard and saved through the native `save_book_image` command, which takes the
raw image bytes (at most 32 MiB, PNG/JPEG/WebP/GIF by content), cleans the suggested
name and writes only where the user picks in the save dialog. An image a section wraps
in SVG with a single picture and no drawing hands over that picture's own bytes; any
other SVG is drawn to a PNG whose longest side is at least 2048 px. A plain left click
on a saved passage, with nothing selected and not on a link, opens a Saved passage
toolbar; the pointer shows the hand over a saved passage while nothing is selected and no
button is held (`noteHoverCursor` follows the pointer through the section, since the
marks take no pointer events, and sets `data-komori-note-hover` on its root). The toolbar
offers Open in notes, which shows the Notes panel with that note focused, clearing its
search if it hides the note, and Delete; the return pill's buttons show the hand too. A
right-click on one with nothing selected
opens the same toolbar. The Reader's three right-click menus (selected text, a saved passage,
an image) are `ContextToolbar`s of icons: just above the pointer, centred on it, in horizontal
and vertical books alike. A context menu with no right button (the Menu key, Shift+F10) puts
the text toolbar above the selection's start (its collapsed caret box, else its first line
box), falling below the selection's start line without room. A wheel over the book (scroll or
page turn) and a change of page close it. Selected text offers Look up (Translate, only while
the popup is on), Find in book (MagnifyingGlass), Copy, Add note, Highlight and Wikipedia
(`WikipediaIcon`, Font Awesome Free's `wikipedia-w`, CC BY 4.0, credited in the source, the
third-party notices and `ACKNOWLEDGEMENTS.md`); a saved passage Open in notes and Delete; an
image Copy image and Save image. A right-click focuses the toolbar itself, so no button looks
chosen until an arrow key picks the first (or, going back, the last); the Menu key and
Shift+F10 focus its first button. The phone keeps its own `SelectionToolbar`. Selected text paints as the same per-line marks in the theme's
selection color while the browser's own selection stays transparent, so a selection
across paragraphs reads as lines rather than one block; the layer exists only while
text is selected. All saved notes paint after load/creation and in newly displayed
documents, including after reflow/reopen; removal clears their paint. Obsolete
asynchronous paints and disposal are cancelled. This reuses existing note data
without adding stored range ends or EPUB writes. Fixed-layout pages, which retain
publisher colors, use a soft yellow note highlight.

## Reader Wikipedia

The book text toolbar's Wikipedia (after Highlight) opens `ReaderWikipediaPopup` where the toolbar opened: a card (`role="dialog"`, kept inside the window) in the lookup popup's look (the Popup theme setting through `popupThemeStyle`, the book's page by default; the popup's radius and shadow; no perimeter ring) that searches, then shows the page's title, its short description, its introduction as plain paragraphs and an Open in Wikipedia button (`openExternalLink`), or says there is no page or Wikipedia could not be reached. Its title, description and introduction (`.reader-wikipedia__text`) can be selected (a double-click selects a word) and copied, and are looked up as the lookup popup's definitions are (`usePopupScanning` in `popupScanning.ts`, shared with `ReaderLookupPopup`: Shift, hover, a selection or a tap, as the triggers allow): the lookup opens as a root lookup beside its word (`openCardLookup`, placed as for horizontal text), and child lookups follow from it. The card is portaled into the Reader shell at z-index 5, over the sidebar and under the lookup popups (6). Escape, a press outside it, its lookup popups and the text menu its selection opens (whose Copy it would otherwise take away), leaving the window, a new book or the book's status changing close it; while a lookup popup shows, Escape is the lookup's. The request is native (`src-tauri/src/wikipedia.rs`, `wikipedia_summary`): the selection with its whitespace collapsed and its surrounding punctuation trimmed, at most 120 characters, is looked up in the Wikipedia of the book's language, else the interface's (the tag's primary subtag, except where that language's Wikipedia lives under another name: `nb` is `no`, `yue` `zh-yue`, `nan` `zh-min-nan`, `lzh` `zh-classical`; Chinese asks for `zh-tw` with Hant, TW, HK or MO, else `zh-cn`; an unusable tag uses English), through the action API: the title (following redirects and normalization), then a near-match search. The client allows 5 s to connect and 10 s in all, follows no redirects, and reads at most 512 KB. A page's link must be on that Wikipedia, and the introduction is cut at 1,200 characters at a sentence end, else a word, with `…`. The frontend accepts only a `https://<wiki>.wikipedia.org/` link. Nothing is stored.

## Lookup language

The appearance record's `lookupLanguage` (`ja`, `en`, `fr`, `pt`, `it`, `es`, `ko`, `zh`, `de`, `ru`, `nl`, `pl`, `sv`, `nb`,
`da`, `fi`, `el`, `tr`, `ar`, `hi`, `th`, `vi` or `id`, default `ja`; anything else is dropped, so
older records read as Japanese) is the language every lookup reads text in. Settings >
Dictionary chooses it as Lookup language, above that language's dictionaries; the Reader popup, its
child popups, the Dictionary page, Anki and word audio follow it at once. The frontend sends
`language` to `lookup_terms` and `lookup_kanji` only when it is not Japanese, and native code
reads it as `Language` (`src-tauri/src/dictionary/language.rs`), Japanese when absent.

Dutch, Polish, Swedish, Norwegian (Bokmål), Danish, Finnish, Greek, Turkish, Arabic, Hindi and
Indonesian have rule tables of their own under `src-tauri/src/dictionary/deinflect/`. Thai and
Vietnamese have no deinflection rules: their lookups find dictionary forms and the inflected forms
their dictionaries list as entries of their own. Dictionaries mostly write Arabic
headwords with their short vowels (U+064B–U+065F, U+0670) and books mostly without, so an import
stores a reading's bare spelling (`without_arabic_marks`, also dropping tatweel) as the reading, and
Arabic starts are also tried bare and without the article al- and the wa-, fa-, bi- or ka- joined
before it (li- with it is لل), so والكتاب finds كِتَاب, and with the spellings books simplify (a
hamza added to the first bare alif, a final ى as ي and ه as ة). Greek starts are also tried without a
second accent (πρόσωπό μου), and Vietnamese ones with each syllable's tone mark placed by the older
and the newer rules (hòa/hoà, thủy/thuỷ: `vietnamese_tones`). Dictionaries imported before these languages
keep their readings and their language (Japanese) until moved or imported again. Turkish starts are
also tried in Turkish lowercase and capitalization (I: ı, İ: i) and without a circumflex (kâğıt:
kağıt). Turkish dictionaries keep the circumflex of older spellings (daimî, hâlâ) that books mostly
leave out, so a dictionary imported into or moved to Turkish keeps a reading's bare spelling
(`without_turkish_circumflex`) as its reading, with the archive's beside it (`written_reading`),
which it shows, sends to Anki and gets back when moved out of Turkish. Word boundaries count combining marks (a virama, Arabic short vowels)
and ZWNJ/ZWJ as part of the word, and a scan never starts on a combining mark (a Thai vowel or tone
mark, a Devanagari vowel sign) or on Thai and Lao AM (ำ, ຳ), which draw over the letter before them,
but on the letter it belongs to. Thai, like Japanese and Chinese, does not space its words, so its
lookups read on from the pointer and `sentenceAt` ends its sentences at whitespace; Arabic-script
marks (؟ ۔), the danda (। ॥) and Greek's question mark (;) end the other languages' sentences.
Books and dictionaries naming these languages by three-letter codes (`nld`/`dut`, `nob`/`nor`,
`ell`/`gre`, `ara`/`arb`, …) are read as them; Nynorsk (`nn`) is not Bokmål.

A language decides its deinflection rules and word classes, the spellings of a start a lookup
also tries, whether starts end at word boundaries, which dictionaries it uses, and whether the
Japanese-only steps apply. The search (`src-tauri/src/dictionary/deinflect.rs`, adapted from
Yomitan's language transformer at commits 67db60d and d3c54c1) is shared: breadth-first, at most
6 rules from the start and 64 candidates, a rule applying when the text's classes are unknown or
share a bit with the rule's, its first rules' candidates first within each step, and a form
reached again with the same classes listed once. A rule replaces an ending, a whole word or a
prefix, or depends on the next words: a suffix rule on a phrasal verb's first word applies only
when that word is followed by one of its particles or prepositions, and the interposed-object
rule drops the words between a phrasal verb's first word and its particle (looked it up → looked
up). Japanese (`deinflect/ja.rs`) is described under `lookup_terms` below and keeps its exact
behavior. Adding a language is a `Language` variant and its own rule table.

Lookups compare text in NFC. Imports store term and term-meta headwords and readings in NFC
(through `icu_normalizer`), and a start that is not in NFC, or holds a soft hyphen or white space
other than one U+0020 between words, is also tried, with all its other spellings, in NFC without
soft hyphens and with each run of white space as one space; its groups still name the start as
the book has it. So a macOS-made book's decomposed café, Vietnamese tones written as combining
marks, Hangul written as jamo and a precomposed Hindi ड़ (U+095C, which NFC writes as ड and the
nukta) meet their headwords, and a phrasal verb or multi-word headword wrapped in the book's source
(looked, a line feed and indentation, up) is found whole. No start ends before a combining mark.
The Reader's scan reads every white space character as U+0020, keeping the document's length so a
match maps back onto the page, and a run of them counts once toward the scan length; a soft hyphen
between letters stays inside its word. Japanese is looked up as written (after NFC): no katakana
start also tries its hiragana spelling, its half-width or stretched forms, since a katakana word
before a particle would then read as a verb form (ファンで as ふんで, a form of 踏む; シーンで as 死ぬ).

English (`deinflect/en.rs`, adapted from Yomitan's `ext/js/language/en/english-transforms.js` at
commit d3c54c1) has the classes `v` (with `v_phr`, which names the same class), `n` (`np` and
`ns`), `adj` and `adv`, and the inflections `plural`, `possessive` (including the plural's `s'`),
`past` (including laid, paid and said), `-ing`, `third person singular`, `archaic` (`'d`),
`adverb` (`-ly`, with Komori's -ically → -ic, -uly → -ue, -lly → -ll and -olly → -ole), `comparative`, `superlative`, `dropped g` (`in'`), `-y`, `-able`, each with its
doubled-consonant forms where English doubles them (stopped, biggest, quizzes); the prefixes `un-`,
`will future` (`will `), `going-to future` (`going to `) and `negative imperative` (`don't `,
`do not `); the phrasal variants of past, -ing and third person singular; and `interposed
object`. Irregular forms (went, children) come from the dictionaries' own form entries. An
English start is also tried with its typographic apostrophes as ASCII ones, lowercased, with its
first letter capitalized, and lowercased then capitalized (each once, the start as written
first), its exact matches before its deinflected ones; groups name the text as scanned. An
English start must end at a word boundary, so walked is never also wal or lo; an apostrophe is
part of a word only before more of it (cat's), so a word before a closing quote (‘nonsense’, 'see')
is looked up by itself. Every language's
inflection names show translated, except endings and affixes (`-ing`, `-bar`, `ke-an`, Korean's
endings), which keep their spelling; Korean's bare stem (어간) is named `stem`.

French (`deinflect/fr.rs`) is Yomitan's `ext/js/language/fr/french-transforms.js` at commit
d3c54c1, converted rule for rule (the simple tenses of the three verb groups and of être and
avoir, present participles and noun plurals), followed by Komori's own frequent tenses the
table lacks (viendra, comprennent, vienne), past participles, adjective feminines (with longue,
vieille, gentille, publique, complète) and plurals, and adverbs in -ment. Yomitan has no Portuguese or Italian
rules, so `deinflect/pt.rs` and `deinflect/it.rs` are Komori's own: the simple tenses, gerund and
participles of regular verbs with their spelling changes (fiquei → ficar, cercherò → cercare,
-isc- verbs), pronouns joined to a verb (fazê-lo → fazer, amamo-lo → amar, fá-lo → faz, parlarmi → parlare) or inside a
Portuguese future or conditional (dir-se-ia → diria, amá-lo-ia → amar), and noun and
adjective plurals, feminines, diminutives, superlatives and adverbs in -mente; a Portuguese
adverb's or superlative's adjective is also tried with the accent its stressed vowel loses there
(rapidamente → rápido, facilmente → fácil). Their tense rules
take only the scanned text or a verb a pronoun was removed from (class `VF`, never a dictionary
form), so a dictionary form never takes a second tense. Irregular verbs come from the
dictionaries' own form entries, as in English. Every language but Japanese, Chinese and Thai spaces its words, so
its starts end at word boundaries and are tried with the same apostrophe and capitalization
spellings as English; French, Italian and Portuguese also try a start without the elided word that
begins it (l', d', qu'; dell', un'; d', n'), so l'homme finds homme. A start may also end at an elided word's apostrophe
that a letter follows, so cos'è and quand'ecco find cos' and quand', while a contraction a
dictionary lists whole (dov'è) still comes first. Their classes are `v`, `n`, `adj` and `adv`
(French also `aux`).

Spanish (`deinflect/es.rs`) is Yomitan's `ext/js/language/es/spanish-transforms.js` at commit
d3c54c1, converted rule for rule (the simple tenses with their stem changes, participles,
reflexive verbs, noun plurals and feminine adjectives), followed by Komori's own pronouns joined
to an infinitive or gerund (hacerlo, dárselo, diciéndole), adjective plurals, diminutives,
superlatives, adverbs in -mente and irregular participles after a prefix (devuelto, propuesto,
descubierto). A verb form with one or two pronouns joined after it (an imperative: cómelo,
levántate; in older books any finite form: colocósela, díjole, veíanse) gives that form's
candidates, as written and without the accent the pronoun gave it, each followed by `pronoun`. Yomitan's stem changes (piensan → pensar, juegas → jugar,
huele → oler) are `Kind::StemChange` rules: the stem's last such vowel is restored (impide →
impedir) and the ending replaced. Yomitan's pronominal rule (me despertar → despertarse) spans two words and is left
out. Its classes are `v` (with `v_ar`, `v_er` and `v_ir`), `n` (with `ns` and `np`) and `adj`.

Korean (`deinflect/ko.rs`) is Yomitan's `ext/js/language/ko/korean-transforms.js` at commit
d3c54c1, converted rule for rule: verb, adjective and 이다 endings over the intermediate past,
future, honorific and formal endings (classes `p`, `f`, `eusi` and the others, never dictionary
forms). As in Yomitan the rules work on the text split into letters, each two-letter vowel and
final consonant in both (먹었다 → ㅁㅓㄱㅇㅓㅆㄷㅏ, 괜찮다 → ㄱㅗㅐㄴㅊㅏㄴㅎㄷㅏ), and each candidate is
joined back into syllables: an initial consonant with its vowel, then a final consonant no vowel
follows. Komori adds the polite -요 after the sentence endings that take it (좋네요, 할까요, 할게요:
-요 comes off into an intermediate class only those endings accept) and the endings -잖아,
-(으)ㄴ가/-는가 and -는데/-(으)ㄴ데. Endings stack, so Korean keeps up to 512 candidates. Its classes
are `v`, `adj`, `ida` and `n`. Yomitan's rules have no noun particles, so after their candidates Komori adds the nouns the text
may be with up to three particles attached (전차는, 사람들에게는), each form only after the ending it
follows (은 after a final consonant, 는 after a vowel, 로 also after ㄹ). Outside Japanese, a start's
readings with fewer word-form steps come first, in the order found otherwise, so 눈을 shows 눈 with
-을 before 누다 (through the form entry 눈다). Chinese (`zh`, also declared as `zho`, `chi`, `cmn` or `yue`) is one language for both
scripts, since its dictionaries list traditional and simplified headwords; it has no
inflections, so a lookup matches the scanned text's starts exactly. Neither Japanese nor Chinese
spaces its words; Korean does. On the Dictionary page a Chinese or Korean headword's reading
(pinyin, or Hangul for hanja) follows it, smaller, where Japanese shows furigana.

German (`deinflect/de.rs`) is Yomitan's `ext/js/language/de/german-transforms.js` at commit
d3c54c1 (nominalizations in -ung, -bar and un- adjectives, past participles with their
separable prefixes, zu-infinitives and nouns in -heit/-keit), followed by Komori's own regular
verb tenses, present participles, adjective endings, comparatives and superlatives, and noun
plurals. A participle's ending is replaced first and its ge- removed second (class `GE` between
them), so a verb's own -t (macht) is never taken for a participle's. Yomitan's separated prefixes
(fange … an → anfangen) span words and are left out. Its classes are `v` (with `vw` and `vst`),
`n` and `adj`.

Russian (`deinflect/ru.rs`; Yomitan has none) is Komori's own rules: noun cases of the regular
declensions, adjective endings with their short, comparative and superlative forms and adverbs in
-о, and regular verbs' present and past tenses, imperatives, gerunds and participles, the second
conjugation's -еть, -ать and -ять verbs among them (лежит, стоит, смотри, сидя, смотрящий). -ся/-сь is
removed first to class `VF` (a verb form, never a dictionary form), which the verb endings
continue from. Irregular forms rely on the dictionaries' own form entries. A Russian lookup also
tries each spelling without its stress marks (U+0301), with ё as е and with each one е as ё. Its classes
are `v`, `n` and `adj`.

Arabic (`deinflect/ar.rs`, from `ext/js/language/ar/arabic-transforms.js` at commit d3c54c1) takes
the particles و ف ب ك ل and the article ال off a noun (لل before a stem not starting with ل, or ل + ال
assimilated before one that does), then its possessive pronouns, ة, duals and sound plurals;
a perfect verb's person suffixes and object pronouns, after و ف ل; an imperfect verb's person
prefix and suffix together, with the particles و ف س ل and object pronouns joined to them, also
tried with أ and ا before the stem (يكرم → أكرم, يستخدمون → استخدم); and an imperative's. Each rule
of this kind (an affix rule) takes a prefix and suffix off a stem of letters, with the stem's
first or last letter guarded where the transforms guard it, and is indexed by its suffix's last
letter or else its prefix's first. Arabic keeps up to 256 candidates. A prefix's inflection name
is the prefix itself (ال-, وال-); the others are `possessive`, `feminine`, `plural`, `case`,
`past`, `present` and `imperative`, and a dual's suffix (-ان). Its classes are `n` and `v` (perfect,
imperfect and imperative forms alike). The rules read the bare spelling imports store as the
reading. After the rules, a verb stem a rule reached, of two or three root letters after nothing,
أ or است, also gives the dictionary forms of a weak root it may be: hollow (يكون, كنت → كان; يريد,
أردت → أراد; يستطيع → استطاع), defective (يمشي → مشى, يدعو → دعا, أعطاني → أعطى), assimilated
(يجد → وجد), رأى's يرى and doubled (رددت → رد), the stem read after each prefix it may begin
with (the أ of يأتي → أتى is the root's own); and a noun stem of three letters or more that a
suffix came off ends as the word alone does (معناه → معنى, مستشفيات → مستشفى, شيئا → شيء, أبناؤه →
أبناء); each keeps the stem's inflections.

Komori's own rules cover the other inflecting lookup languages, whose Wiktionary dictionaries
name no word classes and list most inflected forms as form entries. A rule candidate that a
dictionary lists as a form entry leads on to the word that entry names, with the entry's
inflection names before the rules' (talossanikin: talossa, then talo as singular inessive,
possessive, -kin), but never to a verb's aspect partner, which Wiktionary lists the same way
(делает reaches делать, never сделать, of which делать is the imperfective). Turkish (`deinflect/tr.rs`) takes a noun's or adjective's plural, possessive,
case and copula suffixes off in any order, restoring a softened final consonant (kitabı → kitap)
or a high vowel dropped before a vowel suffix (şehre → şehir, oğlum → oğul, each spelling tried)
and dropping a proper noun's apostrophe, and a verb's tense with its person ending, participle or
converb (-ken after the aorist or -miş), a verbal noun -me/-mek with its case or possessive
(yapmaya, gelmesi), then its negative (yapamam, olamaz included), ability, passive (-Il, -In, -n) and causative (-DIr, -t)
suffixes, adding -mek or -mak (gideceğim → gitmek); its suffixes are written once with harmony letters (`I`, `A`, `D`, `C`) and
a tense is named by its suffix (-iyor). Finnish (`deinflect/fi.rs`) takes clitics and then one
possessive suffix off. Swedish, Norwegian and Danish (`deinflect/nordic.rs`) take a genitive -s off
a stem not ending in s, x or z. Polish (`deinflect/pl.rs`) has verbs' past, conditional and regular
present endings (-awać, -ywać/-iwać and -nąć among them: daje, pokazuje, zniknie) and adjectives' case endings with naj-. Greek (`deinflect/el.rs`) has ξανα- (from
`ext/js/language/el/modern-greek-transforms.js` at commit d3c54c1), -ος endings and regular present
endings, and its `past_tenses` reads regular imperfects and aorists outside the rule table, since
their accent moves: accents are ignored, an augment ε- or η- may be dropped, an aorist's ψ, ξ or σ
gives the present stems it may come from, and the verb's accent goes back on its stem's last vowel
(έγραψα → γράφω, διάβασα → διαβάζω, ερχόμουν → έρχομαι) or its contracted ending (αγάπησε → αγαπώ,
αγαπάω), also after ξανα-. Indonesian (`deinflect/id.rs`) takes a particle (-lah, -kah, -pun, -tah)
and then a pronoun (-nya, -ku, -mu) off, one of each at most, then -kan, -i or -an, then a
prefix (meN- and peN- restoring the stem's first letter, di-, ber-, ke-) or a prefix and suffix
together (ke-…-an), each named by the affix. Dutch (`deinflect/nl.rs`) has nouns' plurals and
diminutives, adjectives' -e, comparative and superlative, and regular verbs' present, past and ge-…-t
participle (without ge- after an unstressed prefix: verteld, betaald, gebeurd), which give the stem and then -en, each restoring a respelled last syllable (bomen →
boom, huizen → huis, loopt → lopen, zit → zitten). Hindi (`deinflect/hi.rs`) has nouns' plural and
oblique endings (भाइयों → भाई), adjectives' agreement (नई → नया), and verbs' habitual, perfect,
future (named -गा, bare after a vowel stem: होगा), subjunctive, imperative and conjunctive endings,
which give the stem and then -ना (taking only the scanned text, never the infinitive they give), plus the irregular perfects of करना, जाना, देना and लेना and the
imperatives दीजिए, लीजिए, दो and लो; endings with a chandrabindu also match an anusvara.
Turkish keeps up to 256 candidates, and Indonesian, Dutch and Hindi 128. Thai and Vietnamese do not
inflect, so they have no rules. A rule without a name (a sound change) adds no inflection name.

A candidate from a language's rules must be a term its rules allow. Japanese dictionaries name
every inflecting word's class, so a term must name the candidate's. Other languages' dictionaries
vary, so their rules are read with the common other names for verbs, nouns, adjectives and adverbs
(`vt`, `masc-n`, `SUBST`, `名詞`, `동사`), and a term naming no class Komori knows is allowed: many
dictionaries name none. A word's entries from different dictionaries are one group when their
readings differ only in spacing (nǐhǎo, nǐ hǎo).

Each dictionary belongs to one lookup language, the store's `language` column, and only that
language's lookups use it. An import goes to the language Settings > Dictionary shows, unless its
`index.json` declares a supported source language: one whose primary subtag, in any case, is a
language's two- or three-letter code (`en`, `en-US`, `eng`). Starter downloads declare theirs or are Japanese.
Moving a dictionary to another language keeps its rows, position and source choices. When some
dictionary belongs to another language, every role (definitions, frequency, pitch) is narrowed to
the lookup language's, after the reader's own source choices; a role's selection naming other
languages' dictionaries but none of this one's selects all of this one's, so one shared choice
works for every language. Otherwise those choices pass unchanged. The kana ranking, する nouns,
the trailing-particle reorder and the kanji lookup are Japanese only.

In the Reader, a language that spaces its words (every one but Japanese, Chinese and Thai) starts a pointer scan at the start of
the word under the pointer: letters, digits, marks, and apostrophes, soft hyphens and hyphens
(U+002D, U+2010, U+2011) between them, within one text node. Its scan then reads on across spaces up to the Scan length, so phrasal verbs and
multi-word entries match. On a later part of a hyphenated word the scan names that part
(`ReaderSelection.part`, its offset in characters), reads the Scan length past that part's
start (the grandfather of great-grandfather), and the lookup tries only starts that reach
into it (`lookup_terms`' `reach`): the être of peut-être finds peut-être, never peut; when none
matches, the part is looked up alone and its match painted where it is, so the moi of dis-moi
finds moi, never dis. The popup shows by the part, which may be on the line after the hyphen.
Child popups scan the same way. Spaces and punctuation still start none, and an automatic English
lookup needs its text to start with a letter; CJK only applies to Japanese, Chinese and
Korean, and Settings shows it only for those three. An English sentence ends at `.`, `!` or `?` (and any closing quotes or brackets)
followed by whitespace, at a line break, or at the end of its block. English entries show no
duplicate reading, furigana or pitch, and their text is marked `lang="en"`; Anki's reading and
furigana fields hold the expression, the archive's reading for an entry without one.

Every entry shows its pronunciations after its headword and reading, in every popup style and on
the Dictionary page, from the term `ipa` metadata of the lookup language's dictionaries that the Pronunciation role selects (on the Dictionary page, all of them), in their order:
up to four, each once, for the group's reading or a row naming the headword as its reading, compared
without spaces and stress marks. Commas and `|` separate alternatives. A phonetic `[x]` directly after
a phonemic `/x/` is dropped. Dictionaries list the endings of other forms in the same data, so a
value without a letter, starting or ending in `-`, or under half the first's letters is dropped.
Chinese `ipa` metadata is pinyin: its commas belong to the phrase, and a value repeating the reading
(ignoring spaces, hyphens and the script `ɡ`) is dropped; values tagged `zh_pron` or `Sinological-IPA` list
every dialect and romanization, and of those only Standard Mandarin's `/…/` values are kept. Korean `ipa` metadata can be
Hangul: a value repeating the word is dropped. They show between slashes, except Chinese and Hangul.

A term tagged `non-lemma` is a form entry: its glossary only names its dictionary forms, as
`[lemma, [inflection names]]`. A lookup never shows it as an entry when a form it names has one: it
lists those entries after the query's real ones, as inflected from the lemma, then the rule-based
results. Their inflection names are a rule candidate's when one reaches the same word and class
(translated), otherwise the dictionary's own first three, without its `alt-of`, `alternative`,
`redirected` and truncated `… and` names. A form it names that is itself a form entry leads on one step further (faite names fait, a form of faire), the further entry's names first, three names in all with at least one of each; a verb's aspect partner (стоять: imperfective of постоять) is another verb, and never followed from another word. In every lookup language but Japanese, the results after the
query's real ones are then ordered by their number of inflection names, fewest first, in the order
found otherwise, so a form entry naming three inflections follows a one-step rule candidate. When no
form entry of the query leads to an entry, the query's own rows show as they are, form entries
included; otherwise a form entry whose targets have no entry is left out. A form entry a rule
candidate reaches never shows as itself.

A term's glossary is read as definitions before it shows or goes to Anki: some dictionaries mark a
cross-reference with a lone `▶` and give its target as a deinflection entry, `[target, [rules]]`,
whose rules repeat the headword, so the marker is dropped and the entry reads as its target. The
Dictionary page's description, empty state and no-results hint name kanji, kana and the Japanese
its curated starter dictionaries only when the lookup language is Japanese. Settings >
Reader popup's Pronunciation dictionaries row chooses which dictionaries give them. Anki's `{{ipa}}` field holds
them joined by commas.

When no imported dictionary of the lookup language supplies definitions, the Reader popup says No
dictionaries yet with a Get dictionaries link to Settings > Dictionary, naming Japanese's starter
dictionaries or, for another language, saying No dictionary for Italian is imported. A lookup that
matches nothing in a book whose language is another lookup language (its primary subtag as a two-
or three-letter code, as for a dictionary) with no definition dictionary says No dictionary for that
language is imported, with the same link in place of Open in dictionary; otherwise it says No
imported dictionary matches this text or the words it starts with. The Reader reads the dictionary
list once for the lookup language and once for such a book's language. On the Dictionary page the
same offer stands above the search, and the source list then adds no message of its own; with a
definition dictionary it says Dictionaries with matches appear here, or No dictionary matches this
search after one. A source is listed only when it has matches, so a search with no results says No
matches for every source.

## Reader lookup

Settings > Reader popup's Scanning and results card saves `readerPopupCjkOnly`
("Only look up Japanese/CJK text"), default false. When enabled, automatic book
and child-popup gestures require at least one Han, Hiragana, Katakana or Hangul
character in the lookup text (in Korean, which spaces its words, the word under the pointer
must start with one); it applies only to Japanese, Chinese and Korean lookups, where Settings
shows it, and Thai and the other languages ignore a saved switch (see Lookup language).
Selection, shortcut, keyboard release, Shift,
click and hover are gated before reports/scans or native requests; rejected
gestures preserve browser selection and ordinary context menus. Changing it
cancels pending adapter scans and dismisses an English root popup without reflow.
Manual Dictionary searches, explicit headword/glossary links and Settings previews
remain available independently.

Above headwords reserve a shared annotation inset (15 px on the Dictionary page, 13 px in the
popup). Ruby readings are positioned above their bases without contributing to the
expression's row (38 px on the Dictionary page, 34 px in the popup);
voice, tags and actions center on that row in parent/child popups and both previews.

Reader popup and Settings preview pass the same four-role policy to native term and kanji lookup. Definition sources (word and kanji) filter SQL probes and retrieval before exact, prefix and deinflected winner selection or tag resolution; excluded sources cannot determine a match or contribute definitions/tags. Frequency sources independently filter word and kanji metadata, pitch sources independently filter word pitch metadata, and pronunciation sources word `ipa` metadata. Existing imported-source order, shorter starts, reading matching, deduplication, and safe DTO rendering remain intact. A retained popup/preview refreshes after policy changes or completed dictionary maintenance, clears obsolete match paint before requesting, and rejects earlier responses. The book renderer and browser selection are untouched; master/owning-trigger invalidation still dismisses Reader work.

Settings > Reader popup provides one row per role (Term, Frequency, Pitch and Pronunciation dictionaries) in a grouped list: the active sources by name under the role (`All imported sources · …`, the chosen names, `None`, or `No suitable dictionaries imported.`) and a single Choose… button, or Open dictionary settings when none is eligible. An accessible modal offers All imported sources, Selected sources, and None; Apply saves one role, Cancel/Escape preserves choices and restores opener focus. Removed and ineligible selections remain explicit and labelled unavailable; loading/failure/empty states are honest, with Retry and a Dictionary settings handoff. The popup preview in Settings > Reader popup always looks up the lookup language's word for "read" (読む, read, lire, lesen, читать, 읽다, 读…; `previewQueries` in `ReaderLookupPreview.tsx`; there is no query field), reusing `ReaderLookupPopup`, `LookupEntry`, kanji content, pronunciation availability, definition disclosures, frequency expansion and Dictionary handoff. It works with master/automatic triggers disabled, has initial/searching/no-match/safe-error states, and retains a separate neutral palette preview. Palette/custom colors/radius/dimensions/reading position and visibility/voice changes update existing result presentation without lookup; source choices and collection changes refresh with disposal/stale-response rejection.

The complete Lookup triggers card controls Mouse selection, Shift lookup, Keyboard shortcut, Click lookup, and Hover lookup, independently of book presentation. The master Enable reader popup switch gates all lookups before dictionary requests; standalone Dictionary remains independent. The adapter's optional `setLookupTriggers` updates section listeners and cancels timers without remounting/reflowing the book or changing browser selection. Disabling the master or the trigger owning a popup dismisses it, clears match paint, and rejects its pending response. Unrelated trigger changes keep the popup/result content. Reenabling requires a deliberate new gesture; an unchanged browser range's later key release does not reopen lookup.

Keyboard shortcut looks up selected text using Shift + Enter (default), Alt + X, or Ctrl + Space. Only the exact preset's modifiers match; repeats, composition, already-handled events, and input/textarea/select/contenteditable/textbox targets are ignored. The default is prevented only when an enabled shortcut finds non-whitespace book text. Keyboard-selection release lookup remains independently enabled under the master switch, regardless of Mouse selection or Keyboard shortcut. Shortcut handling records the range to avoid a second lookup on key release.

Shift lookup scans the touched character on Shift press or held-Shift pointer movement. Click lookup offers Left click, Double click, Right click + modifier (Shift + right click) and Middle click, the default. Hover lookup waits the saved Scan delay (0 ms by default, 0–1200 ms in 10 ms steps; 0 scans at once) over one character; movement within it keeps the deadline, movement to another restarts it. Movement off text, leaving the section, pointer press/cancel, a key, blur, scrolling, layout invalidation, settings changes, and disposal cancel pending hover. Trigger preference changes do not reuse an old pointer location or pending timer.

Gesture precedence: pressing/dragging cancels hover and suppresses scans during selection drags; a noncollapsed browser selection wins over Left click, even when Mouse selection is disabled. Double click uses touched-character extraction and suppresses that gesture's automatic selection lookup, retaining the browser range. Enabled Shift scanning takes priority over hover and ordinary left/double click while Shift is held. The configured Shift right-click action uses the click trigger and suppresses the context menu only if it handles readable text; ordinary/unconfigured/disabled/off-text context clicks keep the browser menu. Every pointer trigger reuses the same bounded extraction, ruby exclusion, placement, revision checks, and match highlighting. Each report identifies its owning trigger through `origin`; older unlabelled scans retain Shift compatibility. The book text toolbar's Look up reports the selection with the `menu` origin, which every trigger setting allows while the popup is on.

Popup close behavior governs Escape and outside pointer presses in both the app and book: Esc or outside click (default) accepts both, Outside click only ignores Escape, and Persistent until next lookup ignores both. An ignored Escape leaves the floating sidebar alone while a popup is open. Each new lookup replaces the previous popup. Navigation, contents jumps, scrolling/layout invalidation, book changes/disposal, master disable, and owning-trigger disable always dismiss and reject stale results. Clearing a browser selection still dismisses its selection-owned popup; pointer lookup never changes that range. Focus inside a dismissed popup returns to the reading area.

`src/features/reader/popupThemes.ts` defines Reader theme (default: the current Reader theme's background and text, its highlight as the accent, and borders and tags mixed from its text, kept readable as Custom's colors are, so the popup matches the page on a dark or light book), Application (inheriting the current application colors), Classic, Paper, Night, and Custom. The three independent presets preserve the Background, Text, Accent, Border, and Tag colors. Derived semantic tokens and the light/dark color scheme are set only on the popup and its Settings preview, including readable accent ink/actions and tag-category contrasts. Plain primary, secondary, muted, and accent text maintain at least 4.5:1 contrast on each preset's background and tag surfaces. Shared glossary, pitch, frequency, Kanji, and status content inherits these scoped tokens. Popup choices never recolor the Dictionary page, application, or book. Settings > Reader popup's Lookup appearance card holds every popup design choice: six pressable palette cards (Reader theme's swatch shows the current page), Custom's colors, width, height, font size, Font (the Reader's editable font menu of usable Asian-collection fonts, with its + font manager), line height, Rounded corners and Reading position, above the preview; a Rounded corners stepper (0-28 px in steps of 1, default 18 px) applies the saved radius to this preview and the actual popup only. Custom exposes the five swatch/HEX fields through ColorField. Complete colors save immediately; incomplete drafts revert on blur. Background, accent, and border stay exact. Custom semantic ink mixes toward the black/white anchor with greatest background contrast until it reaches 4.5:1 on both background and tag surfaces. The frequency stars' gold (`--popup-star`, set by every palette but Application) mixes the same way until it reaches 3:1 on the background, as a mark needs. A conflicting tag surface first mixes toward the background. Secondary/muted text, links, actions, and category-tag ink receive contrast protection; category hues stay scoped. Entered colors remain saved even when rendered semantic colors adjust. Custom color scheme derives from the background.

Successful Shift, click, and hover pointer lookups temporarily paint the longest matched start in the book as selected text looks: the same padded, rounded line marks in the current Reader Selection color. The adapter retains detached ranges for each scanned text node, skipping ruby annotations, and reports only a session-local `scanId` alongside the text, rectangle, and writing mode. `highlightPointerMatch(scanId, length)` accepts a Unicode-character length; `null` clears the paint and releases the scan. It paints the matched ranges as a layer of marks outside the section's body (`data-komori-lookup-marks`), like the selection's, colored through the adapter's existing color rules, without wrapping text, changing layout, or touching the browser selection. New scans clear the previous paint while searching; no matches or failed lookups leave no paint. Closing the popup, switching to a browser-selection lookup, changing the layout or book, and disposing the renderer clear it. Popup lookup revisions and adapter scan IDs both reject stale responses. A one-character kanji-only result highlights that character. Browser-selection lookup behavior is unchanged.

Holding Shift over book text also opens lookup through the same `ReaderSelection` report. `textSelection.ts` remembers the pointer within each displayed section and scans when Shift is pressed in the section or focused app, or when the pointer moves with Shift down. It uses the browser's caret hit-test, checks the boxes of the adjacent Unicode characters to find the one actually under the pointer (rather than the nearest insertion point), and reports text starting at that character, through inline elements within its containing block, stopping at a line break, another block, or the saved Scan length (1–64 Unicode characters, default 16); selections are looked up whole, up to 256 characters. Ruby annotations (`rt`, `rp`) are skipped. The rectangle belongs only to the touched character, in the Reader window's CSS pixels, with its writing mode. Off-text positions, whitespace, punctuation (、。「」 and the like) and ruby annotations report nothing; the same holds for scans inside a popup. Movement within the same character does not repeat the lookup; moving to another character replaces it. Releasing Shift keeps the popup open. While the popup shows a scan's word, another Shift press over that word looks nothing up, even after the pointer moved within it without Shift (the adapter keeps the scan, `pointerScan`, until `highlightPointerMatch(null)` releases it, and `textSelection.ts` asks it through `scanShown`); once the popup has closed, or over another word, Shift looks up again. A scan inside a popup follows the same rule for the child popup it opened (`onChildLookup` returns the child's id, and the parent knows its open child by `childId`). Hover and click triggers are unchanged. A scan uses detached DOM ranges and never changes the book's selection. Its section and app listeners are released with the section watcher. No capabilities or scripts are added to book content. Scans use the existing popup placement, stale-response handling, and closing triggers described below.

With Mouse selection on (it is off by default; keyboard selection release, Shift, the keyboard shortcut and a middle click are on), selecting text in the book looks it up in a popup beside the selection, with the same results the Dictionary page shows for that text. The adapter watches each displayed section document it hands the Reader (`src/features/reader/textSelection.ts`, attached as a section shows, released when its frame is let go or the renderer is disposed) and reports through `onSelectionChanged` only a `ReaderSelection` `{ origin, text, sentence, rect, writingMode }`: the owning trigger (`pointer`, `keyboard`, `shortcut`, `shift`, `click`, or `hover`); the selected text without ruby annotations (`rt`, `rp`), as the document holds it; the union of the selection's boxes clipped to the reading area (the host), or of all of them when none is within it, in the Reader window's CSS pixels; and the writing mode where it starts (`horizontal`, `vertical-rl`, or `vertical-lr`). It reports once a pointer's release has been handled (a pointer reports its selection again even when unchanged, such as a word selected again after its popup closed) and on a key's release only when the selection changed, so releasing a page-turn key or Escape reports nothing; a selection with only whitespace, or a collapsed one, reports `null` once. Book content gains no script, capability, or Komori object; the adapter adds only its own listeners. A window or reading-area resize invalidates the reported selection once through `null`, because its rectangle belongs to the previous layout; releasing a key in the unchanged browser range does not reopen it, while a deliberate new pointer selection can.

`ReaderShell` looks up the selection's trimmed text, its first 256 characters (by Unicode character) when longer, so it is within the native query limit; whitespace alone looks nothing up. `src/features/reader/lookupPopup.ts` places the popup at the saved width and height (480 x 440 px by default) when there is room, within the reading area (the viewport, beside a pinned sidebar) less an 8 px margin, 10 px from the selection : below horizontal text from the selection's left edge (to its right edge where the text runs right to left, `ReaderSelection.direction`), else above; beside vertical text before it in its reading order (left of right-to-left lines, right of left-to-right ones) from its top, else after it (on the phone, above or below it as for horizontal text). With room on neither side it shrinks into the larger one when that has at least 120 px, and otherwise lies over the selection, clamped to the area. The height is a maximum: a short entry gets a shorter popup that keeps its edge against the selection (one above horizontal text keeps its bottom), while the Settings preview keeps the full height. The popup (`ReaderLookupPopup`, a non-modal `dialog` named `Lookup: <text>`, in its saved popup theme above the book, footer, and sidebar) shares the Dictionary page's `lookupDictionary`, pronunciation, kanji links, tag ordering, pitch and safe glossary primitives. `LookupEntry` renders each matched headword compactly: a Japanese serif expression (28 px in the popup on a 34 px line, 32 px on the Dictionary page, under twice its 15 px definitions, so the meaning leads) with its 16 px reading beside it or, with Reading position Above (Settings → Reader popup, saved, default Beside), as furigana over each kanji run, aligned on the kana the headword shares with its reading (読み込む: 読[よ]み込[こ]む; a reading that cannot be aligned spans the whole word; each run's reading spans the run with its kana spread evenly over it, centered when wider). The reading beside the headword, its furigana and a kana headword stay plain; what follows the headword (its reading, stars, the matched start and the inflections) is centered on the headword's line; the matched start and the inflections, small interface text, sit in a box that is a line of the headword's own font and size (`--lookup-headword-size`), so they share its baseline whatever that font's ascent and descent, and rise from it to the headword's middle (`--lookup-headword-middle`: 0.38 of the headword's size for Japanese, Chinese and Korean, whose characters center on their em box, 0.25 for other scripts' lowercase, less the note's own middle, 0.27 em); a common word's `popular`-category tags (such as JMdict's ⭐) follow the reading as gold stars without a box, their notes as tooltip, and leave the tags; they sit in such a box too, and rise to the headword's middle less their own (0.37 em, a star's and a one-character tag's). A shorter matched start (`← 読`) and inflections follow as small muted notes. Voice, Open in Dictionary and Add to Anki end the row as identical plain icons without a box or circle (30 px, 28 px in the popup), centered on the headword's own line. Under the row, every frequency shows in small close boxes (one per dictionary, its consecutive values together, no More control). With Show pitch, a `Pitch` row follows (`pitchAccent.ts`: `pitchPatterns` merges agreeing sources, `pitchMarks` places the marks): each pattern in returned order is drawn on the reading as accent dictionaries do, a 1.5 px accent line over each high mora, a step down after the mora where it falls, a dashed ring on a devoiced mora and ° after a nasal one, then its `[position]` and italic tags, the patterns separated by commas; its sources show only in its tooltip; a reading that is not kana keeps the position alone. Each pattern's tooltip gives its position, tags and sources, and screen readers hear one phrase per pattern: position, tags, nasal and devoiced morae and sources. Then, for each dictionary in the order it first matches, its name as a small tinted label that folds its definitions (`Collapse <title> definitions`, initially expanded), its other tags after it in small italics separated by `·` (every one, no More control), and its definitions as one list, numbered when it has more than one. One rule separates headwords. The popup is a borderless floating sheet with a soft offset shadow; the Dictionary page keeps its existing expandable cards. It has searching, no-match, and path-safe failure states, and each entry, and a one-kanji kanji entry, has its own Open in Dictionary action; the no-match state offers one for the query. A popup lists at most the saved Maximum results (1–64, default 5) headwords. Its visible results/query summary and Close lookup button are omitted; the complete query remains in the accessible dialog name. There is no separate action bar, so definitions scroll independently even in a small reading area. It has no source rail. Each selection is a new popup with its own lookup, so a newer selection replaces a pending one and a stale or closed popup's response is discarded. It follows the close behavior described above; navigation/layout invalidation and selection clearing remain independent of Escape/outside-click preferences. With Child popup levels above 0 (0–20, saved, default 5), a Shift scan, hover or mouse selection inside a popup (following the book's trigger settings, scan delay and scan length), a headword kanji, or a glossary term link opens a child popup for that text, placed beside it as for a horizontal selection; each level can open the next up to the saved depth. Child popups keep the root lookup's sentence and book for Anki and do not paint the book. A press inside a parent closes its children, Escape (or Back on the phone) closes the deepest popup first, and every other dismissal closes them all. Closing a child that held focus gives focus back to what opened it in its parent (the book when that is gone). With 0, headword kanji and glossary term links open the Dictionary page searching that text at `/dictionary?q=<text>`; Open in Dictionary always does: the route opens the page afresh for each query and the page searches it as it opens, with it in the search field.

Popup style Dictionary (Settings → Reader popup) renders each headword with `DictionaryLookupEntry` instead: the headword with its reading always as furigana (whatever Reading position says, which Settings then disables), each run's reading right on its kanji (positioned out of the line, as in Standard, so a popup font's tall ascent adds no gap, and every line keeps room above it for readings, so a wrapped headword's readings stay off the line above), over a thin rule; then, for each dictionary in the order it first matches, its definitions together right under its name, a small tinted label in the interface font (shown or hidden with Show dictionary names; the section keeps it as its accessible name), with more room between dictionaries than within one, one list item per definition, numbered with circled numbers (`@counter-style komori-circled`, ① to ⑳, then decimal) when the dictionary has more than one, and unnumbered when it has one. A definition's consecutive plain-string glossaries join on one line with `; `; structured content renders through the same safe glossary primitive, its own numbered lists also circled unless they set their own markers. It has no voice, tags, start or inflection notes, frequency, pitch, Add to Anki or Open in Dictionary; a one-kanji kanji entry shows no frequencies and no action, and the no-match state no Open in Dictionary. Headword kanji and glossary links, triggers, scanning, child popups (which take the same style), placement, palette, corners, size, text size and line height are unchanged. Settings disables the Anki, Voice, pitch and frequency switches while the style is on, keeping their saved values for Standard. `readerPopupFont` sets `--popup-font` on the popup and its preview: the chosen family, then the included Zen Old Mincho, then Microsoft YaHei, Microsoft JhengHei and Malgun Gothic, then `serif` (`popupFontStack`). With the default Zen Old Mincho, a Chinese lookup leads with Microsoft YaHei (Microsoft JhengHei for Traditional Chinese) and a Korean one with Malgun Gothic, since Zen Old Mincho lacks many Chinese characters and all Korean ones. Standard uses it for the headword, its reading and the definitions (the Dictionary page keeps its serif headword); the Dictionary style for all of its entries. The popup is in Komori's own window, not the book's frame, so `usePopupFont` declares the chosen Google or uploaded font's available faces and Zen Old Mincho's (`popupFontFaces`, through the managed `komori-font` URLs the main window's CSP allows) in one `<style id="komori-popup-fonts">` in the document head, kept after popups close, since font files are served without caching. The Reader calls it as a book opens, so the first popup already shows in the font.

## Dictionary subsystem

Starter dictionaries (`dictionary/starter.rs`) are a native-owned onboarding
workflow. The empty Dictionary page links to Settings > Dictionary, where readers
can independently download curated, freely licensed sources for the chosen lookup language
(for Japanese, two Japanese–English dictionaries, a word frequency list, a kanji dictionary
and a proper-name dictionary; for every lookup language, Wiktionary dictionaries and their
IPA; `ACKNOWLEDGEMENTS.md` credits each), or use the manual ZIP picker. The offer is one
grouped list, a row per source with its description, attribution, Source and license
links, and a Download (or Retry) button whose accessible name includes the source;
source/license actions accept only a curated ID and resolve the browser address natively.
A frequency list alone supplies metadata, not definitions. Installations without a starter
workflow keep the ordinary source management.

`get_starter_dictionaries`, `download_starter_dictionary`,
`dismiss_starter_dictionaries` and `open_starter_information` expose only curated
IDs, public descriptions, phases and byte counts, never download URLs or paths.
Each source names its lookup language and definitions language; Settings shows the lookup
language's, for the appearance record's `starterDefinitions` when that language has it, else the
interface language, else English. Wiktionary dictionaries and their IPA pronunciations (`wty-*`, from
the `daxida/wty-release` Hugging Face dataset) are listed for each lookup language and any of the 20 definitions languages they exist in, where the dictionary is at least 100 KB and its IPA 50 KB (smaller ones hold almost nothing), at one
pinned commit with each file's SHA-256; they may redirect once to an `.hf.co` CDN host. Saved
statuses go by source ID, so a source can be removed or moved. A definitions language outside the lookup languages
takes the system's name for it, and Kurdish, which Android's WebView cannot name, Komori's own.

The native catalog (`src-tauri/src/dictionary/starter.rs`) pins each GitHub-hosted
source to a release and its SHA-256 digest. The journal stores each status under its
source's ID, so removing or reordering a source never moves a status onto another, and drops
an ID no longer offered; a journal from before, saved by position, is read that way, and a source
not in it starts ready. The frequency list comes from its publisher's download endpoint, which has no pinned digest. WinHTTP (on the phone, Komori's reqwest client) uses
HTTPS and normal certificate verification, 10/15-second request timeouts, a
600-second transfer bound and a 128 MiB download cap. Automatic redirects are
disabled: only one GitHub redirect to the corresponding repository's signed
release-assets path, or for a Hugging Face file one redirect to an `.hf.co` host, is
accepted; other redirects are refused. Content lengths,
nonempty payloads, pinned hashes where available, ZIP CRCs, duplicate entry names,
20,000-entry/2 GiB expanded bounds, 512 MiB per-entry bounds, the dictionary index,
expected source title and required term, metadata or kanji bank are checked before import.
The existing transactional importer validates bank schemas and deduplicates by
title/revision under its shared write lock. Ordering, popup role eligibility,
lookup, removal and compaction remain the same for these imported sources.

One native starter operation runs at a time, with downloading (received/total
bytes, indeterminate when unknown), verifying and importing phases, followed by
added, already installed, failed or interrupted outcomes. An attempt that panics ends
as failed, and a store write that panicked (rolled back with its transaction) never blocks
later imports, removals, moves or language changes. Native snapshots and
revisioned main-window events keep the operation independent of page lifetime;
Settings subscribes before loading a snapshot, ignores older responses, blocks
competing controls while pending and refreshes dictionaries after completion.
An application-lifetime listener also notifies Dictionary/Reader consumers when
the download finishes while Settings is closed, without remounting the book.
The onboarding choices remain available after the first import until Done; a
nonempty installation resumes only a previously started, undismissed workflow.
Empty installations always expose the offer. A small bounded native journal in
`starter-dictionaries` retains outcomes across restarts. Interrupted work becomes
retryable, never automatically downloads or resumes; a retry safely discovers a
revision already committed. Each outcome records the imported title; the list says a source
is added only while a dictionary with that title is installed, so a removed download
(or a journal from before titles were recorded) is offered again as Download. Only known staging files are cleaned on startup and
after an attempt. Archives are never extracted, and the importer opens completed
staging bytes read-only. Reparse points are refused. No persistent archive copy or
automatic dictionary update is introduced.

Each source's provenance and license page is linked from the offer and credited in
`ACKNOWLEDGEMENTS.md`.

`list_dictionaries` reports native-owned `hasDefinitions`, `hasFrequency` (term
`freq` or any kanji metadata), `hasPitch` (term `pitch`) and `hasPronunciation` (term `ipa`)
independently, all four stored per dictionary at import (and recomputed from the rows a phone copies), so listing reads no imported rows. The
Reader reads the list once per open book, as dictionaries change, for all its
lookup popups.
Definitions require a term with a nonempty glossary, rules or tags, or a kanji row;
empty term-bank placeholders alone do not qualify. Row counts remain the imported
counts. Term-source selection, Anki definition choices and native exact/prefix/
deinflection probes use this eligibility; frequency/pitch metadata remains
independent. Term banks whose glossaries are all empty `[]` therefore supply frequency data
without an empty definition source or false term matches. Native lookups accept
an optional bounded `SourcePolicy`; omission retains all-imported standalone
behavior. Role filtering uses bound JSON ID arrays in SQL, never interpolated
caller SQL or frontend post-filtering. Dictionary import, reorder,
and removal APIs notify mounted source/Reader consumers after completion; source
lists reload in native order without redesigning maintenance.

Kana-only matching starts rank the most frequent groups first: by each group's best
rank in the rank-based frequency dictionaries (`frequencyMode` `rank-based`, among its
returned frequencies), groups without one after all ranked groups, so よむ lists 読む
before a rare kana-written entry; occurrence counts never rank. Equal ranks, and groups
without one, rank exact kana expressions first, then matching
readings marked usually written in kana, then other kanji headwords. Deinflected
groups compare their dictionary form and use the same tiers across that start's
exact and candidate groups before result limits apply. `uk` term tags and
the structured-content `misc-info`/`uk` sense marker identify usually-kana forms;
ordinary prose does not. A stored glossary is parsed for that marker only when its text
contains `misc-info` or a `\u` escape, so a lone kana's thousands of candidates are
mostly never parsed. Sorting is stable within each tier, preserving source,
score, row and candidate order, metadata and deduplication. A start containing
kanji keeps its previous ranking; shorter-start and rare-particle handling remain.

Any start's first group with a rank in the rank-based frequency dictionaries leads that
start when the groups before it have none: an exact or less inflected entry that no
frequency list knows (書いた in a learner's dictionary, a Pixiv tag 寝ろ, an album called
見て, 食べさせる for 食べさせられた) follows the dictionary form it would otherwise hide.
A ranked exact entry leads however much rarer it is (高さ before 高い); without a ranked
group, or without a rank-based dictionary, nothing moves.

Keep these concerns separate:

- dictionary import/indexing
- dictionary management UI
- standalone search UI
- result rendering
- Reader lookup trigger behavior
- Reader lookup popup
- source selection

The Reader lookup popup reuses the Dictionary page's lookup and result rendering, `src/features/dictionary/DictionaryResults.tsx` (see Reader lookup).

`src-tauri/src/dictionary/archive.rs` reads a dictionary archive read-only. It requires a root `index.json` with a title, a revision, and `format` (or `version`) 2 or 3; format 1 has another row layout and is refused. It lists the root-level `term_bank_N.json`, `term_meta_bank_N.json`, `kanji_bank_N.json`, `kanji_meta_bank_N.json`, and `tag_bank_N.json` entries in bank-number order and reads one bank at a time into typed rows; glossaries, meta data, and kanji stats stay their original JSON text, and an empty reading is read as the expression. A tag row is exactly a name, category, order (any number), notes, and score (any number) as the format defines them; nulls and other shapes are invalid banks. Optional `index.json` `tagMeta` is an object keyed by tag name; each value is an object with optional category, order, notes, and score fields, defaulting to empty strings or zero. Mistyped or unknown fields, or another `tagMeta` shape, make the index invalid. Styles and media are not read. Like browsers (whose `JSON.parse` and ZIP reader allow it, and which real archives rely on), it ignores ZIP CRCs, skips a leading BOM, and reads unpaired UTF-16 surrogate escapes as U+FFFD. `index.json` is capped at 1 MiB, a bank at 512 MiB and 3,000,000 rows, and an archive at 10,000 banks and 8 GiB of banks, both declared and read (several times what 125 real dictionaries hold: at most a 193 MB bank, a bank of 1,000,219 rows, 772 banks and 2.7 GB; media entries are not counted); past a limit the archive is refused as too large, which the import result says (This dictionary is larger than Komori can import), never as a damaged one. A bank's rows become typed entries as they are parsed, so no second copy of the bank is held. Failures are typed (unreadable, not an archive, missing or invalid index, unsupported format, entry too large or unreadable, invalid bank); entry names and parse details in them are native diagnostics.

`src-tauri/src/dictionary/store.rs` owns `<app_data_dir>/dictionaries.sqlite3`, a database of its own beside the library catalog, resolved and migrated once at setup and kept in managed native state. Schema version 11 has a `dictionaries` table (autoincrement ID, title, revision, format, sequenced, the optional index fields, the four row counts, import time, enabled state, position, definition, frequency, pitch and pronunciation eligibility, lookup language; title and revision unique together) and `terms` (with the archive's reading of a Turkish row kept bare, `written_reading`, else null), `term_meta`, `kanji`, `kanji_meta`, and `tags` tables keyed by that ID, with B-tree indexes on term expression, term reading, term-meta expression, kanji and kanji-meta character, tag dictionary and name, and the dictionary ID of terms, term meta, kanji, and kanji meta. Older stores migrate in place when opened, each step in one transaction that never re-reads archives or changes IDs, positions or imported rows (except Turkish readings, below): the dictionary-ID indexes are built, the enabled and position columns are added (position starting at each dictionary's ID, so import order is kept), `has_definitions`, `has_frequency`, `has_pitch` and `has_pronunciation` are derived from the stored rows, every `enabled` flag is set to 1, and each dictionary's `language` is its declared supported source language or Japanese; version 10 gives a Turkish dictionary's readings their bare spelling, as imports into Turkish do, keeping the archive's as `written_reading`; a store already at version 10 kept none, so version 11 records the expression for a reading that is only its expression's bare spelling, as moving out of Turkish then assumed. A step that finds its column already there does not add it again. New imports record the eligibility flags in their import transaction. The enabled column and DTO flag remain for storage compatibility; there is no enable/disable command. Popup role choices in the separate appearance record are untouched: All includes these restored sources and new imports, Selected keeps exactly its saved IDs (including unavailable IDs), and None or an empty explicit selection never falls back to All. Standalone Dictionary searches all eligible imported sources. Tag rows keep every imported bank definition in bank order (name, category, `sort_order`, notes, score), duplicates included, followed by `tagMeta` definitions in index source order. A bank definition wins when the same name appears in both. Tags belong to their dictionary ID and go with it. A store that predates tags gains the empty `tags` table; its dictionaries have no tag rows, since their archives are not kept. Glossaries are deflate blobs at the default level, one per term; term-meta data, kanji meanings (a JSON array), and kanji stats stay JSON text. A store from a newer Komori is refused before anything in it changes (its version is read before the journal mode is set). The database is in WAL mode (journal capped at 64 MiB after a checkpoint), so it stays readable while an import writes; this costs about a quarter more import time than a rollback journal.

`import_dictionaries` takes the lookup language to import into (Japanese when absent) and opens an `rfd` picker for one or more `.zip` archives; cancellation opens nothing and writes nothing. Imports run one at a time. Each archive's index is read first; a dictionary with the same title and revision already stored is refused as `alreadyImported` (another revision of the same title imports beside it). Otherwise one transaction holds the whole archive: banks are read, checked and written one at a time inside it, each bank checked in full before its rows are written (tag banks last, then index `tagMeta`), glossaries are compressed across the available cores, and the row counts are recorded last. Any archive or storage failure rolls the whole archive back. Stop on the progress notice (`stop_bulk_operation` with the operation UUID) ends the batch before its next archive: the archives imported stay, and the rest are not read or listed. Each archive gets a typed result (`imported`, `alreadyImported`, `invalid`, `tooLarge` for one past an archive limit, `unreadable`, `failed`) with its file name and, once read, its title, never a path; archive diagnostics stay native. `list_dictionaries` returns each dictionary's ID, title, revision, the legacy `enabled` flag (always true since version 7; no command changes it, and lookups ignore it), and row counts in the reader's order: ascending position, then ID. A newly imported dictionary is enabled and goes last (one past the highest position).

`remove_dictionary` takes one dictionary ID plus the optional operation UUID. Imports and removals share one lock, so a removal waits for a running import. In one transaction it deletes the `dictionaries` row and every term, term-meta, kanji, kanji-meta, and tag row with that ID, through the dictionary indexes; any storage failure rolls it back with every row kept. Its `results` field reports a typed `removed`, `notFound` (no dictionary has that ID), or `failed` status, never a path or database diagnostic. The source archive is not involved, since Komori keeps no reference to it. The freed title and revision can be imported again, under a new, higher ID, so it lists after the dictionaries already there. After successful removal, the command automatically reclaims freed pages and returns maintenance separately from the removal status.

`remove_dictionaries` takes a list of dictionary IDs plus the optional operation UUID and removes them under one hold of the same lock, each in its own transaction exactly as `remove_dictionary` does, so a failure rolls back only that dictionary and keeps the removals before and after it. Its `results` array contains one `{id, status}` per requested ID in request order, with the same typed `removed`, `notFound`, or `failed` status and never a path or database diagnostic; a repeated ID is `notFound` once it has been removed, and an empty list returns no results. The other dictionaries' rows and positions are untouched (positions are not renumbered, so the order is kept).

`move_dictionary` takes one dictionary ID and a zero-based position only (a position past the end means last; a negative one is refused by the command), sharing the same lock. In one transaction it moves that dictionary to the position and renumbers every dictionary's position from 1 in the new order; any storage failure rolls it back with the old order kept. It returns a typed `moved` (including when it was already there), `notFound`, or `failed` status, never a path or database diagnostic; no other row changes. The order lasts across restarts, imports (a new one goes last), removals (the others keep their order; a dictionary imported again goes last), and source-policy changes. The position is not returned: the list's order is the order.

`set_dictionary_language` takes dictionary IDs and a lookup language and, under the same lock and in one transaction, sets each one's language, returning how many exist; nothing else changes. Positions stay one store-wide order: a language's list shows its dictionaries in that order, and moving one within it places it right after the dictionary shown before it (or before the one after it), leaving other languages' order as it was.

`get_dictionary_store_size` returns the store's size on disk in bytes: `dictionaries.sqlite3` plus its `-wal` log (the small `-shm` index is not counted), or a fixed message when it cannot be read. After a dictionary removal that leaves free pages past the threshold above, the store's compaction shares the same lock, so it waits for a running import. It runs `VACUUM`, which rewrites the database without its free pages, then a truncating WAL checkpoint, which copies the rewritten pages into the database file and empties the log, so the file shrinks at once. `VACUUM` builds its copy in the temporary directory and writes it back through the log, so it needs free disk space of up to about twice the store while it runs. Every dictionary, row, and position stays; rows keep their relative order, which lookups and tag resolution follow. Its outcome is a typed `{status: "compacted", sizeBefore, sizeAfter}` (sizes as above, measured before and after), `{status: "notNeeded"}` below the threshold, or `{status: "failed"}` in the removal batch's maintenance result, never a path or database diagnostic (debug builds log them). A failed `VACUUM` leaves the store as it was; the checkpoint waits up to five seconds (the connection's busy timeout) for a lookup still reading, and one blocked longer is reported as `failed` too, with the store intact and usable, and a later checkpoint copies the pages back. Compaction runs only after successful dictionary deletions, with the separate maintenance outcome described above.

`get_library_store_size` returns `library.sqlite3`'s size in bytes. After a removal the catalog's `VACUUM` rewrites it without the free pages that removed books, replaced covers and thumbnails, and other deleted Komori data leave behind; it waits for other connections (such as a cover request), needs free disk space of about the catalog's size and keeps every book and its saved state. Settings → Storage (`src/features/storage/StorageSettings.tsx`) shows the Library and dictionary sizes above the backup cards; removals compact their store on their own.

Settings shows a Dictionary sources card (`src/features/dictionary/DictionarySources.tsx`) with one grouped box: a Lookup language row, initially the lookup language, choosing whose dictionaries the card lists, adds to and moves; an Installed dictionaries header row with a secondary Add dictionaries button, then the imported sources in lookup order as hairline-divided rows with their counts and revisions. A link to Reader popup explains where Term, Frequency and Pitch sources are chosen; there are no per-source switches, Off labels or visible position numbers. Each row has a three-line (≡) handle. Only a primary pointer press on that handle starts a drag; row text remains available for ordinary selection and touch scrolling. The stationary list owns pointer capture while ID-keyed rows preview movement in either direction. Crossing row middles previews order; held within 48 px of the scrolling page's top or bottom edge, a drag scrolls the page (up to 16 px a frame) so a row can reach any place in a long list. Dropping elsewhere calls `move_dictionary`, while cancellation, lost list capture or an unchanged drop writes nothing. Movable handles use grab/grabbing cursors. Focusable rows retain Alt+Up/Down, end no-ops and ordinary arrows; focus follows the moved dictionary ID through pending and completed writes. A polite live region announces the saved position, without putting numbers back in the rows. Failed moves restore the old order with an error; a missing ID reloads and explains its removal. Pending import/removal/move disables Add, the selection boxes, Remove and reordering; while an import, a removal or a starter install runs, a disabled handle's tooltip, and a drop or Alt+Arrow move refused meanwhile, say that another operation is still running. An Alt+Arrow pressed again while the card's own move is saved (a held key repeating) is ignored without a message, and the next press after it moves the row on from its new place. A move being saved also disables the Lookup language row, so its announcement and refresh are for the language shown. Late list responses and disposed-page refreshes are ignored.

Each row's Remove button opens a confirmation naming its title and revision and stating that its original ZIP is not deleted and can be imported again. Failed or rejected removals leave the dialog open with the row intact; an already-removed ID closes it, refreshes and explains the outcome. Every row has its own selection box before its handle: checking one shows the selection bar, styled like the Library's (plain buttons, Remove in red, a round ✕): the count, Select all, a Move to… menu of the other lookup languages (calling `set_dictionary_language`, then naming from the list read afterwards what moved and what was already removed), Remove and the ✕ (Clear); Ctrl+A selects every installed source when pressed within the list, or anywhere once something is selected, and Escape or Clear empties the selection. Rows keep dragging, keyboard moves and their own Remove while selected. The bar's Remove confirms once with every title/revision in a bounded list and the same ZIP safety statement. Bulk results retain successful deletions, explain missing/failed items and keep failed IDs selected; rejected commands keep the dialog and list. Import outcomes explain every archive not added, and native progress/maintenance feedback survives page remounts. Reclamation is automatic after deletion, with sizes in Settings > Storage.

`lookup_terms` trims an exact query and refuses more than 256 characters or 1024 UTF-8 bytes; an empty query returns no entries. It returns `{text, groups}`: `text` is the text the first groups match, each group's `text` is the start of the query it matched, and each group's `deinflection` is `null` unless it was reached as an inflected form. It finds terms whose expression or reading equals the query, inflates their glossary JSON natively, and groups by expression and reading. A glossary that does not read back (such as one nested deeper than the JSON parser's 128 levels) or reads back as over 2 MiB is returned empty and marked `unreadable`, and the entry says This definition could not be shown, so one broken entry never hides the other dictionaries; an unreadable frequency, pitch or kanji row is left out. The returned glossaries reading back as over 32 MiB in all still refuse the lookup. A non-kana term whose stored reading equals its expression (the archive reader’s fallback for an omitted reading) joins the first matching supplied reading in dictionary/score order, retaining every definition in its source order. Supplied readings stay separate, including historical variants and homographs. Without a matching supplied reading, the expression-only entry stays as-is. Reading queries also include these expression-only definitions when an eligible term supplies that reading; unselected sources and rejected word classes cannot supply it. Frequency and pitch filtering uses the resulting group reading, without altering stored terms or archives. When no selected dictionary (one the lookup's source policy selects for definitions) has such a term, it tries the query's starts from longest to shortest, by Unicode character (so a supplementary-plane character is never split), and returns the groups for the longest start a selected dictionary matches, exactly or deinflected, with `text` set to that start: 読書する returns 読書's groups. Each shorter start that a selected dictionary matches, exactly or deinflected, then lists its groups after them in the same per-start order, longest start first (its translator, at commit 67db60d, collects every start's entries, keeps an entry at its longest start, and sorts by source length first); a group (expression and reading) an earlier start listed is not repeated, and each group's `text` names its start. With a typical Japanese–English dictionary, 日本語で lists 日本語, then 日本, then 日; 食べ物を lists 食べ物, then 食べる (continuative) for 食べ, then 食; 読みますか lists 読む (polite) for 読みます, then 読み, whose 読む (continuative) is not repeated. A query that a selected dictionary matches exactly as a whole lists only its own groups and forms, as before (読む, 今日は, 読み with 読む as its continuative). Shorter starts are listed while fewer than 8 starts (the longest included) and 32 groups are listed: a shorter start's groups past the 32nd are cut, and the longest start's own groups never are (いった lists its 13 forms, then 19 of い's groups). An optional `maxResults` (1–64, the Reader popup's Maximum results) cuts every group past it, the longest start's included. An optional `reach` (the part of a hyphenated word a Reader scan started on, see Lookup language) tries only starts longer than that many characters. A longest start that is a shorter matching start plus one trailing particle (が, を, は, に, へ, と, で, も, の, か, や, ね) lists after that start when its best rank in the rank-based frequency dictionaries (`frequencyMode` `rank-based`, among the returned frequencies) is more than ten times rarer, or it has none while the shorter start has one; the shorter start then names `text`. 誰がやった lists 誰 (だれ, rank 60) before the poetical 誰が (たが, rank 48528), and それは and 何を follow それ and 何, while 特に and 誰も stay first. Without a rank-based frequency dictionary the longest start leads. Each start (the whole query first) is tried exactly and as an inflection of every dictionary form it may be, and the first start with any match wins, so a longer deinflected start beats a shorter exact one (読んでみる matches 読んで as 読む). Within the kana tiers above, its exact groups come first, exactly what an exact lookup of that start returns, then each matching form's groups in candidate order; a group (expression and reading) reached more than one way is listed once, the first way, with that way's terms. した prefers する and the usually-kana 為る as する (past) before 下 and 舌; きた returns 北, then 来る (past) and the ichidan 着る (past); いった returns the godan verbs read いく (行く), いう (言う), and いる (要る), each (past). A `vs` candidate ending in `する` with a nonempty stem is followed, as a form of its own with the same inflections, by that stem, matching only terms whose rules or definition tags name `vs` (by whole name), as common Japanese–English dictionaries store their する-nouns without する and with no rules, naming `vs` among their part-of-speech definition tags (勉強: `n vs vt`): 勉強して returns 勉強's `vs` senses as 勉強 (-te), and a term stored with する (研究する) is listed before its bare noun (研究), each group once. The searched text is not a candidate, so 勉強する still matches its start 勉強 exactly, and an exact match of the whole start (研究する) is unchanged. Japanese deinflection is a table-driven rule set in `src-tauri/src/dictionary/deinflect/ja.rs` covering every transform in the standard Japanese transforms (`ext/js/language/ja/japanese-transforms.js` at commit 67db60d), written for Komori in its own table form rather than copied: each rule replaces an inflected ending (for the honorific ます stems in い, such as いらっしゃいます → いらっしゃる, a whole word) with a shorter form's ending, applies only to text of the word classes it inflects (the searched text itself takes any rule), and gives the result that form's classes. The classes are the dictionary format's: the dictionary forms `v1`, `v5`, `vk`, `vs`, `vz` (ずる verbs, 信ずる), and `adj-i`, where the ichidan dictionary form is kept apart from the progressive's contracted `てる`/`でる` (so the continuative's ichidan form never takes it) and the godan dictionary form apart from a short causative ending in `さす` (which takes no passive) or in another `す` (which does); and the intermediate ます, ません, て, た, ば, ゃ, ん, なさい, and adverbial く forms, which are never looked up. Each transform covers ichidan, godan, 来る (also spelled 來る), する (also 為る), and ずる verbs where it applies, 行く's irregular forms in every spelling (行く, いく, 逝く, 往く), godan う verbs whose past is `うた` (問うた, こうた, のたもうた), and i-adjectives. Komori departs from the table in a few places: an i-adjective's `くて` takes only the searched text and the Kansai-ben adjective て form (高うて), so the progressive, completive, and preparatory never reach an adjective; a rule usually written with an empty ending that reaches a ます, ません, or ん form keeps the ending that form needs (`ますれば`, `ますまい`, `ませんでした`, `んかった`); the contracted completive keeps its own `行っちゃう`/`いっちゃう` rules before the general `っちゃう`; the potential or passive comes before the passive, so 来られる is 来る as the potential or passive; and it adds the plain negative imperative `な` after a dictionary form (読むな → 読む), usually left to the scanner. The inflection names, from the dictionary form outward in each chain, are: `past` (`た`/`だ`, `ました`, `でした`, the i-adjective `かった`), `-te` (`て`/`で`, `まして`, `くて`), `negative` (`ない`, `ません`, `くない`), `polite` (`ます`, `くあります`), `volitional` (`う`/`よう`, `ましょう`, `かろう`), `volitional slang` (`っか`, 行こっか), `negative volitional` (`まい`), `progressive` (`ている`/`でいる`, `てる`/`でる`, `てゐる`, `ておる`/`でおる`, `とる`, and `ないでいる` after the negative), `completive` (`てしまう`/`でしまう`, `ちゃう`/`じゃう`, `ちまう`/`じまう`), `preparatory` (`ておく`/`でおく`, `とく`/`どく`, and `ないでおく`/`ないどく` after the negative), `-cha` (`ちゃ`/`じゃ`, the contracted `ては`), `conditional` (`ば`), `contracted` (`ゃ`, the contracted ば form: 読みゃ → 読めば → 読む, conditional then contracted), `-tara`, `-tari`, `-zu`, `-nu`, `-n` (the negative `ん`, 知らん), `-zaru`, `-neba`, `-nbakari`, `-ntosuru`, `desiderative` (`たい`, itself an i-adjective: 食べたかった → 食べる, desiderative then past), `-sou` (`そう`), `-sugiru` (`すぎる`/`過ぎる`), `-nasai` (`なさい`), `-garu`, `-yagaru`, `-ge` (`げ`/`気`), `-sa` (the noun `さ`), `adverbial` (`く`), `causative` (`せる`/`させる`), `short causative` (`す`/`さす`), `passive` (`れる`), `potential` (`る` after the imperative stem, `できる`, `これる`), `potential or passive` (`られる`), `imperative`, `negative imperative` (`な`), `negative imperative slang` (`んな`), `continuative` (the ます stem: 読み → 読む), `-mu` (the archaic `む`), `-fu` (the historical `ふ`), `attributive` (the adjective `き`), `-e` (an adjective's slang `え`: すげえ → すごい), `n-slang` (r-column syllables before n: 分かんない), and `kansai-ben` (the Kansai-ben negative `へん`/`ひん` and the verb and adjective て, た, たら, たり, く, and negative forms: 買うた → 買う, past then kansai-ben). A core rule set (the past, て, negative, polite, `ましょう`, progressive, completive, and preparatory endings above, without their ずる, 為る, 來る, 逝く, 往く, うた and honorific forms) comes first: within a step, candidates reached through those rules alone come before any other, and the other forms follow them. A candidate is at most 6 rules from the start (読まされていました → 読む takes six: short causative, passive, -te, progressive, polite, past; 読まされていませんでした's longest match is its start 読まされていません), a start yields at most 64 candidates (none of the format's test texts yields more than 25 within six steps), fewest steps first then in rule order (a specific ending before a general one), a form reached again with the same classes is listed once, the first way, and only candidates of a dictionary word class are looked up. An exact match keeps its exact groups first and unchanged, and the other forms can follow them (しまう lists 占む as its archaic volitional after its exact groups; みんな lists 見る as the negative imperative slang after 皆). A candidate matches, by expression or reading, only a term in a selected dictionary whose space-separated rules name one of its classes, and its groups keep only such terms (よんだ returns 読む and 詠む but not a noun read よむ), with the same metadata as an exact lookup; each such group's `deinflection` is `{form, inflections}`, the candidate text and its inflection names (above) from the dictionary form outward (読みませんでした: polite, negative, past). Every matching candidate of the winning start is returned, within the step and candidate bounds. Only starts of at most 64 characters are tried (well above the longest expressions real dictionaries hold), each an indexed existence check plus one indexed query per dictionary-class candidate (two for a `vs` candidate ending in `する`); the winning start then reads each matching form's groups, and listing the shorter starts tries each remaining start the same way. In a release build a 256-character query takes a few milliseconds at most. When no start matches either, `groups` is empty and `text` is the trimmed query. A start or form matched only by a dictionary the source policy leaves out is skipped. English lookups use English rules and dictionaries instead (see Lookup language). Terms retain dictionary ID/title, definition tags, rules, score, sequence, and term tags; dictionaries follow the reader's order (position, then ID) and rows within one dictionary follow descending score. Each term also returns `tags`: every name in its definition tags, then its term tags, once each in that order (only U+0020 separates names, so a no-break space such as the one in `priority form` stays inside one name), resolved against the tags its own dictionary ID imported, using the first definition in bank order. A resolved tag has its name, category, order, notes, and score; a name with no stored definition in that dictionary (including every name from a dictionary imported without tags or before schema version 2) has only its name. Another dictionary's tags are never used, and the original definition-tag and term-tag strings are returned unchanged. Frequency term-meta rows for each expression accompany the groups in dictionary order, limited to a group's reading when the meta data specifies one, compared as groups compare readings (without spaces and stress marks), as pitch rows are. Pitch term-meta rows accompany the groups as `pitches`, with dictionary ID/title and their original JSON data in dictionary and row order. A pitch row must have a nonempty string reading and a pitches array; an entry's position is a nonnegative integer or, as the format also allows, a pattern of H and L morae, returned as the position it draws on the row's reading, counted in morae as the drawing counts them (high then low, `HLL`: 1; low then high to a fall, `LHHL`: 3). The format gives a pattern per mora of the word, so one high to its end cannot tell heiban from odaka (はな `LH`: 0 or 2) and is left out; it is heiban (0) when it carries the particle after the word, high (はな `LHH`). A single mora alone is `H` (1) or `L` (0), and a pattern neither as long as the reading nor one mora longer is left out; without a kana reading, only a fall gives a position. An entry with neither is left out, and a row left with no entry, a malformed row and a row for another reading are skipped. The command returns no paths. The Dictionary page submits one query at a time, discards stale responses, expands the first group, and shows headword, reading, dictionary, tags, frequency values, plain glossary strings, and text from structured content. Each headword's pitch rows merge into patterns (`pitchPatterns` in `pitchAccent.ts`): each distinct valid position once, in first-returned order, with the titles of every matching pitch row that returned it in row order. A row that repeats a position names its source once for it; separate rows with the same title each stay listed. The first pattern is drawn on the group's kana reading (`pitchMarks`): joined small kana count as one mora, each high mora carries an accent line (position 0 high after the first mora, 1 only on it, n on the second through nth), and the line steps down after the mora where it falls. Nothing is drawn when the reading is not safely representable as at most 32 kana morae or the position exceeds the mora count; the note's text remains. A pitch entry's optional `nasal` and `devoice` fields, each a one-based mora index or an array of them, mark morae: values that are not safe integers between 1 and the reading's mora count are ignored, and none apply when the reading is unrepresentable. Its optional `tags` string array is shown as-is (trimmed, once each, in imported order), ignoring non-string and blank values; tag names are not resolved through dictionary tag banks. The drawing adds ° after a nasal mora and a dashed ring around a devoiced one. The note after the reading shows every other pattern's `[position]`; its tooltip lists each pattern as `[position] tags sources`, one per line, and screen readers hear each pattern's position, tags, marks (for example `Nasal が (mora 2); Devoiced き (mora 1)`) and sources. Positions merge only when their nasal and devoiced marks and their tag sets (in any order) also match, so a differently marked or tagged position stays a separate pattern. Structured glossary text keeps paragraph and nested list boundaries in source order through a small text-only renderer. Readings are shown as readings: `ruby` with its `rt`/`rp` becomes ruby markup (a stray `rt`/`rp` outside ruby, and an inline span carrying a `wari` data attribute, becomes a smaller muted reading span), and neither ruby nor readings get the space the renderer otherwise inserts between adjacent inline parts. Nor do inline parts meeting inside Japanese text: when the base text on both sides of a join (readings aside) is Han, kana, or Japanese punctuation (CJK symbols and punctuation, `・`, `ー`, and full-width and half-width punctuation), no space is inserted, so a highlighted keyword inside an example sentence reads 楽譜を読むように; joins with other text, such as English tags and glosses, keep the space. Only `wari` and the exact `data.content` markers described below change presentation; other `data` values are kept only as short `data-sc-*` attributes for Anki cards. Imported inline styles pass the allowlist in `src/features/dictionary/glossaryStyle.ts`: font style, weight and size, text decoration, vertical and text alignment, white-space, word-break, list markers (keywords or a short quoted marker such as `'①'`), border style, width and radius, margins and paddings (bare numbers are em), and colors as hex, names, or nested rgb/hsl/var/color-mix calls. Values are bounded (no headline-sized text or page-sized boxes: a margin or padding at most 25% of the width, a negative margin at most 2 em or 32 px, as a hanging indent pulls) and no URL, string other than a list marker, or other function passes. Nested font sizes multiply, so one that would scale the glossary's text past 2.5 times is dropped and its text keeps its parent's size; the card a note gets is bounded the same way. The entry's actions sit above the glossary, so no imported box covers them. Each glossary maps dictionaries' `--text-color`/`--fg`, `--background-color`/`--canvas` and `--link-color` variables to the current theme, so colored labels stay readable in light and dark popups; text keeps line breaks (`pre-line`) without spacing between imported elements. Tables (with row and column spans, scrolling inside a wide definition), `details`/`summary`, titles and language tags render. A dictionary's own sense markers (①, ◆) replace the popup's numbered circles. A structured link whose `href` is `?query=…` searches that query, whatever its label shows (←記号 searches 記号, ⇒ its target); without one, a label containing Japanese script is searched, without readings (`rt`/`rp` and `wari` spans). Searches stay within the native limit of 256 Unicode characters and 1024 UTF-8 bytes; the button shows the whole label, readings included, and a link nested in a label stays part of that one button. An http(s) link without credentials or quotes (web searches, encyclopedia or source pages) is an underlined link that opens in the default browser through native `open_external_link` (`src-tauri/src/external_link.rs`, after rechecking the address: ShellExecute on the PC, and on the phone an Android view intent for a browsable app, failing with No app on this phone opens web links when there is none; Komori fetches nothing). Other links stay inert text; media and metadata paths are ignored. Its source rail loads the imported dictionaries in the order `list_dictionaries` returns, counts matching term rows per source for the current exact lookup, and filters the returned groups and terms locally by dictionary ID; visible groups retain their frequency and pitch metadata. All sources restores the same lookup without another native call. An empty or failed source list does not prevent search results from rendering. The results header describes only the groups whose `text` is the returned `text` (the longest start's). When the returned `text` differs from the query (only a start matched), the results header reads `Showing results for <start>` with a smaller muted `No exact match for <query>` line below it, wrapping within the header; when every group was reached as one dictionary form with the same inflections, the header adds that form and its inflections after the matched text (`Showing results for 読みました → 読む (polite, past)`), with the query line only when the matched text is a shorter start; when every group was deinflected but through several forms, it reads `Showing results for <text>` alone (いった), and when exact groups are among them it reads as an exact match does (`Results for した`). Each deinflected card names its inflections beside its headword, after its reading, as muted outlined text (`past`) with the tooltip `Inflected: past`, the same words screen readers hear; a chain too long for the card (up to six steps) stays on one line, truncated within the card, with the whole chain in its tooltip and accessible name, and a click on it toggles the card as the rest of the headword does; exact cards have none. Each card whose `text` differs from the returned `text` (a shorter start's) names its start beside its headword, after its reading and before any inflection label, in the same muted outlined style, truncated the same way (`日本`, with the tooltip and accessible name `Matched: 日本`, and `lang="ja"`), and a click on it toggles the card; the source rail counts and filters every listed group; the search field keeps the query, and the kanji entry still depends only on the query being one character. It has distinct initial, no-match (`No matches`, when no start matches either), and failure states.

`lookup_kanji` checks the query like `lookup_terms` (trimmed, the same bounds), then matches only a query that is exactly one kanji: one character in the CJK ideograph ranges the dictionary format treats as kanji (the unified ideographs with extensions A through I, and the compatibility ideographs; not `々`). The ranges live in `src/features/dictionary/kanjiRanges.json` (inclusive hex code point pairs), which native code embeds with `include_str!` and parses once, and which `src/features/dictionary/kanji.ts` (`isKanji`) imports, so the frontend and the lookup agree on what a kanji is. Any other query, including kana, Latin, and several characters, returns no rows without reading the store, even when a kanji bank stores a row for it. It returns `{entries, frequencies}` from the selected dictionaries in the reader's order (position, then ID), each dictionary's rows in stored order: every kanji row with its dictionary ID/title, character, onyomi, kunyomi, and tags as their original strings, meanings as a string array, and stats as its original JSON object, and every kanji-meta frequency row with its dictionary ID/title and original JSON data. Each kanji row also returns `resolvedTags` (every U+0020-separated name in its tags, once each in source order) and `statTags` (every stat name, a whole object key, in the returned stats object's key order), resolved exactly as term tags are: against the tags its own dictionary ID imported, first definition in bank order, with name, category, order, notes, and score, or the name alone when that dictionary defines none. Another dictionary's tags are never used, and no paths are returned. The Dictionary page asks for it only when the trimmed query is one Unicode character, together with `lookup_terms`; a failure of either fails the search, and a stale response is discarded with the other. When kanji rows or kanji frequency rows return, a kanji entry (`KanjiCard`) leads the results list, before the word entries, labelled `Kanji <character>`, laid out as an ordinary entry: the character with its actions, one line of its onyomi (`On`) and kunyomi (`Kun`) readings across its rows, each joined by `、` once each (omitted when none), the returned frequency rows in the same frequency boxes as a word, and each kanji row under its dictionary's name label (which folds it, as a word's do) with `Kanji` (first row only) and its resolved tags after it, shown and ordered exactly as a word's tags are (notes as tooltip and accessible description, definition order with undefined names last), its meanings as one comma-separated wrapping list, and its string and number stats in a collapsed `Stats (N)` disclosure. Each stat is labelled by its definition's trimmed notes (its name as the label's tooltip), or by its name when it has no definition or blank notes. Stats are grouped by their definition's category under a heading: the format's `misc` (Statistics), `class` (Classifications), `code` (Codepoints), and `index` (Dictionary indices) first in that order, then other categories under their own name as they first appear; within a group they follow the definition's `order`, lowest first, ties in returned order. Stats with a blank category, then undefined stat names in returned order, follow under Other, which has no heading when it is the only group. It counts as one entry in the results header, and a kanji with no word results is not a no-match. The source rail counts kanji rows beside term rows per dictionary (frequency rows are not counted, as for words) and filters the kanji rows locally with the words; a filtered kanji keeps every frequency row, and a kanji with only frequency rows shows under All sources alone.

Each entry's headword makes each character `isKanji` accepts a keyboard-accessible button (`Search kanji <character>`) that starts a new Dictionary search for that one kanji exactly as a glossary term link does: the source filter resets, the search field is filled, stale responses are discarded, and the one-character query shows its kanji entry. Kana, `々`, and other characters stay text, and the headword's text is unchanged.

Each dictionary's tags come from its terms' resolved `tags`: each name once, keeping the first returned definition when several of its terms resolve it (a name returned only by name keeps a later term's definition). Tags are ordered by that definition's `order`, lowest first; equal orders keep their source order across the dictionary's terms, and names no matching dictionary defines follow every defined tag in source order. A tag whose notes are not blank shows its trimmed notes as a tooltip (`title`) and accessible description (`aria-description`) and has a dotted underline and help cursor; it takes the pointer so the tooltip can show. A tag without notes is plain text as before. Tags are muted italic text; their categories do not color them, except that a `popular` tag becomes a gold star beside the headword, out of the frequency row. Tag score is not used for display.

The Dictionary page shows its results with the Reader lookup popup's entries (`LookupEntry`) on a borderless floating sheet in application colors: headword (with the popup's saved reading position), notes for a shorter matched start or inflections, pronunciation and Anki action, frequency boxes (every one), then each source's name with its tags and its numbered, collapsible definitions, so every matching source is named on its own definitions. Dictionary names, pitch, and frequency always show there, and entries offer no Open in Dictionary action. A one-kanji query's kanji entry leads the sheet, like the word entries under it. A result's first two entries render with its first frame and the rest once the page is idle (a common word's entry can hold thousands of elements), in the same order; entries out of view skip style and layout (`content-visibility: auto`, standing in at `--lookup-entry-placeholder-height` until first shown). The source rail lists All sources and the dictionaries with matching definition or kanji rows for the current results, in Settings order, so frequency and pitch dictionaries never appear; before a search it says that dictionaries with matches appear there.

Frequency boxes show each returned row's dictionary title beside its display value, in returned order, a source's consecutive rows sharing its box; long titles truncate with the full title as the box's tooltip.

The glossary renderer also omits its separating space when either rendered inline edge already has source whitespace, including whitespace inside nested inline elements or readings. It omits the space immediately after an opening or before a closing full-width Japanese bracket even when the other side is Latin text or a number. Other Japanese/English and English/English joins retain their separating space. A glossary link or term link is named by its text without readings, so `<ruby>` labels read only their bases.

Example presentation recognizes only `div` nodes whose `data.content` is exactly `example-sentence`, `example-sentence-a`, or `example-sentence-b`. They provide a subtle group rule, a normal Japanese sentence line, and a smaller muted translation line. The renderer keeps their source order, text, ruby, and supported search labels; it never applies source CSS or exposes other metadata.

Sense notes recognize only `div` nodes whose `data.content` is exactly `sense-note`, `sense-note-label`, or `sense-note-content`. A note uses a compact, muted text row with its source label and content; the renderer preserves their text, order, ruby, and supported search labels. Other note-like markers and source classes stay inert.

Cross-references recognize only a `div` whose `data.content` is exactly `xref`, a `span` with `reference-label`, and a `div` with `xref-glossary`. The cross-reference uses a subtle surface, a smaller source label, and a smaller secondary gloss. The unstyled `xref-content` div keeps its source order and existing exact-search link with ruby reading. Other reference-like markers, source classes, URLs, and arbitrary data stay inert.

Attributions recognize only a `div` whose `data.content` is exactly `attribution` and a `span` with `attribution-footnote`. The source line uses smaller muted text; footnote references use smaller raised muted text. Both keep their source text and order. Source URLs stay inert, while a label that meets the existing exact-search rules remains searchable. Other attribution-like markers remain inert.

Part-of-speech hints recognize only a `span` whose `data.content` is exactly `part-of-speech-info`. They use compact, muted text styling while keeping their source labels and order before the senses. Source titles, tag codes, and other metadata stay inert; supported exact-search labels remain searchable.

Each Dictionary entry has a pronunciation button (Voice) beside the headword. It asks `get_word_audio(term, reading)` for a recording and plays it; when no source has the word it shows `No audio for …` as its title. There is no speech synthesis. One pronunciation plays at a time across the app: starting another stops the earlier recording. The button is pressed while loading or playing, stops its own playback when removed, and is disabled (`No word audio sources`) outside the desktop app or when the source list is empty.

### Word audio

`src-tauri/src/word_audio.rs` owns recorded word audio; the frontend never supplies a URL to fetch. The appearance record stores `wordAudioSources`, an ordered list of at most 8 unique sources (default `[{kind: "jpod101"}, {kind: "commons"}]`): `jpod101` (JapanesePod101's audio endpoint, sending only the kana for a kana-only word), `commons` (Wikimedia Commons recordings, by the word and the lookup language), `url` (answers with the audio itself) or `list` (answers with JSON `{"audioSources":[{"url"}]}`, of which the first 8 http(s) URLs are tried). One lookup ends within 20 s over all its sources and requests (each request gets the time left), and a second lookup of the same word and sources waits for the running one. URLs that come from the network (a list's entries, Commons' file URLs, redirects, at most 4) are never followed from https to http, nor to a local host (loopback, private, link-local or `localhost`) unless the source the reader named is on that same host (`localhost`, 127.0.0.1 and ::1 being one), as a reader's own audio server is. Custom URLs are http(s) with a host, at most 2048 characters without controls, and may contain `{term}`, `{reading}` and `{language}` (the lookup language's code, such as `ja` or `en`), filled percent-encoded. Native and frontend validation drop an invalid stored list, and saves reject it; an obsolete `wordAudioVoice` field in a stored record is ignored. Settings > Dictionary > Word audio lists the sources with Move up/down (also Alt+ArrowUp/Down on a row) and Remove, then New source (JapanesePod101 only when it is not listed, Audio URL, Audio list URL), URL and Add source.

Wikimedia Commons, the other default source, is asked through its API for Wiktionary's recordings by exact file name (`Fr-maison.ogg`, `En-us-house.ogg`), then searched plainly for Lingua Libre's (`LL-Q150 (fra)-Name-maison.wav`), keeping names that end in the word. Regex searches are avoided: Commons throttles them heavily. Catalog version 8 adds it once to records still holding the old default of JapanesePod101 alone, so removing it later stays removed.

`find(sources, term, reading, language)` tries the sources in order, skipping JapanesePod101 outside Japanese (Settings offers it only for Japanese), with reqwest over rustls: 5 s to connect, 10 s per request, at most 4 redirects, audio up to 4 MB and lists up to 256 KB. A response counts only when its bytes are MP3, AAC, Ogg (including Opus), WAV, FLAC, WebM or MP4 audio by their leading bytes; JapanesePod101's "audio not available" clip is refused by its SHA-256. Terms and readings are at most 256 characters without controls. The last 16 recordings found stay in memory, per word, sources and language. `get_word_audio` returns `{mime, data}` (base64) or null and never a URL, error detail or source; the frontend plays the bytes from a `blob:` URL (CSP `media-src blob:`) and revokes it when playback ends.

## Anki cards

Settings → Anki's New deck calls `create_anki_deck`: it creates the Lapis note type if missing (a
customized Lapis is refused, as ever), then the deck through AnkiConnect's `createDeck`, which leaves
an existing deck as it is. The deck and Lapis become the configuration, with Lapis's default fields
unless a Lapis mapping is saved, and are saved at once when nothing needs review.

Settings → Anki loads the saved configuration and tests the local connection on
entry. A separate badge shows Checking, Connected, Disconnected or Not checked;
changing port/key clears the tested status. Status describes the latest check,
with an explicit Test connection action beside the port and API key fields. No paragraph repeats the badge: the status line
under the connection rows shows only what it cannot say (no decks or note types, an error, a Lapis outcome). Discovery never creates notes or models.
Edits save themselves 400 ms after the last change, once the configuration is valid against the
latest discovery, as every other settings card saves; leaving the category or the page and closing
the window save a waiting edit at once (`registerWindowFlush`), and a failed save is kept and
written with the next edit. A port or key change waits for a connection test before anything is
saved; Test connection stays a button. Native storage keeps the loopback port
(1–65535, default 8765), optional API key (up to 256 bytes, no controls), deck and
model identities, and independent mappings for at most 32 note types. Names are
nonblank/control-free and at most 256 UTF-8 bytes; a mapping keeps the ordered
snapshot of 1–128 unique fields. Missing/replaced decks/models, including same-name
replacements, and reordered/changed fields block creation until explicit repair.
The status at the card's end names such a problem, and nothing is saved while one remains; a deck
or note type not chosen yet only holds the save, with no problem text.
Accept current fields keeps templates and tags by name/model. With the Lapis note type (when
discovery finds it compatible), every field without a saved choice takes Lapis's default
(`lapisMapping`), whether Lapis was created or chosen in the note type list, and is saved like an
edit; saved choices (an empty one included), tags and tag dictionaries are kept, and a Lapis
created anew under the same name waits for Accept current fields, which fills its new fields the
same way. Each field row whose content differs from Lapis's default offers a counter-clockwise
arrow, `Lapis default`, that puts that one field back; other note types have none. Existing
custom mappings are kept.

Deck and note type sit side by side. Fields form one compact table: each field's
name, its content dropdown and a pencil Edit template action that opens its custom
text editor (labelled `<field> template`); empty fields are muted. Card tags share
the table's name/content columns after the note fields, with their dictionary
choices and removable chips. Duplicates follow as a separate section. Save
configuration sits at the right of the card's end, without routine
explanatory text. Its button shows saving and a success checkmark (with a live
announcement); validation problems and failed saves appear below it;
saving locks edits and repeated activation until it finishes. A failed save keeps
the draft for retry, a later edit clears the old outcome, and disposal ignores late
feedback. Test connection keeps its own status. Choices include empty, expression, reading, expressionFurigana, definition,
source, frequency, frequencyHarmonic, frequencyAverage, pitch, ipa, sentence, bookTitle, glossary,
picture, selectionText, audio and imported
term/kanji dictionaries. Templates use literal text and `{{name}}` placeholders;
`{{dictionary:ID}}` selects returned definitions by stable positive dictionary ID.
Missing/disabled/removed or popup-excluded sources produce empty content without a
fallback. Unavailable saved IDs remain visible. Each template is at most 4096
UTF-8 bytes; unknown/malformed placeholders and stray braces are invalid. Expansion
is one pass, so imported placeholder-looking text stays literal.

Lapis defaults map ExpressionFurigana to `{{expressionFurigana}}` and ExpressionAudio to
`{{audio}}`, leaving ExpressionReading empty. Shared leading/trailing kana stay outside Anki's plain
`expression[reading]` annotation; identical/kana-only readings stay plain.
SelectionText maps to `{{selectionText}}`: the text selected inside the popup holding the + (or on its results page outside any popup), read at the press, before the click can
clear it, or at activation for a keyboard press; empty when nothing there is selected.
MainDefinition uses the first returned definition unless its field selects a
specific dictionary. Glossary includes every definition returned for that result,
independent of source disclosure/metadata visibility. Definition parts carry the
popup's parsed, inert presentation nodes: each top-level glossary, Japanese inline
joins, ruby/readings, lists, tables, details, recognized example, note,
cross-reference, attribution and part-of-speech roles, allowlisted styles, short
`data` values, titles, language tags and http(s) link addresses. Control characters other
than tabs and line breaks, which native refuses in a card, are left out of the parts and of the
definition text (a stray one from a converted dictionary), so the card is still added. Native
(`src-tauri/src/anki/presentation.rs`) writes the glossary markup card templates
such as Lapis select on: `<div style="text-align: left;" class="yomitan-glossary">`
(the class name is Lapis's own selector and script hook), an `ol` of
`<li data-dictionary="<title>"><i>(<title>)</i> <span>…</span></li>` per source, one
glossary item as it is or several as a `ul`, and each element's data as
`data-sc-<key>` attributes named as a browser dataset names them (`content` →
`data-sc-content`, `用例囲み-g` → `data-sc用例囲み-g`). Lapis's dictionary-specific rules (such as inline
`sign | symbol | mark` glosses, hidden attribution, its minimal/no-sentence/no-forms
options) therefore apply. Native rechecks every style
against the same allowlist and drops the rest, sets no `display` or list-style
itself (only light role styling, table borders and reading opacity), keeps `href`
only for http(s) addresses with a host and no user info, and escapes every value.
Scripts, raw HTML/CSS, media and paths never enter the presentation DTO. Native
deserialization accepts only the known node/tag/role variants. Presentation is bounded to 128 sections, 256 KiB, 32 levels
and 8192 nodes per entry. Interrupted requests with original glossary JSON or
text-only parts keep their original native formatters for replay. `data-dictionary`
keeps the exact title (Lapis matches some dictionaries by title), encoding
only `"`, `\` and controls.
Frequency placeholders produce a native unordered list with one item per returned
frequency, retaining dictionary labels and display values. Lapis preserves the list
instead of rebuilding text and losing breaks. This applies in any mapped field,
including Frequency or a custom FreqSort mapping.
`frequencyHarmonic` and `frequencyAverage` are Yomitan's frequency-harmonic-rank and
frequency-average-rank, floored: each source's first returned row counts once,
`occurrence-based` sources (lookups report each row's declared `frequencyMode`) are
skipped, and a row's rank is its display value's leading number (11 for 11㋕), else its
positive numeric value. With no rank both give 9999999, so the card sorts last. Lapis
defaults map FreqSort to `{{frequencyHarmonic}}`; saved mappings keep their FreqSort.

Each mapping saves up to 32 unique card tags, default `komori`; each is 1–128
UTF-8 bytes without whitespace/controls. Empty tags are valid. Each note type also
keeps up to 32 unique positive dictionary IDs for dictionary tags. Tags retain
lowercase spelling through editing and native save/load, including older
preferences. Text and dictionary-generated tags are sent in lowercase on creation
and overwrite; recovery retains its original journal and never resends a write.
Tags deduplicate after lowercasing, in first-entered order. Original input bounds
and bounds after lowercase expansion both apply. Anki can canonicalize a tag to a
spelling already registered in its collection
(including parent tags); Komori does not rename collection tags or unrelated notes.
See [Anki's tag registration](https://github.com/ankitects/anki/blob/main/rslib/src/tags/register.rs).
The Add dictionary tag
dropdown includes frequency-only dictionaries and removable name chips, retaining
unavailable IDs. Chosen frequency sources contribute their returned display values
(for example vocabulary tiers), falling back to numeric frequency values when
no display value exists. Definition-only sources contribute their names. Returned
metadata is retained regardless of visible frequency controls; popup source policy
still determines which sources are returned. Missing/disabled/excluded sources add
nothing. Up to 128 values per source (1024 bytes each) cross IPC. Values replace
whitespace with underscores, truncate on UTF-8 boundaries at 128 bytes and deduplicate
with text tags; marker-like values gain a `dict_` prefix. Tracking tags
`komori_request_<UUID>` are temporary, reserved and always native-owned. Tags are independent
between note types. Global duplicate policy defaults to prevent; settings also
offer overwrite and allow. Scope defaults to the entire collection; the exact
selected deck and its optional child-deck switch remain available. Matching uses Anki's own
first-field duplicate search for the chosen model; native checks actual card deck
names to exclude child/other decks. It then keeps only notes whose reading fields
(fields after the first mapped to `{{reading}}` or `{{expressionFurigana}}`, read
through Anki furigana, without tags and across hiragana/katakana) are empty or show
the result's reading, so another reading of the same word (誰が だれが and たが) is
not a duplicate; such a note is added with Anki's own first-field duplicate guard
lifted. At most 128 matching notes/1024 cards are
inspected. The addNote deck-scope guard remains enabled unless Allow is saved.
Prevent sends no note write when a match exists and returns the existing note ID.
Overwrite requires exactly one match, replaces all mapped fields, preserves
scheduling and existing tags, adds configured/tracking tags, and verifies the
resulting fields through notesInfo. Multiple matches block overwrite; the Browser
handoff permits manual correction. Allow explicitly adds another note.

Each Reader popup and preview entry has + beside Open in Dictionary on its
headword row, as 30 px borderless controls. Dictionary term cards use the same
action; kanji entries have none. readerPopupAnkiAction remains independently saved
and defaults enabled. Each action loads saved settings and checks Anki before it can
be activated, using the same first-field/model/deck scope as creation. Checking is
disabled; a known existing card has a disabled checkmark plus Browser editing under
Prevent, an Update action for exactly one match under Overwrite, or Add another under
Allow. Multiple overwrite matches remain blocked. Remounts, saved configuration
changes, other completed mining actions and window focus refresh existence; stale
responses are discarded. A check sends only the
first field's parts and the reading (other fields and glossaries are never built for
it). Every check asked for in the same moment (a popup's entries) goes to native
`get_anki_note_statuses` as one batch of up to 64 notes: one AnkiConnect `multi`
holds the deck/model identities, the field names and every duplicate search
(`findCards` for a deck, `findNotes` for the collection); deck scope adds one
`getDecks` and one batch of `cardsToNotes`, and reading filtering one `notesInfo`
for all candidates. A popup's checks take one request. Answers are kept per saved configuration, first field and reading until
a card is created or changed, the configuration is saved, or Komori regains focus;
pending or failed answers are never kept. A five-second total network deadline
covers a batch; the renderer expires stalled IPC after six seconds. Rechecks after
focus, card changes or saved settings keep the last answer usable until the new one
arrives, so a click made while returning from the book is not lost to a recheck. Checks do not queue behind note writes. Marker cleanup tries the write
lock without waiting and is deferred to existing recovery/Browser paths when busy.
Pending writes restore their original recovery action.
Clicking + immediately loads saved settings, expands the
chosen result and creates the card; it opens no review or configuration dialog.
Setup, check and creation problems never show a message box: the action is disabled
and dimmed, and its tooltip and accessible description give the reason and point to
Settings → Anki. With no note type ever chosen the reason asks for a deck and note
type; a chosen note type whose fields are no longer saved says the setup changed. An uncertain creation turns the action into `Check whether <word>
was added to Anki`, which checks the original request without resending it. Popup actions are ordered Open in Dictionary, Open card in Anki Browser when available, then Add/Update/Check, for term entries (kanji entries have only Open in Dictionary). A confirmed/duplicate result disables repeated
creation in that lookup and offers Edit in Anki Browser via native guiBrowse/nid.
Changing a lookup/context disposes the action; double activation and late setup
responses cannot send a second request. Book mount, selection, position and lookup
stay intact. Saving new settings invalidates a not-yet-submitted action. Native
creation reloads saved preferences and rediscovers model/deck/fields before writing.

On the phone the same actions reach AnkiDroid instead of AnkiConnect. `anki.rs` keeps its
requests, checks and journal; only `send` differs: it hands each action to `android::anki`, and
`AnkiDroid.kt` answers the AnkiConnect actions Komori uses (decks, note types and fields, creating
Lapis and a deck, the duplicate searches, notesInfo, adding a note, updating fields and tags,
storing media, `multi`, and the Browser) from AnkiDroid's content provider, on one worker thread.
AnkiDroid adds a note to its note type's deck, so the new cards are moved to the chosen deck, and
the duplicate check is AnkiDroid's own (`dupe:`) search with the same scope. Media reaches AnkiDroid
as a cache file shared once through Komori's FileProvider; AnkiDroid renames what it stores, so the
phone's notes show the returned name (checked to be a plain file name), and `anki_media` remembers
it so a cover or recording is stored again only once no note shows it. The Browser opens AnkiDroid's
browser searching the note, after making the note's deck AnkiDroid's current one: that browser lists
only the current deck unless All decks is chosen there. AnkiDroid's permission is Android's
`com.ichi2.anki.permission.READ_WRITE_DATABASE`, asked for by Allow access (`allow_ankidroid`);
once Android stops asking, Allow access opens Komori's app settings. Settings → Anki on the phone
shows an AnkiDroid card in place of the port, key and Test connection: Connected, Not installed (Get
AnkiDroid opens its store page), Not allowed (Allow access) or Not ready (until its first run is done,
AnkiDroid answers with no collection, or, in AnkiDroid 2.25, with its "AnkiDroid storage is not
configured" `IllegalStateException`; any other `IllegalStateException` is AnkiDroid unavailable;
Check again), and it checks again when Komori returns to the
front. Deck, note type, fields, New deck and Lapis are the PC's. The same problems disable + with
their reason, as on the PC. On the phone the headword row's actions are the same plain icons, each
a 40 px touch target.

Term cards use dictionary forms, matching pitch positions and returned frequency
source/value order. Reader context carries a safe title, catalog ID and optional
adapter-extracted sentence: its range-start sentence within the readable block (ended as
the lookup language ends sentences),
without ruby/script/style/hidden text, at most 1024 Unicode characters overall and
512 before the range. The sentence content part colors literal matches of the actual
looked-up surface text (including inflections), falling back to the dictionary
expression when no surface text is supplied. Native-owned spans escape both context
and match, using Lapis's theme-aware bold color with a warm fallback; missing matches
stay plain. Japanese 。！？ and newline delimit it; multi-block selections
use their start block. Dictionary/preview cards have no book context unless supplied.
Detached ranges never alter browser selection, layout or mount.

Picture exports the cached raster book cover, resolved natively by catalog UUID.
No cover/book context produces an empty field. Unknown catalog IDs are rejected;
no source/archive path or caller-provided image crosses the command. Covers are
at most 8 MiB, use a native-generated SHA-256 filename and are sent as base64 to
storeMediaFile before the note mutation; native inserts the local img reference.
Word audio (`{{audio}}`, a structured `audio` part carrying the result's expression and
reading) is found natively from the saved word audio sources only when a card is written,
after the duplicate checks. The lookup runs outside the Anki lock, so other Anki commands go on
while it waits on the network; the card is then checked again (configuration, journal and
duplicates) before anything is written, and an Anki closed meanwhile writes and journals
nothing. The recording is stored as `komori_audio_<SHA-256>.<ext>` through
storeMediaFile, and inserted as `[sound:…]`; when no source has the word the part is empty.
No frontend-supplied URL or dictionary media is permitted. Media filenames are
content-addressed and reused. Failed note creation can leave an unused derived cover in Anki media;
Komori does not delete shared media or modify source EPUBs.

Plain text and structured parts must agree. Raw fields are at most 128 KiB each,
512 KiB total, with a nonblank first field; at most 256 parts/field and 128 entries
per definition part. Native escaping protects HTML and Lapis JS-literal delimiters,
removes CR and turns LF into br. Only native-rendered allowlisted glossary and
native-owned sentence/image markup is emitted: no arbitrary HTML/template code.
Formatted fields are at most 512 KiB each/1 MiB total; the serialized input is
capped at 1 MiB. Oversized content is refused without truncation. Frontend validation
names the empty, oversized or control-bearing field; native contentTooLarge feedback
directs the reader to map Glossary to fewer dictionaries instead of blaming the first field.
The final serialized add/overwrite envelope is checked before media/tag writes or
an uncertain journal intent, so transport-size refusal cannot leave a pending mutation.

The frontend sends every card text, first field and reading in NFC, the form Anki saves
(preferences, deck and note type names are sent as they are), so an overwrite's stored
fields match what was sent and duplicate searches match saved notes.

Before note mutation, native durably journals the UUID, exact payload, expected
HTML and optional overwrite target in anki_requests. Repeated IDs return the saved
outcome without resending; different contents under an ID are rejected. Timeout,
interrupted IPC or unconfirmed response stays uncertain and disables creation. A write
Anki never received (no connection, or the body not fully sent; on the phone AnkiDroid
missing, not allowed or not set up) is failed. So is one Anki answered with an error,
once a tag search finds no note (one note confirms it, since an add-on can fail the answer
after the note was saved); a refused overwrite is failed once its request tag is removed
again. A failed request never blocks the word. On the phone, an error after AnkiDroid
inserted the note (moving its cards to the deck) is reported as unavailable, never as
rejected.
Checking searches only the request tag: one note confirms addition; an overwrite
also requires the original target and exact expected fields. The tag alone never
confirms an overwrite. Zero/multiple matches remain uncertain. Forget
(`forget_anki_request`) first checks; an add still uncertain is forgotten (journaled as
failed) only when no note carries its tag, and an overwrite always, after removing its tag
from the notes that carry it, since writing it again cannot make a second note. Nothing
expires on its own. Pending requests survive restart and Settings exposes up to 128; a pending first field/model/port
blocks resubmission even across deck changes. Each request records when it was made
(`created_at`); the first journal use of a run deletes finished requests older than 30 days,
keeping uncertain ones and created or updated notes whose request tag is not cleaned yet. The
uncertain reads use an index on `outcome`, and tag cleanup a partial index on the note ID
(`json_extract(outcome, '$.id')`) of requests not yet cleaned. Older journals gain the optional
intent and tag-cleanup columns without losing records. Once confirmation is durably
stored, removeTags strips only that request's native-owned marker from the confirmed
note. Cleanup failures retain a pending flag and retry on replay, check, existing-note
lookup or Browser handoff; the note stays confirmed and no content write is retried.
These paths also clean earlier confirmed records for the encountered note (up to 128
markers at a time), preserving user/dictionary tags and scheduling. Uncertain markers
stay until recovery confirms the write. Cleanup and checks require the saved original port
(with the current API key). Before a write is journaled, the intent records the Anki profile
AnkiConnect has open (`getActiveProfile`; none from AnkiDroid or an AnkiConnect without the
action). Check and Forget ask nothing of another port (`otherPort`) or, for a request with a
recorded profile, of another open profile (`otherProfile`); the request stays listed, and
Settings > Anki names the port or profile it went to (the listed request carries both). Tag cleanup of confirmed requests compares only the port, and a request's
UUID marker is what keeps it to its own note. Completed records persist for replay protection.

Lapis remains pinned at donkuri/lapis f4eb29bd4129ae1dde068c64cf6557b7603462dc,
with upstream GPL-3.0 source/license bundled separately. Fresh discovery must
confirm absence before explicit acceptance creates its original fields, Mining
templates and CSS. No example deck, notes or media are imported. Existing/customized
Lapis is preserved; its fields without a saved choice take Lapis's defaults. A `createModel` Anki never
received is an error; after an error answer discovery decides (Lapis there: created;
missing: rejected; otherwise uncertain). New deck creates no deck while Lapis is uncertain.
Failure/uncertainty requires renewed discovery before retry.

All HTTP is native-owned, fixed to 127.0.0.1 with no DNS/proxy/redirect/retry.
Narrow commands are get_anki_preferences, save_anki_preferences, discover_anki,
create_anki_deck, create_anki_lapis, create_anki_note, get_anki_note_statuses, check_anki_note,
get_anki_pending_requests, forget_anki_request and browse_anki_note, and on the phone allow_ankidroid
and open_ankidroid_store. Built-in AnkiConnect v6 actions only; blank API keys are omitted.
Each request has a 5-second deadline (shared across existence-check requests),
8 KiB header/2 MiB response caps and a 1 MiB request cap, except bounded cover uploads
(12 MiB). Length-delimited replies complete when their body arrives, without
waiting for socket closure. Mutations and Browser handoff
are serialized. Typed results hide transport/server details; renderer HTTP
capabilities and production CSP remain unchanged.

## Validation and builds

`scripts/validate.mjs` is the repository-owned validation runner. It executes frontend formatting, linting, TypeScript checking, the production CSP check and tests plus Rust formatting, checking, Clippy, and tests for the whole Cargo workspace (the app and the thumbnail DLL) in order, then writes concise ignored evidence to `artifacts/validation/latest.json` and `latest.txt`. Task and full validation run the same checks; release validation additionally builds the frontend and runs the real-engine Reader smoke test (`pnpm test:reader-real`), which builds Komori under its own identifier and drives synthetic EPUBs over CDP: turns and scrolls in every view and writing direction, contents entries and in-book links clicked in the section frame, closing and reopening, switching books mid-scroll, resizes, fixed layout and spreads, and books of over 1000 sections in each view. None of them builds or exercises the Windows installer.

`pnpm android:build` builds the debug APKs for arm64 phones and the x86_64 emulator, and `pnpm android:dev` runs Komori on the connected device with the development server. `pnpm tauri:build` runs the Vite production build, builds the Explorer thumbnail DLL, and runs the Tauri release build, which produces only the NSIS installer. `pnpm build` ends with `scripts/third-party-notices.mjs`, which writes `dist/THIRD-PARTY-NOTICES.txt` from the installed production npm closure (checked against `pnpm-lock.yaml`) and `cargo metadata --locked` for the Windows target (for `aarch64-linux-android`, with the app module's AndroidX libraries from `build.gradle.kts`, when Tauri builds for Android), plus the vendored Lapis, adapted Yomitan rules, Rust standard library and WebView2 loader, and copies `LICENSE` and `NOTICE` beside it; it fails on a package with no license text. The frontend both apps embed therefore carries all three, the APK included. Release builds merge `src-tauri/tauri.release.conf.json`, so the installer also carries `LICENSE` (also its license page), `NOTICE` and the notices file as files beside `komori.exe`. A test fails when a source file whose header says it is adapted from other work is not named in `NOTICE` and the notices. Package version is compiled into Settings diagnostics. Builds embed no local development data.
