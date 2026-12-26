//! Komori-owned Reader resume positions, keyed by catalog ID.
//!
//! A position is a renderer-neutral locator: a spine position, an optional
//! short fingerprint of that section, and fractional progress through its text.
//! It never contains a source path, archive path, or renderer CFI.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::library::{open_catalog, storage_error, BookProgress, CatalogState};
use crate::reading_sessions::{now_ms, valid_finish_time};

// Generous for real books while keeping stored values bounded.
const MAX_SPINE_INDEX: i64 = 100_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingPosition {
    pub(crate) spine_index: i64,
    pub(crate) section_key: Option<String>,
    pub(crate) progress: f64,
}

impl ReadingPosition {
    pub(crate) fn is_valid(&self) -> bool {
        (0..=MAX_SPINE_INDEX).contains(&self.spine_index)
            && self.progress.is_finite()
            && (0.0..=1.0).contains(&self.progress)
            && self.section_key.as_deref().is_none_or(|key| {
                key.len() == 8
                    && key
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            })
    }
}

#[tauri::command]
pub async fn get_reading_position(
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<Option<ReadingPosition>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || load(&database, &id))
        .await
        .map_err(|error| format!("Reading position task failed: {error}"))?
}

#[tauri::command]
pub async fn save_reading_position(
    catalog: State<'_, CatalogState>,
    id: String,
    position: ReadingPosition,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || save(&database, &id, &position))
        .await
        .map_err(|error| format!("Reading position task failed: {error}"))?
}

/// Records the whole-book progress the Reader counted, which the Library shows.
#[tauri::command]
pub async fn save_book_progress(
    catalog: State<'_, CatalogState>,
    id: String,
    progress: BookProgress,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&id).is_err() || !progress.is_valid() {
            return Ok(false);
        }
        save_progress_to(&open_catalog(&database)?, &id, &progress)
    })
    .await
    .map_err(|error| format!("Book progress task failed: {error}"))?
}

/// Upserts the progress only while the catalog record exists. A book marked completed stays at
/// its end, in whatever units the Reader now counts, and keeps the day it was marked.
pub(crate) fn save_progress_to(
    connection: &Connection,
    id: &str,
    progress: &BookProgress,
) -> Result<bool, String> {
    if !progress.is_valid() {
        return Ok(false);
    }
    connection
        .execute(
            "INSERT INTO book_progress (book_id, unit, current_units, total_units)
             SELECT id, ?2, ?3, ?4 FROM books WHERE id = ?1
             ON CONFLICT(book_id) DO UPDATE SET
               unit = excluded.unit,
               current_units = CASE WHEN book_progress.completed_at IS NULL
                                    THEN excluded.current_units ELSE excluded.total_units END,
               total_units = excluded.total_units,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![id, progress.unit, progress.current, progress.total],
        )
        .map(|written| written == 1)
        .map_err(storage_error)
}

/// Marks catalog books completed: each one's progress moves to its end, in the units the Reader
/// last counted or, for a book never opened, those Komori counted at import, finished at
/// `completed_at` (Unix milliseconds) or now. Books Komori has not counted and unknown IDs are
/// left alone. Returns the IDs marked.
#[tauri::command]
pub async fn mark_books_completed(
    catalog: State<'_, CatalogState>,
    ids: Vec<String>,
    completed_at: Option<i64>,
) -> Result<Vec<String>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        mark_completed(&open_catalog(&database)?, &ids, completed_at, now_ms())
    })
    .await
    .map_err(|error| format!("Book progress task failed: {error}"))?
}

/// Whether the Reader may ask, near the book's end, if it is finished: not once it was marked
/// completed, nor after the reader said no (until the book is marked unread).
#[tauri::command]
pub async fn get_completion_offer(
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || completion_offer(&open_catalog(&database)?, &id))
        .await
        .map_err(|error| format!("Book progress task failed: {error}"))?
}

fn completion_offer(connection: &Connection, id: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM books WHERE id = ?1)
                AND NOT EXISTS (SELECT 1 FROM book_progress
                                 WHERE book_id = ?1 AND completed_at IS NOT NULL)
                AND NOT EXISTS (SELECT 1 FROM book_completion_declined WHERE book_id = ?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(storage_error)
}

/// Keeps that the reader closed the question, so this book is not asked about again.
#[tauri::command]
pub async fn decline_book_completion(
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<(), String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || decline_completion(&open_catalog(&database)?, &id))
        .await
        .map_err(|error| format!("Book progress task failed: {error}"))?
}

