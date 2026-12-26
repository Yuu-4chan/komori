//! Komori-owned reading sessions and the Library's kanji, for Statistics.
//!
//! A session is one stretch of reading a book in the Reader: when it started and last saw
//! activity, how long it was actively read (idle time, a hidden window, and a closed Reader
//! excluded), and the units it read, with the book's position at its start and end. The Reader
//! saves the same session again as it goes, so a closed window loses at most its last moments.
//! `reading_sessions` is an additive table keyed by session ID, created without a schema bump
//! so an older Komori still opens the catalog. Sessions outlive their book's removal, keeping
//! the title it had, until the reader deletes them from Settings. Sources are never read here.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::library::{open_catalog, storage_error, CatalogState};

/// 2000-01-01T00:00:00Z: no genuine session starts earlier.
const MIN_TIME_MS: i64 = 946_684_800_000;
/// 9999-12-31: keeps stored times bounded.
const MAX_TIME_MS: i64 = 253_402_214_400_000;
/// A session may stay open for days, but not for longer than a month.
const MAX_SPAN_MS: i64 = 31 * 24 * 60 * 60 * 1000;
/// Nobody reads one session for more than a day.
const MAX_ACTIVE_MS: i64 = 24 * 60 * 60 * 1000;
/// As for book progress: generous for the longest real books, still bounded.
const MAX_UNITS: i64 = 1_000_000_000;

const SESSIONS_TABLE: &str = "(
               id TEXT PRIMARY KEY,
               book_id TEXT NOT NULL,
               started_at INTEGER NOT NULL,
               ended_at INTEGER NOT NULL,
               active_ms INTEGER NOT NULL,
               unit TEXT NOT NULL,
               units_read INTEGER NOT NULL,
               start_units INTEGER NOT NULL,
               end_units INTEGER NOT NULL,
               total_units INTEGER NOT NULL,
               book_title TEXT,
               finish_cleared INTEGER NOT NULL DEFAULT 0,
               units_adjustment INTEGER NOT NULL DEFAULT 0,
               active_adjustment INTEGER NOT NULL DEFAULT 0
             )";

/// Creates the table, and moves the first version's rows, which cascaded with their book and
/// kept no title, to the current one.
pub(crate) fn create_tables(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS reading_sessions {SESSIONS_TABLE};"
        ))
        .map_err(storage_error)?;
    let titled: bool = connection
        .query_row(
            "SELECT count(*) FROM pragma_table_info('reading_sessions')
              WHERE name = 'book_title'",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if !titled {
        connection
            .execute_batch(&format!(
                "BEGIN;
                 CREATE TABLE reading_sessions_next {SESSIONS_TABLE};
                 INSERT INTO reading_sessions_next
                   (id, book_id, started_at, ended_at, active_ms, unit, units_read,
                    start_units, end_units, total_units, book_title)
                 SELECT sessions.id, sessions.book_id, sessions.started_at, sessions.ended_at,
                        sessions.active_ms, sessions.unit, sessions.units_read,
                        sessions.start_units, sessions.end_units, sessions.total_units,
                        coalesce(books.title, books.file_name)
                   FROM reading_sessions AS sessions
                   LEFT JOIN books ON books.id = sessions.book_id;
                 DROP TABLE reading_sessions;
                 ALTER TABLE reading_sessions_next RENAME TO reading_sessions;
                 COMMIT;"
            ))
            .map_err(storage_error)?;
    }
    for (column, kind) in [
        ("units_adjustment", "INTEGER NOT NULL DEFAULT 0"),
        ("active_adjustment", "INTEGER NOT NULL DEFAULT 0"),
        // The device that read the session, when another one did (a synced PC or phone).
        ("device", "TEXT"),
        // When the reader says the book was finished; set on the book's latest session only.
        ("finished_at", "INTEGER"),
    ] {
        let exists: bool = connection
            .query_row(
                "SELECT count(*) FROM pragma_table_info('reading_sessions') WHERE name = ?1",
                [column],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        if !exists {
            connection
                .execute_batch(&format!(
                    "ALTER TABLE reading_sessions ADD COLUMN {column} {kind}"
                ))
                .map_err(storage_error)?;
        }
    }
    connection
        .execute_batch(
            "CREATE INDEX IF NOT EXISTS reading_sessions_book
               ON reading_sessions (book_id, started_at);
             CREATE TABLE IF NOT EXISTS reading_devices (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL
             );",
        )
        .map_err(storage_error)
}

/// The longest device name kept, as the PC keeps it at pairing.
pub(crate) const DEVICE_NAME_LIMIT: usize = 64;

/// Another device that read sessions recorded here, by the name it had when it last synced.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadingDevice {
    pub(crate) id: String,
    pub(crate) name: String,
}

impl ReadingDevice {
    pub(crate) fn is_valid(&self) -> bool {
        Uuid::parse_str(&self.id).is_ok()
            && !self.name.trim().is_empty()
            && self.name.trim() == self.name
            && self.name.chars().count() <= DEVICE_NAME_LIMIT
            && !self.name.chars().any(char::is_control)
    }
}

pub(crate) fn devices_from(connection: &Connection) -> Result<Vec<ReadingDevice>, String> {
    let mut statement = connection
        .prepare("SELECT id, name FROM reading_devices ORDER BY name, id")
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok(ReadingDevice {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })
        .map_err(storage_error)?;
    Ok(rows
        .filter_map(Result::ok)
        .filter(ReadingDevice::is_valid)
        .collect())
}

pub(crate) fn save_device(connection: &Connection, device: &ReadingDevice) -> Result<(), String> {
    if !device.is_valid() {
        return Ok(());
    }
    connection
        .execute(
            "INSERT INTO reading_devices (id, name) VALUES (?1, ?2)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name",
            params![device.id, device.name],
        )
        .map(|_| ())
        .map_err(storage_error)
}

/// One session as the Reader records it. Times are Unix milliseconds. Like its adjustment and
/// device, it refuses fields it does not know, as the Reader and backups send it too (never a
/// book's path), so a field added to any of them needs a new sync protocol.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadingSession {
    pub(crate) id: String,
    pub(crate) started_at: i64,
    pub(crate) ended_at: i64,
    pub(crate) active_ms: i64,
    pub(crate) unit: String,
    pub(crate) units_read: i64,
    pub(crate) start_units: i64,
    pub(crate) end_units: i64,
    pub(crate) total_units: i64,
}

impl ReadingSession {
    pub(crate) fn is_valid(&self) -> bool {
        Uuid::parse_str(&self.id).is_ok()
            && (MIN_TIME_MS..=MAX_TIME_MS).contains(&self.started_at)
            && (self.started_at..=MAX_TIME_MS).contains(&self.ended_at)
            && self.ended_at - self.started_at <= MAX_SPAN_MS
            && (0..=MAX_ACTIVE_MS.min(self.ended_at - self.started_at)).contains(&self.active_ms)
            && matches!(self.unit.as_str(), "characters" | "words")
            && (1..=MAX_UNITS).contains(&self.total_units)
            && (0..=MAX_UNITS).contains(&self.units_read)
            && (0..=self.total_units).contains(&self.start_units)
            && (0..=self.total_units).contains(&self.end_units)
    }
}

