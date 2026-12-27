//! Discord Rich Presence. While it is on and a book is open in the shown window, Komori tells
//! the Discord app on this computer what the Reader shows, through Discord's local IPC pipe: the
//! book's title, its progress, the chapter's progress and the reading speed, each as the reader
//! chooses. Anywhere else, in the tray, or after 60 minutes without reading, Komori closes the
//! pipe and Discord shows nothing of it. Native code owns the choices, the pipe and the idle
//! timer; the Reader reports only display text and its position. Nothing goes over the network
//! from Komori: the Discord app shares the status.
#![cfg_attr(mobile, allow(dead_code))]

use crate::interface_text::{self, Text};
use crate::library::{open_catalog, storage_error, CatalogState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

static CHANGING: Mutex<()> = Mutex::new(());
pub(crate) const RECORD: &str = "discord";
/// Komori's application in the Discord Developer Portal; Discord shows its name and icon.
const CLIENT_ID: &str = "1562070752675766322";
/// Where the status image leads. Discord loads the image itself; Komori sends only the links.
const WEBSITE: &str = "https://yuu-4chan.github.io/komori/";
/// Discord keeps its copy of an image for as long as the address is the same, so the address
/// carries Komori's version: a new icon shows from the release that brings it.
const ICON: &str = concat!(
    "https://raw.githubusercontent.com/Yuu-4chan/komori/main/src-tauri/icons/128x128@2x.png?v=",
    env!("CARGO_PKG_VERSION")
);
/// No reading for this long clears the status.
/// Long enough for a break while reading, so the status does not come and go.
const IDLE_AFTER: Duration = Duration::from_secs(60 * 60);
/// Discord accepts five activity updates in 20 s; a change sooner waits for the next slot.
const UPDATE_EVERY: Duration = Duration::from_secs(15);
/// While Discord is closed, how often Komori looks for it again.
const CONNECT_EVERY: Duration = Duration::from_secs(30);
/// How often the saved interface language is read again for the status words.
const LANGUAGE_EVERY: Duration = Duration::from_secs(60);
/// Discord's limit for each line of the status.
const LINE_CHARS: usize = 128;
/// A progress or speed text from the Reader is a few words.
const PART_CHARS: usize = 64;
/// The largest reading position the Reader saves (see book progress).
const MAX_POSITION: u64 = 1_000_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "Stored")]
pub(crate) struct Preferences {
    pub enabled: bool,
    pub show_book_title: bool,
    pub show_book_progress: bool,
    pub show_chapter_progress: bool,
    pub show_reading_speed: bool,
}

/// The choices as backups hold them. Backups from before 2.3 also hold whether the pages
/// outside the Reader were shown, which Komori no longer does.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stored {
    enabled: bool,
    show_book_title: bool,
    show_book_progress: bool,
    show_chapter_progress: bool,
    show_reading_speed: bool,
    #[serde(default, rename = "showBrowsing")]
    _show_browsing: Option<bool>,
}

impl From<Stored> for Preferences {
    fn from(stored: Stored) -> Self {
        Self {
            enabled: stored.enabled,
            show_book_title: stored.show_book_title,
            show_book_progress: stored.show_book_progress,
            show_chapter_progress: stored.show_chapter_progress,
            show_reading_speed: stored.show_reading_speed,
        }
    }
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: false,
            show_book_title: true,
            show_book_progress: true,
            show_chapter_progress: true,
            show_reading_speed: true,
        }
    }
}