fn decline_completion(connection: &Connection, id: &str) -> Result<(), String> {
    connection
        .execute(
            "INSERT OR IGNORE INTO book_completion_declined (book_id)
             SELECT id FROM books WHERE id = ?1",
            [id],
        )
        .map(|_| ())
        .map_err(storage_error)
}

/// `completed_at` as stored: an ISO time from Unix milliseconds, else now.
const COMPLETED_AT_SQL: &str = "CASE WHEN ?2 IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                                     ELSE strftime('%Y-%m-%dT%H:%M:%fZ', ?2 / 1000.0, 'unixepoch')
                                END";

/// Progress already saved keeps its time, so the book still shows when it was last read. Without
/// a day given, the mark's own time is kept from the first time it was marked, until Mark as
/// unread; a day out of range (before 2000 or after tomorrow) counts as none.
pub(crate) fn mark_completed(
    connection: &Connection,
    ids: &[String],
    completed_at: Option<i64>,
    now: i64,
) -> Result<Vec<String>, String> {
    let completed_at = completed_at.filter(|time| valid_finish_time(*time, now));
    let transaction = connection.unchecked_transaction().map_err(storage_error)?;
    let mut marked = Vec::new();
    for id in ids {
        if Uuid::parse_str(id).is_err() {
            continue;
        }
        let written = transaction
            .execute(
                &format!(
                    "INSERT INTO book_progress (book_id, unit, current_units, total_units, completed_at)
                 SELECT id, unit, units, units, {COMPLETED_AT_SQL} FROM (
                   SELECT books.id AS id,
                          coalesce(progress.unit, CASE WHEN details.characters > 0
                                                       THEN 'characters' ELSE 'words' END) AS unit,
                          coalesce(progress.total_units, nullif(details.characters, 0),
                                   nullif(details.words, 0)) AS units
                     FROM books
                     LEFT JOIN book_progress AS progress ON progress.book_id = books.id
                     LEFT JOIN book_details AS details ON details.book_id = books.id
                    WHERE books.id = ?1)
                  WHERE units > 0
                 ON CONFLICT(book_id) DO UPDATE SET
                   current_units = excluded.total_units,
                   completed_at = CASE WHEN ?2 IS NULL
                                       THEN coalesce(book_progress.completed_at, excluded.completed_at)
                                       ELSE excluded.completed_at END"
                ),
                params![id, completed_at],
            )
            .map_err(storage_error)?;
        if written == 1 {
            marked.push(id.clone());
        }
    }
    transaction.commit().map_err(storage_error)?;
    Ok(marked)
}

/// Changes the day a completed book was finished (Unix milliseconds, from 2000 to tomorrow),
/// which also keeps it completed as Mark as completed does. False for a book that is not
/// completed, an unknown ID or a day out of range.
#[tauri::command]
pub async fn set_book_completed_date(
    catalog: State<'_, CatalogState>,
    book_id: String,
    completed_at: i64,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&book_id).is_err() {
            return Ok(false);
        }
        set_completed_date(&open_catalog(&database)?, &book_id, completed_at, now_ms())
    })
    .await
    .map_err(|error| format!("Book progress task failed: {error}"))?
}

pub(crate) fn set_completed_date(
    connection: &Connection,
    id: &str,
    completed_at: i64,
    now: i64,
) -> Result<bool, String> {
    if !valid_finish_time(completed_at, now) {
        return Ok(false);
    }
    connection
        .execute(
            &format!(
                "UPDATE book_progress SET completed_at = {COMPLETED_AT_SQL}
                  WHERE book_id = ?1 AND total_units > 0 AND current_units >= total_units"
            ),
            params![id, completed_at],
        )
        .map(|written| written == 1)
        .map_err(storage_error)
}

fn load(database: &Path, id: &str) -> Result<Option<ReadingPosition>, String> {
    if Uuid::parse_str(id).is_err() {
        return Ok(None);
    }
    let connection = open_catalog(database)?;
    load_from(&connection, id)
}

fn save(database: &Path, id: &str, position: &ReadingPosition) -> Result<bool, String> {
    if Uuid::parse_str(id).is_err() || !position.is_valid() {
        return Ok(false);
    }
    let connection = open_catalog(database)?;
    save_to(&connection, id, position)
}

