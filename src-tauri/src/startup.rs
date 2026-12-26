//! Native startup choices. Windows owns the actual launch entry; the catalog owns the other
//! choices and the last opened catalog ID. No executable or source path crosses IPC.

mod launch;

use crate::library::{open_catalog, storage_error, CatalogState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, State};
use uuid::Uuid;

pub(crate) static CHANGING: Mutex<()> = Mutex::new(());
pub(crate) const RECORD: &str = "startup";
const LAST_BOOK: &str = "last-book";
/// Present from a new catalog's creation until its setup is finished or skipped, so a library
/// from before the setup existed never meets it, and one closed halfway is offered it again.
const SETUP: &str = "setup";
/// Present the same way until the Reader's one hint, in a new reader's first book, was seen.
const READER_HINT: &str = "reader-hint";

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Preferences {
    pub launch_at_startup: bool,
    pub restore_last_book: bool,
    pub remember_window_size: bool,
    pub minimize_to_tray: bool,
    /// Starts with the window hidden and the tray icon shown. Backups made before this choice
    /// existed leave it off.
    #[serde(default)]
    pub start_in_tray: bool,
    /// Backups made before this choice existed leave it on.
    #[serde(default = "checks_for_updates")]
    pub check_for_updates: bool,
}

fn checks_for_updates() -> bool {
    true
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            launch_at_startup: false,
            restore_last_book: true,
            remember_window_size: true,
            minimize_to_tray: false,
            start_in_tray: false,
            check_for_updates: true,
        }
    }
}

impl Preferences {
    pub(crate) fn from_stored(value: &Value) -> Self {
        let defaults = Self::default();
        let field =
            |name: &str, fallback| value.get(name).and_then(Value::as_bool).unwrap_or(fallback);
        Self {
            launch_at_startup: field("launchAtStartup", defaults.launch_at_startup),
            restore_last_book: field("restoreLastBook", defaults.restore_last_book),
            remember_window_size: field("rememberWindowSize", defaults.remember_window_size),
            minimize_to_tray: field("minimizeToTray", defaults.minimize_to_tray),
            start_in_tray: field("startInTray", defaults.start_in_tray),
            check_for_updates: field("checkForUpdates", defaults.check_for_updates),
        }
    }