/// A recorded session with its book, as Statistics lists it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSession {
    pub(crate) book_id: String,
    /// The book's title when the session was last saved, for books since removed.
    pub(crate) book_title: Option<String>,
    /// Marked unread since: the session no longer counts as finishing the book.
    pub(crate) finish_cleared: bool,
    /// Corrections affect measured totals only; Reader checkpoints remain original.
    pub(crate) adjustment: SessionAdjustment,
    /// The device that read it, when another one did; see `list_reading_devices`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) device: Option<String>,
    /// When the reader set the book as finished, in place of the session that read to its end;
    /// see `set_book_finished_date`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) finished_at: Option<i64>,
    #[serde(flatten)]
    pub(crate) session: ReadingSession,
}

/// Whether `finished_at` is a time a book can have been finished at: not before 2000 and not
/// more than a day ahead of `now`, whose local day may already have begun.
pub(crate) fn valid_finish_time(finished_at: i64, now: i64) -> bool {
    (MIN_TIME_MS..=MAX_TIME_MS).contains(&finished_at) && finished_at <= now + 24 * 60 * 60 * 1000
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SessionAdjustment {
    pub(crate) units_delta: i64,
    pub(crate) active_ms_delta: i64,
}

impl SessionAdjustment {
    pub(crate) fn is_valid(&self) -> bool {
        (-MAX_UNITS..=MAX_UNITS).contains(&self.units_delta)
            && (-MAX_ACTIVE_MS..=MAX_ACTIVE_MS).contains(&self.active_ms_delta)
    }
}

/// Local midnight bounds identify the day; expected totals reject stale edits.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DailyActivityEdit {
    book_id: String,
    day_start: i64,
    day_end: i64,
    unit: String,
    units_read: i64,
    active_ms: i64,
    expected_units: i64,
    expected_active_ms: i64,
    expected_sessions: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyActivityResult {
    status: &'static str,
    sessions: Vec<StoredSession>,
}

#[tauri::command]
pub async fn edit_daily_activity(
    catalog: State<'_, CatalogState>,
    edit: DailyActivityEdit,
) -> Result<DailyActivityResult, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || edit_day(&mut open_catalog(&database)?, &edit))
        .await
        .map_err(|_| "Statistics edit task failed".to_owned())?
}

fn measured(stored: &StoredSession) -> (i64, i64) {
    (
        (stored.session.units_read + stored.adjustment.units_delta).clamp(0, MAX_UNITS),
        (stored.session.active_ms + stored.adjustment.active_ms_delta).clamp(0, MAX_ACTIVE_MS),
    )
}

fn edit_day(
    connection: &mut Connection,
    edit: &DailyActivityEdit,
) -> Result<DailyActivityResult, String> {
    let refused = |status| {
        Ok(DailyActivityResult {
            status,
            sessions: Vec::new(),
        })
    };
    if Uuid::parse_str(&edit.book_id).is_err()
        || !(MIN_TIME_MS..=MAX_TIME_MS).contains(&edit.day_start)
        || edit.day_end <= edit.day_start
        || edit.day_end > MAX_TIME_MS
        || !matches!(edit.unit.as_str(), "characters" | "words")
        || !(0..=MAX_UNITS).contains(&edit.units_read)
        || !(0..=MAX_ACTIVE_MS).contains(&edit.active_ms)
        || edit.expected_units < 0
        || edit.expected_active_ms < 0
    {
        return refused("invalid");
    }
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    // The bounds must be the starts of two following local days, in the system time zone as the
    // Statistics calendar uses: the local date changes at each, and the second is the next date.
    // Only local times of real instants are asked for, so a day whose midnight a clock change
    // skips starts where the calendar starts it (SQLite's `'utc'` modifier can pick the instant
    // before the jump instead).
    let is_day: bool = transaction
        .query_row(
            "SELECT ?1 % 1000 = 0 AND ?2 % 1000 = 0
                AND date(?1 / 1000, 'unixepoch', 'localtime')
                    <> date(?1 / 1000 - 1, 'unixepoch', 'localtime')
                AND date(?2 / 1000, 'unixepoch', 'localtime')
                    <> date(?2 / 1000 - 1, 'unixepoch', 'localtime')
                AND date(?2 / 1000, 'unixepoch', 'localtime')
                    = date(?1 / 1000, 'unixepoch', 'localtime', '+1 day')",
            [edit.day_start, edit.day_end],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if !is_day {
        return refused("invalid");
    }
    let sessions = list_from(&transaction)?;
    // A day read in two units (a recount, or devices that count the book differently) is edited
    // one unit at a time, as Statistics shows it: the other unit's sessions are left as they are.
    let selected: Vec<_> = sessions
        .iter()
        .filter(|stored| {
            stored.book_id == edit.book_id
                && stored.session.unit == edit.unit
                && stored.session.started_at >= edit.day_start
                && stored.session.started_at < edit.day_end
        })
        .collect();
    if selected.is_empty() {
        return refused("missing");
    }
    let (units, time) = selected
        .iter()
        .map(|stored| measured(stored))
        .fold((0i128, 0i128), |(u, t), (next_u, next_t)| {
            (u + i128::from(next_u), t + i128::from(next_t))
        });
    if units != i128::from(edit.expected_units)
        || time != i128::from(edit.expected_active_ms)
        || selected.len() != edit.expected_sessions
    {
        return refused("conflict");
    }
    // Preserve the relative contribution of existing sessions, with exact integer totals.
    let mut cumulative = (0i128, 0i128);
    let mut allocated = (0i64, 0i64);
    for (index, stored) in selected.iter().enumerate() {
        let (u, t) = measured(stored);
        cumulative.0 += i128::from(u);
        cumulative.1 += i128::from(t);
        let split = |target: i64, cumulative: i128, total: i128| {
            if total == 0 {
                target
            } else {
                (i128::from(target) * cumulative / total) as i64
            }
        };
        let next = (
            split(edit.units_read, cumulative.0, units),
            split(edit.active_ms, cumulative.1, time),
        );
        let share = if index == 0 {
            next
        } else {
            (next.0 - allocated.0, next.1 - allocated.1)
        };
        allocated = next;
        transaction.execute("UPDATE reading_sessions SET units_adjustment = ?1, active_adjustment = ?2 WHERE id = ?3",
            params![share.0 - stored.session.units_read, share.1 - stored.session.active_ms, stored.session.id]).map_err(storage_error)?;
    }
    let sessions = list_from(&transaction)?;
    transaction.commit().map_err(storage_error)?;
    Ok(DailyActivityResult {
        status: "saved",
        sessions,
    })
}

/// How much Statistics holds, for Settings.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsCounts {
    sessions: i64,
    /// Sessions of books no longer in the Library, and how many such books.
    orphan_sessions: i64,
    orphan_books: i64,
}

/// Records (or updates) one session of a catalog book.
#[tauri::command]
pub async fn save_reading_session(
    catalog: State<'_, CatalogState>,
    id: String,
    session: ReadingSession,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&id).is_err() || !session.is_valid() {
            return Ok(false);
        }
        save_to(&open_catalog(&database)?, &id, &session)
    })
    .await
    .map_err(|error| format!("Reading session task failed: {error}"))?
}

#[tauri::command]
pub async fn list_reading_sessions(
    catalog: State<'_, CatalogState>,
) -> Result<Vec<StoredSession>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || list_from(&open_catalog(&database)?))
        .await
        .map_err(|error| format!("Reading session task failed: {error}"))?
}

/// One book's sessions, oldest first, for the Reader's statistics; none for an invalid ID.
#[tauri::command]
pub async fn list_book_reading_sessions(
    catalog: State<'_, CatalogState>,
    book_id: String,
) -> Result<Vec<StoredSession>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&book_id).is_err() {
            return Ok(Vec::new());
        }
        list_matching(&open_catalog(&database)?, Some(&book_id))
    })
    .await
    .map_err(|error| format!("Reading session task failed: {error}"))?
}

