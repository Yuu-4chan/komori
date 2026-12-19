//! Settings > Sync and the PC's books in the Library on the phone: the pairing with one Komori PC (its
//! address, the certificate fingerprint it paired with, and the device token, kept in the
//! catalog's preferences), the PC's books and dictionaries, and their copies on the phone.
//!
//! A PC book opened here is downloaded into Komori's cache and imported like any other book;
//! only the one opened last stays there. Keep on this phone moves it into Komori's own storage.
//! Each copy keeps its catalog record (and so its reading state) for the PC's next sync, and is
//! listed once, as the PC's book. Unpairing removes the PC's books' files from the phone, its
//! listing and what the last sync saw; each copy's record stays, with its place, bookmarks and
//! notes, so pairing the same PC again combines both sides and sends what had not synced yet.
//! Pairing another PC removes those records. `sync_pc` syncs the reading state (`sync`).
//! Pairing, unpairing, syncing and settling a place run one at a time (`SYNCING`).
#![cfg_attr(not(mobile), allow(dead_code))]

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::covers::CoverImage;
use crate::devices::{
    client::{Client, LinkError},
    protocol::{self, decode, encode, RemoteBook, RemoteDictionary},
};
use crate::dictionary::store::{import_pack, open_store, DictionaryStoreState, PackImport};
use crate::library::{open_catalog, storage_error, CatalogState};
use crate::pc_listing;
use crate::reader_fonts::{
    sharing::{self, CopiedFont, SharedFont},
    FontChoice, FontState,
};

const RECORD: &str = "pc-link";
const TRANSFER_EVENT: &str = "pc-transfer";
pub(crate) const PC_BOOKS: &str = "pc-books";
const PC_COVERS: &str = "pc-covers";
/// Tells the Library a PC cover is now on the phone.
const COVER_EVENT: &str = "pc-cover";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    address: String,
    port: u16,
    #[serde(default = "on")]
    sync_on: bool,
    pc_name: Option<String>,
    fingerprint: Option<String>,
    token: Option<String>,
    device_id: Option<String>,
    #[serde(default)]
    last_synced: Option<String>,
    /// After unpairing, the fingerprint of the PC whose copies' records stay here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    former: Option<String>,
}

fn on() -> bool {
    true
}

impl Default for Link {
    fn default() -> Self {
        Self {
            address: String::new(),
            port: protocol::DEFAULT_PORT,
            sync_on: true,
            pc_name: None,
            fingerprint: None,
            token: None,
            device_id: None,
            last_synced: None,
            former: None,
        }
    }
}

impl Link {
    fn pinned(&self) -> Option<([u8; 32], Vec<u8>)> {
        let fingerprint = decode(self.fingerprint.as_deref()?)?.try_into().ok()?;
        Some((fingerprint, decode(self.token.as_deref()?)?))
    }

    /// Whether this is still the pairing `other` was read under.
    fn same_pairing(&self, other: &Self) -> bool {
        self.pinned().is_some()
            && self.fingerprint == other.fingerprint
            && self.device_id == other.device_id
    }

    fn client(&self) -> Result<Client, String> {
        let (fingerprint, token) = self.pinned().ok_or_else(|| LinkError::NotPaired.code())?;
        Client::new(&self.address, self.port, Some(fingerprint), Some(&token))
            .map_err(|error| error.code())
    }
}

/// Settings > Sync as the page shows it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkView {
    address: String,
    port: u16,
    paired: bool,
    pc_name: Option<String>,
    sync_on: bool,
    last_synced: Option<String>,
}

impl From<&Link> for LinkView {
    fn from(link: &Link) -> Self {
        Self {
            address: link.address.clone(),
            port: link.port,
            paired: link.pinned().is_some(),
            pc_name: link.pc_name.clone(),
            sync_on: link.sync_on,
            last_synced: link.last_synced.clone(),
        }
    }
}

fn load(connection: &Connection) -> Result<Link, String> {
    let value: Option<String> = connection
        .query_row(
            "SELECT value FROM preferences WHERE name = ?1",
            [RECORD],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    Ok(value
        .and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or_default())
}

fn save(connection: &Connection, link: &Link) -> Result<(), String> {
    let value = serde_json::to_string(link).map_err(|error| error.to_string())?;
    connection
        .execute(
            "INSERT INTO preferences (name, value) VALUES (?1, ?2)
             ON CONFLICT(name) DO UPDATE SET value = excluded.value,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            [RECORD, &value],
        )
        .map(|_| ())
        .map_err(storage_error)
}

pub(crate) fn ensure_table(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS pc_books (
               book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
               pc_book TEXT NOT NULL UNIQUE,
               kept INTEGER NOT NULL DEFAULT 0
             );",
        )
        .map_err(storage_error)
}

/// The catalog IDs of the books that came from the PC, which This phone does not list.
pub(crate) fn pc_book_ids(connection: &Connection) -> HashSet<String> {
    connection
        .prepare("SELECT book_id FROM pc_books")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get(0))?
                .collect::<Result<HashSet<String>, _>>()
        })
        .unwrap_or_default()
}

struct Copy {
    book: String,
    source: String,
    kept: bool,
}

