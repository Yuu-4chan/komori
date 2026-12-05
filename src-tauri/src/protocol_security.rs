//! Komori's own protocols (`komori-book`, `komori-cover`, `komori-font`, `komori-background`)
//! serve the main window's resources, never pages. Tauri counts a page of any registered
//! protocol as local, with every command the main window has, so the window may show only
//! Komori's own pages, and each protocol response forbids running anything if it is ever
//! shown as a document.

use tauri::http::{header, response::Builder};
use tauri::Url;

/// Sent with every protocol response. It does nothing to the images, fonts and fetches the
/// main window loads; a response shown as a page gets an opaque origin, no scripts and no
/// subresources.
pub const PROTOCOL_CSP: &str = "default-src 'none'; sandbox";

/// The headers every Komori protocol response carries.
pub fn resource_headers(builder: Builder) -> Builder {
    builder
        .header(header::CONTENT_SECURITY_POLICY, PROTOCOL_CSP)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

/// Whether the main window may show `url`: Komori's own pages (or the dev server's, in a
/// development build), and the blank, `blob:` and `data:` documents the Reader's frames use.
/// Everything else, Komori's protocols, other sites and local files included, is refused;
/// links leave Komori through `open_external_link`.
pub fn allows_navigation(url: &Url, dev_url: Option<&Url>) -> bool {
    match url.scheme() {
        "about" | "blob" | "data" => true,
        _ if !url.username().is_empty() || url.password().is_some() => false,
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" | "https" => {
            (url.host_str() == Some("tauri.localhost") && url.port().is_none())
                || dev_url.is_some_and(|dev| url.origin() == dev.origin())
        }
        _ => false,
    }
}

/// The development server, in a development build only.
pub fn dev_url<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Url> {
    tauri::is_dev()
        .then(|| app.config().build.dev_url.clone())
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(url: &str, dev: Option<&str>) -> bool {
        let dev = dev.map(|dev| Url::parse(dev).unwrap());
        allows_navigation(&Url::parse(url).unwrap(), dev.as_ref())
    }

    #[test]
    fn the_window_shows_only_komoris_own_pages() {
        for url in [
            "http://tauri.localhost/",
            "http://tauri.localhost/library/series/one",
            "https://tauri.localhost/reader/id",
            "tauri://localhost/settings",
            "about:blank",
            "about:srcdoc",
            "blob:http://tauri.localhost/0b1e6c1e-8a1c-4b9e-9f4e-2f1d3c4b5a69",
            "data:text/html,<p>",
        ] {
            assert!(allowed(url, None), "{url}");
        }
        for url in [
            "http://komori-cover.localhost/1/3",
            "http://komori-cover.localhost/pc/1/3",
            "http://komori-book.localhost/1/2",
            "http://komori-font.localhost/abc",
            "http://komori-background.localhost/",
            "komori-cover://localhost/1/3",
            "https://example.com/",
            "http://tauri.localhost.example.com/",
            "http://tauri.localhost:8080/",
            "http://user@tauri.localhost/",
            "http://127.0.0.1:1420/",
            "file:///C:/Users/reader/page.html",
            "javascript:alert(1)",
        ] {
            assert!(!allowed(url, None), "{url}");
        }
    }

    #[test]
    fn a_development_build_also_shows_its_dev_server() {
        let dev = Some("http://127.0.0.1:1420");
        assert!(allowed("http://127.0.0.1:1420/library", dev));
        assert!(!allowed("http://127.0.0.1:1421/", dev));
        assert!(!allowed("http://komori-cover.localhost/1/3", dev));
    }

    #[test]
    fn protocol_responses_never_run_as_pages() {
        let response = resource_headers(tauri::http::Response::builder())
            .body(())
            .unwrap();
        assert_eq!(
            response.headers()[header::CONTENT_SECURITY_POLICY],
            "default-src 'none'; sandbox"
        );
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
    }
}
