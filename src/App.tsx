import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate, useSearchParams } from "react-router-dom";

import { AppShell } from "./components/layout/AppShell";
import { DictionaryPage } from "./pages/DictionaryPage";
import { LibraryPage } from "./pages/LibraryPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";
import { StatisticsPage } from "./pages/StatisticsPage";
import { getSetupPending, getStartupBook } from "./features/startup/startupApi";
import { useLibraryImportController, LibraryImportContext } from "./features/library/libraryImport";
import { lookupLanguageOf } from "./features/dictionary/lookupLanguage";
import { useStarterDictionaryNotifications } from "./features/dictionary/useStarterDictionaries";
import { UpdatesProvider } from "./features/updates/updates";
import { refreshReaderFonts } from "./features/reader/readerFonts";
import { useMotion } from "./features/motion/transitions"; // motion-test
import { onOpenedFile, openedFileRoute, takeOpenedFile } from "./features/reader/openedFiles";

// A book opened from a folder starts Komori in the Reader; otherwise a new installation
// starts in its setup, and any other in the last book or the Library.
// After 2 s without an answer the Library shows; a book opened from a folder that arrives later
// still opens, since native has already handed it over and would not hand it over again.
function StartupRoute() {
  const [route, setRoute] = useState<string | undefined>(undefined);
  const navigate = useNavigate();
  useEffect(() => {
    let active = true;
    let fellBack = false;
    const timeout = setTimeout(() => {
      if (active) {
        active = false;
        fellBack = true;
        setRoute("/library");
      }
    }, 2000);
    void (async () => {
      const opened = await takeOpenedFile().catch(() => null);
      if (opened) {
        if (fellBack) navigate(openedFileRoute(opened));
        return openedFileRoute(opened);
      }
      if (await getSetupPending().catch(() => false)) return "/setup";
      const book = await getStartupBook().catch(() => null);
      return book ? `/reader/${book}` : "/library";
    })().then((found) => {
      if (active) setRoute(found);
    });
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [navigate]);
  if (route === undefined) return <div className="page" aria-busy="true" />;
  return <Navigate replace to={route} />;
}

// The Reader carries Komori's book reading and views; load them only when a book is opened.
const ReaderPage = lazy(() =>
  import("./pages/ReaderPage").then((module) => ({ default: module.ReaderPage })),
);
const reader = <ReaderPage />;

// On the phone Komori draws its own frame, Library and Settings. The condition is fixed when the
// frontend is built, so the PC build leaves the mobile module out.
const mobile =
  import.meta.env.TAURI_ENV_PLATFORM === "android"
    ? {
        Shell: lazy(() => import("./mobile").then((module) => ({ default: module.MobileShell }))),
        System: lazy(() => import("./mobile").then((module) => ({ default: module.MobileSystem }))),
        Library: lazy(() =>
          import("./mobile").then((module) => ({ default: module.MobileLibraryPage })),
        ),
        Settings: lazy(() =>
          import("./mobile").then((module) => ({ default: module.MobileSettingsPage })),
        ),
      }
    : null;

// `/dictionary?q=<text>` opens the Dictionary page searching that text, as the Reader's lookup
// popup does, in the `language` it read; each query opens the page afresh.
function DictionaryRoute() {
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const language = lookupLanguageOf(params.get("language"));
  return (
    <DictionaryPage initialQuery={query} language={language} key={`${language ?? ""} ${query}`} />
  );
}

export function App() {
  useStarterDictionaryNotifications();
  const imports = useLibraryImportController();
  const { scanFolders } = imports;
  useEffect(() => {
    void scanFolders();
  }, [scanFolders]);
  // A book waits for the Reader's fonts before its first layout; list them before one opens.
  useEffect(() => {
    void refreshReaderFonts();
  }, []);
  // A book opened from a folder while Komori runs opens in its window.
  const navigate = useNavigate();
  useEffect(() => onOpenedFile((id) => navigate(openedFileRoute(id))), [navigate]);
  const location = useMotion(); // motion-test
  return (
    <LibraryImportContext.Provider value={imports}>
      <UpdatesProvider>
        {/* Router navigations are transitions. While the Reader chunk loads, this boundary,
            already showing a page, keeps that page instead of revealing a fallback, which
            React would hold on screen for at least 300 ms. Only a first render shows it. */}
        <Suspense fallback={<div className="reader-shell" aria-busy="true" />}>
          {mobile ? <mobile.System /> : null}
          {/* motion-test: back to a plain <Routes> */}
          <Routes location={mobile ? undefined : location}>
            <Route index element={<StartupRoute />} />
            <Route element={mobile ? <mobile.Shell /> : <AppShell />}>
              <Route path="library" element={mobile ? <mobile.Library /> : <LibraryPage />} />
              <Route path="dictionary" element={<DictionaryRoute />} />
              <Route path="statistics" element={<StatisticsPage />} />
              <Route path="settings" element={mobile ? <mobile.Settings /> : <SettingsPage />} />
              <Route path="*" element={<Navigate replace to="/library" />} />
            </Route>
            <Route path="setup" element={<SetupPage />} />
            <Route path="reader" element={reader} />
            <Route path="reader/:catalogId" element={reader} />
            <Route path="reader/file/:fileId" element={reader} />
          </Routes>
        </Suspense>
      </UpdatesProvider>
    </LibraryImportContext.Provider>
  );
}