/// Sets when a book was finished (`finished_at`, Unix milliseconds) or, with none, lets its
/// sessions say so again, and returns every session. The date goes on the book's latest
/// session, which then counts as finishing it even if the book was marked unread before.
/// Returns None when the book has no session or the time is out of range.
#[tauri::command]
pub async fn set_book_finished_date(
    catalog: State<'_, CatalogState>,
    book_id: String,
    finished_at: Option<i64>,
) -> Result<Option<Vec<StoredSession>>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&book_id).is_err() {
            return Ok(None);
        }
        let mut connection = open_catalog(&database)?;
        if !set_finished_date(&mut connection, &book_id, finished_at, now_ms())? {
            return Ok(None);
        }
        list_from(&connection).map(Some)
    })
    .await
    .map_err(|error| format!("Reading session task failed: {error}"))?
}

pub(crate) fn set_finished_date(
    connection: &mut Connection,
    book_id: &str,
    finished_at: Option<i64>,
    now: i64,
) -> Result<bool, String> {
    if finished_at.is_some_and(|time| !valid_finish_time(time, now)) {
        return Ok(false);
    }
    let transaction = connection.transaction().map_err(storage_error)?;
    let latest: Option<String> = transaction
        .query_row(
            "SELECT id FROM reading_sessions WHERE book_id = ?1
              ORDER BY ended_at DESC, id DESC LIMIT 1",
            [book_id],
            |row| row.get(0),
        )
        .map(Some)
        .or_else(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })
        .map_err(storage_error)?;
    let Some(latest) = latest else {
        return Ok(false);
    };
    transaction
        .execute(
            "UPDATE reading_sessions SET finished_at = NULL
              WHERE book_id = ?1 AND finished_at IS NOT NULL",
            [book_id],
        )
        .map_err(storage_error)?;
    if let Some(time) = finished_at {
        transaction
            .execute(
                "UPDATE reading_sessions SET finished_at = ?1, finish_cleared = 0 WHERE id = ?2",
                params![time, latest],
            )
            .map_err(storage_error)?;
    }
    transaction.commit().map_err(storage_error)?;
    Ok(true)
}

/// The other devices that read sessions recorded here (a synced PC or phone), with their names.
#[tauri::command]
pub async fn list_reading_devices(
    catalog: State<'_, CatalogState>,
) -> Result<Vec<ReadingDevice>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || devices_from(&open_catalog(&database)?))
        .await
        .map_err(|error| format!("Reading session task failed: {error}"))?
}

/// How many sessions are recorded, and how many belong to books no longer in the Library.
#[tauri::command]
pub async fn get_statistics_counts(
    catalog: State<'_, CatalogState>,
) -> Result<StatisticsCounts, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || counts_from(&open_catalog(&database)?))
        .await
        .map_err(|error| format!("Reading session task failed: {error}"))?
}

/// Deletes every recorded session (`orphans` false) or only those of books no longer in the
/// Library, returning how many were deleted. Books, progress and positions are untouched.
#[tauri::command]
pub async fn delete_reading_sessions(
    catalog: State<'_, CatalogState>,
    orphans: bool,
) -> Result<i64, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || delete_from(&open_catalog(&database)?, orphans))
        .await
        .map_err(|error| format!("Reading session task failed: {error}"))?
}

/// Marks a catalog book unread: its saved position and progress are removed, so it is not
/// started, and its sessions no longer count as finishing it. Returns false for unknown IDs.
#[tauri::command]
pub async fn mark_book_unread(
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<bool, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if Uuid::parse_str(&id).is_err() {
            return Ok(false);
        }
        mark_unread(&mut open_catalog(&database)?, &id)
    })
    .await
    .map_err(|error| format!("Reading session task failed: {error}"))?
}

pub(crate) fn counts_from(connection: &Connection) -> Result<StatisticsCounts, String> {
    connection
        .query_row(
            "SELECT count(*),
                    count(*) FILTER (WHERE books.id IS NULL AND sessions.device IS NULL),
                    count(DISTINCT CASE WHEN books.id IS NULL AND sessions.device IS NULL
                                        THEN sessions.book_id END)
               FROM reading_sessions AS sessions
               LEFT JOIN books ON books.id = sessions.book_id",
            [],
            |row| {
                Ok(StatisticsCounts {
                    sessions: row.get(0)?,
                    orphan_sessions: row.get(1)?,
                    orphan_books: row.get(2)?,
                })
            },
        )
        .map_err(storage_error)
}

pub(crate) fn delete_from(connection: &Connection, orphans: bool) -> Result<i64, String> {
    let sql = if orphans {
        "DELETE FROM reading_sessions
          WHERE device IS NULL AND book_id NOT IN (SELECT id FROM books)"
    } else {
        "DELETE FROM reading_sessions"
    };
    connection
        .execute(sql, [])
        .map(|deleted| deleted as i64)
        .map_err(storage_error)
}

pub(crate) fn mark_unread(connection: &mut Connection, id: &str) -> Result<bool, String> {
    let transaction = connection.transaction().map_err(storage_error)?;
    let exists: bool = transaction
        .query_row("SELECT count(*) FROM books WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .map_err(storage_error)?;
    if !exists {
        return Ok(false);
    }
    for sql in [
        "DELETE FROM reading_positions WHERE book_id = ?1",
        "DELETE FROM book_progress WHERE book_id = ?1",
        "DELETE FROM book_completion_declined WHERE book_id = ?1",
        "UPDATE reading_sessions SET finish_cleared = 1, finished_at = NULL WHERE book_id = ?1",
    ] {
        transaction.execute(sql, [id]).map_err(storage_error)?;
    }
    transaction.commit().map_err(storage_error)?;
    Ok(true)
}

/// Every kanji the Library's Japanese or Chinese books contain, for the character explorer.
#[tauri::command]
pub async fn list_library_kanji(
    catalog: State<'_, CatalogState>,
) -> Result<Vec<LibraryKanji>, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || kanji_from(&open_catalog(&database)?))
        .await
        .map_err(|error| format!("Library kanji task failed: {error}"))?
}

/// Inserts the session only while the book exists; a later save of the same session updates
/// it, but never moves it to another book or start.
pub(crate) fn save_to(
    connection: &Connection,
    book_id: &str,
    session: &ReadingSession,
) -> Result<bool, String> {
    if !session.is_valid() {
        return Ok(false);
    }
    connection
        .execute(
            "INSERT INTO reading_sessions
               (id, book_id, started_at, ended_at, active_ms, unit, units_read,
                start_units, end_units, total_units, book_title)
             SELECT ?1, books.id, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                    coalesce(named.title, books.title, books.file_name)
               FROM books LEFT JOIN book_titles AS named ON named.book_id = books.id
              WHERE books.id = ?2
             ON CONFLICT(id) DO UPDATE SET
               book_title = excluded.book_title,
               ended_at = excluded.ended_at,
               active_ms = excluded.active_ms,
               units_adjustment = CASE WHEN reading_sessions.unit = excluded.unit THEN reading_sessions.units_adjustment ELSE 0 END,
               active_adjustment = CASE WHEN reading_sessions.unit = excluded.unit THEN reading_sessions.active_adjustment ELSE 0 END,
               unit = excluded.unit,
               units_read = excluded.units_read,
               start_units = excluded.start_units,
               end_units = excluded.end_units,
               total_units = excluded.total_units
             WHERE reading_sessions.book_id = excluded.book_id
               AND reading_sessions.started_at = excluded.started_at",
            params![
                session.id,
                book_id,
                session.started_at,
                session.ended_at,
                session.active_ms,
                session.unit,
                session.units_read,
                session.start_units,
                session.end_units,
                session.total_units
            ],
        )
        .map(|written| written == 1)
        .map_err(storage_error)
}

