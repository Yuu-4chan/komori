//! Syncing reading state between the phone and its paired Komori PC.
//!
//! The phone drives every sync (`pc_link::sync_pc`): it pulls the PC's state of the books it has
//! copies of and every reading session, merges them with its own against what both sides held
//! when they last synced (the phone's record of it), pushes what the PC lacks and then writes its
//! own side. The PC only answers `pull` and `push`. A PC book's copy keeps the PC's catalog ID
//! (copies made before syncing are matched through `pc_books`); bookmarks, notes and sessions
//! keep their own IDs on both sides.
//!
//! Each item merges three ways: what changed on one side goes to the other, what one side deleted
//! since the last sync is deleted on the other, and with nothing recorded (a first sync) both are
//! combined. When both sides changed, a book's place becomes a conflict the Reader asks about, a
//! bookmark takes the PC's name, a note keeps both versions (the phone's as a new note), and a
//! session keeps the version of the device that read it. One place bookmarked on both sides
//! becomes the PC's bookmark.
#![cfg_attr(not(mobile), allow(dead_code))]

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    backup::valid_timestamp,
    bookmarks::{text_valid, BookmarkLocator, MAX_BOOKMARKS},
    library::{storage_error, BookProgress},
    reader_notes::{self, MAX_NOTES},
    reading_position::{self, ReadingPosition},
    reading_sessions::{self, ReadingDevice, ReadingSession, SessionAdjustment},
};

/// The most books one pull asks about.
const MAX_BOOKS: usize = 10_000;
/// How far within a section two places without whole-book progress may be and still be one.
const SAME_PLACE: f64 = 0.001;
/// The longest session title kept, as backups keep it.
const MAX_TITLE: usize = 4096;

/// Where a book is: its place in the Reader and its whole-book progress. Neither means unread.
///
/// What the PC answers (the pull's books, places, bookmarks, notes and sessions, and the push's
/// answer) ignores fields it does not know, so a newer PC may add one an older phone can do
/// without. A field the phone must not miss needs a new protocol, and one an older phone would
/// misread is sent only to a phone that names it in `protocol::READS_HEADER`. What only the PC
/// reads (the pull and push requests) still refuses unknown fields, and so do a session's own
/// record, adjustment and device (`reading_sessions`), which the Reader and backups send too.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reading {
    pub(crate) position: Option<ReadingPosition>,
    pub(crate) progress: Option<BookProgress>,
}

impl Reading {
    fn is_valid(&self) -> bool {
        self.position.as_ref().is_none_or(ReadingPosition::is_valid)
            && self.progress.as_ref().is_none_or(BookProgress::is_valid)
    }

    fn is_empty(&self) -> bool {
        self.position.is_none() && self.progress.is_none()
    }