impl Preferences {
    pub(crate) fn from_stored(value: &Value) -> Self {
        let defaults = Self::default();
        let field =
            |name: &str, fallback| value.get(name).and_then(Value::as_bool).unwrap_or(fallback);
        Self {
            enabled: field("enabled", defaults.enabled),
            show_book_title: field("showBookTitle", defaults.show_book_title),
            show_book_progress: field("showBookProgress", defaults.show_book_progress),
            show_chapter_progress: field("showChapterProgress", defaults.show_chapter_progress),
            show_reading_speed: field("showReadingSpeed", defaults.show_reading_speed),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Changes {
    enabled: Option<bool>,
    show_book_title: Option<bool>,
    show_book_progress: Option<bool>,
    show_chapter_progress: Option<bool>,
    show_reading_speed: Option<bool>,
}

impl Changes {
    fn apply(self, preferences: &mut Preferences) {
        let pairs = [
            (self.enabled, &mut preferences.enabled),
            (self.show_book_title, &mut preferences.show_book_title),
            (self.show_book_progress, &mut preferences.show_book_progress),
            (
                self.show_chapter_progress,
                &mut preferences.show_chapter_progress,
            ),
            (self.show_reading_speed, &mut preferences.show_reading_speed),
        ];
        for (change, field) in pairs {
            if let Some(value) = change {
                *field = value;
            }
        }
    }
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

/// What the Reader shows of the open book, in the interface language. The texts are shown
/// as given, each only while its choice is on; `position` changing is reading.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reading {
    book: String,
    title: String,
    book_progress: Option<String>,
    chapter_progress: Option<String>,
    reading_speed: Option<String>,
    position: u64,
}

impl Reading {
    fn validated(self) -> Result<Self, String> {
        if Uuid::parse_str(&self.book).is_err() || self.position > MAX_POSITION {
            return Err("Invalid Discord status".into());
        }
        let part = |text: Option<String>| text.and_then(|text| clean(&text, PART_CHARS));
        Ok(Self {
            title: clean(&self.title, LINE_CHARS).unwrap_or_default(),
            book_progress: part(self.book_progress),
            chapter_progress: part(self.chapter_progress),
            reading_speed: part(self.reading_speed),
            ..self
        })
    }
}

/// One line of plain text: whitespace and control characters become single spaces, and text
/// longer than `limit` characters ends in an ellipsis. Empty text is none.
fn clean(text: &str, limit: usize) -> Option<String> {
    let words: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect();
    let line = words.join(" ");
    if line.is_empty() {
        return None;
    }
    if line.chars().count() <= limit {
        return Some(line);
    }
    let mut short: String = line.chars().take(limit - 1).collect();
    short.truncate(short.trim_end().len());
    short.push('…');
    Some(short)
}

/// The status Discord shows: Komori's icon, which opens its GitHub page, two lines and, while
/// reading, when this stretch of reading began.
#[derive(Debug, Clone, PartialEq)]
struct Activity {
    details: String,
    state: Option<String>,
    /// Unix seconds; Discord counts the elapsed time from it.
    start: Option<u64>,
}

impl Activity {
    fn to_json(&self) -> Value {
        let mut activity = json!({
            "details": self.details,
            "instance": false,
            "assets": { "large_image": ICON, "large_text": "Komori", "large_url": WEBSITE },
        });
        if let Some(state) = &self.state {
            activity["state"] = json!(state);
        }
        if let Some(start) = self.start {
            activity["timestamps"] = json!({ "start": start });
        }
        activity
    }
}

/// The open book and when it was last read.
#[derive(Debug, Default)]
struct Presence {
    report: Option<Reading>,
    /// When the book opened or its position last changed.
    progressed: Option<Instant>,
    /// When this stretch of reading began: the book opening, or reading again after idling.
    since: u64,
}

impl Presence {
    fn report(&mut self, report: Option<Reading>, now: Instant, unix: u64) {
        match (&self.report, &report) {
            (_, None) => self.progressed = None,
            (Some(old), Some(new)) if old.book == new.book => {
                if old.position != new.position {
                    if self.idle(now) {
                        self.since = unix;
                    }
                    self.progressed = Some(now);
                }
            }
            (_, Some(_)) => {
                self.progressed = Some(now);
                self.since = unix;
            }
        }
        self.report = report;
    }

    fn idle(&self, now: Instant) -> bool {
        self.progressed
            .is_none_or(|at| now.saturating_duration_since(at) >= IDLE_AFTER)
    }

    /// The open book, unless it has gone unread for too long.
    fn active(&self, now: Instant) -> Option<&Reading> {
        self.report.as_ref().filter(|_| !self.idle(now))
    }

    /// What Discord shows: the open book, or nothing.
    fn activity(
        &self,
        preferences: &Preferences,
        language: &str,
        now: Instant,
    ) -> Option<Activity> {
        self.active(now)
            .map(|reading| reading_activity(reading, self.since, preferences, language))
    }
}

fn reading_activity(
    reading: &Reading,
    since: u64,
    preferences: &Preferences,
    language: &str,
) -> Activity {
    let details = match reading.title.chars().count() {
        0 => None,
        // Discord needs two characters a line; a one-character title is quoted.
        1 => Some(format!("“{}”", reading.title)),
        _ => Some(reading.title.clone()),
    }
    .filter(|_| preferences.show_book_title)
    .unwrap_or_else(|| interface_text::text(language, Text::DiscordReading).into());
    let parts: Vec<&str> = [
        (preferences.show_book_progress, &reading.book_progress),
        (preferences.show_chapter_progress, &reading.chapter_progress),
        (preferences.show_reading_speed, &reading.reading_speed),
    ]
    .into_iter()
    .filter_map(|(shown, text)| text.as_deref().filter(|_| shown))
    .collect();
    Activity {
        details,
        state: clean(&parts.join(" · "), LINE_CHARS).filter(|state| state.chars().count() >= 2),
        start: Some(since),
    }
}

const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const CLOSE: u32 = 2;
const PING: u32 = 3;
const PONG: u32 = 4;
/// Discord's answers are small; a longer frame is not Discord's.
const MAX_FRAME: usize = 64 * 1024;
/// Pings and unknown frames Komori reads past while waiting for one answer.
const MAX_SKIPPED_FRAMES: usize = 32;

/// How long Komori waits for each of Discord's answers before giving the connection up.
const ANSWER_WITHIN: Duration = Duration::from_secs(5);

/// A pipe whose waiting bytes can be counted without blocking.
trait Waiting {
    fn waiting(&mut self) -> io::Result<usize>;
}

#[cfg(windows)]
impl Waiting for std::fs::File {
    fn waiting(&mut self) -> io::Result<usize> {
        use std::os::windows::io::AsRawHandle;
        let mut available = 0;
        // SAFETY: the handle is this open pipe's; only the count is written.
        let peeked = unsafe {
            windows_sys::Win32::System::Pipes::PeekNamedPipe(
                self.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut available,
                std::ptr::null_mut(),
            )
        };
        if peeked == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(available as usize)
        }
    }
}

/// Elsewhere a read waits as the platform's pipe does.
#[cfg(not(windows))]
impl Waiting for std::fs::File {
    fn waiting(&mut self) -> io::Result<usize> {
        Ok(usize::MAX)
    }
}

/// A pipe read with a deadline: a Discord that stops answering ends the read as timed out, and
/// the connection with it, instead of holding the worker forever.
struct Patient<S> {
    stream: S,
    limit: Duration,
}

impl<S: Read + Waiting> Read for Patient<S> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let start = Instant::now();
        loop {
            let waiting = self.stream.waiting()?;
            if waiting > 0 || buffer.is_empty() {
                let length = buffer.len().min(waiting);
                return self.stream.read(&mut buffer[..length]);
            }
            if start.elapsed() >= self.limit {
                return Err(io::ErrorKind::TimedOut.into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl<S: Write> Write for Patient<S> {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.stream.write(buffer)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

fn write_frame(stream: &mut impl Write, opcode: u32, payload: &Value) -> io::Result<()> {
    let body = serde_json::to_vec(payload)?;
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend(opcode.to_le_bytes());
    frame.extend(
        u32::try_from(body.len())
            .map_err(io::Error::other)?
            .to_le_bytes(),
    );
    frame.extend(body);
    stream.write_all(&frame)?;
    stream.flush()
}

fn read_frame(stream: &mut impl Read) -> io::Result<(u32, Value)> {
    let mut header = [0; 8];
    stream.read_exact(&mut header)?;
    let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let length = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if length > MAX_FRAME {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut body = vec![0; length];
    stream.read_exact(&mut body)?;
    let payload = serde_json::from_slice(&body).map_err(|_| io::ErrorKind::InvalidData)?;
    Ok((opcode, payload))
}

/// A connection to the Discord app.
struct Ipc<S> {
    stream: S,
}

impl<S: Read + Write> Ipc<S> {
    fn handshake(stream: S) -> io::Result<Self> {
        let mut ipc = Self { stream };
        write_frame(
            &mut ipc.stream,
            HANDSHAKE,
            &json!({ "v": 1, "client_id": CLIENT_ID }),
        )?;
        if ipc.reply()?["evt"] == "READY" {
            Ok(ipc)
        } else {
            Err(io::Error::other("Discord refused the connection"))
        }
    }

    /// Discord's next answer, answering its pings on the way. A pipe that only pings or sends
    /// frames Komori does not know is given up on, so it cannot hold the worker forever.
    fn reply(&mut self) -> io::Result<Value> {
        for _ in 0..MAX_SKIPPED_FRAMES {
            let (opcode, payload) = read_frame(&mut self.stream)?;
            match opcode {
                FRAME => return Ok(payload),
                PING => write_frame(&mut self.stream, PONG, &payload)?,
                CLOSE => return Err(io::ErrorKind::ConnectionAborted.into()),
                _ => {}
            }
        }
        Err(io::ErrorKind::InvalidData.into())
    }

    /// Shows `activity`, or clears the status. Discord refusing a status keeps the connection.
    fn set_activity(&mut self, activity: Option<&Activity>) -> io::Result<()> {
        write_frame(
            &mut self.stream,
            FRAME,
            &json!({
                "cmd": "SET_ACTIVITY",
                "args": { "pid": std::process::id(), "activity": activity.map(Activity::to_json) },
                "nonce": Uuid::new_v4().to_string(),
            }),
        )?;
        let reply = self.reply()?;
        if reply["evt"] == "ERROR" {
            eprintln!("Discord refused Komori's status: {}", reply["data"]);
        }
        Ok(())
    }
}

/// The Discord app's pipe, when it runs and accepts Komori.
fn connect() -> Option<Ipc<Patient<std::fs::File>>> {
    (0..10).find_map(|index| {
        let pipe = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(format!(r"\\.\pipe\discord-ipc-{index}"))
            .ok()?;
        Ipc::handshake(Patient {
            stream: pipe,
            limit: ANSWER_WITHIN,
        })
        .ok()
    })
}

enum Message {
    Preferences(Preferences),
    Reading(Option<Reading>),
}

/// The Discord worker's inbox.
pub struct DiscordState {
    sender: Sender<Message>,
}

impl DiscordState {
    fn send(&self, message: Message) {
        // The worker only stops with the application.
        let _ = self.sender.send(message);
    }
}

/// Starts the worker that keeps Discord's status with the saved choices.
pub(crate) fn start(database: PathBuf) -> DiscordState {
    let (sender, receiver) = mpsc::channel();
    let preferences = load(&database).unwrap_or_default();
    let started = std::thread::Builder::new()
        .name("komori-discord".into())
        .spawn(move || {
            run(preferences, receiver, connect, || {
                interface_text::language(&database)
            })
        });
    if let Err(error) = started {
        eprintln!("Komori's Discord status could not start: {error}");
    }
    DiscordState { sender }
}

/// Applies the saved choices again, after a restore.
pub(crate) fn reload(app: &AppHandle, database: &Path) {
    if let Some(state) = app.try_state::<DiscordState>() {
        state.send(Message::Preferences(load(database).unwrap_or_default()));
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

/// Keeps Discord's status until the application ends: connects while the choice is on and a
/// book is being read (again every 30 s while Discord is closed), sends each changed status at
/// most every 15 s, and closes the connection, clearing the status, when the choice is turned
/// off or the book closes or goes unread for 60 minutes.
fn run<S: Read + Write>(
    mut preferences: Preferences,
    messages: Receiver<Message>,
    mut connect: impl FnMut() -> Option<Ipc<S>>,
    language: impl Fn() -> &'static str,
) {
    let mut presence = Presence::default();
    let mut ipc: Option<Ipc<S>> = None;
    let mut shown: Option<Activity> = None;
    let mut sent_at: Option<Instant> = None;
    let mut tried_at: Option<Instant> = None;
    let mut words: Option<(&'static str, Instant)> = None;
    loop {
        // Idling needs the clock while the choice is on; otherwise only a message matters.
        let first = if preferences.enabled {
            match messages.recv_timeout(Duration::from_secs(1)) {
                Ok(message) => Some(message),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        } else {
            match messages.recv() {
                Ok(message) => Some(message),
                Err(_) => return,
            }
        };
        for message in first.into_iter().chain(messages.try_iter()) {
            match message {
                Message::Preferences(next) => {
                    preferences = next;
                    words = None;
                }
                Message::Reading(reading) => presence.report(reading, Instant::now(), unix_now()),
            }
        }
        let now = Instant::now();
        // With nothing to show Komori leaves Discord, which clears the status, and looks for it
        // again once there is.
        if !preferences.enabled || presence.active(now).is_none() {
            if let Some(mut connection) = ipc.take() {
                let _ = connection.set_activity(None);
            }
            shown = None;
            tried_at = None;
            continue;
        }
        if ipc.is_none() {
            if tried_at.is_some_and(|at| now.duration_since(at) < CONNECT_EVERY) {
                continue;
            }
            tried_at = Some(now);
            ipc = connect();
            shown = None;
            sent_at = None;
        }
        let Some(connection) = ipc.as_mut() else {
            continue;
        };
        if sent_at.is_some_and(|at| now.duration_since(at) < UPDATE_EVERY) {
            continue;
        }
        let words_language = match words {
            Some((saved, at)) if now.duration_since(at) < LANGUAGE_EVERY => saved,
            _ => {
                let saved = language();
                words = Some((saved, now));
                saved
            }
        };
        let Some(activity) = presence.activity(&preferences, words_language, now) else {
            continue;
        };
        if shown.as_ref() == Some(&activity) {
            continue;
        }
        match connection.set_activity(Some(&activity)) {
            Ok(()) => {
                shown = Some(activity);
                sent_at = Some(now);
            }
            // Discord closed; look for it again later.
            Err(_) => ipc = None,
        }
    }
}

#[tauri::command]
pub async fn get_discord_preferences(
    catalog: State<'_, CatalogState>,
) -> Result<Preferences, String> {
    let database = catalog.database.clone();
    tauri::async_runtime::spawn_blocking(move || load(&database))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_discord_preferences(
    catalog: State<'_, CatalogState>,
    discord: State<'_, DiscordState>,
    changes: Changes,
) -> Result<Preferences, String> {
    let database = catalog.database.clone();
    let preferences = tauri::async_runtime::spawn_blocking(move || {
        let _guard = CHANGING
            .lock()
            .map_err(|_| "Discord settings unavailable")?;
        let connection = open_catalog(&database)?;
        let mut preferences = load_from(&connection)?;
        changes.apply(&mut preferences);
        save_to(&connection, preferences)?;
        Ok::<_, String>(preferences)
    })
    .await
    .map_err(|e| e.to_string())??;
    discord.send(Message::Preferences(preferences));
    Ok(preferences)
}

/// The Reader's open book, or none when no book is open.
#[tauri::command]
pub fn set_discord_activity(
    discord: State<'_, DiscordState>,
    reading: Option<Reading>,
) -> Result<(), String> {
    let reading = reading.map(Reading::validated).transpose()?;
    discord.send(Message::Reading(reading));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::sync::Arc;

    const BOOK: &str = "11111111-1111-4111-8111-111111111111";

    fn reading(position: u64) -> Reading {
        Reading {
            book: BOOK.into(),
            title: "吾輩は猫である".into(),
            book_progress: Some("45%".into()),
            chapter_progress: Some("Chapter 30%".into()),
            reading_speed: Some("31,200 Ch./h".into()),
            position,
        }
    }

    #[test]
    fn defaults_invalid_fields_and_reopens_saved_choices() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("library.sqlite3");
        assert_eq!(load(&database).unwrap(), Preferences::default());
        assert!(!Preferences::default().enabled);
        let preferences = Preferences {
            enabled: true,
            show_reading_speed: false,
            ..Preferences::default()
        };
        save_to(&open_catalog(&database).unwrap(), preferences).unwrap();
        assert_eq!(load(&database).unwrap(), preferences);
        assert_eq!(
            Preferences::from_stored(&json!({"enabled": "yes", "showBookTitle": false})),
            Preferences {
                show_book_title: false,
                ..Preferences::default()
            }
        );
        assert!(serde_json::from_value::<Preferences>(json!({"enabled": true})).is_err());
        assert!(serde_json::from_value::<Changes>(json!({"bookProgressFormat": "both"})).is_err());
        assert!(serde_json::from_value::<Changes>(json!({"clientId": "1"})).is_err());
        // Backups from when the pages outside the Reader were shown keep the other choices.
        let mut older = serde_json::to_value(preferences).unwrap();
        assert!(older.get("showBrowsing").is_none());
        older["showBrowsing"] = json!(false);
        assert_eq!(
            serde_json::from_value::<Preferences>(older.clone()).unwrap(),
            preferences
        );
        assert_eq!(Preferences::from_stored(&older), preferences);
        assert!(serde_json::from_value::<Changes>(json!({"showBrowsing": true})).is_err());
        let mut changed = preferences;
        serde_json::from_value::<Changes>(json!({"showBookTitle": false}))
            .unwrap()
            .apply(&mut changed);
        assert_eq!(
            changed,
            Preferences {
                show_book_title: false,
                ..preferences
            }
        );
    }

    #[test]
    fn reports_are_validated_and_cleaned() {
        assert!(Reading {
            book: "not-a-book".into(),
            ..reading(0)
        }
        .validated()
        .is_err());
        assert!(reading(MAX_POSITION + 1).validated().is_err());
        assert!(serde_json::from_value::<Reading>(json!({
            "book": BOOK, "title": "", "bookProgress": null,
            "chapterProgress": null,
            "readingSpeed": null, "position": 0, "path": "C:\\book.epub"
        }))
        .is_err());
        let cleaned = Reading {
            title: format!("  A\ntitle\u{0}{}", "x".repeat(200)),
            book_progress: Some("  ".into()),
            ..reading(3)
        }
        .validated()
        .unwrap();
        assert!(cleaned.title.starts_with("A title "));
        assert_eq!(cleaned.title.chars().count(), LINE_CHARS);
        assert!(cleaned.title.ends_with('…'));
        assert_eq!(cleaned.book_progress, None);
    }

    #[test]
    fn shows_the_chosen_parts_and_nothing_after_an_hour_without_reading() {
        let start = Instant::now();
        let mut presence = Presence::default();
        let everything = Preferences {
            enabled: true,
            ..Preferences::default()
        };
        // No book open shows nothing.
        assert_eq!(presence.activity(&everything, "en", start), None);
        presence.report(Some(reading(10)), start, 1_000);
        assert_eq!(
            presence.activity(&everything, "en", start),
            Some(Activity {
                details: "吾輩は猫である".into(),
                state: Some("45% · Chapter 30% · 31,200 Ch./h".into()),
                start: Some(1_000)
            })
        );
        let hidden = Preferences {
            show_book_title: false,
            show_chapter_progress: false,
            show_reading_speed: false,
            ..everything
        };
        assert_eq!(
            presence.activity(&hidden, "ja", start),
            Some(Activity {
                details: "読書中".into(),
                state: Some("45%".into()),
                start: Some(1_000)
            })
        );
        let nothing = Preferences {
            show_book_progress: false,
            ..hidden
        };
        assert_eq!(
            presence.activity(&nothing, "en", start).unwrap().state,
            None
        );

        // A report without a new position (a speed refresh) is not reading.
        let later = start + Duration::from_secs(4 * 60);
        presence.report(Some(reading(10)), later, 1_240);
        assert_eq!(
            presence.activity(&everything, "en", start + IDLE_AFTER),
            None
        );
        assert_eq!(
            presence
                .activity(
                    &everything,
                    "en",
                    start + IDLE_AFTER - Duration::from_secs(1)
                )
                .unwrap()
                .start,
            Some(1_000)
        );
        // Reading again after idling starts a new stretch.
        let back = start + IDLE_AFTER + Duration::from_secs(5 * 60);
        presence.report(Some(reading(11)), back, 2_500);
        assert_eq!(
            presence.activity(&everything, "en", back).unwrap().start,
            Some(2_500)
        );
        // Reading before idling keeps the stretch.
        presence.report(Some(reading(12)), back + Duration::from_secs(60), 2_560);
        assert_eq!(
            presence
                .activity(&everything, "en", back + Duration::from_secs(60))
                .unwrap()
                .start,
            Some(2_500)
        );
        // Another book starts its own stretch, and closing the book shows nothing.
        let other = Reading {
            book: "22222222-2222-4222-8222-222222222222".into(),
            title: "猫".into(),
            ..reading(12)
        };
        presence.report(Some(other), back + Duration::from_secs(61), 2_561);
        let shown = presence
            .activity(&everything, "en", back + Duration::from_secs(61))
            .unwrap();
        assert_eq!(shown.details, "“猫”");
        assert_eq!(shown.start, Some(2_561));
        presence.report(None, back + Duration::from_secs(62), 2_562);
        assert_eq!(
            presence.activity(&everything, "en", back + Duration::from_secs(62)),
            None
        );
    }

    /// Discord's side of a pipe: scripted answers in, Komori's frames out.
    struct Pipe {
        input: Cursor<Vec<u8>>,
        output: Arc<Mutex<Vec<u8>>>,
    }

    impl Read for Pipe {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            self.input.read(buffer)
        }
    }

    impl Write for Pipe {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            self.output.lock().unwrap().write(buffer)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Waiting for Pipe {
        fn waiting(&mut self) -> io::Result<usize> {
            Ok(self.input.get_ref().len() - self.input.position() as usize)
        }
    }

    /// A Discord that accepts Komori's frames and never answers.
    struct Silent;
    impl Read for Silent {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            panic!("a read of a silent pipe blocks forever");
        }
    }
    impl Write for Silent {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            Ok(buffer.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    impl Waiting for Silent {
        fn waiting(&mut self) -> io::Result<usize> {
            Ok(0)
        }
    }

    #[test]
    fn a_pipe_that_never_answers_ends_the_connection_and_frees_the_worker() {
        let limit = Duration::from_millis(50);
        let error = Ipc::handshake(Patient {
            stream: Silent,
            limit,
        })
        .err()
        .unwrap();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        // An answering pipe is read through the same wait.
        let answering = Pipe {
            input: Cursor::new(frames(&[(FRAME, json!({"evt": "READY"}))])),
            output: Arc::new(Mutex::new(Vec::new())),
        };
        assert!(Ipc::handshake(Patient {
            stream: answering,
            limit
        })
        .is_ok());
        // The worker trying a silent Discord still reads its messages and stops with Komori.
        let (sender, receiver) = mpsc::channel();
        let (tried, attempts) = mpsc::channel();
        sender.send(Message::Reading(Some(reading(5)))).unwrap();
        let worker = std::thread::spawn(move || {
            run(
                Preferences {
                    enabled: true,
                    ..Preferences::default()
                },
                receiver,
                || {
                    let _ = tried.send(());
                    Ipc::handshake(Patient {
                        stream: Silent,
                        limit,
                    })
                    .ok()
                },
                || "en",
            )
        });
        attempts.recv_timeout(Duration::from_secs(5)).unwrap();
        sender
            .send(Message::Preferences(Preferences::default()))
            .unwrap();
        drop(sender);
        let start = Instant::now();
        while !worker.is_finished() {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "the worker is held"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        worker.join().unwrap();
    }

    fn frames(answers: &[(u32, Value)]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for (opcode, payload) in answers {
            write_frame(&mut bytes, *opcode, payload).unwrap();
        }
        bytes
    }

    fn sent(output: &Arc<Mutex<Vec<u8>>>) -> Vec<(u32, Value)> {
        let bytes = output.lock().unwrap().clone();
        let mut cursor = Cursor::new(bytes);
        let mut frames = Vec::new();
        while (cursor.position() as usize) < cursor.get_ref().len() {
            frames.push(read_frame(&mut cursor).unwrap());
        }
        frames
    }

    #[test]
    fn handshakes_answers_pings_and_sets_the_activity() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let pipe = Pipe {
            input: Cursor::new(frames(&[
                (FRAME, json!({"cmd": "DISPATCH", "evt": "READY"})),
                (PING, json!({"n": 1})),
                (FRAME, json!({"cmd": "SET_ACTIVITY", "evt": null})),
                (
                    FRAME,
                    json!({"cmd": "SET_ACTIVITY", "evt": "ERROR", "data": {}}),
                ),
                (CLOSE, json!({"code": 1000})),
            ])),
            output: output.clone(),
        };
        let mut ipc = Ipc::handshake(pipe).unwrap();
        let activity = Activity {
            details: "Book".into(),
            state: Some("45%".into()),
            start: Some(7),
        };
        ipc.set_activity(Some(&activity)).unwrap();
        // A refused status keeps the connection; a closed pipe does not.
        ipc.set_activity(None).unwrap();
        assert!(ipc.set_activity(None).is_err());
        let frames = sent(&output);
        assert_eq!(
            frames[0],
            (HANDSHAKE, json!({"v": 1, "client_id": CLIENT_ID}))
        );
        assert_eq!(frames[1].0, FRAME);
        assert_eq!(
            frames[1].1["args"]["activity"],
            json!({
                "details": "Book",
                "state": "45%",
                "timestamps": {"start": 7},
                "instance": false,
                "assets": {
                    "large_image": ICON,
                    "large_text": "Komori",
                    "large_url": WEBSITE
                }
            })
        );
        assert_eq!(frames[1].1["cmd"], "SET_ACTIVITY");
        assert_eq!(frames[2], (PONG, json!({"n": 1})));
        assert_eq!(frames[3].1["args"]["activity"], Value::Null);

        let refused = Pipe {
            input: Cursor::new(frames_of_error()),
            output: Arc::new(Mutex::new(Vec::new())),
        };
        assert!(Ipc::handshake(refused).is_err());
        let mut huge = Cursor::new([1u32.to_le_bytes(), 70_000u32.to_le_bytes()].concat());
        assert!(read_frame(&mut huge).is_err());
    }

    /// Discord shows its old copy of an image whose address did not change, so each release has its
    /// own address, of an icon the repository holds.
    #[test]
    fn the_icon_address_changes_with_each_release() {
        let (image, version) = ICON.split_once("?v=").unwrap();
        assert_eq!(version, env!("CARGO_PKG_VERSION"));
        let path = image
            .strip_prefix("https://raw.githubusercontent.com/Yuu-4chan/komori/main/src-tauri/")
            .unwrap();
        assert!(std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(path)
            .is_file());
    }

    /// A truncated frame, a body that is not JSON and a pipe that only pings or sends unknown
    /// frames each end the connection instead of being read as an answer or read forever.
    #[test]
    fn broken_or_endless_answers_end_the_connection() {
        let pipe = |input: Vec<u8>| Pipe {
            input: Cursor::new(input),
            output: Arc::new(Mutex::new(Vec::new())),
        };
        let mut truncated = frames(&[(FRAME, json!({"cmd": "DISPATCH", "evt": "READY"}))]);
        truncated.truncate(truncated.len() - 3);
        assert!(Ipc::handshake(pipe(truncated)).is_err());

        let mut not_json = FRAME.to_le_bytes().to_vec();
        not_json.extend(5u32.to_le_bytes());
        not_json.extend(b"READY");
        assert!(Ipc::handshake(pipe(not_json)).is_err());

        for opcode in [PING, 99] {
            let mut endless = Vec::new();
            for _ in 0..MAX_SKIPPED_FRAMES {
                endless.extend(frames(&[(opcode, json!({}))]));
            }
            // An answer after that many is never reached.
            endless.extend(frames(&[(
                FRAME,
                json!({"cmd": "DISPATCH", "evt": "READY"}),
            )]));
            let error = Ipc::handshake(pipe(endless)).err().unwrap();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        }
        let mut pinged = frames(&vec![(PING, json!({})); 3]);
        pinged.extend(frames(&[(
            FRAME,
            json!({"cmd": "DISPATCH", "evt": "READY"}),
        )]));
        assert!(Ipc::handshake(pipe(pinged)).is_ok());
    }

    fn frames_of_error() -> Vec<u8> {
        frames(&[(CLOSE, json!({"code": 4000, "message": "Invalid Client ID"}))])
    }

    /// Runs the worker on one scripted connection: shows a book, then sends `after`. Returns
    /// the frames Komori sent once it sent `count` of them.
    fn worker_frames(after: Message, count: usize) -> Vec<(u32, Value)> {
        let output = Arc::new(Mutex::new(Vec::new()));
        let answers = frames(
            &[(FRAME, json!({"evt": "READY"}))]
                .into_iter()
                .chain(std::iter::repeat_n((FRAME, json!({"evt": null})), 4))
                .collect::<Vec<_>>(),
        );
        let pipe = Some(Pipe {
            input: Cursor::new(answers),
            output: output.clone(),
        });
        let pipe = Mutex::new(pipe);
        let (sender, receiver) = mpsc::channel();
        sender.send(Message::Reading(Some(reading(5)))).unwrap();
        let worker = std::thread::spawn(move || {
            run(
                Preferences {
                    enabled: true,
                    ..Preferences::default()
                },
                receiver,
                || {
                    pipe.lock()
                        .unwrap()
                        .take()
                        .and_then(|pipe| Ipc::handshake(pipe).ok())
                },
                || "en",
            )
        });
        let wait_for = |count: usize| {
            for _ in 0..100 {
                if sent(&output).len() >= count {
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!("Komori sent {} frames", sent(&output).len());
        };
        wait_for(2);
        sender.send(after).unwrap();
        wait_for(count);
        drop(sender);
        worker.join().unwrap();
        sent(&output)
    }

    #[test]
    fn the_worker_shows_the_book_and_clears_it_when_turned_off() {
        let frames = worker_frames(Message::Preferences(Preferences::default()), 3);
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[1].1["args"]["activity"]["details"], "吾輩は猫である");
        assert_eq!(frames[2].1["args"]["activity"], Value::Null);
    }

    #[test]
    fn the_worker_leaves_discord_once_the_book_closes() {
        // The Reader closing, or Komori going to the tray, reports no book.
        let frames = worker_frames(Message::Reading(None), 3);
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[2].1["args"]["activity"], Value::Null);
    }
}