/// Every well-formed session, oldest first; a corrupt row is left out.
pub(crate) fn list_from(connection: &Connection) -> Result<Vec<StoredSession>, String> {
    list_matching(connection, None)
}

/// The well-formed sessions of `book`, or of every book, oldest first.
fn list_matching(
    connection: &Connection,
    book: Option<&str>,
) -> Result<Vec<StoredSession>, String> {
    let mut statement = connection
        .prepare(
            "SELECT book_id, id, started_at, ended_at, active_ms, unit, units_read,
                    start_units, end_units, total_units, book_title, finish_cleared,
                    units_adjustment, active_adjustment, device, finished_at
               FROM reading_sessions WHERE ?1 IS NULL OR book_id = ?1
              ORDER BY started_at, id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([book], |row| {
            Ok((
                row.get::<_, Option<i64>>(15).ok().flatten(),
                row.get::<_, Option<String>>(14)
                    .ok()
                    .flatten()
                    .filter(|device| Uuid::parse_str(device).is_ok()),
                row.get::<_, String>(0),
                row.get::<_, Option<String>>(10).unwrap_or(None),
                row.get::<_, bool>(11).unwrap_or(false),
                SessionAdjustment {
                    units_delta: row.get(12).unwrap_or(0),
                    active_ms_delta: row.get(13).unwrap_or(0),
                },
                (|| {
                    Ok::<_, rusqlite::Error>(ReadingSession {
                        id: row.get(1)?,
                        started_at: row.get(2)?,
                        ended_at: row.get(3)?,
                        active_ms: row.get(4)?,
                        unit: row.get(5)?,
                        units_read: row.get(6)?,
                        start_units: row.get(7)?,
                        end_units: row.get(8)?,
                        total_units: row.get(9)?,
                    })
                })(),
            ))
        })
        .map_err(storage_error)?;
    let mut sessions = Vec::new();
    for row in rows {
        if let (
            finished_at,
            device,
            Ok(book_id),
            book_title,
            finish_cleared,
            adjustment,
            Ok(session),
        ) = row.map_err(storage_error)?
        {
            if session.is_valid() {
                sessions.push(StoredSession {
                    finished_at: finished_at
                        .filter(|&time| (MIN_TIME_MS..=MAX_TIME_MS).contains(&time)),
                    device,
                    book_id,
                    book_title,
                    finish_cleared,
                    adjustment: if adjustment.is_valid() {
                        adjustment
                    } else {
                        SessionAdjustment::default()
                    },
                    session,
                });
            }
        }
    }
    Ok(sessions)
}

/// One script's kanji across the Library; a paired phone also receives the PC's.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryKanji {
    /// `ja` or `zh`.
    language: String,
    /// The books of this language with counted kanji.
    books: i64,
    /// Each kanji, the books containing it, and whether a completed book does.
    kanji: Vec<KanjiEntry>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiEntry {
    character: String,
    books: i64,
    completed: bool,
}

/// Groups the counted kanji of Japanese and Chinese books and paragraphs, most widespread first;
/// a book counts once in each script. A book is completed when its saved progress reached its
/// total.
pub(crate) fn kanji_from(connection: &Connection) -> Result<Vec<LibraryKanji>, String> {
    kanji_skipping(connection, &HashSet::new())
}

/// The same, leaving out the books `skip` names, such as a phone's copies of the PC's books
/// when the PC's kanji count them.
pub(crate) fn kanji_skipping(
    connection: &Connection,
    skip: &HashSet<String>,
) -> Result<Vec<LibraryKanji>, String> {
    let mut statement = connection
        .prepare(
            "SELECT details.book_id, details.language, details.kanji, details.other_kanji,
                    coalesce(progress.current_units >= progress.total_units
                             AND progress.total_units > 0, 0)
               FROM book_details AS details
               LEFT JOIN book_progress AS progress ON progress.book_id = details.book_id
              WHERE details.kanji <> '' OR details.other_kanji IS NOT NULL",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, bool>(4)?,
            ))
        })
        .map_err(storage_error)?;
    // Per script: its books, and each kanji's books and whether a completed book has it.
    type Kanji = BTreeMap<char, (i64, bool)>;
    let mut groups: BTreeMap<&'static str, (i64, Kanji)> = BTreeMap::new();
    for row in rows {
        let (book, language, kanji, other_kanji, completed) = row.map_err(storage_error)?;
        if skip.contains(&book) {
            continue;
        }
        // A book's paragraphs in another language count in that language's script, as the
        // Chinese translation of a Japanese book's afterword counts as Chinese.
        let other: BTreeMap<String, String> = other_kanji
            .and_then(|other| serde_json::from_str(&other).ok())
            .unwrap_or_default();
        let mut scripts: BTreeMap<&'static str, BTreeSet<char>> = BTreeMap::new();
        let own = language.as_deref().zip(kanji.as_deref());
        let other = other
            .iter()
            .map(|(language, kanji)| (language.as_str(), kanji.as_str()));
        for (language, kanji) in own.into_iter().chain(other) {
            if let Some(script) = script_of(Some(language)) {
                scripts.entry(script).or_default().extend(kanji.chars());
            }
        }
        for (script, kanji) in scripts {
            if kanji.is_empty() {
                continue;
            }
            let (books, entries) = groups.entry(script).or_default();
            *books += 1;
            for character in kanji {
                let entry = entries.entry(character).or_default();
                entry.0 += 1;
                entry.1 |= completed;
            }
        }
    }
    Ok(groups
        .into_iter()
        .map(|(language, (books, entries))| {
            let mut kanji: Vec<KanjiEntry> = entries
                .into_iter()
                .map(|(character, (books, completed))| KanjiEntry {
                    character: character.to_string(),
                    books,
                    completed,
                })
                .collect();
            // Stable over code point order, so ties stay in code point order.
            kanji.sort_by_key(|entry| std::cmp::Reverse(entry.books));
            LibraryKanji {
                language: language.to_owned(),
                books,
                kanji,
            }
        })
        .collect())
}

/// Two Libraries' kanji as one, such as the phone's and the PC's: per script the books add up,
/// as do each kanji's, and a kanji is completed when either completed a book with it.
#[cfg(any(mobile, test))]
pub(crate) fn merge_kanji(
    first: Vec<LibraryKanji>,
    second: Vec<LibraryKanji>,
) -> Vec<LibraryKanji> {
    type Kanji = BTreeMap<String, (i64, bool)>;
    let mut groups: BTreeMap<String, (i64, Kanji)> = BTreeMap::new();
    for group in first.into_iter().chain(second) {
        let (books, entries) = groups.entry(group.language).or_default();
        *books += group.books;
        for entry in group.kanji {
            let merged = entries.entry(entry.character).or_default();
            merged.0 += entry.books;
            merged.1 |= entry.completed;
        }
    }
    groups
        .into_iter()
        .map(|(language, (books, entries))| {
            let mut kanji: Vec<KanjiEntry> = entries
                .into_iter()
                .map(|(character, (books, completed))| KanjiEntry {
                    character,
                    books,
                    completed,
                })
                .collect();
            kanji.sort_by_key(|entry| std::cmp::Reverse(entry.books));
            LibraryKanji {
                language,
                books,
                kanji,
            }
        })
        .collect()
}