    /// Whether both are the same place to the reader. Opening a book saves its place again as
    /// that screen lays it out, a little off within the section; the same section with the same
    /// whole-book progress (or, without one, nearly the same place in the section) is unchanged.
    fn same_place(&self, other: &Self) -> bool {
        if self.progress != other.progress {
            return false;
        }
        match (&self.position, &other.position) {
            (None, None) => true,
            (Some(mine), Some(theirs)) => {
                mine.spine_index == theirs.spine_index
                    && mine.section_key == theirs.section_key
                    && (self.progress.is_some()
                        || (mine.progress - theirs.progress).abs() <= SAME_PLACE)
            }
            _ => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncBookmark {
    pub(crate) id: String,
    pub(crate) book_id: String,
    pub(crate) locator: BookmarkLocator,
    pub(crate) label: String,
    pub(crate) excerpt: String,
    pub(crate) created_at: String,
}

impl SyncBookmark {
    fn is_valid(&self) -> bool {
        Uuid::parse_str(&self.id).is_ok()
            && Uuid::parse_str(&self.book_id).is_ok()
            && self.locator.canonical().is_some()
            && text_valid(&self.label, 80)
            && text_valid(&self.excerpt, 160)
            && valid_timestamp(&self.created_at)
    }

    fn hash(&self) -> String {
        digest(&[
            "bookmark",
            &self.locator.canonical().unwrap_or_default(),
            &self.label,
            &self.excerpt,
        ])
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncNote {
    pub(crate) id: String,
    pub(crate) book_id: String,
    pub(crate) locator: BookmarkLocator,
    pub(crate) passage: String,
    pub(crate) body: String,
    pub(crate) created_at: String,
    pub(crate) updated_at: String,
}

impl SyncNote {
    fn is_valid(&self) -> bool {
        Uuid::parse_str(&self.id).is_ok()
            && Uuid::parse_str(&self.book_id).is_ok()
            && self.locator.canonical().is_some()
            && reader_notes::text_valid(&self.passage)
            && reader_notes::body_valid(&self.body)
            && valid_timestamp(&self.created_at)
            && valid_timestamp(&self.updated_at)
    }

    fn hash(&self) -> String {
        digest(&[
            "note",
            &self.locator.canonical().unwrap_or_default(),
            &self.passage,
            &self.body,
        ])
    }
}

/// A reading session with its book and the device that read it (none: the one that keeps it).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncSession {
    pub(crate) book_id: String,
    pub(crate) book_title: Option<String>,
    pub(crate) finish_cleared: bool,
    pub(crate) adjustment: SessionAdjustment,
    pub(crate) device: Option<String>,
    pub(crate) session: ReadingSession,
    /// When the reader set the book as finished (see `StoredSession::finished_at`); left out
    /// when unset, so a device that knows nothing of it still reads every other session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) finished_at: Option<i64>,
}

impl SyncSession {
    fn is_valid(&self) -> bool {
        Uuid::parse_str(&self.book_id).is_ok()
            && self.session.is_valid()
            && self.adjustment.is_valid()
            && self.book_title.as_deref().is_none_or(|title| {
                !title.is_empty()
                    && title.chars().count() <= MAX_TITLE
                    && !title.chars().any(char::is_control)
            })
            && self
                .device
                .as_deref()
                .is_none_or(|device| Uuid::parse_str(device).is_ok())
            && self
                .finished_at
                .is_none_or(|time| (946_684_800_000..=253_402_214_400_000).contains(&time))
    }

    /// Who read it is fixed when it is recorded, so it is not part of what changes.
    fn hash(&self) -> String {
        let content = serde_json::to_string(&(
            &self.book_id,
            &self.book_title,
            self.finish_cleared,
            &self.adjustment,
            &self.session,
        ))
        .unwrap_or_default();
        // A finished date joins the hash only when set, so sessions without one keep theirs.
        match self.finished_at {
            Some(time) => digest(&["session", &content, &time.to_string()]),
            None => digest(&["session", &content]),
        }
    }
}

/// A PC book's state as the PC holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookState {
    pub(crate) id: String,
    pub(crate) reading: Reading,
    /// When its place last changed.
    pub(crate) updated_at: Option<String>,
    pub(crate) bookmarks: Vec<SyncBookmark>,
    pub(crate) notes: Vec<SyncNote>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PullRequest {
    /// The PC books the phone has copies of.
    pub(crate) books: Vec<String>,
    /// The digest of the phone's sessions of each book (`session_digest`, books as the PC names
    /// them), with every book the last sync recorded sessions of: the PC answers only the
    /// sessions of books whose digest differs. Sent only to a PC that reads the sync state
    /// (`Hello::sync_state`); without it the PC answers every session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) session_digests: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullResponse {
    /// The PC's own device ID, which its sessions carry.
    pub(crate) device: String,
    /// Every device the PC knows by name: itself, its phones, and those that read its sessions.
    pub(crate) devices: Vec<ReadingDevice>,
    /// The asked-for books the PC still has.
    pub(crate) books: Vec<BookState>,
    pub(crate) sessions: Vec<SyncSession>,
    /// What the sync state adds, for a phone that reads it (`protocol::READS_SYNC_STATE`); a
    /// phone on 2.6.0 or earlier refuses an answer with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) state: Option<PulledState>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PulledState {
    /// The mark this phone's last sync left on the PC; none before one, and a new one after a
    /// restore. A mark the phone did not leave means the catalog is not the one it last synced
    /// with (a restore, or a file put back by hand).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) mark: Option<String>,
    /// With `session_digests`: the books whose sessions differ, whose sessions the answer holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) session_books: Option<Vec<String>>,
}

/// A book's new place, written only while the PC still holds the place the phone merged with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PositionChange {
    pub(crate) book: String,
    pub(crate) expected: Reading,
    pub(crate) next: Reading,
    pub(crate) updated_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Deleted {
    pub(crate) bookmarks: Vec<String>,
    pub(crate) notes: Vec<String>,
    pub(crate) sessions: Vec<String>,
}

/// The hash of each pushed or deleted item as the PC held it at the pull (none: it had none),
/// so the PC refuses one that changed there since, as it refuses a place.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Bases {
    pub(crate) bookmarks: BTreeMap<String, Option<String>>,
    pub(crate) notes: BTreeMap<String, Option<String>>,
    pub(crate) sessions: BTreeMap<String, Option<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PushRequest {
    pub(crate) positions: Vec<PositionChange>,
    pub(crate) bookmarks: Vec<SyncBookmark>,
    pub(crate) notes: Vec<SyncNote>,
    pub(crate) sessions: Vec<SyncSession>,
    pub(crate) deleted: Deleted,
    /// The mark the PC keeps for this phone from now on (see `PulledState::mark`). Sent, as
    /// `bases`, only to a PC that reads the sync state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) mark: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) bases: Option<Bases>,
}

impl PushRequest {
    /// Whether it changes nothing on the PC; the mark alone does not count.
    fn is_empty(&self) -> bool {
        self.positions.is_empty()
            && self.bookmarks.is_empty()
            && self.notes.is_empty()
            && self.sessions.is_empty()
            && self.deleted == Deleted::default()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushResponse {
    /// Books whose place moved on the PC since the pull; the next sync merges them again.
    pub(crate) refused: Vec<String>,
    /// Bookmarks and notes the PC did not store, as their book is full there or the place is
    /// bookmarked already; the phone does not count them as held by both sides. Left out when
    /// empty, and for a phone that does not read it (`for_phone`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) refused_items: Vec<String>,
}

impl PushResponse {
    /// The answer as a phone reads it: one on 2.3.0 refuses `refusedItems`, so it gets none and
    /// counts those items as stored, as it always did.
    pub(crate) fn for_phone(mut self, reads_refused_items: bool) -> Self {
        if !reads_refused_items {
            self.refused_items.clear();
        }
        self
    }
}

fn digest(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part.as_bytes());
    }
    crate::devices::protocol::encode(&hash.finalize())
}

/// The digest of one book's sessions, from each session's ID and hash: both sides compute it
/// alike, so equal digests mean both hold the same sessions of the book.
fn session_digest<'a>(sessions: impl IntoIterator<Item = (&'a String, String)>) -> String {
    let sorted: BTreeMap<&String, String> = sessions.into_iter().collect();
    let mut parts = vec!["sessions"];
    for (id, hash) in &sorted {
        parts.push(id);
        parts.push(hash);
    }
    digest(&parts)
}

fn book_exists(connection: &Connection, id: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(storage_error)
}

/// A book's place and progress, and when either last changed.
pub(crate) fn reading_of(
    connection: &Connection,
    book: &str,
) -> Result<(Reading, Option<String>), String> {
    let position = reading_position::load_from(connection, book)?;
    let position_at: Option<String> = connection
        .query_row(
            "SELECT updated_at FROM reading_positions WHERE book_id = ?1",
            [book],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let progress = connection
        .query_row(
            "SELECT unit, current_units, total_units, updated_at, completed_at FROM book_progress
              WHERE book_id = ?1",
            [book],
            |row| {
                Ok((
                    BookProgress {
                        unit: row.get(0)?,
                        current: row.get(1)?,
                        total: row.get(2)?,
                        completed_at: row.get(4)?,
                    },
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten()
        .filter(|(progress, _)| progress.is_valid());
    let progress_at = progress.as_ref().and_then(|(_, at)| at.clone());
    let updated_at = [
        position.as_ref().and(position_at),
        progress_at.filter(|_| progress.is_some()),
    ]
    .into_iter()
    .flatten()
    .filter(|at| valid_timestamp(at))
    .max();
    Ok((
        Reading {
            position,
            progress: progress.map(|(progress, _)| progress),
        },
        updated_at,
    ))
}

/// Writes a book's place and progress (none removes it), dated `updated_at` or now.
fn write_reading(
    connection: &Connection,
    book: &str,
    reading: &Reading,
    updated_at: Option<&str>,
) -> Result<(), String> {
    let at = updated_at.filter(|at| valid_timestamp(at));
    match &reading.position {
        Some(position) => connection.execute(
            "INSERT INTO reading_positions (book_id, spine_index, section_key, progress, updated_at)
             SELECT id, ?2, ?3, ?4, coalesce(?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
               FROM books WHERE id = ?1
             ON CONFLICT(book_id) DO UPDATE SET
               spine_index = excluded.spine_index, section_key = excluded.section_key,
               progress = excluded.progress, updated_at = excluded.updated_at",
            params![
                book,
                position.spine_index,
                position.section_key,
                position.progress,
                at
            ],
        ),
        None => connection.execute("DELETE FROM reading_positions WHERE book_id = ?1", [book]),
    }
    .map_err(storage_error)?;
    match &reading.progress {
        Some(progress) => connection.execute(
            "INSERT INTO book_progress
               (book_id, unit, current_units, total_units, updated_at, completed_at)
             SELECT id, ?2, ?3, ?4, coalesce(?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), ?6
               FROM books WHERE id = ?1
             ON CONFLICT(book_id) DO UPDATE SET
               unit = excluded.unit, current_units = excluded.current_units,
               total_units = excluded.total_units, updated_at = excluded.updated_at,
               completed_at = excluded.completed_at",
            params![
                book,
                progress.unit,
                progress.current,
                progress.total,
                at,
                progress.completed_at
            ],
        ),
        None => connection.execute("DELETE FROM book_progress WHERE book_id = ?1", [book]),
    }
    .map(|_| ())
    .map_err(storage_error)
}

/// The book's bookmarks, under the ID the other side knows the book by.
fn bookmarks_of(
    connection: &Connection,
    book: &str,
    shared: &str,
) -> Result<Vec<SyncBookmark>, String> {
    let mut statement = connection
        .prepare(
            "SELECT id, locator, label, excerpt, created_at FROM bookmarks
              WHERE book_id = ?1 ORDER BY created_at, id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([book], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(storage_error)?;
    Ok(rows
        .filter_map(Result::ok)
        .filter_map(|(id, locator, label, excerpt, created_at)| {
            Some(SyncBookmark {
                id,
                book_id: shared.to_owned(),
                locator: serde_json::from_str(&locator).ok()?,
                label,
                excerpt,
                created_at,
            })
        })
        .filter(SyncBookmark::is_valid)
        .collect())
}

fn notes_of(connection: &Connection, book: &str, shared: &str) -> Result<Vec<SyncNote>, String> {
    let mut statement = connection
        .prepare(
            "SELECT id, locator, passage, body, created_at, updated_at FROM reader_notes
              WHERE book_id = ?1 ORDER BY created_at, id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([book], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(storage_error)?;
    Ok(rows
        .filter_map(Result::ok)
        .filter_map(|(id, locator, passage, body, created_at, updated_at)| {
            Some(SyncNote {
                id,
                book_id: shared.to_owned(),
                locator: serde_json::from_str(&locator).ok()?,
                passage,
                body,
                created_at,
                updated_at,
            })
        })
        .filter(SyncNote::is_valid)
        .collect())
}

fn sessions_of(connection: &Connection) -> Result<Vec<SyncSession>, String> {
    Ok(reading_sessions::list_from(connection)?
        .into_iter()
        .map(|stored| SyncSession {
            book_id: stored.book_id,
            book_title: stored.book_title,
            finish_cleared: stored.finish_cleared,
            adjustment: stored.adjustment,
            device: stored.device,
            session: stored.session,
            finished_at: stored.finished_at,
        })
        .filter(SyncSession::is_valid)
        .collect())
}

/// Adds or updates a bookmark of `book`, unless another one already marks its place or the
/// book is full.
fn upsert_bookmark(
    connection: &Connection,
    book: &str,
    bookmark: &SyncBookmark,
) -> Result<bool, String> {
    let Some(locator) = bookmark.locator.canonical() else {
        return Ok(false);
    };
    let (taken, exists, count): (bool, bool, i64) = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM bookmarks WHERE book_id = ?1 AND locator = ?2 AND id <> ?3),
                    EXISTS(SELECT 1 FROM bookmarks WHERE id = ?3),
                    (SELECT count(*) FROM bookmarks WHERE book_id = ?1)",
            params![book, locator, bookmark.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(storage_error)?;
    if taken || (!exists && count >= MAX_BOOKMARKS) {
        return Ok(false);
    }
    connection
        .execute(
            "INSERT INTO bookmarks (id, book_id, locator, label, excerpt, created_at)
             SELECT ?1, id, ?3, ?4, ?5, ?6 FROM books WHERE id = ?2
             ON CONFLICT(id) DO UPDATE SET
               book_id = excluded.book_id, locator = excluded.locator,
               label = excluded.label, excerpt = excluded.excerpt",
            params![
                bookmark.id,
                book,
                locator,
                bookmark.label,
                bookmark.excerpt,
                bookmark.created_at
            ],
        )
        .map(|written| written == 1)
        .map_err(storage_error)
}

fn upsert_note(connection: &Connection, book: &str, note: &SyncNote) -> Result<bool, String> {
    let Some(locator) = note.locator.canonical() else {
        return Ok(false);
    };
    let (exists, count): (bool, usize) = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM reader_notes WHERE id = ?2),
                    (SELECT count(*) FROM reader_notes WHERE book_id = ?1)",
            params![book, note.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    if !exists && count >= MAX_NOTES {
        return Ok(false);
    }
    connection
        .execute(
            "INSERT INTO reader_notes (id, book_id, locator, passage, body, created_at, updated_at)
             SELECT ?1, id, ?3, ?4, ?5, ?6, ?7 FROM books WHERE id = ?2
             ON CONFLICT(id) DO UPDATE SET
               book_id = excluded.book_id, locator = excluded.locator,
               passage = excluded.passage, body = excluded.body,
               updated_at = excluded.updated_at",
            params![
                note.id,
                book,
                locator,
                note.passage,
                note.body,
                note.created_at,
                note.updated_at
            ],
        )
        .map(|written| written == 1)
        .map_err(storage_error)
}

/// Records a session as it came, whether or not its book is here; who read it never changes.
fn upsert_session(connection: &Connection, session: &SyncSession) -> Result<(), String> {
    let SyncSession {
        book_id,
        book_title,
        finish_cleared,
        adjustment,
        device,
        session,
        finished_at,
    } = session;
    connection
        .execute(
            "INSERT INTO reading_sessions
               (id, book_id, started_at, ended_at, active_ms, unit, units_read, start_units,
                end_units, total_units, book_title, finish_cleared, units_adjustment,
                active_adjustment, device, finished_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(id) DO UPDATE SET
               book_id = excluded.book_id, started_at = excluded.started_at,
               ended_at = excluded.ended_at, active_ms = excluded.active_ms,
               unit = excluded.unit, units_read = excluded.units_read,
               start_units = excluded.start_units, end_units = excluded.end_units,
               total_units = excluded.total_units, book_title = excluded.book_title,
               finish_cleared = excluded.finish_cleared,
               units_adjustment = excluded.units_adjustment,
               active_adjustment = excluded.active_adjustment,
               finished_at = excluded.finished_at",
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
                session.total_units,
                book_title,
                finish_cleared,
                adjustment.units_delta,
                adjustment.active_ms_delta,
                device,
                finished_at
            ],
        )
        .map(|_| ())
        .map_err(storage_error)
}

fn delete_items(connection: &Connection, deleted: &Deleted) -> Result<(), String> {
    for (table, ids) in [
        ("bookmarks", &deleted.bookmarks),
        ("reader_notes", &deleted.notes),
        ("reading_sessions", &deleted.sessions),
    ] {
        for id in ids {
            connection
                .execute(&format!("DELETE FROM {table} WHERE id = ?1"), [id])
                .map_err(storage_error)?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// The PC's side.

/// What the PC answers a pull with. `own` is the PC itself; `phones` its paired devices;
/// `reader` the phone asking, when it reads the sync state.
pub(crate) fn pull(
    connection: &Connection,
    own: &ReadingDevice,
    phones: &[ReadingDevice],
    request: &PullRequest,
    reader: Option<&str>,
) -> Result<PullResponse, String> {
    let mut books = Vec::new();
    let mut seen = HashSet::new();
    for id in request.books.iter().take(MAX_BOOKS) {
        if Uuid::parse_str(id).is_err() || !seen.insert(id) || !book_exists(connection, id)? {
            continue;
        }
        let (reading, updated_at) = reading_of(connection, id)?;
        books.push(BookState {
            id: id.clone(),
            reading,
            updated_at,
            bookmarks: bookmarks_of(connection, id, id)?,
            notes: notes_of(connection, id, id)?,
        });
    }
    let mut sessions: Vec<SyncSession> = sessions_of(connection)?
        .into_iter()
        .map(|mut session| {
            session.device.get_or_insert_with(|| own.id.clone());
            session
        })
        .collect();
    let mut state = None;
    if let Some(reader) = reader {
        create_tables(connection)?;
        let mut session_books = None;
        if let Some(theirs) = &request.session_digests {
            // Only the books whose sessions differ: those the digests disagree on, and those
            // the PC has sessions of that the phone has none of.
            let mut by_book: BTreeMap<&str, Vec<(&String, String)>> = BTreeMap::new();
            for session in &sessions {
                by_book
                    .entry(&session.book_id)
                    .or_default()
                    .push((&session.session.id, session.hash()));
            }
            let empty = session_digest([]);
            let differing: BTreeSet<String> = theirs
                .keys()
                .map(String::as_str)
                .chain(by_book.keys().copied())
                .filter(|book| Uuid::parse_str(book).is_ok())
                .filter(|book| {
                    let mine = by_book
                        .get(book)
                        .map_or_else(|| empty.clone(), |each| session_digest(each.clone()));
                    theirs.get(*book).unwrap_or(&empty) != &mine
                })
                .map(str::to_owned)
                .collect();
            sessions.retain(|session| differing.contains(&session.book_id));
            session_books = Some(differing.into_iter().collect());
        }
        state = Some(PulledState {
            mark: mark_of(connection, reader)?,
            session_books,
        });
    }
    let mut devices: BTreeMap<String, String> = reading_sessions::devices_from(connection)?
        .into_iter()
        .map(|device| (device.id, device.name))
        .collect();
    for device in phones
        .iter()
        .chain([own])
        .filter(|device| device.is_valid())
    {
        devices.insert(device.id.clone(), device.name.clone());
    }
    Ok(PullResponse {
        device: own.id.clone(),
        devices: devices
            .into_iter()
            .map(|(id, name)| ReadingDevice { id, name })
            .collect(),
        books,
        sessions,
        state,
    })
}

/// The mark the phone's last sync left, else the one a restore left for every phone.
fn mark_of(connection: &Connection, phone: &str) -> Result<Option<String>, String> {
    connection
        .query_row(
            "SELECT mark FROM sync_marks WHERE device_id IN (?1, '')
              ORDER BY device_id = ?1 DESC LIMIT 1",
            [phone],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)
}

/// A restore replaced the catalog's reading state: on the PC every phone's next sync merges as
/// a first one (its mark is gone), and on the phone what the last sync saw is forgotten.
pub(crate) fn restored(connection: &Connection) -> Result<(), String> {
    forget(connection)?;
    connection
        .execute_batch("DELETE FROM sync_marks;")
        .map_err(storage_error)?;
    connection
        .execute(
            "INSERT INTO sync_marks (device_id, mark) VALUES ('', ?1)",
            [Uuid::new_v4().to_string()],
        )
        .map(|_| ())
        .map_err(storage_error)
}

/// The hash of a bookmark or note as this side holds it now, if it does.
fn item_hash(connection: &Connection, kind: &str, id: &str) -> Result<Option<String>, String> {
    let query = if kind == "note" {
        "SELECT locator, passage, body FROM reader_notes WHERE id = ?1"
    } else {
        "SELECT locator, label, excerpt FROM bookmarks WHERE id = ?1"
    };
    let row: Option<(String, String, String)> = connection
        .query_row(query, [id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()
        .map_err(storage_error)?;
    Ok(row.map(|(locator, first, second)| {
        let locator = serde_json::from_str::<BookmarkLocator>(&locator)
            .ok()
            .and_then(|locator| locator.canonical())
            .unwrap_or_default();
        digest(&[kind, &locator, &first, &second])
    }))
}

/// Writes what a phone pushed, all or nothing. `own` is the PC's device ID, `phone` the phone.
pub(crate) fn push(
    connection: &mut Connection,
    own: &str,
    phone: &ReadingDevice,
    request: &PushRequest,
) -> Result<PushResponse, String> {
    create_tables(connection)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    // An item the phone merged with a version that changed here since is refused, as a place is;
    // the next sync merges it again.
    let bases = request.bases.as_ref();
    let session_hashes: HashMap<String, String> = match bases {
        Some(bases) if !bases.sessions.is_empty() => sessions_of(&transaction)?
            .into_iter()
            .map(|session| (session.session.id.clone(), session.hash()))
            .collect(),
        _ => HashMap::new(),
    };
    let moved = |kind: &str, id: &String| -> Result<bool, String> {
        let Some(bases) = bases else {
            return Ok(false);
        };
        let expected = match kind {
            "bookmark" => bases.bookmarks.get(id),
            "note" => bases.notes.get(id),
            _ => bases.sessions.get(id),
        };
        let Some(expected) = expected else {
            return Ok(false);
        };
        let current = match kind {
            "session" => session_hashes.get(id).cloned(),
            _ => item_hash(&transaction, kind, id)?,
        };
        Ok(&current != expected)
    };
    let mut refused = Vec::new();
    let mut refused_items = Vec::new();
    for change in &request.positions {
        if Uuid::parse_str(&change.book).is_err()
            || !change.next.is_valid()
            || !book_exists(&transaction, &change.book)?
        {
            refused.push(change.book.clone());
            continue;
        }
        let (current, _) = reading_of(&transaction, &change.book)?;
        if current != change.expected {
            refused.push(change.book.clone());
            continue;
        }
        write_reading(
            &transaction,
            &change.book,
            &change.next,
            change.updated_at.as_deref(),
        )?;
    }
    let mut deleted = request.deleted.clone();
    for (kind, ids) in [
        ("bookmark", &mut deleted.bookmarks),
        ("note", &mut deleted.notes),
        ("session", &mut deleted.sessions),
    ] {
        let mut kept = Vec::new();
        for id in ids.drain(..) {
            if moved(kind, &id)? {
                refused_items.push(id);
            } else {
                kept.push(id);
            }
        }
        *ids = kept;
    }
    delete_items(&transaction, &deleted)?;
    for bookmark in &request.bookmarks {
        if !bookmark.is_valid()
            || moved("bookmark", &bookmark.id)?
            || !upsert_bookmark(&transaction, &bookmark.book_id, bookmark)?
        {
            refused_items.push(bookmark.id.clone());
        }
    }
    for note in &request.notes {
        if !note.is_valid()
            || moved("note", &note.id)?
            || !upsert_note(&transaction, &note.book_id, note)?
        {
            refused_items.push(note.id.clone());
        }
    }
    for session in request.sessions.iter().filter(|each| each.is_valid()) {
        if moved("session", &session.session.id)? {
            refused_items.push(session.session.id.clone());
            continue;
        }
        let mut session = session.clone();
        // The PC's own sessions carry no device here.
        if session.device.as_deref() == Some(own) {
            session.device = None;
        }
        upsert_session(&transaction, &session)?;
    }
    reading_sessions::save_device(&transaction, phone)?;
    if let Some(mark) = request
        .mark
        .as_deref()
        .filter(|mark| Uuid::parse_str(mark).is_ok())
    {
        transaction
            .execute(
                "INSERT INTO sync_marks (device_id, mark) VALUES (?1, ?2)
                 ON CONFLICT(device_id) DO UPDATE SET mark = excluded.mark",
                params![phone.id, mark],
            )
            .map_err(storage_error)?;
    }
    transaction.commit().map_err(storage_error)?;
    Ok(PushResponse {
        refused,
        refused_items,
    })
}

// ---------------------------------------------------------------------------------------------
// The phone's side.

pub(crate) fn create_tables(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS sync_books (
               book_id TEXT PRIMARY KEY,
               reading TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS sync_items (
               kind TEXT NOT NULL,
               id TEXT NOT NULL,
               book_id TEXT,
               hash TEXT NOT NULL,
               PRIMARY KEY (kind, id)
             );
             CREATE TABLE IF NOT EXISTS sync_conflicts (
               book_id TEXT PRIMARY KEY,
               reading TEXT NOT NULL,
               updated_at TEXT
             );
             CREATE TABLE IF NOT EXISTS sync_state (
               name TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS sync_marks (
               device_id TEXT PRIMARY KEY,
               mark TEXT NOT NULL
             );",
        )
        .map_err(storage_error)
}

/// Forgets what the last sync saw, as unpairing does: the next pairing combines both sides.
pub(crate) fn forget(connection: &Connection) -> Result<(), String> {
    create_tables(connection)?;
    connection
        .execute_batch(
            "DELETE FROM sync_books; DELETE FROM sync_items; DELETE FROM sync_conflicts;
             DELETE FROM sync_state;",
        )
        .map_err(storage_error)
}

/// The phone's copies of PC books: the PC's ID for each copy, and the copy for each PC ID.
#[derive(Debug, Default)]
pub(crate) struct Copies {
    to_local: HashMap<String, String>,
    to_pc: HashMap<String, String>,
}

impl Copies {
    pub(crate) fn read(connection: &Connection) -> Self {
        let pairs: Vec<(String, String)> = connection
            .prepare("SELECT book_id, pc_book FROM pc_books")
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect()
            })
            .unwrap_or_default();
        let mut copies = Self::default();
        for (local, pc) in pairs {
            copies.to_local.insert(pc.clone(), local.clone());
            copies.to_pc.insert(local, pc);
        }
        copies
    }

    fn local<'a>(&'a self, pc: &'a str) -> &'a str {
        self.to_local.get(pc).map_or(pc, String::as_str)
    }

    fn pc<'a>(&'a self, local: &'a str) -> &'a str {
        self.to_pc.get(local).map_or(local, String::as_str)
    }

    pub(crate) fn pc_books(&self) -> Vec<String> {
        let mut books: Vec<String> = self.to_local.keys().cloned().collect();
        books.sort();
        books
    }
}

/// What a sync asks the PC for; `state` when the PC reads the sync state.
pub(crate) fn pull_request(connection: &Connection, state: bool) -> Result<PullRequest, String> {
    let copies = Copies::read(connection);
    let mut request = PullRequest {
        books: copies.pc_books(),
        session_digests: None,
    };
    if state {
        create_tables(connection)?;
        // Sessions recorded before records named their book cannot be told apart by book:
        // that sync compares every session, and records each one's book.
        let unscoped: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sync_items WHERE kind = 'session' AND book_id IS NULL)",
                [],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        if !unscoped {
            request.session_digests = Some(phone_digests(connection, &copies)?);
        }
    }
    Ok(request)
}

/// The phone's sessions as the PC names books, each with the device that read it.
fn phone_sessions(
    connection: &Connection,
    copies: &Copies,
    own: Option<&str>,
) -> Result<BTreeMap<String, SyncSession>, String> {
    Ok(sessions_of(connection)?
        .into_iter()
        .map(|mut session| {
            session.book_id = copies.pc(&session.book_id).to_owned();
            if let Some(own) = own {
                session.device.get_or_insert_with(|| own.to_owned());
            }
            (session.session.id.clone(), session)
        })
        .collect())
}

/// Sessions by their book.
fn by_book(
    sessions: &BTreeMap<String, SyncSession>,
) -> BTreeMap<String, BTreeMap<String, SyncSession>> {
    let mut books: BTreeMap<String, BTreeMap<String, SyncSession>> = BTreeMap::new();
    for (id, session) in sessions {
        books
            .entry(session.book_id.clone())
            .or_default()
            .insert(id.clone(), session.clone());
    }
    books
}

/// The digest of the phone's sessions of each book, and of none for each book the last sync
/// recorded sessions of that has none here now.
fn phone_digests(
    connection: &Connection,
    copies: &Copies,
) -> Result<BTreeMap<String, String>, String> {
    let mut digests: BTreeMap<String, String> = by_book(&phone_sessions(connection, copies, None)?)
        .into_iter()
        .map(|(book, sessions)| {
            let digest = session_digest(sessions.iter().map(|(id, each)| (id, each.hash())));
            (book, digest)
        })
        .collect();
    let recorded: Vec<String> = connection
        .prepare("SELECT DISTINCT book_id FROM sync_items WHERE kind = 'session' AND book_id IS NOT NULL")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get(0))?
                .collect()
        })
        .map_err(storage_error)?;
    for book in recorded {
        digests.entry(book).or_insert_with(|| session_digest([]));
    }
    Ok(digests)
}

fn state_value(connection: &Connection, name: &str) -> Result<Option<String>, String> {
    connection
        .query_row(
            "SELECT value FROM sync_state WHERE name = ?1",
            [name],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)
}

fn set_state_value(connection: &Connection, name: &str, value: Option<&str>) -> Result<(), String> {
    match value {
        Some(value) => connection.execute(
            "INSERT INTO sync_state (name, value) VALUES (?1, ?2)
             ON CONFLICT(name) DO UPDATE SET value = excluded.value",
            params![name, value],
        ),
        None => connection.execute("DELETE FROM sync_state WHERE name = ?1", [name]),
    }
    .map(|_| ())
    .map_err(storage_error)
}

/// A place the phone takes from the PC, while its own is still the one merged.
#[derive(Debug)]
struct TakenReading {
    book: String,
    expected: Reading,
    next: Reading,
    updated_at: Option<String>,
}

/// One sync's changes on both sides, written on the phone once the PC took its part.
#[derive(Debug, Default)]
pub(crate) struct Plan {
    pub(crate) push: PushRequest,
    readings: Vec<TakenReading>,
    /// PC books whose place changed on both sides: the PC's place, and when.
    conflicts: Vec<(String, Reading, Option<String>)>,
    settled: Vec<String>,
    bookmarks: Vec<(String, SyncBookmark)>,
    notes: Vec<(String, SyncNote)>,
    sessions: Vec<SyncSession>,
    deleted: Deleted,
    /// What both sides hold after the sync; a pushed place is recorded once the PC took it.
    books: Vec<(String, Reading)>,
    pushed: Vec<(String, Reading)>,
    forget_books: Vec<String>,
    items: Vec<(&'static str, String, Option<String>, String)>,
    forget_items: Vec<(&'static str, String)>,
    devices: Vec<ReadingDevice>,
    /// Each bookmark's, note's and session's hash on the PC at the pull, for `PushRequest::bases`.
    pc_hashes: HashMap<(&'static str, String), String>,
    /// The books merged, as the phone and the PC name each, and the hash of each of their
    /// bookmarks and notes on the phone then: one edited, added or deleted here since is left
    /// as it is, and the next sync merges it.
    held: Vec<(String, String)>,
    seen: HashMap<String, String>,
}

impl Plan {
    /// Whether the sync changes the phone's books, for the Library to show it.
    pub(crate) fn changes_phone(&self) -> bool {
        !self.readings.is_empty()
            || !self.bookmarks.is_empty()
            || !self.notes.is_empty()
            || !self.sessions.is_empty()
            || self.deleted != Deleted::default()
    }

    /// Whether the sync sends the PC anything, which its Library then shows.
    pub(crate) fn pushes(&self) -> bool {
        !self.push.is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Merge {
    Same,
    TakeTheirs,
    PushMine,
    DeleteMine,
    DeleteTheirs,
    Forget,
    Both,
}

/// The three-way decision for one item, from its hash at the last sync and on each side now.
fn merge(base: Option<&str>, mine: Option<&str>, theirs: Option<&str>) -> Merge {
    match (mine, theirs) {
        (None, None) => Merge::Forget,
        (Some(mine), Some(theirs)) if mine == theirs => Merge::Same,
        (Some(mine), Some(theirs)) => {
            if base == Some(mine) {
                Merge::TakeTheirs
            } else if base == Some(theirs) {
                Merge::PushMine
            } else {
                Merge::Both
            }
        }
        // Deleted on the PC, unless the phone changed it since: a change outlives a deletion.
        (Some(mine), None) if base == Some(mine) => Merge::DeleteMine,
        (Some(_), None) => Merge::PushMine,
        (None, Some(theirs)) if base == Some(theirs) => Merge::DeleteTheirs,
        (None, Some(_)) => Merge::TakeTheirs,
    }
}

/// How one item ends up after a sync.
#[derive(Debug, Clone)]
enum Outcome<T> {
    /// Both sides hold it already, as the last sync recorded it: nothing to write.
    Held,
    /// Both sides hold it already.
    Keep(T),
    /// The phone takes the PC's version.
    Take(T),
    /// The PC takes the phone's version.
    Push(T),
    /// New on both sides.
    New(T),
    Drop {
        mine: bool,
        theirs: bool,
    },
}

struct Baselines {
    books: HashMap<String, Reading>,
    items: HashMap<(String, String), String>,
    /// The recorded items of each kind and book (no book for sessions).
    scopes: HashMap<(String, Option<String>), Vec<String>>,
}

fn baselines(connection: &Connection) -> Result<Baselines, String> {
    let mut statement = connection
        .prepare("SELECT book_id, reading FROM sync_books")
        .map_err(storage_error)?;
    let books = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(storage_error)?
        .filter_map(Result::ok)
        .filter_map(|(book, reading)| Some((book, serde_json::from_str(&reading).ok()?)))
        .collect();
    let mut statement = connection
        .prepare("SELECT kind, id, hash, book_id FROM sync_items")
        .map_err(storage_error)?;
    let mut items = HashMap::new();
    let mut scopes: HashMap<(String, Option<String>), Vec<String>> = HashMap::new();
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(storage_error)?
        .filter_map(Result::ok);
    for (kind, id, hash, book) in rows {
        scopes
            .entry((kind.clone(), book))
            .or_default()
            .push(id.clone());
        items.insert((kind, id), hash);
    }
    Ok(Baselines {
        books,
        items,
        scopes,
    })
}

impl Baselines {
    /// The items of a kind recorded for `book`; for sessions with no book, every one.
    fn recorded(&self, kind: &str, book: Option<&str>) -> Vec<&String> {
        match (kind, book) {
            ("session", None) => self
                .scopes
                .iter()
                .filter(|((each, _), _)| each == "session")
                .flat_map(|(_, ids)| ids)
                .collect(),
            _ => self
                .scopes
                .get(&(kind.to_owned(), book.map(str::to_owned)))
                .into_iter()
                .flatten()
                .collect(),
        }
    }
}

/// Merges one kind of item of `book` (none for every session); `both` settles one changed on
/// both sides. An item recorded that neither side has any more is forgotten.
fn merge_items<T: Clone>(
    kind: &str,
    book: Option<&str>,
    base: &Baselines,
    mine: &BTreeMap<String, T>,
    theirs: &BTreeMap<String, T>,
    hash: impl Fn(&T) -> String,
    mut both: impl FnMut(&T, &T) -> Vec<(String, Outcome<T>)>,
) -> Vec<(String, Outcome<T>)> {
    let recorded = base.recorded(kind, book);
    let ids: BTreeSet<&String> = mine.keys().chain(theirs.keys()).chain(recorded).collect();
    let mut outcomes = Vec::new();
    for id in ids {
        let (my, their) = (mine.get(id), theirs.get(id));
        let recorded = base.items.get(&(kind.to_owned(), id.clone()));
        let my_hash = my.map(&hash);
        // The same item on both sides (the phone's sessions where they matched) is hashed once.
        let their_hash = match (my, their) {
            (Some(my), Some(their)) if std::ptr::eq(my, their) => my_hash.clone(),
            _ => their.map(&hash),
        };
        let decision = merge(
            recorded.map(String::as_str),
            my_hash.as_deref(),
            their_hash.as_deref(),
        );
        match decision {
            Merge::Same if recorded.is_some() && recorded == my_hash.as_ref() => {
                outcomes.push((id.clone(), Outcome::Held))
            }
            Merge::Same => outcomes.push((id.clone(), Outcome::Keep(my.unwrap().clone()))),
            Merge::TakeTheirs => outcomes.push((id.clone(), Outcome::Take(their.unwrap().clone()))),
            Merge::PushMine => outcomes.push((id.clone(), Outcome::Push(my.unwrap().clone()))),
            Merge::DeleteMine => outcomes.push((
                id.clone(),
                Outcome::Drop {
                    mine: true,
                    theirs: false,
                },
            )),
            Merge::DeleteTheirs => outcomes.push((
                id.clone(),
                Outcome::Drop {
                    mine: false,
                    theirs: true,
                },
            )),
            Merge::Forget => outcomes.push((
                id.clone(),
                Outcome::Drop {
                    mine: false,
                    theirs: false,
                },
            )),
            Merge::Both => outcomes.extend(both(my.unwrap(), their.unwrap())),
        }
    }
    outcomes
}

/// Merges the PC's state into a plan for both sides. `own` is the phone's device ID; `request`
/// what the phone asked the PC.
pub(crate) fn plan(
    connection: &Connection,
    own: &str,
    request: &PullRequest,
    pulled: &PullResponse,
) -> Result<Plan, String> {
    create_tables(connection)?;
    let mut mark = None;
    if let Some(state) = &pulled.state {
        let recorded = state_value(connection, "mark")?;
        let pending = state_value(connection, "pendingMark")?;
        if state.mark == recorded || (state.mark.is_some() && state.mark == pending) {
            // A pending mark there means the last push landed though this side was not written:
            // what this side recorded still holds, as it always did.
            set_state_value(connection, "mark", state.mark.as_deref())?;
        } else {
            // Not the catalog the last sync saw (restored, or put back from an older copy): what
            // that sync recorded no longer says what either side deleted. Forgotten now, so a
            // sync cut off before its end still merges as a first one next time.
            connection
                .execute_batch("DELETE FROM sync_books; DELETE FROM sync_items;")
                .map_err(storage_error)?;
        }
        let next = Uuid::new_v4().to_string();
        set_state_value(connection, "pendingMark", Some(&next))?;
        mark = Some(next);
    }
    let copies = Copies::read(connection);
    let base = baselines(connection)?;
    let mut plan = Plan::default();
    let answered: HashSet<&str> = pulled
        .books
        .iter()
        .filter(|book| copies.to_local.contains_key(&book.id))
        .map(|book| book.id.as_str())
        .collect();
    // A book the PC no longer has, or the phone no longer has a copy of, is not deleted on
    // either side: what the last sync saw of it is forgotten.
    for book in base.books.keys() {
        if !answered.contains(book.as_str()) {
            plan.forget_books.push(book.clone());
        }
    }
    let item_books: Vec<(String, String, Option<String>)> = connection
        .prepare("SELECT kind, id, book_id FROM sync_items WHERE kind <> 'session'")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect()
        })
        .map_err(storage_error)?;
    for (kind, id, book) in item_books {
        if book.as_deref().is_none_or(|book| !answered.contains(book)) {
            plan.forget_items
                .push((if kind == "note" { "note" } else { "bookmark" }, id));
        }
    }

    for state in pulled
        .books
        .iter()
        .filter(|book| answered.contains(book.id.as_str()))
    {
        let local = copies.local(&state.id).to_owned();
        if !book_exists(connection, &local)? || !state.reading.is_valid() {
            continue;
        }
        plan.held.push((local.clone(), state.id.clone()));
        plan_reading(connection, &base, &mut plan, &local, state)?;
        plan_bookmarks(connection, &base, &mut plan, &local, state)?;
        plan_notes(connection, &base, &mut plan, &local, state)?;
    }
    plan_sessions(connection, &base, &mut plan, &copies, own, request, pulled)?;
    plan.devices = pulled
        .devices
        .iter()
        .filter(|device| device.id != own && device.is_valid())
        .cloned()
        .collect();
    if mark.is_some() {
        let base_of = |kind: &'static str, id: &String| {
            (id.clone(), plan.pc_hashes.get(&(kind, id.clone())).cloned())
        };
        let push = &plan.push;
        let bases = Bases {
            bookmarks: push
                .bookmarks
                .iter()
                .map(|each| &each.id)
                .chain(&push.deleted.bookmarks)
                .map(|id| base_of("bookmark", id))
                .collect(),
            notes: push
                .notes
                .iter()
                .map(|each| &each.id)
                .chain(&push.deleted.notes)
                .map(|id| base_of("note", id))
                .collect(),
            sessions: push
                .sessions
                .iter()
                .map(|each| &each.session.id)
                .chain(&push.deleted.sessions)
                .map(|id| base_of("session", id))
                .collect(),
        };
        plan.push.bases = Some(bases);
        plan.push.mark = mark;
    }
    Ok(plan)
}

fn plan_reading(
    connection: &Connection,
    base: &Baselines,
    plan: &mut Plan,
    local: &str,
    state: &BookState,
) -> Result<(), String> {
    let (mine, mine_at) = reading_of(connection, local)?;
    let theirs = &state.reading;
    let recorded = base.books.get(&state.id);
    let unchanged = |reading: &Reading| match recorded {
        Some(recorded) => recorded.same_place(reading),
        None => reading.is_empty(),
    };
    if mine.same_place(theirs) {
        plan.books.push((state.id.clone(), mine));
        plan.settled.push(state.id.clone());
    } else if unchanged(&mine) {
        plan.readings.push(TakenReading {
            book: local.to_owned(),
            expected: mine,
            next: theirs.clone(),
            updated_at: state.updated_at.clone(),
        });
        plan.books.push((state.id.clone(), theirs.clone()));
        plan.settled.push(state.id.clone());
    } else if unchanged(theirs) {
        plan.push.positions.push(PositionChange {
            book: state.id.clone(),
            expected: theirs.clone(),
            next: mine.clone(),
            updated_at: mine_at,
        });
        plan.pushed.push((state.id.clone(), mine));
        plan.settled.push(state.id.clone());
    } else {
        plan.conflicts
            .push((state.id.clone(), theirs.clone(), state.updated_at.clone()));
    }
    Ok(())
}

fn plan_bookmarks(
    connection: &Connection,
    base: &Baselines,
    plan: &mut Plan,
    local: &str,
    state: &BookState,
) -> Result<(), String> {
    let mine: BTreeMap<String, SyncBookmark> = bookmarks_of(connection, local, &state.id)?
        .into_iter()
        .map(|bookmark| (bookmark.id.clone(), bookmark))
        .collect();
    let theirs: BTreeMap<String, SyncBookmark> = state
        .bookmarks
        .iter()
        .filter(|bookmark| bookmark.is_valid() && bookmark.book_id == state.id)
        .map(|bookmark| (bookmark.id.clone(), bookmark.clone()))
        .collect();
    plan.pc_hashes.extend(
        theirs
            .iter()
            .map(|(id, each)| (("bookmark", id.clone()), each.hash())),
    );
    // Renamed on both sides: the PC's name.
    plan.seen
        .extend(mine.iter().map(|(id, each)| (id.clone(), each.hash())));
    let mut outcomes = merge_items(
        "bookmark",
        Some(&state.id),
        base,
        &mine,
        &theirs,
        SyncBookmark::hash,
        |_, pc| vec![(pc.id.clone(), Outcome::Take(pc.clone()))],
    );
    // One place bookmarked on both sides is one bookmark, the PC's.
    let mut places: HashMap<String, usize> = HashMap::new();
    let survivor = |(id, outcome): &(String, Outcome<SyncBookmark>)| match outcome {
        Outcome::Keep(each) | Outcome::Take(each) | Outcome::Push(each) | Outcome::New(each) => {
            Some(each.locator.canonical().unwrap_or_default())
        }
        Outcome::Held => mine
            .get(id)
            .map(|each| each.locator.canonical().unwrap_or_default()),
        Outcome::Drop { .. } => None,
    };
    for index in 0..outcomes.len() {
        let Some(place) = survivor(&outcomes[index]) else {
            continue;
        };
        match places.get(&place).copied() {
            None => {
                places.insert(place, index);
            }
            Some(kept) => {
                let pc_has = |index: usize| theirs.contains_key(&outcomes[index].0);
                let (winner, loser) = if pc_has(index) && !pc_has(kept) {
                    (index, kept)
                } else {
                    (kept, index)
                };
                let id = outcomes[loser].0.clone();
                outcomes[loser].1 = Outcome::Drop {
                    mine: mine.contains_key(&id),
                    theirs: theirs.contains_key(&id),
                };
                places.insert(place, winner);
            }
        }
    }
    for (id, outcome) in outcomes {
        record(
            plan,
            "bookmark",
            &state.id,
            id,
            outcome,
            SyncBookmark::hash,
            |plan, each, local_too, pc_too| {
                if local_too {
                    plan.bookmarks.push((local.to_owned(), each.clone()));
                }
                if pc_too {
                    plan.push.bookmarks.push(each);
                }
            },
            |deleted| &mut deleted.bookmarks,
        );
    }
    Ok(())
}

/// The ID of the note that keeps the phone's text of a note edited on both sides: always the
/// same for the same note and text.
fn copy_id(note: &SyncNote) -> String {
    let mut hash = Sha256::new();
    for part in ["note-copy", &note.id, &note.hash()] {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part.as_bytes());
    }
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash.finalize()[..16]);
    uuid::Builder::from_custom_bytes(bytes)
        .into_uuid()
        .to_string()
}

fn plan_notes(
    connection: &Connection,
    base: &Baselines,
    plan: &mut Plan,
    local: &str,
    state: &BookState,
) -> Result<(), String> {
    let mine: BTreeMap<String, SyncNote> = notes_of(connection, local, &state.id)?
        .into_iter()
        .map(|note| (note.id.clone(), note))
        .collect();
    let theirs: BTreeMap<String, SyncNote> = state
        .notes
        .iter()
        .filter(|note| note.is_valid() && note.book_id == state.id)
        .map(|note| (note.id.clone(), note.clone()))
        .collect();
    plan.pc_hashes.extend(
        theirs
            .iter()
            .map(|(id, each)| (("note", id.clone()), each.hash())),
    );
    // Edited on both sides: the PC's keeps its ID, and the phone's is kept as a new note. The
    // new note's ID comes from the phone's text, so a sync cut off after the PC stored it makes
    // the same note again rather than one more.
    plan.seen
        .extend(mine.iter().map(|(id, each)| (id.clone(), each.hash())));
    let book = Some(state.id.as_str());
    let outcomes = merge_items(
        "note",
        book,
        base,
        &mine,
        &theirs,
        SyncNote::hash,
        |phone, pc| {
            let copy = SyncNote {
                id: copy_id(phone),
                ..phone.clone()
            };
            let mut outcomes = vec![(pc.id.clone(), Outcome::Take(pc.clone()))];
            // The PC has it from such a sync: it comes with the PC's notes.
            if !theirs.contains_key(&copy.id) {
                outcomes.push((copy.id.clone(), Outcome::New(copy)));
            }
            outcomes
        },
    );
    // A note on each side under its own ID, neither recorded, with one place and one text is one
    // note, the PC's: a restore from a backup that named no IDs gives the same notes new ones.
    let recorded = |id: &String| base.items.contains_key(&("note".to_owned(), id.clone()));
    let mut unpaired: HashMap<String, usize> = HashMap::new();
    for (id, note) in &theirs {
        if !mine.contains_key(id) && !recorded(id) {
            *unpaired.entry(note.hash()).or_default() += 1;
        }
    }
    let mut copies: HashSet<String> = HashSet::new();
    for (id, note) in &mine {
        if theirs.contains_key(id) || recorded(id) {
            continue;
        }
        if let Some(left) = unpaired.get_mut(&note.hash()).filter(|left| **left > 0) {
            *left -= 1;
            copies.insert(id.clone());
        }
    }
    for (id, mut outcome) in outcomes {
        if copies.contains(&id) {
            outcome = Outcome::Drop {
                mine: true,
                theirs: false,
            };
        }
        record(
            plan,
            "note",
            &state.id,
            id,
            outcome,
            SyncNote::hash,
            |plan, each, local_too, pc_too| {
                if local_too {
                    plan.notes.push((local.to_owned(), each.clone()));
                }
                if pc_too {
                    plan.push.notes.push(each);
                }
            },
            |deleted| &mut deleted.notes,
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn plan_sessions(
    connection: &Connection,
    base: &Baselines,
    plan: &mut Plan,
    copies: &Copies,
    own: &str,
    request: &PullRequest,
    pulled: &PullResponse,
) -> Result<(), String> {
    // Both sides' sessions as the PC names books and devices.
    let mine = phone_sessions(connection, copies, Some(own))?;
    let theirs: BTreeMap<String, SyncSession> = pulled
        .sessions
        .iter()
        .filter(|session| session.is_valid() && session.device.is_some())
        .map(|session| (session.session.id.clone(), session.clone()))
        .collect();
    plan.pc_hashes.extend(
        theirs
            .iter()
            .map(|(id, each)| (("session", id.clone()), each.hash())),
    );
    let compared = pulled
        .state
        .as_ref()
        .and_then(|state| state.session_books.as_ref())
        .zip(request.session_digests.as_ref());
    let Some((differing, sent)) = compared else {
        // Every session from both sides.
        merge_sessions(plan, base, None, &mine, &theirs, copies, own);
        return Ok(());
    };
    // Only the books whose sessions differ came; the others the PC holds as the phone did when
    // it asked.
    let differing: BTreeSet<&String> = differing.iter().collect();
    let mine = by_book(&mine);
    let theirs = by_book(&theirs);
    let none = BTreeMap::new();
    for book in &differing {
        merge_sessions(
            plan,
            base,
            Some(book),
            mine.get(*book).unwrap_or(&none),
            theirs.get(*book).unwrap_or(&none),
            copies,
            own,
        );
    }
    for (book, digest) in sent.iter().filter(|(book, _)| !differing.contains(book)) {
        let here = mine.get(book).unwrap_or(&none);
        // A session recorded or changed here since the request goes with the next sync.
        if &session_digest(here.iter().map(|(id, each)| (id, each.hash()))) == digest {
            merge_sessions(plan, base, Some(book), here, here, copies, own);
        }
    }
    Ok(())
}

/// Merges sessions of `book` (none: every session); `copies` and `own` name them here.
fn merge_sessions(
    plan: &mut Plan,
    base: &Baselines,
    book: Option<&str>,
    mine: &BTreeMap<String, SyncSession>,
    theirs: &BTreeMap<String, SyncSession>,
    copies: &Copies,
    own: &str,
) {
    // Changed on both sides: the device that read it keeps its version.
    let outcomes = merge_items(
        "session",
        book,
        base,
        mine,
        theirs,
        SyncSession::hash,
        |phone, pc| {
            if phone.device.as_deref() == Some(own) {
                vec![(phone.session.id.clone(), Outcome::Push(phone.clone()))]
            } else {
                vec![(pc.session.id.clone(), Outcome::Take(pc.clone()))]
            }
        },
    );
    for (id, mut outcome) in outcomes {
        // Each session is recorded with its book, so a later sync can compare books alone: a
        // whole comparison records again those recorded before records named their book.
        if book.is_none() && matches!(outcome, Outcome::Held) {
            outcome = Outcome::Keep(mine[&id].clone());
        }
        let book = match &outcome {
            Outcome::Keep(each)
            | Outcome::Take(each)
            | Outcome::Push(each)
            | Outcome::New(each) => each.book_id.clone(),
            Outcome::Held | Outcome::Drop { .. } => String::new(),
        };
        record(
            plan,
            "session",
            &book,
            id,
            outcome,
            SyncSession::hash,
            |plan, each, local_too, pc_too| {
                if local_too {
                    let mut here = each.clone();
                    here.book_id = copies.local(&here.book_id).to_owned();
                    if here.device.as_deref() == Some(own) {
                        here.device = None;
                    }
                    plan.sessions.push(here);
                }
                if pc_too {
                    plan.push.sessions.push(each);
                }
            },
            |deleted| &mut deleted.sessions,
        );
    }
}

/// Adds one item's outcome to the plan: `write` sends it to the phone, the PC, or both.
#[allow(clippy::too_many_arguments)]
fn record<T>(
    plan: &mut Plan,
    kind: &'static str,
    book: &str,
    id: String,
    outcome: Outcome<T>,
    hash: impl Fn(&T) -> String,
    write: impl FnOnce(&mut Plan, T, bool, bool),
    list: impl Fn(&mut Deleted) -> &mut Vec<String>,
) {
    let book = (!book.is_empty()).then(|| book.to_owned());
    match outcome {
        Outcome::Held => {}
        Outcome::Drop { mine, theirs } => {
            if mine {
                list(&mut plan.deleted).push(id.clone());
            }
            if theirs {
                list(&mut plan.push.deleted).push(id.clone());
            }
            plan.forget_items.push((kind, id));
        }
        Outcome::Keep(each) => plan.items.push((kind, id, book, hash(&each))),
        Outcome::Take(each) => {
            plan.items.push((kind, id, book, hash(&each)));
            write(plan, each, true, false);
        }
        Outcome::Push(each) => {
            plan.items.push((kind, id, book, hash(&each)));
            write(plan, each, false, true);
        }
        Outcome::New(each) => {
            plan.items.push((kind, id, book, hash(&each)));
            write(plan, each, true, true);
        }
    }
}

/// Writes the phone's side of a sync the PC accepted, and what both sides now hold.
/// Writes the phone's part of the sync; returns the phone's books whose place it moved.
pub(crate) fn finish(
    connection: &mut Connection,
    plan: &Plan,
    answer: &PushResponse,
) -> Result<Vec<String>, String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    create_tables(&transaction)?;
    let mut moved = Vec::new();
    for taken in &plan.readings {
        // The Reader may have moved on since the merge; its place then goes to the PC next time.
        if reading_of(&transaction, &taken.book)?.0 == taken.expected {
            write_reading(
                &transaction,
                &taken.book,
                &taken.next,
                taken.updated_at.as_deref(),
            )?;
            if taken.next.position != taken.expected.position {
                moved.push(taken.book.clone());
            }
        }
    }
    // A bookmark or note edited, added or deleted here since the merge stays as it is now.
    let mut now: HashMap<String, String> = HashMap::new();
    for (local, shared) in &plan.held {
        now.extend(
            bookmarks_of(&transaction, local, shared)?
                .into_iter()
                .map(|each| (each.id.clone(), each.hash())),
        );
        now.extend(
            notes_of(&transaction, local, shared)?
                .into_iter()
                .map(|each| (each.id.clone(), each.hash())),
        );
    }
    let changed = |id: &str| now.get(id) != plan.seen.get(id);
    let mut deleted = plan.deleted.clone();
    deleted.bookmarks.retain(|id| !changed(id));
    deleted.notes.retain(|id| !changed(id));
    delete_items(&transaction, &deleted)?;
    // A bookmark or note either side did not store (its book is full there, or the place is
    // bookmarked already) is not held by both: recorded as such, the next sync would take it
    // for deleted and remove it from the side that has it.
    let mut unwritten: HashSet<&str> = answer.refused_items.iter().map(String::as_str).collect();
    for (book, bookmark) in &plan.bookmarks {
        if changed(&bookmark.id) || !upsert_bookmark(&transaction, book, bookmark)? {
            unwritten.insert(&bookmark.id);
        }
    }
    for (book, note) in &plan.notes {
        if changed(&note.id) || !upsert_note(&transaction, book, note)? {
            unwritten.insert(&note.id);
        }
    }
    for session in &plan.sessions {
        upsert_session(&transaction, session)?;
    }
    for (book, reading, updated_at) in &plan.conflicts {
        transaction
            .execute(
                "INSERT INTO sync_conflicts (book_id, reading, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(book_id) DO UPDATE SET
                   reading = excluded.reading, updated_at = excluded.updated_at",
                params![book, json(reading)?, updated_at],
            )
            .map_err(storage_error)?;
    }
    for book in plan.settled.iter().chain(&plan.forget_books) {
        transaction
            .execute("DELETE FROM sync_conflicts WHERE book_id = ?1", [book])
            .map_err(storage_error)?;
    }
    for book in &plan.forget_books {
        transaction
            .execute("DELETE FROM sync_books WHERE book_id = ?1", [book])
            .map_err(storage_error)?;
    }
    let pushed = plan
        .pushed
        .iter()
        .filter(|(book, _)| !answer.refused.contains(book));
    for (book, reading) in plan.books.iter().chain(pushed) {
        transaction
            .execute(
                "INSERT INTO sync_books (book_id, reading) VALUES (?1, ?2)
                 ON CONFLICT(book_id) DO UPDATE SET reading = excluded.reading",
                params![book, json(reading)?],
            )
            .map_err(storage_error)?;
    }
    for (kind, id) in &plan.forget_items {
        transaction
            .execute(
                "DELETE FROM sync_items WHERE kind = ?1 AND id = ?2",
                params![kind, id],
            )
            .map_err(storage_error)?;
    }
    for (kind, id, book, hash) in &plan.items {
        if unwritten.contains(id.as_str()) {
            continue;
        }
        transaction
            .execute(
                "INSERT INTO sync_items (kind, id, book_id, hash) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(kind, id) DO UPDATE SET
                   book_id = excluded.book_id, hash = excluded.hash",
                params![kind, id, book, hash],
            )
            .map_err(storage_error)?;
    }
    for device in &plan.devices {
        reading_sessions::save_device(&transaction, device)?;
    }
    if let Some(mark) = &plan.push.mark {
        set_state_value(&transaction, "mark", Some(mark))?;
        set_state_value(&transaction, "pendingMark", None)?;
    }
    transaction.commit().map_err(storage_error)?;
    Ok(moved)
}

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|error| error.to_string())
}

/// A book's place on both sides, when they changed it apart, for the Reader to ask.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pc: Reading,
    pc_at: Option<String>,
    phone: Reading,
    phone_at: Option<String>,
}

/// The conflict of a book on the phone (its catalog ID), if its place changed on both sides.
pub(crate) fn conflict_of(connection: &Connection, book: &str) -> Result<Option<Conflict>, String> {
    create_tables(connection)?;
    let copies = Copies::read(connection);
    let stored: Option<(String, Option<String>)> = connection
        .query_row(
            "SELECT reading, updated_at FROM sync_conflicts WHERE book_id = ?1",
            [copies.pc(book)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some((reading, pc_at)) = stored else {
        return Ok(None);
    };
    let Ok(pc) = serde_json::from_str::<Reading>(&reading) else {
        return Ok(None);
    };
    let (phone, phone_at) = reading_of(connection, book)?;
    Ok((pc != phone).then_some(Conflict {
        pc,
        pc_at,
        phone,
        phone_at,
    }))
}

/// Settles a book's conflict: the PC's place (`keep_pc`) is written here, or the phone's goes
/// to the PC with the next sync.
pub(crate) fn resolve(
    connection: &mut Connection,
    book: &str,
    keep_pc: bool,
) -> Result<bool, String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    create_tables(&transaction)?;
    let copies = Copies::read(&transaction);
    let pc_book = copies.pc(book).to_owned();
    let stored: Option<(String, Option<String>)> = transaction
        .query_row(
            "SELECT reading, updated_at FROM sync_conflicts WHERE book_id = ?1",
            [&pc_book],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(storage_error)?;
    let Some(pc) = stored
        .as_ref()
        .and_then(|(reading, _)| serde_json::from_str::<Reading>(reading).ok())
    else {
        return Ok(false);
    };
    if keep_pc {
        write_reading(
            &transaction,
            book,
            &pc,
            stored.as_ref().and_then(|(_, at)| at.as_deref()),
        )?;
    }
    // Both sides last agreed on the PC's place: the phone's, if kept, is a change to push.
    transaction
        .execute(
            "INSERT INTO sync_books (book_id, reading) VALUES (?1, ?2)
             ON CONFLICT(book_id) DO UPDATE SET reading = excluded.reading",
            params![pc_book, json(&pc)?],
        )
        .map_err(storage_error)?;
    transaction
        .execute("DELETE FROM sync_conflicts WHERE book_id = ?1", [&pc_book])
        .map_err(storage_error)?;
    transaction.commit().map_err(storage_error)?;
    Ok(true)
}

#[cfg(test)]
mod tests;