fn copy_of(connection: &Connection, pc_book: &str) -> Result<Option<Copy>, String> {
    ensure_table(connection)?;
    connection
        .query_row(
            "SELECT pc_books.book_id, books.source_path, pc_books.kept
               FROM pc_books JOIN books ON books.id = pc_books.book_id
              WHERE pc_books.pc_book = ?1",
            [pc_book],
            |row| {
                Ok(Copy {
                    book: row.get(0)?,
                    source: row.get(1)?,
                    kept: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(storage_error)
}

fn catalog_path(catalog: &State<'_, CatalogState>) -> PathBuf {
    catalog.database.clone()
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

fn read_link(database: &Path) -> Result<Link, String> {
    load(&open_catalog(database)?)
}

fn directory(app: &AppHandle, kept: bool) -> Result<PathBuf, String> {
    let root = if kept {
        app.path().app_data_dir()
    } else {
        app.path().app_cache_dir()
    };
    root.map(|root| root.join(PC_BOOKS))
        .map_err(|error| error.to_string())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Transfer<'a> {
    kind: &'a str,
    id: &'a str,
    received: u64,
    total: u64,
}

fn reporter<'a>(app: &'a AppHandle, kind: &'a str, id: &'a str) -> impl FnMut(u64, u64) + 'a {
    let mut shown = 0u64;
    move |received, total| {
        // About every 1% (and the first and last), so a large file sends a hundred events.
        let step = (total / 100).max(64 * 1024);
        if received == 0 || received >= total || received >= shown + step {
            shown = received;
            let _ = app.emit(
                TRANSFER_EVENT,
                Transfer {
                    kind,
                    id,
                    received,
                    total,
                },
            );
        }
    }
}

#[tauri::command]
pub async fn get_pc_link(catalog: State<'_, CatalogState>) -> Result<LinkView, String> {
    let database = catalog_path(&catalog);
    blocking(move || Ok(LinkView::from(&read_link(&database)?))).await
}

#[tauri::command]
pub async fn set_pc_sync(catalog: State<'_, CatalogState>, on: bool) -> Result<LinkView, String> {
    let database = catalog_path(&catalog);
    blocking(move || {
        let connection = open_catalog(&database)?;
        let mut link = load(&connection)?;
        link.sync_on = on;
        save(&connection, &link)?;
        Ok(LinkView::from(&link))
    })
    .await
}

/// Where the paired PC is now, when its address or port changed.
#[tauri::command]
pub async fn set_pc_address(
    catalog: State<'_, CatalogState>,
    address: String,
    port: u16,
) -> Result<LinkView, String> {
    let database = catalog_path(&catalog);
    blocking(move || {
        let connection = open_catalog(&database)?;
        let mut link = load(&connection)?;
        link.address = address.trim().to_owned();
        link.port = port;
        save(&connection, &link)?;
        Ok(LinkView::from(&link))
    })
    .await
}

/// Pairs with the PC at `address:port` using the code it shows.
#[tauri::command]
pub async fn pair_pc(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    address: String,
    port: u16,
    code: String,
) -> Result<LinkView, String> {
    let database = catalog_path(&catalog);
    let address = address.trim().to_owned();
    let code: String = code.chars().filter(char::is_ascii_digit).collect();
    {
        let (database, address) = (database.clone(), address.clone());
        blocking(move || {
            let connection = open_catalog(&database)?;
            let mut link = load(&connection)?;
            link.address = address;
            link.port = port;
            save(&connection, &link)
        })
        .await?;
    }
    if address.is_empty() || port == 0 {
        return Err(LinkError::Unreachable.code());
    }
    if code.len() != 6 {
        return Err(LinkError::WrongCode.code());
    }
    let _exclusive = SYNCING.lock().await;
    #[cfg(mobile)]
    let device = crate::android::device_name().await;
    #[cfg(not(mobile))]
    let device = String::new();
    let pairing = Client::new(&address, port, None, None)
        .map_err(|error| error.code())?
        .pair(&code, &device)
        .await
        .map_err(|error| error.code())?;
    let roots = [directory(&app, false)?, directory(&app, true)?];
    blocking(move || {
        let connection = open_catalog(&database)?;
        adopt_pairing(
            &connection,
            &roots,
            NewPairing {
                pc_name: pairing.pc_name,
                fingerprint: encode(&pairing.fingerprint),
                token: encode(&pairing.token),
                device: pairing.device,
            },
        )
    })
    .await
    .inspect(|_| {
        let _ = app.emit(crate::book_details::DETAILS_EVENT, ());
    })
}

/// A pairing the PC just agreed to.
struct NewPairing {
    pc_name: String,
    fingerprint: String,
    token: String,
    device: String,
}

/// Saves a new pairing. Copies left by unpairing another PC go now, files and records.
fn adopt_pairing(
    connection: &Connection,
    roots: &[PathBuf],
    pairing: NewPairing,
) -> Result<LinkView, String> {
    let mut link = load(connection)?;
    if link
        .former
        .as_ref()
        .is_some_and(|former| *former != pairing.fingerprint)
    {
        remove_copies(connection, roots)?;
        crate::sync::forget(connection)?;
    }
    link.former = None;
    link.pc_name = Some(pairing.pc_name);
    link.fingerprint = Some(pairing.fingerprint);
    link.token = Some(pairing.token);
    link.device_id = Some(pairing.device);
    link.sync_on = true;
    save(connection, &link)?;
    Ok(LinkView::from(&link))
}

/// The PC books' copies here: catalog ID and file.
fn copies(connection: &Connection) -> Result<Vec<(String, String)>, String> {
    ensure_table(connection)?;
    connection
        .prepare(
            "SELECT pc_books.book_id, books.source_path
               FROM pc_books JOIN books ON books.id = pc_books.book_id",
        )
        .and_then(|mut statement| {
            statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<_, _>>()
        })
        .map_err(storage_error)
}

/// Removes every PC book's copy here, files and records.
fn remove_copies(connection: &Connection, roots: &[PathBuf]) -> Result<(), String> {
    for (book, source) in copies(connection)? {
        remove_owned_file(roots, Path::new(&source));
        crate::library::remove_book_from_catalog(connection, &book)?;
    }
    connection
        .execute("DELETE FROM pc_books", [])
        .map_err(storage_error)?;
    Ok(())
}

/// Forgets the PC: tells it to forget this phone when it can, and removes its books' files here.
/// Waits for a sync that is running, so that it cannot record what it saw after this.
#[tauri::command]
pub async fn unpair_pc(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
) -> Result<LinkView, String> {
    let _exclusive = SYNCING.lock().await;
    let database = catalog_path(&catalog);
    let link = {
        let database = database.clone();
        blocking(move || read_link(&database)).await?
    };
    if let Ok(client) = link.client() {
        let _ = client.forget().await;
    }
    stop_covers();
    let roots = [directory(&app, false)?, directory(&app, true)?];
    let covers = app
        .path()
        .app_cache_dir()
        .map(|root| root.join(PC_COVERS))
        .ok();
    blocking(move || {
        let connection = open_catalog(&database)?;
        let view = forget_pairing(&connection, &roots)?;
        if let Some(covers) = covers {
            let _ = std::fs::remove_dir_all(covers);
        }
        Ok(view)
    })
    .await
    .inspect(|_| {
        let _ = app.emit(crate::book_details::DETAILS_EVENT, ());
    })
}

/// Unpairing here: the PC's books' files, its listing and what the last sync saw go. Each copy
/// keeps its record (its place, bookmarks and notes) for pairing the same PC again, whose first
/// sync then combines both sides.
fn forget_pairing(connection: &Connection, roots: &[PathBuf]) -> Result<LinkView, String> {
    let link = load(connection)?;
    for (_, source) in copies(connection)? {
        remove_owned_file(roots, Path::new(&source));
    }
    connection
        .execute("UPDATE pc_books SET kept = 0", [])
        .map_err(storage_error)?;
    crate::sync::forget(connection)?;
    pc_listing::forget(connection)?;
    let link = Link {
        address: link.address,
        port: link.port,
        // A link already unpaired keeps naming the PC its copies came from.
        former: link.fingerprint.or(link.former),
        ..Link::default()
    };
    save(connection, &link)?;
    Ok(LinkView::from(&link))
}

/// One sync at a time: leaving the Reader while one runs waits for it, then syncs again. Pairing,
/// unpairing and settling a place wait for it too.
static SYNCING: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    #[serde(flatten)]
    link: LinkView,
    /// Whether the phone's books changed, for the pages showing them to read them again.
    changed: bool,
    /// Whether the phone sent the PC anything, so that the PC's Library lists differently now.
    sent: bool,
    /// The phone's books whose place the PC's moved, for an open Reader to follow.
    moved: Vec<String>,
}

/// Syncs the reading state with the PC (see `sync`): places, bookmarks, notes and sessions.
#[tauri::command]
pub async fn sync_pc(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
) -> Result<SyncResult, String> {
    let database = catalog_path(&catalog);
    let _syncing = SYNCING.lock().await;
    let link = {
        let database = database.clone();
        blocking(move || read_link(&database)).await?
    };
    let client = link.client()?;
    let own = link
        .device_id
        .clone()
        .ok_or_else(|| LinkError::NotPaired.code())?;
    let state = client
        .hello()
        .await
        .map_err(|error| error.code())?
        .sync_state;
    let request = {
        let database = database.clone();
        blocking(move || crate::sync::pull_request(&open_catalog(&database)?, state)).await?
    };
    let pulled = client
        .sync_pull(&request)
        .await
        .map_err(|error| error.code())?;
    let plan = {
        let database = database.clone();
        blocking(move || crate::sync::plan(&open_catalog(&database)?, &own, &request, &pulled))
            .await?
    };
    // Even with nothing to send, the PC notes that the phone synced.
    let answer = client
        .sync_push(&plan.push)
        .await
        .map_err(|error| error.code())?;
    let changed = plan.changes_phone();
    let sent = plan.pushes();
    let finished = blocking(move || {
        let mut connection = open_catalog(&database)?;
        finish_paired(&mut connection, &link, &plan, &answer)
    })
    .await?;
    let (link, moved) = match finished {
        Finished::Synced(link, moved) => (link, moved),
        Finished::Unpaired(link) => {
            return Ok(SyncResult {
                link,
                changed: false,
                sent,
                moved: Vec::new(),
            })
        }
    };
    if changed {
        let _ = app.emit(crate::book_details::DETAILS_EVENT, ());
    }
    Ok(SyncResult {
        link,
        changed,
        sent,
        moved,
    })
}

enum Finished {
    Synced(LinkView, Vec<String>),
    /// The pairing the sync ran under is gone; nothing was written.
    Unpaired(LinkView),
}

/// Writes the phone's side of a sync and when it synced, unless the pairing it ran under is gone:
/// what it saw must not outlive the unpairing.
fn finish_paired(
    connection: &mut Connection,
    started: &Link,
    plan: &crate::sync::Plan,
    answer: &crate::sync::PushResponse,
) -> Result<Finished, String> {
    let mut link = load(connection)?;
    if !link.same_pairing(started) {
        return Ok(Finished::Unpaired(LinkView::from(&link)));
    }
    let moved = crate::sync::finish(connection, plan, answer)?;
    link.last_synced = Some(
        connection
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })
            .map_err(storage_error)?,
    );
    save(connection, &link)?;
    Ok(Finished::Synced(LinkView::from(&link), moved))
}

