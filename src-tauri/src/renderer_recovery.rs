//! When WebView2's renderer process ends (a crash, running out of memory, or ended while it
//! hung), WebView2 replaces Komori's page with its own browser error page. Komori loads its page
//! again instead: the same page first, then, should that end again within `RECOVERY_WINDOW`, the
//! Library, and after that nothing more, so a page that keeps failing cannot reload forever.
//! A renderer that only stops responding is left to finish what it is doing.
use std::time::{Duration, Instant};

/// How long after a recovery another failure counts as the same trouble.
const RECOVERY_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Recovery {
    /// Load the page that was showing again.
    Reload,
    /// Open the Library.
    Library,
    /// Leave WebView2's page as it is.
    Leave,
}

/// The recoveries made so far: the last one and when it was made.
#[derive(Default)]
pub(crate) struct Recoveries {
    last: Option<(Instant, Recovery)>,
}

impl Recoveries {
    /// The recovery for a renderer that ended at `now`.
    pub(crate) fn next(&mut self, now: Instant) -> Recovery {
        let recent = self
            .last
            .filter(|(at, _)| now.saturating_duration_since(*at) < RECOVERY_WINDOW)
            .map(|(_, recovery)| recovery);
        let recovery = match recent {
            None => Recovery::Reload,
            Some(Recovery::Reload) => Recovery::Library,
            Some(Recovery::Library | Recovery::Leave) => Recovery::Leave,
        };
        // Leaving the page does not start a new window: once the last recovery is a minute
        // old, the next failure reloads again.
        if recovery != Recovery::Leave {
            self.last = Some((now, recovery));
        }
        recovery
    }
}

/// The Library's address on the origin of `current`, the page that was showing.
pub(crate) fn library_url(current: &str) -> Option<String> {
    let mut url = tauri::Url::parse(current).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    url.set_path("/library");
    url.set_query(None);
    url.set_fragment(None);
    Some(url.into())
}

/// Watches the main window's renderer and recovers its page when the renderer ends.
pub(crate) fn install(window: &tauri::WebviewWindow) {
    use webview2_com::{
        CoTaskMemPWSTR,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        },
        ProcessFailedEventHandler,
    };
    use windows::core::{HSTRING, PWSTR};

    let result = window.with_webview(|webview| unsafe {
        let install = || -> windows::core::Result<()> {
            let core = webview.controller().CoreWebView2()?;
            let mut recoveries = Recoveries::default();
            let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                let (Some(core), Some(args)) = (sender, args) else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                if kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    && kind != COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                {
                    return Ok(());
                }
                match recoveries.next(Instant::now()) {
                    Recovery::Reload => core.Reload()?,
                    Recovery::Library => {
                        let mut source = PWSTR::null();
                        core.Source(&mut source)?;
                        let source = CoTaskMemPWSTR::from(source).to_string();
                        match library_url(&source) {
                            Some(library) => core.Navigate(&HSTRING::from(library))?,
                            None => core.Reload()?,
                        }
                    }
                    Recovery::Leave => {}
                }
                Ok(())
            }));
            let mut token = 0;
            core.add_ProcessFailed(&handler, &mut token)?;
            Ok(())
        };
        if install().is_err() {
            eprintln!("Komori renderer recovery could not be installed");
        }
    });
    if result.is_err() {
        eprintln!("Komori renderer recovery could not be scheduled");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_reloads_then_opens_the_library_then_leaves_the_page() {
        let mut recoveries = Recoveries::default();
        let start = Instant::now();
        assert_eq!(recoveries.next(start), Recovery::Reload);
        let again = start + Duration::from_secs(5);
        assert_eq!(recoveries.next(again), Recovery::Library);
        assert_eq!(
            recoveries.next(again + Duration::from_secs(5)),
            Recovery::Leave
        );
        assert_eq!(
            recoveries.next(again + Duration::from_secs(50)),
            Recovery::Leave
        );
        // A minute after the last recovery, a failure is new trouble and reloads again.
        assert_eq!(recoveries.next(again + RECOVERY_WINDOW), Recovery::Reload);
    }

    #[test]
    fn failures_a_minute_apart_each_reload() {
        let mut recoveries = Recoveries::default();
        let start = Instant::now();
        for minute in 0..3 {
            assert_eq!(
                recoveries.next(start + RECOVERY_WINDOW * minute),
                Recovery::Reload
            );
        }
    }

    #[test]
    fn the_library_keeps_the_pages_origin() {
        assert_eq!(
            library_url("http://tauri.localhost/reader/5b15a599?x=1#top").as_deref(),
            Some("http://tauri.localhost/library")
        );
        assert_eq!(
            library_url("http://localhost:1420/settings").as_deref(),
            Some("http://localhost:1420/library")
        );
        assert_eq!(library_url("about:blank"), None);
        assert_eq!(library_url("not a url"), None);
    }
}
