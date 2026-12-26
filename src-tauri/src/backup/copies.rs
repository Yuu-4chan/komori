//! The optional second folder, on another drive say, that also gets each new snapshot, and how
//! the last automatic backup and the last copy went.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::{
    load_settings, run_automatic, snapshot_folder, snapshot_kind, snapshots, write_record,
    EXTENSION,
};
use crate::library::{open_catalog, storage_error, CatalogState};

const STATUS_RECORD: &str = "backup-status";
/// Held while the record is read, changed and written, and while a snapshot is copied.
static STATUS: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    /// When the last automatic backup could not be saved; none once one was.
    failed_at: Option<i64>,
    folder: Option<String>,
    copied_at: Option<i64>,
    /// When the last copy could not be written; none once one was.
    copy_failed_at: Option<i64>,
    /// The snapshots Komori copied to the folder, oldest first: the only files it removes there.
    copies: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    failed_at: Option<i64>,
    folder: Option<String>,
    copied_at: Option<i64>,
    copy_failed_at: Option<i64>,
}

fn load(connection: &Connection) -> Result<Stored, String> {
    let stored: Option<String> = connection
        .query_row(
            "SELECT value FROM preferences WHERE name = ?1",
            [STATUS_RECORD],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    Ok(stored
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default())
}

fn save(connection: &Connection, stored: &Stored) -> Result<(), String> {
    let value = serde_json::to_string(stored).map_err(|error| error.to_string())?;
    write_record(connection, STATUS_RECORD, Some(&value))
}

/// Changes the record, writing it only when it differs.
fn update(database: &Path, change: impl FnOnce(&mut Stored)) -> Result<(), String> {
    let _held = STATUS.lock().map_err(|error| error.to_string())?;
    let connection = open_catalog(database)?;
    let before = load(&connection)?;
    let mut stored = before.clone();
    change(&mut stored);
    if stored == before {
        return Ok(());
    }
    save(&connection, &stored)
}

fn file_name(id: &str) -> String {
    format!("{id}.{EXTENSION}")
}

/// Copies a snapshot under a temporary name first, so an unplugged drive leaves no half of one.
fn copy_snapshot(database: &Path, folder: &Path, id: &str) -> Result<(), String> {
    let partial = folder.join(format!("{}.partial", file_name(id)));
    let copied = std::fs::copy(snapshot_folder(database).join(file_name(id)), &partial)
        .and_then(|_| {
            std::fs::OpenOptions::new()
                .write(true)
                .open(&partial)?
                .sync_all()
        })
        .and_then(|()| std::fs::rename(&partial, folder.join(file_name(id))));
    if copied.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    copied.map_err(|error| error.to_string())
}

fn is_automatic(id: &str) -> bool {
    snapshot_kind(id).is_some_and(|(kind, _)| kind == "automatic")
}

/// The newest snapshot the second folder should hold; ones from before a restore stay here.
fn newest(database: &Path) -> Option<String> {
    snapshots(&snapshot_folder(database))
        .into_iter()
        .find(|snapshot| snapshot.kind != "restore")
        .map(|snapshot| snapshot.id)
}

/// Copies the newest snapshot to the second folder unless it is there already, then removes the
/// automatic copies beyond the number kept. A folder that cannot be written is tried again with
/// the next automatic check.
pub(super) fn copy_newest(database: &Path, now: i64) -> Result<(), String> {
    let _held = STATUS.lock().map_err(|error| error.to_string())?;
    let connection = open_catalog(database)?;
    let mut stored = load(&connection)?;
    let (Some(folder), Some(id)) = (stored.folder.clone().map(PathBuf::from), newest(database))
    else {
        return Ok(());
    };
    if stored.copies.contains(&id) {
        return Ok(());
    }
    match copy_snapshot(database, &folder, &id) {
        Ok(()) => {
            stored.copies.push(id);
            stored.copied_at = Some(now);
            stored.copy_failed_at = None;
            let keep = load_settings(&connection)?.keep as usize;
            prune(&folder, &mut stored.copies, keep);
        }
        Err(_) => stored.copy_failed_at = Some(now),
    }
    save(&connection, &stored)
}

fn prune(folder: &Path, copies: &mut Vec<String>, keep: usize) {
    let mut extra = copies
        .iter()
        .filter(|id| is_automatic(id))
        .count()
        .saturating_sub(keep);
    copies.retain(|id| {
        if extra == 0 || !is_automatic(id) {
            return true;
        }
        extra -= 1;
        let path = folder.join(file_name(id));
        // One that cannot be removed now is tried again with the next copy.
        path.exists() && std::fs::remove_file(path).is_err()
    });
}

/// Takes a due automatic snapshot, keeps how it went, and copies the newest one.
pub(super) fn back_up(database: &Path, now: i64) -> Result<(), String> {
    let taken = run_automatic(database, now);
    let failed_at = taken.is_err().then_some(now);
    let kept = update(database, |stored| stored.failed_at = failed_at);
    let copied = copy_newest(database, now);
    taken.map(|_| ()).and(kept).and(copied)
}

/// Uses `folder` as the second folder once the newest snapshot could be copied there. Refuses
/// Komori's own backup folder, and leaves the folder before in place when it cannot be written.
#[cfg(desktop)]
fn use_folder(database: &Path, folder: &Path, now: i64) -> Result<bool, String> {
    let _held = STATUS.lock().map_err(|error| error.to_string())?;
    let own = snapshot_folder(database);
    let same = match (folder.canonicalize(), own.canonicalize()) {
        (Ok(folder), Ok(own)) => folder == own,
        _ => folder == own,
    };
    let Some(path) = folder.to_str().filter(|_| !same) else {
        return Ok(false);
    };
    let newest = newest(database);
    if let Some(id) = &newest {
        if copy_snapshot(database, folder, id).is_err() {
            return Ok(false);
        }
    }
    let connection = open_catalog(database)?;
    // Copies already there from before, as when a folder is chosen again, are Komori's.
    let mut copies: Vec<String> = snapshots(&own)
        .into_iter()
        .map(|snapshot| snapshot.id)
        .filter(|id| folder.join(file_name(id)).is_file())
        .collect();
    copies.reverse();
    let stored = Stored {
        failed_at: load(&connection)?.failed_at,
        folder: Some(path.to_owned()),
        copied_at: newest.map(|_| now),
        copy_failed_at: None,
        copies,
    };
    save(&connection, &stored)?;
    Ok(true)
}

#[tauri::command]
pub async fn get_backup_status(catalog: State<'_, CatalogState>) -> Result<BackupStatus, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let stored = load(&open_catalog(&database)?)?;
        Ok(BackupStatus {
            failed_at: stored.failed_at,
            folder: stored.folder,
            copied_at: stored.copied_at,
            copy_failed_at: stored.copy_failed_at,
        })
    })
    .await
    .map_err(|error| format!("Backup task failed: {error}"))?
}