/// The book's place on the PC and here, when both changed since they last synced.
#[tauri::command]
pub async fn get_pc_conflict(
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<Option<crate::sync::Conflict>, String> {
    let database = catalog_path(&catalog);
    blocking(move || {
        if uuid::Uuid::parse_str(&id).is_err() {
            return Ok(None);
        }
        crate::sync::conflict_of(&open_catalog(&database)?, &id)
    })
    .await
}

/// Continues the book from the PC's place (`pc`) or this phone's (`phone`).
#[tauri::command]
pub async fn resolve_pc_conflict(
    catalog: State<'_, CatalogState>,
    id: String,
    keep: String,
) -> Result<bool, String> {
    // A sync running now records the conflict again when it ends; the choice comes after it.
    let _exclusive = SYNCING.lock().await;
    let database = catalog_path(&catalog);
    blocking(move || {
        if uuid::Uuid::parse_str(&id).is_err() || !matches!(keep.as_str(), "pc" | "phone") {
            return Ok(false);
        }
        crate::sync::resolve(&mut open_catalog(&database)?, &id, keep == "pc")
    })
    .await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcStatus {
    /// `connected`, or why not: `unreachable`, `notThePc`, `notPaired`, `otherVersion`.
    status: String,
    name: Option<String>,
}

/// Whether the paired PC answers now, under the name it gives.
#[tauri::command]
pub async fn check_pc(catalog: State<'_, CatalogState>) -> Result<PcStatus, String> {
    let database = catalog_path(&catalog);
    let link = blocking(move || read_link(&database)).await?;
    let client = link.client()?;
    Ok(match client.check().await {
        Ok(hello) => PcStatus {
            status: "connected".into(),
            name: hello.name.or(link.pc_name),
        },
        Err(error) => PcStatus {
            status: error.code(),
            name: link.pc_name,
        },
    })
}

/// A PC book with its copy on this phone, if any.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcBook {
    #[serde(flatten)]
    book: RemoteBook,
    cover_url: Option<String>,
    /// The copy's catalog ID, when the phone has its record.
    local_id: Option<String>,
    /// Whether the copy's file is on the phone now.
    on_phone: bool,
    kept: bool,
}

/// The listing's books with their copies on this phone.
fn with_copies(connection: &Connection, books: Vec<RemoteBook>) -> Result<Vec<PcBook>, String> {
    books
        .into_iter()
        .map(|book| {
            let copy = copy_of(connection, &book.id)?;
            Ok(PcBook {
                cover_url: book
                    .cover
                    .map(|revision| crate::covers::pc_cover_url(&book.id, revision)),
                on_phone: copy
                    .as_ref()
                    .is_some_and(|copy| Path::new(&copy.source).is_file()),
                kept: copy.as_ref().is_some_and(|copy| copy.kept),
                local_id: copy.map(|copy| copy.book),
                book,
            })
        })
        .collect()
}

/// The PC's Library as last listed, without asking the PC; none before the first listing.
#[tauri::command]
pub async fn cached_pc_library(
    catalog: State<'_, CatalogState>,
) -> Result<Option<Vec<PcBook>>, String> {
    let database = catalog_path(&catalog);
    blocking(move || {
        let connection = open_catalog(&database)?;
        if load(&connection)?.pinned().is_none() {
            return Ok(None);
        }
        pc_listing::saved(&connection)?
            .map(|books| with_copies(&connection, books))
            .transpose()
    })
    .await
}

/// Lists the PC's Library and saves it, then fetches the covers the phone lacks in the
/// background and removes those the PC no longer has.
#[tauri::command]
pub async fn list_pc_library(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
) -> Result<Vec<PcBook>, String> {
    let database = catalog_path(&catalog);
    let link = {
        let database = database.clone();
        blocking(move || read_link(&database)).await?
    };
    let library = link
        .client()?
        .library()
        .await
        .map_err(|error| error.code())?;
    let wanted = pc_listing::wanted_covers(&library.books);
    let books = blocking(move || {
        let connection = open_catalog(&database)?;
        pc_listing::save(&connection, &library.books)?;
        with_copies(&connection, library.books)
    })
    .await?;
    tauri::async_runtime::spawn_blocking(move || fetch_covers(&app, wanted));
    Ok(books)
}

/// The kanji of the phone's books and the PC's as one, for Statistics: the PC's as it sends them
/// now, or as last received when it does not answer. The phone's copies of PC books count as
/// the PC's books, so they are left out of the phone's own while the PC's kanji are known.
#[tauri::command]
pub async fn list_pc_library_kanji(
    catalog: State<'_, CatalogState>,
) -> Result<Vec<crate::reading_sessions::LibraryKanji>, String> {
    let database = catalog_path(&catalog);
    let link = {
        let database = database.clone();
        blocking(move || read_link(&database)).await?
    };
    let fetched = match link.client() {
        Ok(client) => client.library_kanji().await.ok(),
        Err(_) => None,
    };
    blocking(move || {
        let connection = open_catalog(&database)?;
        if let Some(kanji) = &fetched {
            pc_listing::save_kanji(&connection, kanji)?;
        }
        let Some(pc) = fetched.map_or_else(
            || pc_listing::saved_kanji(&connection),
            |kanji| Ok(Some(kanji)),
        )?
        else {
            return crate::reading_sessions::kanji_from(&connection);
        };
        let own = crate::reading_sessions::kanji_skipping(&connection, &pc_book_ids(&connection))?;
        Ok(crate::reading_sessions::merge_kanji(own, pc))
    })
    .await
}

/// The covers still to fetch. One task fetches them, one at a time, so the covers never take
/// more of the PC's connections than one.
static COVER_QUEUE: std::sync::Mutex<pc_listing::CoverQueue> =
    std::sync::Mutex::new(pc_listing::CoverQueue::new());
/// When the PC last did not answer for a cover, in seconds; a screen asking for covers soon after
/// does not ask it again.
static UNREACHABLE_SINCE: AtomicU64 = AtomicU64::new(0);

fn cover_queue() -> std::sync::MutexGuard<'static, pc_listing::CoverQueue> {
    COVER_QUEUE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Removes the covers the listing no longer names and fetches those the phone lacks, in the
/// listing's order, after any a screen asks for.
fn fetch_covers(app: &AppHandle, wanted: Vec<(String, i64)>) {
    let Ok(cache) = covers_directory(app) else {
        return;
    };
    pc_listing::remove_stale_covers(&cache, &wanted);
    let missing = wanted
        .into_iter()
        .filter(|(id, revision)| !cache.join(pc_listing::cover_file(id, *revision)).is_file())
        .collect();
    let mut queue = cover_queue();
    queue.list(missing);
    start_covers(app, &mut queue);
}

fn start_covers(app: &AppHandle, queue: &mut pc_listing::CoverQueue) {
    if queue.start() {
        tauri::async_runtime::spawn(run_covers(app.clone()));
    }
}

/// Stops fetching covers, as when the PC does not answer or the phone unpairs.
fn stop_covers() {
    cover_queue().clear();
}

#[derive(Clone, Serialize)]
struct CoverArrived<'a> {
    id: &'a str,
    revision: i64,
}