pub(crate) fn load_from(
    connection: &Connection,
    id: &str,
) -> Result<Option<ReadingPosition>, String> {
    let stored = connection
        .query_row(
            "SELECT spine_index, section_key, progress FROM reading_positions WHERE book_id = ?1",
            [id],
            |row| {
                Ok(ReadingPosition {
                    spine_index: row.get(0)?,
                    section_key: row.get(1)?,
                    progress: row.get(2)?,
                })
            },
        )
        .optional();
    // An unreadable or out-of-range stored value simply means "no saved position".
    Ok(stored.ok().flatten().filter(ReadingPosition::is_valid))
}

/// Upserts the position only while the catalog record exists.
pub(crate) fn save_to(
    connection: &Connection,
    id: &str,
    position: &ReadingPosition,
) -> Result<bool, String> {
    if !position.is_valid() {
        return Ok(false);
    }
    connection
        .execute(
            "INSERT INTO reading_positions (book_id, spine_index, section_key, progress)
             SELECT id, ?2, ?3, ?4 FROM books WHERE id = ?1
             ON CONFLICT(book_id) DO UPDATE SET
               spine_index = excluded.spine_index,
               section_key = excluded.section_key,
               progress = excluded.progress,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![
                id,
                position.spine_index,
                position.section_key,
                position.progress
            ],
        )
        .map(|written| written == 1)
        .map_err(storage_error)
}