    /// The tray icon shows while Komori closes or starts to it.
    pub(crate) fn uses_tray(&self) -> bool {
        self.minimize_to_tray || self.start_in_tray
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Changes {
    launch_at_startup: Option<bool>,
    restore_last_book: Option<bool>,
    remember_window_size: Option<bool>,
    minimize_to_tray: Option<bool>,
    start_in_tray: Option<bool>,
    check_for_updates: Option<bool>,
}

pub(crate) fn load_from(connection: &Connection) -> Result<Preferences, String> {
    let value: Option<String> = connection
        .query_row(
            "SELECT value FROM preferences WHERE name = ?1",
            [RECORD],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    Ok(value
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|value| Preferences::from_stored(&value))
        .unwrap_or_default())
}

pub(crate) fn load(database: &Path) -> Result<Preferences, String> {
    load_from(&open_catalog(database)?)
}

pub(crate) fn save_to(connection: &Connection, preferences: Preferences) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO preferences (name, value) VALUES (?1, ?2)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![
                RECORD,
                serde_json::to_string(&preferences).map_err(|e| e.to_string())?
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

pub(crate) fn with_launch_update<T>(
    enabled: Option<bool>,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    launch::with_update(enabled, operation)
}

/// Puts the tray and the window in step with the saved choices after a save, keeping the save's
/// own result: a save that committed stays reported as saved when the tray cannot follow, and
/// the follow-up failure is only logged. With the saved choices unreadable or the tray failing,
/// the tray stays and the window is shown, so Komori is never left without either.
pub(crate) fn settle_tray<T>(
    result: Result<T, String>,
    uses_tray: Result<bool, String>,
    ensure_tray: impl FnOnce(bool) -> Result<(), String>,
    show: impl FnOnce(),
) -> Result<T, String> {
    let uses_tray = uses_tray
        .map_err(|error| eprintln!("Komori could not read its startup settings: {error}"))
        .ok();
    let tray = ensure_tray(uses_tray.unwrap_or(true))
        .map_err(|error| eprintln!("Komori could not update its tray icon: {error}"));
    if tray.is_err() || uses_tray != Some(true) {
        show();
    }
    result
}

/// Names Start with Windows' entry after this copy's identifier, moving its old entry once.
#[cfg(desktop)]
pub(crate) fn use_identifier(identifier: &str) {
    let _guard = CHANGING.lock().unwrap_or_else(|p| p.into_inner());
    if let Err(error) = launch::use_identifier(identifier) {
        eprintln!("Komori could not read its Start with Windows entry: {error}");
    }
}

#[tauri::command]
pub async fn get_startup_preferences(
    catalog: State<'_, CatalogState>,
) -> Result<Preferences, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CHANGING
            .lock()
            .map_err(|_| "Startup settings unavailable")?;
        let mut preferences = load(&database)?;
        preferences.launch_at_startup = launch::enabled()?;
        Ok(preferences)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_startup_preferences(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    changes: Changes,
) -> Result<Preferences, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Tray operations marshal to the main thread; hold no settings lock across one.
        if changes.minimize_to_tray == Some(true) || changes.start_in_tray == Some(true) {
            crate::window_lifecycle::ensure_tray(&app, true)?;
        }
        let _guard = CHANGING
            .lock()
            .map_err(|_| "Startup settings unavailable")?;
        let mut preferences = load(&database)?;
        preferences.launch_at_startup = launch::enabled()?;
        if let Some(value) = changes.launch_at_startup {
            preferences.launch_at_startup = value;
        }
        if let Some(value) = changes.restore_last_book {
            preferences.restore_last_book = value;
        }
        if let Some(value) = changes.remember_window_size {
            preferences.remember_window_size = value;
        }
        if let Some(value) = changes.minimize_to_tray {
            preferences.minimize_to_tray = value;
        }
        if let Some(value) = changes.start_in_tray {
            preferences.start_in_tray = value;
        }
        if let Some(value) = changes.check_for_updates {
            preferences.check_for_updates = value;
        }
        let result = with_launch_update(changes.launch_at_startup, || {
            save_to(&open_catalog(&database)?, preferences)?;
            Ok(preferences)
        });
        let actual = load(&database).map(|preferences| preferences.uses_tray());
        drop(_guard);
        settle_tray(
            result,
            actual,
            |visible| crate::window_lifecycle::ensure_tray(&app, visible),
            || crate::window_lifecycle::show(&app),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Marks a catalog just created as waiting for its setup and the Reader's hint.
pub(crate) fn offer_setup(connection: &Connection) -> Result<(), String> {
    connection
        .execute(
            "INSERT OR IGNORE INTO preferences (name, value)
             VALUES (?1, 'pending'), (?2, 'pending')",
            [SETUP, READER_HINT],
        )
        .map_err(storage_error)?;
    Ok(())
}

fn is_pending(connection: &Connection, name: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM preferences WHERE name = ?1)",
            [name],
            |row| row.get(0),
        )
        .map_err(storage_error)
}

fn end_pending(connection: &Connection, name: &str) -> Result<(), String> {
    connection
        .execute("DELETE FROM preferences WHERE name = ?1", [name])
        .map_err(storage_error)?;
    Ok(())
}

/// Whether this installation's setup has yet to be finished or skipped.
#[tauri::command]
pub async fn get_setup_pending(catalog: State<'_, CatalogState>) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || is_pending(&open_catalog(&database)?, SETUP))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn finish_setup(catalog: State<'_, CatalogState>) -> Result<(), String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || end_pending(&open_catalog(&database)?, SETUP))
        .await
        .map_err(|e| e.to_string())?
}

/// Whether the Reader's hint has yet to be seen.
#[tauri::command]
pub async fn get_reader_hint_pending(catalog: State<'_, CatalogState>) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || is_pending(&open_catalog(&database)?, READER_HINT))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn end_reader_hint(catalog: State<'_, CatalogState>) -> Result<(), String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        end_pending(&open_catalog(&database)?, READER_HINT)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_startup_book(catalog: State<'_, CatalogState>) -> Result<Option<String>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || startup_book(&open_catalog(&database)?))
        .await
        .map_err(|e| e.to_string())?
}