/// Fetches the queued covers into the cache until none is left, telling the Library of each.
async fn run_covers(app: AppHandle) {
    let database = app.state::<CatalogState>().database.clone();
    let client = tauri::async_runtime::spawn_blocking(move || read_link(&database))
        .await
        .ok()
        .and_then(Result::ok)
        .and_then(|link| link.client().ok());
    let (Some(client), Ok(cache)) = (client, covers_directory(&app)) else {
        stop_covers();
        return;
    };
    loop {
        let next = cover_queue().next();
        let Some((id, revision)) = next else {
            return;
        };
        let file = cache.join(pc_listing::cover_file(&id, revision));
        if file.is_file() {
            // Fetched since it was asked for: a screen that asked meanwhile hears of it again.
            let _ = app.emit(COVER_EVENT, CoverArrived { id: &id, revision });
            continue;
        }
        match client.cover(&id).await {
            Ok((mime, bytes)) => {
                UNREACHABLE_SINCE.store(0, Ordering::SeqCst);
                if store_cover(&cache, &file, &mime, &bytes) {
                    let _ = app.emit(COVER_EVENT, CoverArrived { id: &id, revision });
                }
            }
            // A cover the PC no longer has: the rest go on.
            Err(LinkError::NotFound | LinkError::Failed(_)) => {}
            Err(error) => {
                if error == LinkError::Unreachable {
                    UNREACHABLE_SINCE.store(now_seconds(), Ordering::SeqCst);
                }
                // The rest wait for the next listing.
                stop_covers();
                return;
            }
        }
    }
}

/// Keeps a cover from the PC in the cache: its type on the first line, then the image.
fn store_cover(cache: &Path, file: &Path, mime: &str, bytes: &[u8]) -> bool {
    if !cover_type(mime) {
        return false;
    }
    let _ = std::fs::create_dir_all(cache);
    let mut stored = Vec::with_capacity(mime.len() + 1 + bytes.len());
    stored.extend_from_slice(mime.as_bytes());
    stored.push(b'\n');
    stored.extend_from_slice(bytes);
    let part = file.with_extension("part");
    if std::fs::write(&part, stored).is_err() {
        return false;
    }
    if std::fs::rename(&part, file).is_err() {
        let _ = std::fs::remove_file(&part);
        return false;
    }
    true
}

fn covers_directory(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|root| root.join(PC_COVERS))
        .map_err(|error| error.to_string())
}

fn cached_cover(file: &Path) -> Option<CoverImage> {
    let (mime, bytes) = split_cover(&std::fs::read(file).ok()?)?;
    Some(CoverImage { mime, bytes })
}

/// What the PC's books take on this phone, in bytes.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcStorage {
    /// The books kept on this phone.
    kept: u64,
    /// The book opened last, kept until another is opened.
    cached: u64,
    covers: u64,
}

#[tauri::command]
pub async fn pc_storage(app: AppHandle) -> Result<PcStorage, String> {
    let (kept, cached, covers) = (
        directory(&app, true)?,
        directory(&app, false)?,
        covers_directory(&app)?,
    );
    blocking(move || {
        Ok(PcStorage {
            kept: pc_listing::size_of(&kept),
            cached: pc_listing::size_of(&cached),
            covers: pc_listing::size_of(&covers),
        })
    })
    .await
}

/// Removes the PC's covers from the phone; they download again when shown or listed.
#[tauri::command]
pub async fn clear_pc_covers(app: AppHandle) -> Result<PcStorage, String> {
    let covers = covers_directory(&app)?;
    stop_covers();
    let _ = blocking(move || {
        let _ = std::fs::remove_dir_all(&covers);
        Ok(())
    })
    .await;
    pc_storage(app).await
}