fn script_of(language: Option<&str>) -> Option<&'static str> {
    let primary = language?.split('-').next()?;
    match primary {
        "ja" => Some("ja"),
        "zh" => Some("zh"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::BookProgress;
    use crate::reading_position::save_progress_to;
    use std::path::Path;
    use tempfile::tempdir;

    const BOOK: &str = "11111111-1111-4111-8111-111111111111";
    const OTHER: &str = "22222222-2222-4222-8222-222222222222";
    const SESSION: &str = "33333333-3333-4333-8333-333333333333";
    const START: i64 = 1_790_000_000_000;

    fn catalog(directory: &Path) -> Connection {
        let connection = open_catalog(&directory.join("library.sqlite3")).unwrap();
        for (id, name) in [(BOOK, "a.epub"), (OTHER, "b.epub")] {
            connection
                .execute(
                    "INSERT INTO books (id, source_path, file_name) VALUES (?1, ?2, ?3)",
                    params![id, format!("C:/private/{name}"), name],
                )
                .unwrap();
        }
        connection
    }

    fn session(active_ms: i64, units_read: i64) -> ReadingSession {
        ReadingSession {
            id: SESSION.into(),
            started_at: START,
            ended_at: START + 600_000,
            active_ms,
            unit: "characters".into(),
            units_read,
            start_units: 100,
            end_units: 100 + units_read,
            total_units: 10_000,
        }
    }

    fn daily_edit(connection: &Connection, book_id: &str) -> DailyActivityEdit {
        let (day_start, day_end) = connection.query_row(
            "SELECT strftime('%s', ?1 / 1000, 'unixepoch', 'localtime', 'start of day', 'utc') * 1000,
                    strftime('%s', ?1 / 1000, 'unixepoch', 'localtime', 'start of day', '+1 day', 'utc') * 1000",
            [START], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))).unwrap();
        let selected: Vec<_> = list_from(connection)
            .unwrap()
            .into_iter()
            .filter(|s| {
                s.book_id == book_id
                    && s.session.started_at >= day_start
                    && s.session.started_at < day_end
            })
            .collect();
        DailyActivityEdit {
            book_id: book_id.into(),
            day_start,
            day_end,
            unit: "characters".into(),
            units_read: 1500,
            active_ms: 3_600_000,
            expected_units: selected.iter().map(|s| measured(s).0).sum(),
            expected_active_ms: selected.iter().map(|s| measured(s).1).sum(),
            expected_sessions: selected.len(),
        }
    }

    #[test]
    fn corrects_daily_measurements_atomically_persists_and_keeps_reader_checkpoints() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        let mut connection = catalog(directory.path());
        let first = session(60_000, 500);
        let later = ReadingSession {
            id: "44444444-4444-4444-8444-444444444444".into(),
            started_at: START + 1000,
            ended_at: START + 601000,
            ..session(120_000, 1000)
        };
        save_to(&connection, BOOK, &first).unwrap();
        save_to(&connection, BOOK, &later).unwrap();
        let edit = daily_edit(&connection, BOOK);
        let other_day = ReadingSession {
            id: "55555555-5555-4555-8555-555555555555".into(),
            started_at: edit.day_end,
            ended_at: edit.day_end + 600000,
            ..first.clone()
        };
        save_to(&connection, BOOK, &other_day).unwrap();
        let other_book = ReadingSession {
            id: "66666666-6666-4666-8666-666666666666".into(),
            unit: "words".into(),
            ..first.clone()
        };
        save_to(&connection, OTHER, &other_book).unwrap();
        save_progress_to(
            &connection,
            BOOK,
            &BookProgress {
                unit: "characters".into(),
                current: 900,
                total: 10000,
                completed_at: None,
            },
        )
        .unwrap();
        connection.execute("INSERT INTO reading_positions (book_id, spine_index, progress, updated_at) VALUES (?1, 0, 0.09, '2026-10-01T00:00:00.000Z')", [BOOK]).unwrap();
        assert_eq!(edit_day(&mut connection, &edit).unwrap().status, "saved");
        let listed = list_from(&connection).unwrap();
        assert_eq!(listed[0].session, first);
        let later_stored = listed.iter().find(|s| s.session.id == later.id).unwrap();
        assert_eq!(later_stored.session, later);
        assert_eq!(measured(&listed[0]), (500, 1200000));
        assert_eq!(measured(later_stored), (1000, 2400000));
        assert!(listed
            .iter()
            .filter(|s| s.session.id == other_day.id || s.session.id == other_book.id)
            .all(|s| s.adjustment == SessionAdjustment::default()));
        let progress: i64 = connection
            .query_row(
                "SELECT current_units FROM book_progress WHERE book_id = ?1",
                [BOOK],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(progress, 900);
        let position: f64 = connection
            .query_row(
                "SELECT progress FROM reading_positions WHERE book_id = ?1",
                [BOOK],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(position, 0.09);
        assert_eq!(edit_day(&mut connection, &edit).unwrap().status, "conflict");
        // Subsequent saves add their new measurements to the correction, without overwriting it.
        save_to(&connection, BOOK, &session(120000, 600)).unwrap();
        assert_eq!(
            measured(&list_from(&connection).unwrap()[0]),
            (600, 1260000)
        );
        // Retained sessions remain editable after Library removal.
        connection
            .execute("DELETE FROM books WHERE id = ?1", [BOOK])
            .unwrap();
        let mut zero = daily_edit(&connection, BOOK);
        zero.units_read = 0;
        zero.active_ms = 0;
        assert_eq!(edit_day(&mut connection, &zero).unwrap().status, "saved");
        let mut maximum = daily_edit(&connection, BOOK);
        maximum.units_read = MAX_UNITS;
        maximum.active_ms = MAX_ACTIVE_MS;
        assert_eq!(edit_day(&mut connection, &maximum).unwrap().status, "saved");
        drop(connection);
        let connection = open_catalog(&database).unwrap();
        let selected: Vec<_> = list_from(&connection)
            .unwrap()
            .into_iter()
            .filter(|s| s.book_id == BOOK && s.session.started_at < edit.day_end)
            .collect();
        assert_eq!(
            selected.iter().map(|s| measured(s).0).sum::<i64>(),
            MAX_UNITS
        );
        assert_eq!(
            selected.iter().map(|s| measured(s).1).sum::<i64>(),
            MAX_ACTIVE_MS
        );
        assert_eq!(selected.len(), 2);
    }

    #[test]
    fn edits_one_unit_of_a_day_read_in_two_and_leaves_the_other() {
        let directory = tempdir().unwrap();
        let mut connection = catalog(directory.path());
        let characters = session(60_000, 500);
        let words = ReadingSession {
            id: "44444444-4444-4444-8444-444444444444".into(),
            started_at: START + 1000,
            ended_at: START + 601_000,
            unit: "words".into(),
            ..session(120_000, 80)
        };
        save_to(&connection, BOOK, &characters).unwrap();
        save_to(&connection, BOOK, &words).unwrap();
        let both = daily_edit(&connection, BOOK);
        let edit = DailyActivityEdit {
            expected_units: 500,
            expected_active_ms: 60_000,
            expected_sessions: 1,
            ..both.clone()
        };
        // Totals mixing both units are stale for either.
        assert_eq!(edit_day(&mut connection, &both).unwrap().status, "conflict");
        assert_eq!(edit_day(&mut connection, &edit).unwrap().status, "saved");
        let listed = list_from(&connection).unwrap();
        let stored = |id: &str| listed.iter().find(|s| s.session.id == id).unwrap();
        assert_eq!(measured(stored(&characters.id)), (1500, 3_600_000));
        assert_eq!(stored(&words.id).adjustment, SessionAdjustment::default());
        let words_edit = DailyActivityEdit {
            unit: "words".into(),
            units_read: 100,
            active_ms: 600_000,
            expected_units: 80,
            expected_active_ms: 120_000,
            expected_sessions: 1,
            ..both
        };
        assert_eq!(
            edit_day(&mut connection, &words_edit).unwrap().status,
            "saved"
        );
        let listed = list_from(&connection).unwrap();
        let stored = |id: &str| listed.iter().find(|s| s.session.id == id).unwrap();
        assert_eq!(measured(stored(&words.id)), (100, 600_000));
        assert_eq!(measured(stored(&characters.id)), (1500, 3_600_000));
    }

    #[test]
    fn refuses_invalid_missing_stale_and_failed_daily_edits_without_mutation() {
        let directory = tempdir().unwrap();
        let mut connection = catalog(directory.path());
        save_to(&connection, BOOK, &session(60000, 500)).unwrap();
        let edit = daily_edit(&connection, BOOK);
        let before = serde_json::to_value(list_from(&connection).unwrap()).unwrap();
        for invalid in [
            DailyActivityEdit {
                book_id: "C:/private/a.epub".into(),
                ..edit.clone()
            },
            DailyActivityEdit {
                units_read: -1,
                ..edit.clone()
            },
            DailyActivityEdit {
                units_read: MAX_UNITS + 1,
                ..edit.clone()
            },
            DailyActivityEdit {
                active_ms: -1,
                ..edit.clone()
            },
            DailyActivityEdit {
                active_ms: MAX_ACTIVE_MS + 1,
                ..edit.clone()
            },
            DailyActivityEdit {
                unit: "pages".into(),
                ..edit.clone()
            },
            DailyActivityEdit {
                day_start: edit.day_start + 1,
                ..edit.clone()
            },
            DailyActivityEdit {
                day_end: edit.day_end + 1,
                ..edit.clone()
            },
            DailyActivityEdit {
                day_start: i64::MIN,
                ..edit.clone()
            },
        ] {
            assert_eq!(
                edit_day(&mut connection, &invalid).unwrap().status,
                "invalid"
            );
        }
        assert_eq!(
            edit_day(
                &mut connection,
                &DailyActivityEdit {
                    book_id: OTHER.into(),
                    ..edit.clone()
                }
            )
            .unwrap()
            .status,
            "missing"
        );
        assert_eq!(
            edit_day(
                &mut connection,
                &DailyActivityEdit {
                    expected_units: 501,
                    ..edit.clone()
                }
            )
            .unwrap()
            .status,
            "conflict"
        );
        assert_eq!(
            edit_day(
                &mut connection,
                &DailyActivityEdit {
                    expected_sessions: 2,
                    ..edit.clone()
                }
            )
            .unwrap()
            .status,
            "conflict"
        );
        assert_eq!(
            serde_json::to_value(list_from(&connection).unwrap()).unwrap(),
            before
        );
        let later = ReadingSession {
            id: "44444444-4444-4444-8444-444444444444".into(),
            ..session(60000, 500)
        };
        save_to(&connection, BOOK, &later).unwrap();
        let edit = daily_edit(&connection, BOOK);
        let before = serde_json::to_value(list_from(&connection).unwrap()).unwrap();
        connection.execute_batch("CREATE TRIGGER reject_second BEFORE UPDATE ON reading_sessions WHEN OLD.id = '44444444-4444-4444-8444-444444444444' BEGIN SELECT RAISE(ABORT, 'test failure'); END;").unwrap();
        assert!(edit_day(&mut connection, &edit).is_err());
        assert_eq!(
            serde_json::to_value(list_from(&connection).unwrap()).unwrap(),
            before
        );
        let mut value = serde_json::json!({"bookId":BOOK,"dayStart":edit.day_start,"dayEnd":edit.day_end,"unit":"characters","unitsRead":1,"activeMs":1,"expectedUnits":1000,"expectedActiveMs":120000,"expectedSessions":2});
        value["sourcePath"] = "C:/private/a.epub".into();
        assert!(serde_json::from_value::<DailyActivityEdit>(value).is_err());
    }

    #[test]
    fn saves_updates_and_lists_a_session_for_its_book_only() {
        let directory = tempdir().unwrap();
        let connection = catalog(directory.path());
        assert!(save_to(&connection, BOOK, &session(60_000, 500)).unwrap());
        assert!(save_to(&connection, BOOK, &session(120_000, 900)).unwrap());
        // The same session cannot move to another book or start.
        assert!(!save_to(&connection, OTHER, &session(180_000, 1_000)).unwrap());
        let moved = ReadingSession {
            started_at: START + 1,
            ..session(180_000, 1_000)
        };
        assert!(!save_to(&connection, BOOK, &moved).unwrap());
        // Unknown books get no session.
        let unknown = ReadingSession {
            id: "44444444-4444-4444-8444-444444444444".into(),
            ..session(1_000, 0)
        };
        assert!(!save_to(
            &connection,
            "55555555-5555-4555-8555-555555555555",
            &unknown
        )
        .unwrap());

        let listed = list_from(&connection).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].book_id, BOOK);
        assert_eq!(listed[0].session, session(120_000, 900));
        let json = serde_json::to_value(&listed[0]).unwrap();
        assert_eq!(json["bookId"], BOOK);
        assert_eq!(json["activeMs"], 120_000);
        assert_eq!(json["unitsRead"], 900);
        assert_eq!(json["startUnits"], 100);

        assert_eq!(json["bookTitle"], "a.epub");
        assert_eq!(json["finishCleared"], false);

        // A removed book's sessions stay, with its title, until deleted.
        connection
            .execute("DELETE FROM books WHERE id = ?1", [BOOK])
            .unwrap();
        assert_eq!(list_from(&connection).unwrap().len(), 1);
        assert_eq!(
            counts_from(&connection).unwrap(),
            StatisticsCounts {
                sessions: 1,
                orphan_sessions: 1,
                orphan_books: 1
            }
        );
    }

    #[test]
    fn deletes_orphan_or_all_sessions_and_marks_books_unread() {
        let directory = tempdir().unwrap();
        let mut connection = catalog(directory.path());
        let other = |id: &str| ReadingSession {
            id: id.into(),
            ..session(60_000, 500)
        };
        assert!(save_to(&connection, BOOK, &session(60_000, 500)).unwrap());
        for id in [
            "44444444-4444-4444-8444-444444444444",
            "66666666-6666-4666-8666-666666666666",
        ] {
            assert!(save_to(&connection, OTHER, &other(id)).unwrap());
        }
        connection
            .execute("DELETE FROM books WHERE id = ?1", [OTHER])
            .unwrap();
        assert_eq!(delete_from(&connection, true).unwrap(), 2);
        let listed = list_from(&connection).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].book_id, BOOK);

        save_progress_to(
            &connection,
            BOOK,
            &BookProgress {
                unit: "characters".into(),
                current: 10_000,
                total: 10_000,
                completed_at: None,
            },
        )
        .unwrap();
        assert!(mark_unread(&mut connection, BOOK).unwrap());
        assert!(!mark_unread(&mut connection, OTHER).unwrap());
        let progress: i64 = connection
            .query_row("SELECT count(*) FROM book_progress", [], |row| row.get(0))
            .unwrap();
        assert_eq!(progress, 0);
        assert!(list_from(&connection).unwrap()[0].finish_cleared);
        // A later session of the same book counts again.
        let later = ReadingSession {
            started_at: START + 1_000_000,
            ended_at: START + 1_600_000,
            ..other("77777777-7777-4777-8777-777777777777")
        };
        assert!(save_to(&connection, BOOK, &later).unwrap());
        assert!(!list_from(&connection).unwrap()[1].finish_cleared);

        assert_eq!(delete_from(&connection, false).unwrap(), 2);
        assert!(list_from(&connection).unwrap().is_empty());
    }

    #[test]
    fn a_finished_date_goes_on_the_latest_session_and_marking_unread_clears_it() {
        let directory = tempdir().unwrap();
        let mut connection = catalog(directory.path());
        let now = START + 10_000_000;
        assert!(!set_finished_date(&mut connection, BOOK, Some(START), now).unwrap());
        let first = session(60_000, 500);
        let later = ReadingSession {
            id: "44444444-4444-4444-8444-444444444444".into(),
            started_at: START + 1_000_000,
            ended_at: START + 1_600_000,
            ..first.clone()
        };
        save_to(&connection, BOOK, &first).unwrap();
        save_to(&connection, BOOK, &later).unwrap();
        mark_unread(&mut connection, BOOK).unwrap();
        let finished = |connection: &Connection| {
            list_from(connection)
                .unwrap()
                .into_iter()
                .map(|stored| (stored.finished_at, stored.finish_cleared))
                .collect::<Vec<_>>()
        };
        // A book marked unread can be set finished again.
        assert!(set_finished_date(&mut connection, BOOK, Some(START - 86_400_000), now).unwrap());
        assert_eq!(
            finished(&connection),
            [(None, true), (Some(START - 86_400_000), false)]
        );
        // The Reader's later save of the session keeps it.
        save_to(&connection, BOOK, &later).unwrap();
        assert_eq!(finished(&connection)[1].0, Some(START - 86_400_000));
        // Out of range: before 2000 or more than a day ahead.
        for time in [946_684_799_999, now + 86_400_001] {
            assert!(!set_finished_date(&mut connection, BOOK, Some(time), now).unwrap());
        }
        // Clearing it leaves the sessions to say whether the book was finished.
        assert!(set_finished_date(&mut connection, BOOK, None, now).unwrap());
        assert_eq!(finished(&connection), [(None, true), (None, false)]);
        set_finished_date(&mut connection, BOOK, Some(now), now).unwrap();
        mark_unread(&mut connection, BOOK).unwrap();
        assert_eq!(finished(&connection), [(None, true), (None, true)]);
        assert_eq!(list_matching(&connection, Some(OTHER)).unwrap().len(), 0);
        assert_eq!(list_matching(&connection, Some(BOOK)).unwrap().len(), 2);
    }

    #[test]
    fn moves_first_version_sessions_to_the_current_table() {
        let directory = tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        let connection = catalog(directory.path());
        connection
            .execute_batch(&format!(
                "DROP TABLE reading_sessions;
                 CREATE TABLE reading_sessions (
                   id TEXT PRIMARY KEY,
                   book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                   started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
                   active_ms INTEGER NOT NULL, unit TEXT NOT NULL,
                   units_read INTEGER NOT NULL, start_units INTEGER NOT NULL,
                   end_units INTEGER NOT NULL, total_units INTEGER NOT NULL);
                 INSERT INTO reading_sessions VALUES
                   ('{SESSION}', '{BOOK}', {START}, {START} + 600000, 60000, 'characters',
                    500, 100, 600, 10000);"
            ))
            .unwrap();
        drop(connection);
        let connection = crate::library::open_catalog_as_new_start(&database).unwrap();
        let listed = list_from(&connection).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].book_title.as_deref(), Some("a.epub"));
        connection
            .execute("DELETE FROM books WHERE id = ?1", [BOOK])
            .unwrap();
        assert_eq!(list_from(&connection).unwrap().len(), 1);
    }

    #[test]
    fn rejects_invalid_sessions() {
        let directory = tempdir().unwrap();
        let connection = catalog(directory.path());
        let valid = session(60_000, 500);
        for invalid in [
            ReadingSession {
                id: "C:/private/a.epub".into(),
                ..valid.clone()
            },
            ReadingSession {
                started_at: 0,
                ..valid.clone()
            },
            ReadingSession {
                ended_at: START - 1,
                ..valid.clone()
            },
            ReadingSession {
                ended_at: START + MAX_SPAN_MS + 1,
                ..valid.clone()
            },
            // More active time than the session lasted.
            ReadingSession {
                active_ms: 600_001,
                ..valid.clone()
            },
            ReadingSession {
                active_ms: -1,
                ..valid.clone()
            },
            ReadingSession {
                unit: "pages".into(),
                ..valid.clone()
            },
            ReadingSession {
                units_read: -1,
                ..valid.clone()
            },
            ReadingSession {
                total_units: 0,
                ..valid.clone()
            },
            ReadingSession {
                end_units: 10_001,
                ..valid.clone()
            },
        ] {
            assert!(
                !save_to(&connection, BOOK, &invalid).unwrap(),
                "{invalid:?}"
            );
        }
        assert!(list_from(&connection).unwrap().is_empty());
        assert!(serde_json::from_value::<ReadingSession>(serde_json::json!({
            "id": SESSION, "startedAt": START, "endedAt": START, "activeMs": 0,
            "unit": "words", "unitsRead": 0, "startUnits": 0, "endUnits": 0,
            "totalUnits": 1, "sourcePath": "C:/private/a.epub"
        }))
        .is_err());
    }

    #[test]
    fn a_corrupt_stored_session_is_left_out() {
        let directory = tempdir().unwrap();
        let connection = catalog(directory.path());
        assert!(save_to(&connection, BOOK, &session(60_000, 500)).unwrap());
        connection
            .execute("UPDATE reading_sessions SET active_ms = 'text'", [])
            .unwrap();
        assert!(list_from(&connection).unwrap().is_empty());
        connection
            .execute("UPDATE reading_sessions SET active_ms = 99999999999", [])
            .unwrap();
        assert!(list_from(&connection).unwrap().is_empty());
    }

    #[test]
    fn groups_japanese_and_chinese_kanji_with_completion() {
        let directory = tempdir().unwrap();
        let connection = catalog(directory.path());
        let insert = |id: &str, language: &str, kanji: &str| {
            connection
                .execute(
                    "INSERT INTO book_details (book_id, details_version, language, kanji)
                     VALUES (?1, 1, ?2, ?3)",
                    params![id, language, kanji],
                )
                .unwrap();
        };
        insert(BOOK, "ja", "人日本");
        insert(OTHER, "ja-JP", "日月");
        save_progress_to(
            &connection,
            OTHER,
            &BookProgress {
                unit: "characters".into(),
                current: 10,
                total: 10,
                completed_at: None,
            },
        )
        .unwrap();
        let skipped = kanji_skipping(&connection, &HashSet::from([BOOK.to_owned()])).unwrap();
        assert_eq!(skipped[0].books, 1);
        assert_eq!(skipped[0].kanji.len(), 2);
        let groups = kanji_from(&connection).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].language, "ja");
        assert_eq!(groups[0].books, 2);
        let summary: Vec<(String, i64, bool)> = groups[0]
            .kanji
            .iter()
            .map(|entry| (entry.character.clone(), entry.books, entry.completed))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("日".into(), 2, true),
                ("人".into(), 1, false),
                ("月".into(), 1, true),
                ("本".into(), 1, false),
            ]
        );
    }

    #[test]
    fn kanji_of_paragraphs_in_another_language_count_in_its_script() {
        let directory = tempdir().unwrap();
        let connection = catalog(directory.path());
        let insert = |id: &str, language: &str, kanji: &str, other: Option<&str>| {
            connection
                .execute(
                    "INSERT INTO book_details
                       (book_id, details_version, language, kanji, other_kanji)
                     VALUES (?1, 6, ?2, ?3, ?4)",
                    params![id, language, kanji, other],
                )
                .unwrap();
        };
        // A Japanese book with a Chinese afterword and a Korean line, which no script shows.
        insert(BOOK, "ja", "日本", Some(r#"{"ko":"韓","zh":"们日"}"#));
        insert(OTHER, "zh-Hans", "们", Some("not JSON"));
        type Summary = Vec<(String, i64, Vec<(String, i64)>)>;
        let summary: Summary = kanji_from(&connection)
            .unwrap()
            .into_iter()
            .map(|group| {
                let kanji = group.kanji.into_iter();
                (
                    group.language,
                    group.books,
                    kanji.map(|entry| (entry.character, entry.books)).collect(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                ("ja".into(), 1, vec![("日".into(), 1), ("本".into(), 1)]),
                ("zh".into(), 2, vec![("们".into(), 2), ("日".into(), 1)]),
            ]
        );
    }

    #[test]
    fn merges_two_libraries_kanji() {
        let entry = |character: &str, books: i64, completed: bool| KanjiEntry {
            character: character.to_owned(),
            books,
            completed,
        };
        let phone = vec![LibraryKanji {
            language: "ja".into(),
            books: 2,
            kanji: vec![entry("日", 2, false), entry("月", 1, true)],
        }];
        let pc = vec![
            LibraryKanji {
                language: "ja".into(),
                books: 3,
                kanji: vec![entry("人", 3, false), entry("日", 1, true)],
            },
            LibraryKanji {
                language: "zh".into(),
                books: 1,
                kanji: vec![entry("书", 1, false)],
            },
        ];
        let json = serde_json::to_string(&pc).unwrap();
        let pc: Vec<LibraryKanji> = serde_json::from_str(&json).unwrap();
        let merged = merge_kanji(phone, pc);
        assert_eq!(
            merged
                .iter()
                .map(|group| (group.language.as_str(), group.books))
                .collect::<Vec<_>>(),
            [("ja", 5), ("zh", 1)]
        );
        assert_eq!(
            merged[0].kanji,
            vec![
                entry("人", 3, false),
                entry("日", 3, true),
                entry("月", 1, true)
            ]
        );
    }

    /// Lebanon's 2026 clock change: 00:00 on 29 March becomes 01:00 (UTC+2 to UTC+3), so that
    /// day starts at 01:00 and lasts 23 hours. Installed for the calling thread only.
    #[cfg(windows)]
    mod beirut {
        use std::cell::Cell;
        use std::ffi::{c_int, c_void};
        use std::sync::Once;

        thread_local!(static ON: Cell<bool> = const { Cell::new(false) });

        #[repr(C)]
        #[derive(Default)]
        struct Tm {
            sec: c_int,
            min: c_int,
            hour: c_int,
            mday: c_int,
            mon: c_int,
            year: c_int,
            wday: c_int,
            yday: c_int,
            isdst: c_int,
        }

        extern "C" {
            fn _localtime64_s(tm: *mut Tm, time: *const i64) -> c_int;
        }

        /// SQLite's `localtime()`, as Beirut on a thread that asked for it and as Windows
        /// elsewhere, so tests running beside this one are unaffected.
        extern "C" fn localtime(time: *const c_void, tm: *mut c_void) -> c_int {
            let (time, tm) = (time.cast::<i64>(), tm.cast::<Tm>());
            if !ON.with(Cell::get) {
                return unsafe { _localtime64_s(tm, time) };
            }
            let time = unsafe { *time };
            // Daylight time from 2026-03-29 00:00 (+02) to 2026-10-25 00:00 (+03).
            let summer = (1_774_735_200..1_792_875_600).contains(&time);
            let local = time + if summer { 3 } else { 2 } * 3600;
            let (days, second) = (local.div_euclid(86_400), local.rem_euclid(86_400));
            // Days to the civil date (Howard Hinnant's algorithm).
            let z = days + 719_468;
            let era = z.div_euclid(146_097);
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let mday = doy - (153 * mp + 2) / 5 + 1;
            let month = if mp < 10 { mp + 3 } else { mp - 9 };
            let year = yoe + era * 400 + i64::from(month <= 2);
            unsafe {
                *tm = Tm {
                    sec: (second % 60) as c_int,
                    min: (second / 60 % 60) as c_int,
                    hour: (second / 3600) as c_int,
                    mday: mday as c_int,
                    mon: (month - 1) as c_int,
                    year: (year - 1900) as c_int,
                    wday: (days + 4).rem_euclid(7) as c_int,
                    isdst: c_int::from(summer),
                    ..Tm::default()
                };
            }
            0
        }

        pub(super) fn enter() {
            static HOOK: Once = Once::new();
            HOOK.call_once(|| unsafe {
                type Hook = extern "C" fn(*const c_void, *mut c_void) -> c_int;
                rusqlite::ffi::sqlite3_test_control(
                    rusqlite::ffi::SQLITE_TESTCTRL_LOCALTIME_FAULT,
                    2 as c_int,
                    localtime as Hook,
                );
            });
            ON.with(|on| on.set(true));
        }
    }

    #[cfg(windows)]
    #[test]
    fn edits_the_days_around_a_clock_change_at_midnight() {
        beirut::enter();
        let directory = tempdir().unwrap();
        let mut connection = catalog(directory.path());
        // The bounds the calendar sends: Saturday 28 March 00:00 (+02) to Sunday 01:00 (+03),
        // then Sunday to Monday 00:00 (+03), 23 hours.
        let saturday = 1_774_648_800_000;
        let sunday = 1_774_735_200_000;
        let monday = 1_774_818_000_000;
        for (index, (day_start, day_end)) in [(saturday, sunday), (sunday, monday)]
            .into_iter()
            .enumerate()
        {
            let read = ReadingSession {
                id: format!("7777777{index}-7777-4777-8777-777777777777"),
                started_at: day_start + 3_600_000,
                ended_at: day_start + 4_200_000,
                ..session(60_000, 500)
            };
            save_to(&connection, BOOK, &read).unwrap();
            let edit = DailyActivityEdit {
                day_start,
                day_end,
                expected_units: 500,
                expected_active_ms: 60_000,
                expected_sessions: 1,
                ..daily_edit(&connection, BOOK)
            };
            assert_eq!(edit_day(&mut connection, &edit).unwrap().status, "saved");
            // An hour off either bound is not a day.
            for (start, end) in [
                (day_start - 3_600_000, day_end),
                (day_start, day_end - 3_600_000),
                (day_start, day_end + 86_400_000),
            ] {
                let edit = DailyActivityEdit {
                    day_start: start,
                    day_end: end,
                    ..edit.clone()
                };
                assert_eq!(edit_day(&mut connection, &edit).unwrap().status, "invalid");
            }
        }
    }
}