#[cfg(test)]
pub(crate) fn position(
    spine_index: i64,
    section_key: Option<&str>,
    progress: f64,
) -> ReadingPosition {
    ReadingPosition {
        spine_index,
        section_key: section_key.map(str::to_owned),
        progress,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const ID: &str = "11111111-1111-4111-8111-111111111111";

    fn catalog_with_book(database: &Path) {
        let connection = open_catalog(database).unwrap();
        connection
            .execute(
                "INSERT INTO books (id, source_path, file_name) VALUES (?1, 'C:/private/a.epub', 'a.epub')",
                [ID],
            )
            .unwrap();
    }

    #[test]
    fn saves_restores_and_overwrites_the_latest_position_across_reopen() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        assert_eq!(load(&database, ID).unwrap(), None);

        assert!(save(&database, ID, &position(4, Some("0a1b2c3d"), 0.25)).unwrap());
        assert!(save(&database, ID, &position(6, None, 0.5)).unwrap());
        assert_eq!(load(&database, ID).unwrap(), Some(position(6, None, 0.5)));

        let json = serde_json::to_value(position(6, Some("0a1b2c3d"), 0.5)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "spineIndex": 6, "sectionKey": "0a1b2c3d", "progress": 0.5 })
        );
    }

    #[test]
    fn rejects_invalid_positions_and_unknown_or_malformed_ids() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        for invalid in [
            position(-1, None, 0.0),
            position(MAX_SPINE_INDEX + 1, None, 0.0),
            position(0, None, 1.5),
            position(0, None, f64::NAN),
            position(0, Some("../Text"), 0.0),
            position(0, Some("0A1B2C3D"), 0.0),
        ] {
            assert!(!save(&database, ID, &invalid).unwrap());
        }
        assert!(!save(&database, "C:/private/a.epub", &position(0, None, 0.0)).unwrap());
        assert!(!save(
            &database,
            "22222222-2222-4222-8222-222222222222",
            &position(0, None, 0.0)
        )
        .unwrap());
        assert_eq!(load(&database, "../library.sqlite3").unwrap(), None);
        assert_eq!(load(&database, ID).unwrap(), None);
    }

    fn progress(unit: &str, current: i64, total: i64) -> BookProgress {
        BookProgress {
            unit: unit.into(),
            current,
            total,
            completed_at: None,
        }
    }

    #[test]
    fn saves_valid_book_progress_only_for_catalog_books() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        let connection = open_catalog(&database).unwrap();
        assert!(save_progress_to(&connection, ID, &progress("characters", 120, 480)).unwrap());
        assert!(save_progress_to(&connection, ID, &progress("words", 3, 12)).unwrap());
        let stored: (String, i64, i64) = connection
            .query_row(
                "SELECT unit, current_units, total_units FROM book_progress WHERE book_id = ?1",
                [ID],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(stored, ("words".into(), 3, 12));
        for invalid in [
            progress("pages", 1, 2),
            progress("characters", 3, 2),
            progress("characters", -1, 2),
            progress("characters", 0, 0),
        ] {
            assert!(!save_progress_to(&connection, ID, &invalid).unwrap());
        }
        assert!(!save_progress_to(
            &connection,
            "22222222-2222-4222-8222-222222222222",
            &progress("characters", 1, 2)
        )
        .unwrap());
        connection
            .execute("DELETE FROM books WHERE id = ?1", [ID])
            .unwrap();
        let remaining: i64 = connection
            .query_row("SELECT count(*) FROM book_progress", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn marks_books_completed_in_the_units_last_counted_or_counted_at_import() {
        const WORDS: &str = "33333333-3333-4333-8333-333333333333";
        const UNCOUNTED: &str = "44444444-4444-4444-8444-444444444444";
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        let connection = open_catalog(&database).unwrap();
        for (id, path) in [
            (WORDS, "C:/private/b.epub"),
            (UNCOUNTED, "C:/private/c.epub"),
        ] {
            connection
                .execute(
                    "INSERT INTO books (id, source_path, file_name) VALUES (?1, ?2, 'x.epub')",
                    [id, path],
                )
                .unwrap();
        }
        connection
            .execute(
                "INSERT INTO book_details (book_id, details_version, characters, words)
                 VALUES (?1, 1, 900, NULL), (?2, 1, NULL, 250), (?3, 1, 0, NULL)",
                [ID, WORDS, UNCOUNTED],
            )
            .unwrap();
        // The Reader's count wins over the import's, and the time last read stays.
        assert!(save_progress_to(&connection, ID, &progress("characters", 120, 480)).unwrap());
        connection
            .execute(
                "UPDATE book_progress SET updated_at = '2026-01-02T03:04:05.000Z'",
                [],
            )
            .unwrap();
        let ids = [
            ID,
            WORDS,
            UNCOUNTED,
            "22222222-2222-4222-8222-222222222222",
            "../library.sqlite3",
        ]
        .map(String::from);
        assert_eq!(
            mark_completed(&connection, &ids, None, now_ms()).unwrap(),
            [ID, WORDS].map(String::from)
        );
        let stored: Vec<(String, String, i64, i64)> = connection
            .prepare(
                "SELECT book_id, unit, current_units, total_units FROM book_progress
                  ORDER BY book_id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            stored,
            [
                (ID.into(), "characters".into(), 480, 480),
                (WORDS.into(), "words".into(), 250, 250)
            ]
        );
        let kept: String = connection
            .query_row(
                "SELECT updated_at FROM book_progress WHERE book_id = ?1",
                [ID],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(kept, "2026-01-02T03:04:05.000Z");
    }

    #[test]
    fn marks_books_completed_on_a_chosen_day_and_changes_that_day() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        let connection = open_catalog(&database).unwrap();
        let completed_at = || -> Option<String> {
            connection
                .query_row(
                    "SELECT completed_at FROM book_progress WHERE book_id = ?1",
                    [ID],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let now = 1_790_000_000_000;
        let day = now - 10 * 86_400_000;
        assert!(save_progress_to(&connection, ID, &progress("characters", 120, 480)).unwrap());
        // A changed day goes nowhere until the book is completed.
        assert!(!set_completed_date(&connection, ID, day, now).unwrap());

        mark_completed(&connection, &[ID.to_string()], Some(day), now).unwrap();
        assert_eq!(completed_at().as_deref(), Some("2026-09-11T14:13:20.000Z"));
        // Marked again on another day, that day wins.
        mark_completed(&connection, &[ID.to_string()], Some(day + 86_400_000), now).unwrap();
        assert_eq!(completed_at().as_deref(), Some("2026-09-12T14:13:20.000Z"));
        // A day out of range marks it without changing the day.
        mark_completed(
            &connection,
            &[ID.to_string()],
            Some(now + 2 * 86_400_000),
            now,
        )
        .unwrap();
        assert_eq!(completed_at().as_deref(), Some("2026-09-12T14:13:20.000Z"));

        assert!(set_completed_date(&connection, ID, day, now).unwrap());
        assert_eq!(completed_at().as_deref(), Some("2026-09-11T14:13:20.000Z"));
        for out_of_range in [946_684_799_999, now + 2 * 86_400_000] {
            assert!(!set_completed_date(&connection, ID, out_of_range, now).unwrap());
        }
        assert!(!set_completed_date(
            &connection,
            "22222222-2222-4222-8222-222222222222",
            day,
            now
        )
        .unwrap());
        assert_eq!(completed_at().as_deref(), Some("2026-09-11T14:13:20.000Z"));
    }

    #[test]
    fn the_end_of_a_book_asks_until_it_is_marked_or_declined() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        let mut connection = open_catalog(&database).unwrap();
        assert!(completion_offer(&connection, ID).unwrap());
        assert!(!completion_offer(&connection, "22222222-2222-4222-8222-222222222222").unwrap());
        // At the last page without being marked, it still asks.
        assert!(save_progress_to(&connection, ID, &progress("characters", 480, 480)).unwrap());
        assert!(completion_offer(&connection, ID).unwrap());
        decline_completion(&connection, ID).unwrap();
        decline_completion(&connection, ID).unwrap();
        assert!(!completion_offer(&connection, ID).unwrap());
        // A book read again from the start may ask again.
        assert!(crate::reading_sessions::mark_unread(&mut connection, ID).unwrap());
        assert!(completion_offer(&connection, ID).unwrap());
        assert!(save_progress_to(&connection, ID, &progress("characters", 470, 480)).unwrap());
        mark_completed(&connection, &[ID.to_string()], None, now_ms()).unwrap();
        assert!(!completion_offer(&connection, ID).unwrap());
    }

    #[test]
    fn a_book_marked_completed_stays_at_its_end_until_marked_unread() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        let mut connection = open_catalog(&database).unwrap();
        let stored = |connection: &Connection| -> (i64, i64, Option<String>) {
            connection
                .query_row(
                    "SELECT current_units, total_units, completed_at FROM book_progress
                      WHERE book_id = ?1",
                    [ID],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap()
        };
        assert!(save_progress_to(&connection, ID, &progress("characters", 120, 480)).unwrap());
        assert_eq!(stored(&connection), (120, 480, None));

        mark_completed(&connection, &[ID.to_string()], None, now_ms()).unwrap();
        let (_, _, marked) = stored(&connection);
        let marked = marked.expect("the day it was marked");
        // Reading on from the old place, and a recount, keep it at the end.
        assert!(save_progress_to(&connection, ID, &progress("characters", 130, 480)).unwrap());
        assert_eq!(stored(&connection), (480, 480, Some(marked.clone())));
        assert!(save_progress_to(&connection, ID, &progress("characters", 10, 500)).unwrap());
        assert_eq!(stored(&connection), (500, 500, Some(marked.clone())));
        // Marking it again keeps the first day.
        connection
            .execute(
                "UPDATE book_progress SET completed_at = '2026-01-02T03:04:05.000Z'",
                [],
            )
            .unwrap();
        mark_completed(&connection, &[ID.to_string()], None, now_ms()).unwrap();
        assert_eq!(
            stored(&connection).2.as_deref(),
            Some("2026-01-02T03:04:05.000Z")
        );
        // Mark as unread lets the Reader's saves through again.
        assert!(crate::reading_sessions::mark_unread(&mut connection, ID).unwrap());
        assert!(save_progress_to(&connection, ID, &progress("characters", 140, 500)).unwrap());
        assert_eq!(stored(&connection), (140, 500, None));
    }

    #[test]
    fn a_corrupt_stored_position_loads_as_missing() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        catalog_with_book(&database);
        let connection = open_catalog(&database).unwrap();
        connection
            .execute(
                "INSERT INTO reading_positions (book_id, spine_index, section_key, progress)
                 VALUES (?1, 3, '0123abcd', 0.5)",
                [ID],
            )
            .unwrap();
        assert!(
            load_from(&connection, ID).unwrap().is_some(),
            "the good row loads"
        );
        // Each defect on its own makes the row load as missing.
        for defect in [
            "section_key = 'not-a-key'",
            "progress = 7.0",
            "progress = 'text'",
            "spine_index = -1",
        ] {
            connection
                .execute(
                    &format!("UPDATE reading_positions SET {defect} WHERE book_id = ?1"),
                    [ID],
                )
                .unwrap();
            assert_eq!(load_from(&connection, ID).unwrap(), None, "{defect}");
            connection
                .execute(
                    "UPDATE reading_positions
                        SET spine_index = 3, section_key = '0123abcd', progress = 0.5
                      WHERE book_id = ?1",
                    [ID],
                )
                .unwrap();
        }
    }
}