/// Downloads the PC's book (unless its copy is already here) into the cache, or Komori's own
/// storage when `kept`, and returns its catalog ID.
async fn fetch_book(
    app: &AppHandle,
    database: &Path,
    id: &str,
    file_name: &str,
    kept: bool,
) -> Result<String, String> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err(LinkError::NotFound.code());
    }
    // Opening and keeping one book at once download it once, into one `.part` file.
    let fetching = fetching(id);
    let _fetching = fetching.lock().await;
    let (link, copy) = {
        let (database, id) = (database.to_owned(), id.to_owned());
        blocking(move || {
            let connection = open_catalog(&database)?;
            Ok((load(&connection)?, copy_of(&connection, &id)?))
        })
        .await?
    };
    let target = directory(app, kept)?
        .join(id)
        .join(crate::devices::client::safe_file_name(file_name));
    if let Some(copy) = &copy {
        let current = Path::new(&copy.source);
        if current.is_file() {
            if copy.kept || !kept {
                return Ok(copy.book.clone());
            }
            // Keep on this phone: the cached copy moves into Komori's own storage.
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            if std::fs::rename(current, &target).is_err() {
                std::fs::copy(current, &target).map_err(|error| error.to_string())?;
                let _ = std::fs::remove_file(current);
            }
            if let Some(parent) = current.parent() {
                let _ = std::fs::remove_dir(parent);
            }
        }
    }
    if !target.is_file() {
        let client = link.client()?;
        client
            .download(
                &format!("/v1/books/{id}/file"),
                &target,
                reporter(app, "book", id),
            )
            .await
            .map_err(|error| error.code())?;
    }
    let (database, id) = (database.to_owned(), id.to_owned());
    let cache = directory(app, false)?;
    blocking(move || {
        let mut connection = open_catalog(&database)?;
        ensure_table(&connection)?;
        let book = match copy {
            // The copy keeps its record, and so its reading state; only its file moved.
            Some(copy) => {
                let source = target.canonicalize().map_err(|error| error.to_string())?;
                connection
                    .execute(
                        "UPDATE books SET source_path = ?2 WHERE id = ?1",
                        params![copy.book, source.to_string_lossy()],
                    )
                    .map_err(storage_error)?;
                copy.book
            }
            None => crate::library::import_file(&mut connection, &target, Some(&id))?,
        };
        connection
            .execute(
                "INSERT INTO pc_books (book_id, pc_book, kept) VALUES (?1, ?2, ?3)
                 ON CONFLICT(book_id) DO UPDATE SET kept = excluded.kept",
                params![book, id, kept],
            )
            .map_err(storage_error)?;
        if !kept {
            forget_cached(&connection, &cache, &book)?;
        }
        Ok(book)
    })
    .await
}

/// The PC books being downloaded, each fetched by one command at a time.
static FETCHING: std::sync::LazyLock<
    std::sync::Mutex<HashMap<String, Arc<tauri::async_runtime::Mutex<()>>>>,
> = std::sync::LazyLock::new(Default::default);

fn fetching(id: &str) -> Arc<tauri::async_runtime::Mutex<()>> {
    let mut fetching = FETCHING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Arc::clone(fetching.entry(id.to_owned()).or_default())
}

/// Removes the cached files of every PC book but `except`; their records stay.
fn forget_cached(connection: &Connection, cache: &Path, except: &str) -> Result<(), String> {
    let mut statement = connection
        .prepare(
            "SELECT books.source_path FROM pc_books JOIN books ON books.id = pc_books.book_id
              WHERE pc_books.kept = 0 AND pc_books.book_id <> ?1",
        )
        .map_err(storage_error)?;
    let sources = statement
        .query_map([except], |row| row.get::<_, String>(0))
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    let cache = cache.canonicalize().unwrap_or_else(|_| cache.to_owned());
    for source in sources {
        let source = Path::new(&source);
        if source.starts_with(&cache) {
            let _ = std::fs::remove_file(source);
            if let Some(parent) = source.parent() {
                let _ = std::fs::remove_dir(parent);
            }
        }
    }
    Ok(())
}

/// Opens the PC's book on the phone, downloading it first unless it is here.
#[tauri::command]
pub async fn open_pc_book(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    id: String,
    file_name: String,
) -> Result<String, String> {
    fetch_book(&app, &catalog_path(&catalog), &id, &file_name, false).await
}

/// Keeps the PC's book in Komori's own storage on the phone.
#[tauri::command]
pub async fn keep_pc_book(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    id: String,
    file_name: String,
) -> Result<String, String> {
    fetch_book(&app, &catalog_path(&catalog), &id, &file_name, true).await
}

/// Removes the PC book's file from the phone; its record stays for the PC's next sync.
#[tauri::command]
pub async fn remove_pc_book(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    id: String,
) -> Result<(), String> {
    let database = catalog_path(&catalog);
    let roots = [directory(&app, false)?, directory(&app, true)?];
    blocking(move || {
        let connection = open_catalog(&database)?;
        let Some(copy) = copy_of(&connection, &id)? else {
            return Ok(());
        };
        remove_owned_file(&roots, Path::new(&copy.source));
        connection
            .execute(
                "UPDATE pc_books SET kept = 0 WHERE book_id = ?1",
                [&copy.book],
            )
            .map_err(storage_error)?;
        Ok(())
    })
    .await
}

/// Marks the PC's books completed or unread, or removes them from its Library, as the PC's
/// Library does; the phone syncs afterwards to take the places. Removing also removes the
/// books' copies here, files and all. Returns the books changed.
#[tauri::command]
pub async fn change_pc_books(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    change: crate::devices::protocol::BookChange,
    ids: Vec<String>,
    completed_at: Option<i64>,
) -> Result<Vec<String>, String> {
    let database = catalog_path(&catalog);
    let link = {
        let database = database.clone();
        blocking(move || read_link(&database)).await?
    };
    let client = link.client()?;
    let mut changed = Vec::new();
    for chunk in ids.chunks(crate::devices::protocol::MAX_CHANGED_BOOKS) {
        changed.extend(
            client
                .change_books(change, chunk, completed_at)
                .await
                .map_err(|error| error.code())?,
        );
    }
    if change == crate::devices::protocol::BookChange::Remove {
        let roots = [directory(&app, false)?, directory(&app, true)?];
        let removed = changed.clone();
        // Books being imported hold their permission before their record is written.
        let write_lock = Arc::clone(&catalog.write_lock);
        blocking(move || {
            let _writing = write_lock
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let connection = open_catalog(&database)?;
            for id in &removed {
                let Some(copy) = copy_of(&connection, id)? else {
                    continue;
                };
                remove_owned_file(&roots, Path::new(&copy.source));
                crate::library::remove_book_from_catalog(&connection, &copy.book)?;
            }
            #[cfg(mobile)]
            crate::library::release_unlinked(&connection);
            Ok(())
        })
        .await?;
    }
    Ok(changed)
}

/// Renames a series or author group on the PC, as the PC's Library does, and the books'
/// copies here with it. Returns the books changed.
#[tauri::command]
pub async fn rename_pc_group(
    catalog: State<'_, CatalogState>,
    renames: Vec<crate::book_details::GroupRename>,
) -> Result<Vec<String>, String> {
    let database = catalog_path(&catalog);
    let link = {
        let database = database.clone();
        blocking(move || read_link(&database)).await?
    };
    let client = link.client()?;
    let mut changed = Vec::new();
    for chunk in renames.chunks(crate::devices::protocol::MAX_CHANGED_BOOKS) {
        changed.extend(
            client
                .rename_books(chunk)
                .await
                .map_err(|error| error.code())?,
        );
    }
    let renamed: HashSet<String> = changed.iter().cloned().collect();
    blocking(move || {
        let mut connection = open_catalog(&database)?;
        let mut copies = Vec::new();
        for rename in renames.iter().filter(|rename| renamed.contains(&rename.id)) {
            if let Some(copy) = copy_of(&connection, &rename.id)? {
                copies.push(crate::book_details::GroupRename {
                    id: copy.book,
                    ..rename.clone()
                });
            }
        }
        if !copies.is_empty() {
            crate::book_details::rename_group(&mut connection, &copies)?;
        }
        Ok(())
    })
    .await?;
    Ok(changed)
}