/// Picks the second folder natively: `chosen`, `canceled`, or `failed` when Komori cannot write
/// there. The phone has none.
#[tauri::command]
pub async fn choose_backup_folder(
    app: tauri::AppHandle,
    catalog: State<'_, CatalogState>,
) -> Result<&'static str, String> {
    #[cfg(mobile)]
    {
        let _ = (app, catalog);
        Ok("canceled")
    }
    #[cfg(desktop)]
    {
        use crate::interface_text::{self, Text};
        let language = interface_text::language(&catalog.database);
        let Some(folder) = crate::library::window_picker(&app)
            .set_title(interface_text::text(language, Text::ChooseBackupFolder))
            .pick_folder()
            .await
        else {
            return Ok("canceled");
        };
        let folder = folder.path().to_path_buf();
        let database = catalog.database.clone();
        tauri::async_runtime::spawn_blocking(move || {
            use_folder(&database, &folder, super::now_ms()).map(|used| {
                if used {
                    "chosen"
                } else {
                    "failed"
                }
            })
        })
        .await
        .map_err(|error| format!("Backup task failed: {error}"))?
    }
}

/// Stops copying to the second folder; the copies there stay.
#[tauri::command]
pub async fn remove_backup_folder(catalog: State<'_, CatalogState>) -> Result<(), String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        update(&database, |stored| {
            *stored = Stored {
                failed_at: stored.failed_at,
                ..Stored::default()
            };
        })
    })
    .await
    .map_err(|error| format!("Backup task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::super::{save_settings, take_snapshot, BackupSettings, DAY_MS};
    use super::*;

    const START: i64 = 1_759_400_000_000;

    fn stored(database: &Path) -> Stored {
        load(&open_catalog(database).unwrap()).unwrap()
    }

    fn files(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn each_new_snapshot_is_copied_and_only_komoris_copies_are_pruned() {
        let home = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let database = home.path().join("komori.sqlite3");
        open_catalog(&database).unwrap();
        // Another computer's copy, and a file of the reader's, in the same folder.
        let theirs = file_name("automatic-1700000000000");
        std::fs::write(second.path().join(&theirs), "theirs").unwrap();
        std::fs::write(second.path().join("notes.txt"), "mine").unwrap();

        back_up(&database, START).unwrap();
        assert_eq!(stored(&database).copied_at, None);
        assert!(!use_folder(&database, &snapshot_folder(&database), START).unwrap());
        assert!(use_folder(&database, second.path(), START + 1).unwrap());
        assert_eq!(stored(&database).copied_at, Some(START + 1));

        let settings = BackupSettings {
            automatic: true,
            frequency: "daily".into(),
            keep: 3,
        };
        save_settings(&open_catalog(&database).unwrap(), &settings).unwrap();
        take_snapshot(&database, "manual", START + 10).unwrap();
        copy_newest(&database, START + 10).unwrap();
        take_snapshot(&database, "restore", START + 20).unwrap();
        for day in 1..=4 {
            back_up(&database, START + day * DAY_MS).unwrap();
        }
        let mut expected = vec![
            theirs,
            file_name(&format!("automatic-{}", START + 2 * DAY_MS)),
            file_name(&format!("automatic-{}", START + 3 * DAY_MS)),
            file_name(&format!("automatic-{}", START + 4 * DAY_MS)),
            file_name(&format!("manual-{}", START + 10)),
            "notes.txt".to_owned(),
        ];
        expected.sort();
        assert_eq!(files(second.path()), expected);
        // A copy is a whole backup.
        let copy = second.path().join(file_name(&newest(&database).unwrap()));
        assert!(super::super::read_backup(&copy).is_ok());
    }

    #[test]
    fn a_folder_that_is_away_is_said_so_and_gets_the_newest_snapshot_once_back() {
        let home = tempfile::tempdir().unwrap();
        let drive = tempfile::tempdir().unwrap();
        let second = drive.path().join("Backups");
        let database = home.path().join("komori.sqlite3");
        open_catalog(&database).unwrap();
        back_up(&database, START).unwrap();
        // A folder that cannot be written is not taken.
        assert!(!use_folder(&database, &second, START).unwrap());
        assert_eq!(stored(&database), Stored::default());

        std::fs::create_dir(&second).unwrap();
        assert!(use_folder(&database, &second, START).unwrap());
        std::fs::rename(&second, drive.path().join("Away")).unwrap();
        back_up(&database, START + DAY_MS).unwrap();
        let away = stored(&database);
        assert_eq!(away.copy_failed_at, Some(START + DAY_MS));
        assert_eq!(away.copied_at, Some(START));
        assert_eq!(away.failed_at, None);
        assert!(!second.exists(), "never made in the drive's place");

        std::fs::rename(drive.path().join("Away"), &second).unwrap();
        back_up(&database, START + DAY_MS + 3_600_000).unwrap();
        let back = stored(&database);
        assert_eq!(back.copy_failed_at, None);
        assert_eq!(back.copies.len(), 2);
        assert_eq!(files(&second).len(), 2);
    }

    #[test]
    fn an_automatic_backup_that_fails_is_kept_until_one_is_saved() {
        let home = tempfile::tempdir().unwrap();
        let database = home.path().join("komori.sqlite3");
        open_catalog(&database).unwrap();
        // A file where the folder belongs.
        std::fs::write(snapshot_folder(&database), "").unwrap();
        assert!(back_up(&database, START).is_err());
        assert_eq!(stored(&database).failed_at, Some(START));
        std::fs::remove_file(snapshot_folder(&database)).unwrap();
        back_up(&database, START + 3_600_000).unwrap();
        assert_eq!(stored(&database).failed_at, None);
    }
}
