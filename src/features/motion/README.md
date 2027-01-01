# Animations (experiment)

Optional animations for the Windows app, in Settings > General > Animations. Not in a release, the changelog, the other languages or the settings search yet.

- `motionSettings.ts`: what is on, kept in the WebView's `localStorage` (`komori.motion-test`), not in the saved preferences.
- `transitions.ts`: page turns, opening and closing books, and changing pages, as View Transitions.
- `glide.ts`: smooth scrolling.
- `motion.css`: how each one looks.
- `MotionSettingsCard.tsx`: the settings card.

## Removing it

1. Delete this folder.
2. Search `src` for `motion-test` and undo each marked line:
   - `App.tsx`: the import, the `useMotion()` line, and `<Routes location=…>` back to `<Routes>`.
   - `pages/SettingsPage.tsx`: the import and the card.
   - `features/reader/ReaderShell.tsx`: the import, the `useBookGlide` line, and three `glide.` prefixes.
   - `features/reader/useReaderRenderer.ts`: the import, and `animateTurn(…)` back to `await turn()`.
   - `styles/animations.css`: the four selectors back to `*`, `*::before`, `*::after`.

While it is unmerged, deleting the branch does all of this.