fn startup_book(connection: &Connection) -> Result<Option<String>, String> {
    if !load_from(connection)?.restore_last_book {
        return Ok(None);
    }
    let id: Option<String> = connection
        .query_row(
            "SELECT value FROM preferences WHERE name = ?1",
            [LAST_BOOK],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    let Some(id) = id.filter(|id| Uuid::parse_str(id).is_ok()) else {
        return Ok(None);
    };
    let path: Option<String> = connection
        .query_row(
            "SELECT source_path FROM books WHERE id = ?1",
            [&id],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    Ok(path
        .filter(|path| crate::book_source::metadata(path).is_ok_and(|metadata| metadata.is_file()))
        .map(|_| id))
}

#[tauri::command]
pub async fn remember_last_book(
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&id).is_err() {
            return Ok(false);
        }
        open_catalog(&database)?
            .execute(
                "INSERT INTO preferences (name, value) SELECT ?1, id FROM books WHERE id = ?2
             ON CONFLICT(name) DO UPDATE SET value = excluded.value,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                params![LAST_BOOK, id],
            )
            .map(|rows| rows == 1)
            .map_err(storage_error)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_committed_save_stays_saved_when_the_tray_cannot_follow() {
        use std::cell::{Cell, RefCell};
        let run = |uses_tray: Result<bool, String>, tray_fails: bool| {
            let asked = RefCell::new(None);
            let shown = Cell::new(false);
            let result = settle_tray(
                Ok::<_, String>("saved"),
                uses_tray,
                |visible| {
                    *asked.borrow_mut() = Some(visible);
                    if tray_fails {
                        Err("no tray".into())
                    } else {
                        Ok(())
                    }
                },
                || shown.set(true),
            );
            (result, asked.into_inner(), shown.get())
        };
        assert_eq!(run(Ok(true), false), (Ok("saved"), Some(true), false));
        assert_eq!(run(Ok(false), false), (Ok("saved"), Some(false), true));
        // The tray failing, or the saved choices unreadable, still reports the save, and shows
        // the window with the tray kept.
        assert_eq!(run(Ok(true), true), (Ok("saved"), Some(true), true));
        assert_eq!(
            run(Err("locked".into()), false),
            (Ok("saved"), Some(true), true)
        );
        // A save that failed still reports its own failure.
        let failed = settle_tray(Err::<(), _>("refused".into()), Ok(false), |_| Ok(()), || {});
        assert_eq!(failed, Err("refused".into()));
    }

    #[test]
    fn a_setup_waits_until_it_is_finished_and_only_where_it_was_offered() {
        let directory = tempfile::tempdir().unwrap();
        let connection = open_catalog(&directory.path().join("library.sqlite3")).unwrap();
        // A library from before the setup existed.
        for name in [SETUP, READER_HINT] {
            assert!(!is_pending(&connection, name).unwrap());
        }
        offer_setup(&connection).unwrap();
        offer_setup(&connection).unwrap();
        end_pending(&connection, SETUP).unwrap();
        assert!(!is_pending(&connection, SETUP).unwrap());
        // The Reader's hint waits for the first book, however the setup ended.
        assert!(is_pending(&connection, READER_HINT).unwrap());
        end_pending(&connection, READER_HINT).unwrap();
        assert!(!is_pending(&connection, READER_HINT).unwrap());
    }

    #[test]
    fn defaults_invalid_fields_and_reopens_saved_choices() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        assert_eq!(load(&database).unwrap(), Preferences::default());
        let preferences = Preferences {
            restore_last_book: false,
            remember_window_size: false,
            minimize_to_tray: true,
            start_in_tray: true,
            check_for_updates: false,
            ..Preferences::default()
        };
        save_to(&open_catalog(&database).unwrap(), preferences).unwrap();
        assert_eq!(load(&database).unwrap(), preferences);
        assert_eq!(
            Preferences::from_stored(
                &serde_json::json!({"restoreLastBook": false, "rememberWindowSize": "false", "minimizeToTray": true})
            ),
            Preferences {
                remember_window_size: true,
                start_in_tray: false,
                check_for_updates: true,
                ..preferences
            }
        );
        assert!(serde_json::from_value::<Preferences>(
            serde_json::json!({"launchAtStartup": false})
        )
        .is_err());
        // A backup from before the update and tray start choices existed keeps update checks
        // on and starts with the window.
        let older = serde_json::from_value::<Preferences>(serde_json::json!({
            "launchAtStartup": false, "restoreLastBook": true,
            "rememberWindowSize": true, "minimizeToTray": false
        }))
        .unwrap();
        assert!(older.check_for_updates && !older.start_in_tray);
        assert!(!older.uses_tray());
        assert!(Preferences {
            start_in_tray: true,
            ..older
        }
        .uses_tray());
        assert!(Preferences {
            minimize_to_tray: true,
            ..older
        }
        .uses_tray());
        assert!(serde_json::from_value::<Changes>(serde_json::json!({"path":"bad"})).is_err());
    }

    #[test]
    fn restore_uses_only_the_last_book_and_missing_removed_or_disabled_returns_library() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        let source = directory.path().join("book.epub");
        std::fs::write(&source, b"read-only fixture").unwrap();
        let connection = open_catalog(&database).unwrap();
        let id = "11111111-1111-4111-8111-111111111111";
        assert_eq!(startup_book(&connection).unwrap(), None);
        connection
            .execute(
                "INSERT INTO books (id, source_path, file_name) VALUES (?1, ?2, 'book.epub')",
                params![id, source.to_string_lossy()],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO preferences (name, value) VALUES (?1, ?2)",
                params![LAST_BOOK, id],
            )
            .unwrap();
        assert_eq!(startup_book(&connection).unwrap().as_deref(), Some(id));
        save_to(
            &connection,
            Preferences {
                restore_last_book: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(startup_book(&connection).unwrap(), None);
        save_to(&connection, Preferences::default()).unwrap();
        std::fs::remove_file(&source).unwrap();
        assert_eq!(startup_book(&connection).unwrap(), None);
        std::fs::write(&source, b"read-only fixture").unwrap();
        connection
            .execute("DELETE FROM books WHERE id = ?1", [id])
            .unwrap();
        assert_eq!(startup_book(&connection).unwrap(), None);
        assert_eq!(std::fs::read(source).unwrap(), b"read-only fixture");
    }
}