/// Deletes a copy's file when it is one Komori downloaded, with its folder once empty.
fn remove_owned_file(roots: &[PathBuf], source: &Path) {
    let owned = roots.iter().any(|root| {
        root.canonicalize()
            .is_ok_and(|root| source.starts_with(root))
    });
    if owned {
        let _ = std::fs::remove_file(source);
        if let Some(parent) = source.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
}

/// A PC dictionary, and whether the phone has it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcDictionary {
    #[serde(flatten)]
    dictionary: RemoteDictionary,
    on_phone: bool,
}

#[tauri::command]
pub async fn list_pc_dictionaries(
    catalog: State<'_, CatalogState>,
    store: State<'_, DictionaryStoreState>,
) -> Result<Vec<PcDictionary>, String> {
    let database = catalog_path(&catalog);
    let link = blocking(move || read_link(&database)).await?;
    let dictionaries = link
        .client()?
        .dictionaries()
        .await
        .map_err(|error| error.code())?;
    let store = store.database().to_owned();
    blocking(move || {
        let connection = open_store(&store)?;
        dictionaries
            .into_iter()
            .map(|dictionary| {
                let on_phone = connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM dictionaries WHERE title = ?1 AND revision = ?2)",
                        params![dictionary.title, dictionary.revision],
                        |row| row.get(0),
                    )
                    .map_err(storage_error)?;
                Ok(PcDictionary {
                    dictionary,
                    on_phone,
                })
            })
            .collect()
    })
    .await
}

/// Copies the PC's dictionary into the phone's store; `imported` or `alreadyImported`.
#[tauri::command]
pub async fn copy_pc_dictionary(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    store: State<'_, DictionaryStoreState>,
    id: i64,
) -> Result<&'static str, String> {
    let database = catalog_path(&catalog);
    let link = blocking(move || read_link(&database)).await?;
    let client = link.client()?;
    let pack = pc_listing::dictionary_pack(
        &app.path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?,
    );
    let label = id.to_string();
    client
        .download(
            &format!("/v1/dictionaries/{id}/pack"),
            &pack,
            reporter(&app, "dictionary", &label),
        )
        .await
        .map_err(|error| error.code())?;
    let (database, lock) = (store.database().to_owned(), store.write_lock());
    let imported = blocking(move || {
        let _writing = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let result =
            open_store(&database).and_then(|mut connection| import_pack(&mut connection, &pack));
        let _ = std::fs::remove_file(&pack);
        result
    })
    .await?;
    Ok(match imported {
        PackImport::Imported(_) => "imported",
        PackImport::AlreadyImported => "alreadyImported",
    })
}

/// A font the PC reads with, and whether the phone has its files.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcFont {
    #[serde(flatten)]
    font: SharedFont,
    on_phone: bool,
}

/// The PC's fonts this phone can copy; none from a PC that does not offer them.
async fn pc_fonts(client: &Client) -> Result<Vec<SharedFont>, String> {
    match client.fonts().await {
        Ok(remote) => Ok(remote
            .fonts
            .into_iter()
            .filter_map(sharing::sanitized)
            .collect()),
        Err(LinkError::NotFound) => Ok(vec![]),
        Err(error) => Err(error.code()),
    }
}

#[tauri::command]
pub async fn list_pc_fonts(
    catalog: State<'_, CatalogState>,
    fonts: State<'_, FontState>,
) -> Result<Vec<PcFont>, String> {
    let database = catalog_path(&catalog);
    let link = blocking(move || read_link(&database)).await?;
    let shared = pc_fonts(&link.client()?).await?;
    let folders = fonts.folders();
    blocking(move || {
        Ok(shared
            .into_iter()
            .map(|font| PcFont {
                on_phone: sharing::has_files(&folders, &font.choice, &font.files),
                font,
            })
            .collect())
    })
    .await
}

/// Copies the files of the PC's font that the phone lacks, each verified before it is kept.
/// Choosing it is the page's, as any font choice is.
#[tauri::command]
pub async fn copy_pc_font(
    app: AppHandle,
    catalog: State<'_, CatalogState>,
    choice: FontChoice,
) -> Result<(), String> {
    let database = catalog_path(&catalog);
    let link = blocking(move || read_link(&database)).await?;
    let client = link.client()?;
    let font = pc_fonts(&client)
        .await?
        .into_iter()
        .find(|font| font.choice == choice)
        .ok_or_else(|| LinkError::NotFound.code())?;
    let folders = app.state::<FontState>().folders();
    for file in &font.files {
        let one = [file.clone()];
        if sharing::has_files(&folders, &choice, &one) {
            continue;
        }
        let fetch = |name: &'static str| {
            let (source, limit) = (
                if matches!(choice, FontChoice::Google { .. }) {
                    "google"
                } else {
                    "uploaded"
                },
                sharing::file_limit(&choice, name),
            );
            let client = &client;
            let id = file.id.clone();
            async move {
                client
                    .font_file(source, &id, name, limit)
                    .await
                    .map_err(|error| error.code())
            }
        };
        let copied = match choice {
            FontChoice::Google { .. } => CopiedFont::Google {
                id: file.id.clone(),
                font: fetch("font.ttf").await?,
                license: fetch("OFL.txt").await?,
            },
            _ => CopiedFont::Uploaded {
                id: file.id.clone(),
                data: fetch("font.ttf").await?,
            },
        };
        let app = app.clone();
        blocking(move || app.state::<FontState>().keep_copied(copied)).await?;
    }
    Ok(())
}

/// A PC book's cover for the Library, from the cache at once. One not here yet is fetched ahead
/// of the rest, and `pc-cover` tells the Library when it arrives: the WebView's requests never
/// wait for the PC, which would hold up everything else the WebView loads.
pub(crate) fn pc_cover(app: &AppHandle, id: &str, revision: i64) -> Option<CoverImage> {
    // The ID names the cover's file and its request: only a catalog ID does.
    uuid::Uuid::parse_str(id).ok()?;
    let cache = covers_directory(app).ok()?;
    if let Some(cover) = cached_cover(&cache.join(pc_listing::cover_file(id, revision))) {
        return Some(cover);
    }
    if now_seconds() >= UNREACHABLE_SINCE.load(Ordering::SeqCst) + 20 {
        let mut queue = cover_queue();
        queue.ask(id, revision);
        start_covers(app, &mut queue);
    }
    None
}

/// A cached cover: its type on the first line, then the image.
fn split_cover(stored: &[u8]) -> Option<(String, Vec<u8>)> {
    let line = stored.iter().position(|&byte| byte == b'\n')?;
    let mime = std::str::from_utf8(&stored[..line]).ok()?.to_owned();
    cover_type(&mime).then(|| (mime, stored[line + 1..].to_vec()))
}

/// A cover from the PC is an image, never SVG, which can carry script.
fn cover_type(mime: &str) -> bool {
    let mime = mime.to_ascii_lowercase();
    mime.starts_with("image/") && !mime.contains("svg")
}

#[cfg(test)]
mod tests {
    use rusqlite::{params, Connection};
    use tempfile::{tempdir, TempDir};

