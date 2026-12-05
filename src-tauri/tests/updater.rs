//! The installed app's own updater, with Komori's configuration, against a local server: an
//! installer signed by another key is refused, one signed by the trusted key downloads (so the
//! check ran and passed; the payload is not an installer and is never installed), and the same
//! signature announced as another version is refused (`requireSignedVersion`). `install_update`
//! reports both refusals as `failure.updateSignature` (`updates::tests`).
#![cfg(windows)]

use std::io::{Read, Write};

use serde_json::{json, Value};
use tauri_plugin_updater::{Error, UpdaterExt};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../scripts/fixtures/update-signature.json")).unwrap()
}

/// Serves `latest.json` announcing `version` with the fixture's payload and signature, and
/// returns its URL; answers until the test ends.
fn serve_update(version: &str) -> String {
    let fixture = fixture();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let manifest = json!({
        "version": version,
        "url": format!("{address}/payload.bin"),
        "signature": fixture["signature"],
    })
    .to_string();
    let payload = fixture["payload"].as_str().unwrap().to_owned();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = [0; 4096];
            let read = stream.read(&mut request).unwrap_or(0);
            let request = String::from_utf8_lossy(&request[..read]);
            let body = if request.starts_with("GET /latest.json") {
                manifest.as_str()
            } else {
                payload.as_str()
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    format!("{address}/latest.json")
}

/// Komori's updater as the app sets it up, in an app with no window and its own identifier, with
/// one change: the test's local server is plain HTTP (`updates::config_tests` checks the release
/// endpoint).
fn updater_app() -> tauri::App {
    let mut context: tauri::Context = tauri::generate_context!();
    let config = context.config_mut();
    config.identifier = "app.komori.updater-test".into();
    config.app.windows.clear();
    config.app.tray_icon = None;
    let updater = config.plugins.0.get_mut("updater").unwrap();
    assert_eq!(updater["requireSignedVersion"], json!(true));
    updater["dangerousInsecureTransportProtocol"] = true.into();
    tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap()
}

/// Checks for and downloads an update announcing `version`, trusting `pubkey` when given and
/// the release key otherwise.
fn download(app: &tauri::App, pubkey: Option<&str>, version: &str) -> Result<Vec<u8>, Error> {
    let mut builder = app
        .updater_builder()
        .endpoints(vec![serve_update(version).parse().unwrap()])
        .unwrap();
    if let Some(pubkey) = pubkey {
        builder = builder.pubkey(pubkey);
    }
    tauri::async_runtime::block_on(async {
        let update = builder
            .build()
            .unwrap()
            .check()
            .await
            .unwrap()
            .expect("the server offers an update");
        update.download(|_, _| {}, || {}).await
    })
}

#[test]
fn the_updater_refuses_what_the_release_key_did_not_sign_for_that_version() {
    let fixture = fixture();
    let fixture_key = fixture["pubkey"].as_str().unwrap();
    let app = updater_app();

    let refused = download(&app, None, "9.9.9").unwrap_err();
    assert!(matches!(refused, Error::Minisign(_)), "{refused}");

    assert_eq!(
        download(&app, Some(fixture_key), "9.9.9").unwrap(),
        fixture["payload"].as_str().unwrap().as_bytes()
    );

    let refused = download(&app, Some(fixture_key), "9.9.10").unwrap_err();
    assert!(
        matches!(&refused, Error::SignedVersionMismatch { signed, announced }
            if signed == "9.9.9" && announced == "9.9.10"),
        "{refused}"
    );
}