    use super::*;
    use crate::bookmarks::BookmarkLocator;
    use crate::reading_sessions::ReadingDevice;
    use crate::sync::{plan, pull, pull_request, push, Plan, PushResponse};

    const BOOK: &str = "11111111-1111-4111-8111-111111111111";
    const PC_DEVICE: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const PHONE_DEVICE: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const NOTE: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const BOOKMARK: &str = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    struct Sides {
        directory: TempDir,
        pc: Connection,
        phone: Connection,
    }

    impl Sides {
        fn roots(&self) -> [PathBuf; 2] {
            [
                self.directory.path().join("cache"),
                self.directory.path().join("kept"),
            ]
        }

        fn file(&self) -> PathBuf {
            self.directory
                .path()
                .join("kept")
                .join(BOOK)
                .join("book.epub")
        }
    }

    /// A PC holding `BOOK`, and a phone paired with it holding a kept copy of it.
    fn sides() -> Sides {
        let directory = tempdir().unwrap();
        let pc = open_catalog(&directory.path().join("pc.sqlite3")).unwrap();
        let phone = open_catalog(&directory.path().join("phone.sqlite3")).unwrap();
        let sides = Sides {
            directory,
            pc,
            phone,
        };
        add_book(&sides.pc, BOOK, "pc.epub");
        let file = sides.file();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"epub").unwrap();
        let file = file.canonicalize().unwrap();
        add_book(&sides.phone, BOOK, &file.to_string_lossy());
        ensure_table(&sides.phone).unwrap();
        sides
            .phone
            .execute(
                "INSERT INTO pc_books (book_id, pc_book, kept) VALUES (?1, ?1, 1)",
                [BOOK],
            )
            .unwrap();
        pair(&sides.phone, &fingerprint(1));
        sides
    }

    /// A PC's certificate fingerprint as the link keeps it.
    fn fingerprint(pc: u8) -> String {
        encode(&[pc; 32])
    }

    fn pair(phone: &Connection, fingerprint: &str) {
        adopt_pairing(
            phone,
            &[],
            NewPairing {
                pc_name: "KOMORI-PC".into(),
                fingerprint: fingerprint.into(),
                token: encode(b"token"),
                device: PHONE_DEVICE.into(),
            },
        )
        .unwrap();
    }

    fn add_book(connection: &Connection, id: &str, source: &str) {
        connection
            .execute(
                "INSERT INTO books (id, source_path, file_name, title) VALUES (?1, ?2, 'book.epub', 'Book')",
                params![id, source],
            )
            .unwrap();
    }

    fn locator() -> String {
        BookmarkLocator {
            spine_index: 2,
            section_key: "0123abcd".into(),
            progress: 0.25,
            content_key: "a".repeat(64),
        }
        .canonical()
        .unwrap()
    }

    fn add_bookmark(connection: &Connection) {
        connection
            .execute(
                "INSERT INTO bookmarks (id, book_id, locator, label, excerpt) VALUES (?1, ?2, ?3, 'Mark', 'Excerpt')",
                params![BOOKMARK, BOOK, locator()],
            )
            .unwrap();
    }

    fn add_note(connection: &Connection) {
        connection
            .execute(
                "INSERT INTO reader_notes (id, book_id, locator, passage, body) VALUES (?1, ?2, ?3, 'A passage', 'Read offline')",
                params![NOTE, BOOK, locator()],
            )
            .unwrap();
    }

    fn count(connection: &Connection, table: &str) -> i64 {
        connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    /// The pull, plan and push of a sync, as `sync_pc` runs them before writing the phone's side.
    fn pushed(sides: &mut Sides) -> (Plan, PushResponse) {
        let device = |id: &str, name: &str| ReadingDevice {
            id: id.into(),
            name: name.into(),
        };
        let request = pull_request(&sides.phone, true).unwrap();
        let pulled = pull(
            &sides.pc,
            &device(PC_DEVICE, "KOMORI-PC"),
            &[device(PHONE_DEVICE, "Galaxy")],
            &request,
            Some(PHONE_DEVICE),
        )
        .unwrap();
        let plan = plan(&sides.phone, PHONE_DEVICE, &request, &pulled).unwrap();
        let answer = push(
            &mut sides.pc,
            PC_DEVICE,
            &device(PHONE_DEVICE, "Galaxy"),
            &plan.push,
        )
        .unwrap();
        (plan, answer)
    }

    fn sync(sides: &mut Sides) {
        let started = load(&sides.phone).unwrap();
        let (plan, answer) = pushed(sides);
        assert!(matches!(
            finish_paired(&mut sides.phone, &started, &plan, &answer).unwrap(),
            Finished::Synced(..)
        ));
    }

    #[test]
    fn a_sync_that_ends_after_an_unpairing_records_nothing() {
        let mut sides = sides();
        add_bookmark(&sides.pc);
        let started = load(&sides.phone).unwrap();
        let (plan, answer) = pushed(&mut sides);
        let roots = sides.roots();
        forget_pairing(&sides.phone, &roots).unwrap();
        assert!(matches!(
            finish_paired(&mut sides.phone, &started, &plan, &answer).unwrap(),
            Finished::Unpaired(..)
        ));
        for table in ["sync_books", "sync_items", "sync_conflicts", "bookmarks"] {
            assert_eq!(count(&sides.phone, table), 0, "{table}");
        }
        let link = load(&sides.phone).unwrap();
        assert!(link.pinned().is_none() && link.last_synced.is_none());

        // Pairing again combines both sides: the PC keeps its bookmark, and the phone takes it.
        pair(&sides.phone, &fingerprint(1));
        sync(&mut sides);
        assert_eq!(count(&sides.pc, "bookmarks"), 1);
        assert_eq!(count(&sides.phone, "bookmarks"), 1);
    }

    #[test]
    fn unpairing_and_pairing_the_same_pc_again_sends_what_had_not_synced() {
        let mut sides = sides();
        sync(&mut sides);
        add_note(&sides.phone);
        let roots = sides.roots();
        forget_pairing(&sides.phone, &roots).unwrap();
        assert!(!sides.file().exists(), "the copy's file goes");
        assert_eq!(count(&sides.phone, "sync_items"), 0);
        assert_eq!(
            count(&sides.phone, "pc_books"),
            1,
            "the copy's record stays"
        );
        assert_eq!(count(&sides.phone, "reader_notes"), 1);

        pair(&sides.phone, &fingerprint(1));
        sync(&mut sides);
        assert_eq!(
            count(&sides.pc, "reader_notes"),
            1,
            "the note reaches the PC"
        );
        assert_eq!(count(&sides.phone, "reader_notes"), 1);
    }

    #[test]
    fn pairing_another_pc_removes_the_former_pcs_copies() {
        let sides = sides();
        add_note(&sides.phone);
        let roots = sides.roots();
        forget_pairing(&sides.phone, &roots).unwrap();
        // Unpairing twice still names the PC the copies came from.
        forget_pairing(&sides.phone, &roots).unwrap();
        assert_eq!(
            load(&sides.phone).unwrap().former.as_deref(),
            Some(fingerprint(1).as_str())
        );
        pair(&sides.phone, &fingerprint(2));
        for table in ["pc_books", "reader_notes", "books"] {
            assert_eq!(count(&sides.phone, table), 0, "{table}");
        }
        assert!(load(&sides.phone).unwrap().former.is_none());
    }

    /// The commands that read or write the pairing or what a sync saw wait for a running sync.
    #[test]
    fn pairing_unpairing_and_settling_a_place_wait_for_a_running_sync() {
        let source = include_str!("pc_link.rs");
        for command in ["pair_pc", "unpair_pc", "sync_pc", "resolve_pc_conflict"] {
            let start = source
                .find(&format!("pub async fn {command}("))
                .unwrap_or_else(|| panic!("{command}"));
            let end = start + source[start..].find("\n}\n").unwrap();
            assert!(
                source[start..end].contains("SYNCING.lock().await"),
                "{command} takes SYNCING"
            );
        }
    }

    /// A cover from the PC that is SVG is neither kept nor served from the cache.
    #[test]
    fn svg_covers_from_the_pc_are_refused() {
        let folder = tempdir().unwrap();
        let file = folder.path().join("cover");
        assert!(!store_cover(
            folder.path(),
            &file,
            "image/svg+xml",
            b"<svg/>"
        ));
        assert!(!store_cover(
            folder.path(),
            &file,
            "IMAGE/SVG+XML",
            b"<svg/>"
        ));
        assert!(!file.exists());
        assert!(split_cover(
            b"image/svg+xml
<svg/>"
        )
        .is_none());
        assert!(store_cover(folder.path(), &file, "image/webp", b"RIFF"));
        assert_eq!(
            split_cover(&std::fs::read(&file).unwrap()),
            Some(("image/webp".to_owned(), b"RIFF".to_vec()))
        );
    }

    /// Opening and keeping one PC book at once share its lock, so it downloads once; other
    /// books do not wait.
    #[test]
    fn one_pc_book_is_fetched_by_one_command_at_a_time() {
        let book = "0f8c3c2e-8f0a-4f43-9a51-3f2b9a6f1d20";
        let other = "6b1e0c55-4a5c-4d7e-8f3e-2c9d0a1b2c3d";
        assert!(Arc::ptr_eq(&fetching(book), &fetching(book)));
        assert!(!Arc::ptr_eq(&fetching(book), &fetching(other)));
        let held = fetching(book);
        let _held = held.try_lock().unwrap();
        assert!(fetching(book).try_lock().is_err());
        assert!(fetching(other).try_lock().is_ok());
        let source = include_str!("pc_link.rs");
        let start = source.find("async fn fetch_book(").unwrap();
        let end = start
            + source[start..]
                .find(
                    "
}
",
                )
                .unwrap();
        assert!(source[start..end].contains("fetching.lock().await"));
    }

    /// Removing PC books releases unlinked permissions only while no import is writing, so a
    /// picked book's permission is not given back before its record exists.
    #[test]
    fn removing_pc_books_waits_for_the_catalog_writer() {
        let source = include_str!("pc_link.rs");
        let start = source.find("pub async fn change_pc_books(").unwrap();
        let end = start
            + source[start..]
                .find(
                    "
}
",
                )
                .unwrap();
        let body = &source[start..end];
        let lock = body
            .find(
                "write_lock
                .lock()",
            )
            .unwrap();
        assert!(lock < body.find("release_unlinked").unwrap());
    }

    const CACHED: &str = "22222222-2222-4222-8222-222222222222";
    const OPEN: &str = "33333333-3333-4333-8333-333333333333";
    const ELSEWHERE: &str = "44444444-4444-4444-8444-444444444444";

    /// Writes a PC book's copy under `folder` and records it on the phone, not kept.
    fn add_copy(sides: &Sides, id: &str, folder: &Path) -> PathBuf {
        let file = folder.join(id).join("book.epub");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"epub").unwrap();
        let file = file.canonicalize().unwrap();
        add_book(&sides.phone, id, &file.to_string_lossy());
        sides
            .phone
            .execute(
                "INSERT INTO pc_books (book_id, pc_book, kept) VALUES (?1, ?1, 0)",
                [id],
            )
            .unwrap();
        file
    }

    /// Only files under Komori's own folders for PC books are deleted: a copy whose record
    /// names a file anywhere else leaves that file alone.
    #[test]
    fn only_files_komori_downloaded_are_removed() {
        let sides = sides();
        let elsewhere = add_copy(&sides, ELSEWHERE, &sides.directory.path().join("Books"));
        remove_owned_file(&sides.roots(), &elsewhere);
        assert!(elsewhere.is_file());

        let kept = sides.file().canonicalize().unwrap();
        remove_owned_file(&sides.roots(), &kept);
        assert!(!kept.exists());
        assert!(!kept.parent().unwrap().exists());
        assert!(sides.directory.path().join("kept").is_dir());
    }

    /// Opening a PC book removes the other cached ones' files, never a kept copy, the book being
    /// opened or a file outside the cache; every record stays.
    #[test]
    fn forgetting_cached_books_keeps_kept_ones_the_open_one_and_other_files() {
        let sides = sides();
        let cache = sides.directory.path().join("cache");
        let cached = add_copy(&sides, CACHED, &cache);
        let open = add_copy(&sides, OPEN, &cache);
        let elsewhere = add_copy(&sides, ELSEWHERE, &sides.directory.path().join("Books"));

        forget_cached(&sides.phone, &cache, OPEN).unwrap();
        assert!(!cached.exists());
        assert!(!cached.parent().unwrap().exists());
        assert!(open.is_file());
        assert!(elsewhere.is_file());
        assert!(sides.file().is_file());
        assert_eq!(count(&sides.phone, "pc_books"), 4);
        assert_eq!(count(&sides.phone, "books"), 4);
    }

    /// The PC's listing shows which books have a copy here, whether its file is here and
    /// whether it is kept, and a cover URL for each book that has a cover.
    #[test]
    fn pc_books_show_their_copies_on_this_phone() {
        let sides = sides();
        let cached = add_copy(&sides, CACHED, &sides.directory.path().join("cache"));
        std::fs::remove_file(&cached).unwrap();
        let book = |id: &str, cover: Option<i64>| {
            serde_json::from_value::<RemoteBook>(serde_json::json!({
                "id": id, "title": "Book", "author": null, "fileName": "book.epub",
                "size": 4, "cover": cover, "progress": null, "lastReadAt": null,
                "series": null, "seriesIndex": null, "language": null,
            }))
            .unwrap()
        };
        let listed = with_copies(
            &sides.phone,
            vec![book(BOOK, Some(3)), book(CACHED, None), book(OPEN, None)],
        )
        .unwrap();
        let shown = listed
            .iter()
            .map(|book| {
                (
                    book.local_id.as_deref(),
                    book.on_phone,
                    book.kept,
                    book.cover_url.is_some(),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            shown,
            [
                (Some(BOOK), true, true, true),
                (Some(CACHED), false, false, false),
                (None, false, false, false),
            ]
        );
        assert_eq!(
            listed[0].cover_url.as_deref(),
            Some(crate::covers::pc_cover_url(BOOK, 3).as_str())
        );
    }
}
