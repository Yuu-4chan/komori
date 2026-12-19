//! Komori's own dictionary database (`dictionaries.sqlite3`): imported
//! dictionaries, one table per row kind, indexed for exact lookup, with each glossary stored as a
//! deflate blob. Archives are only read, through `dictionary::archive`; each is written in one
//! transaction, so a failed import leaves nothing behind, and a dictionary is removed with all
//! its rows in one transaction. A dictionary the lookup's source policy leaves out keeps its rows but matches nothing.
//! Dictionaries keep the reader's order, which lookups follow. Compaction gives the space that
//! removals freed back to the disk. Paths never reach the frontend.

mod pack;
#[cfg(test)]
pub(crate) use pack::import_archive_for_tests;
#[allow(unused_imports)]
pub(crate) use pack::{import_pack, remote_dictionaries, write_pack, PackImport};

#[cfg(desktop)]
use crate::interface_text::{self, Text};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};

use crate::bulk_progress::{
    compaction_needed, reclaim, BatchProgress, RemovalBatch, COMPACTION_MINIMUM_FREE,
};
use flate2::{read::DeflateDecoder, write::DeflateEncoder, Compression};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use super::archive::{
    BankKind, DictionaryArchive, DictionaryArchiveError, TermEntry, TermMetaMode,
};
use super::deinflect::ja::{self, VS};
use super::language::{without_arabic_marks, without_turkish_circumflex, Language};
use super::sources::SourcePolicy;

const SCHEMA_VERSION: i64 = 11;
pub(crate) const DATABASE_FILE_NAME: &str = "dictionaries.sqlite3";
/// The most pronunciations an entry shows.
const MAX_TRANSCRIPTIONS: usize = 4;
const MAX_QUERY_CHARS: usize = 256;
const MAX_QUERY_BYTES: usize = 1024;
/// The longest start of a query tried when the whole query matches nothing, in characters.
const MAX_SCANNED_START_CHARS: usize = 64;
/// The most starts a scanned query lists groups for, the longest matching start included.
const MAX_LISTED_STARTS: usize = 8;
/// The most groups a scanned query lists once shorter starts follow its longest matching start;
/// the longest start's own groups are never cut.
const MAX_LISTED_GROUPS: usize = 32;
/// The bounds of a caller's own result limit (the Reader popup's Maximum results), which cuts
/// every group past it, the longest start's included.
const MAX_RESULTS: std::ops::RangeInclusive<usize> = 1..=64;
/// Particles that follow a word: a longest start that is a shorter start plus one of them (誰が
/// after 誰) is a word-and-particle expression.
const TRAILING_PARTICLES: [char; 12] = [
    'が', 'を', 'は', 'に', 'へ', 'と', 'で', 'も', 'の', 'か', 'や', 'ね',
];
/// How many times rarer (by its best rank) a word-and-particle expression must be than the word
/// it starts with before the word's groups are listed first.
const PARTICLE_RARITY: f64 = 10.0;
/// The most text one stored glossary (or kanji row's meanings) may read back as in a lookup. The
/// largest real glossary is about 370 KiB.
const MAX_GLOSSARY_BYTES: usize = 2 * 1024 * 1024;
/// The most glossary text one lookup may return. An unlimited lookup of a common reading returns
/// about 7.5 MiB.
const MAX_LOOKUP_GLOSSARY_BYTES: usize = 32 * 1024 * 1024;
const LOOKUP_TOO_LARGE: &str = "These dictionary results are too large to show.";

/// How much glossary text a lookup reads: per glossary, and in all for the returned groups.
#[derive(Clone, Copy)]
struct GlossaryLimits {
    glossary: usize,
    lookup: usize,
}

const GLOSSARY_LIMITS: GlossaryLimits = GlossaryLimits {
    glossary: MAX_GLOSSARY_BYTES,
    lookup: MAX_LOOKUP_GLOSSARY_BYTES,
};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TermMatch {
    dictionary_id: i64,
    dictionary_title: String,
    definition_tags: String,
    rules: String,
    score: f64,
    sequence: i64,
    term_tags: String,
    /// Each name in the definition tags, then the term tags, once, resolved against the tags of
    /// this term's own dictionary.
    tags: Vec<TermTag>,
    /// Null until the lookup has chosen its groups; then the glossary read from `stored`.
    glossary: Value,
    /// The stored glossary does not read back or is too large to show; `glossary` is then
    /// empty, so the other entries still show.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    unreadable: bool,
    /// The deflated glossary, emptied once it is read.
    #[serde(skip)]
    stored: Vec<u8>,
    /// Whether the glossary carries the `uk` sense marker, once ranking has looked.
    #[serde(skip)]
    kana_marker: Option<bool>,
}

/// A tag name with the first definition its dictionary imported for it, if any.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TermTag {
    name: String,
    #[serde(flatten)]
    definition: Option<TagDefinition>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagDefinition {
    category: String,
    order: f64,
    notes: String,
    score: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrequencyMatch {
    dictionary_id: i64,
    dictionary_title: String,
    data: Value,
    /// The source's declared `frequencyMode`, so cards can average only ranks.
    #[serde(skip_serializing_if = "Option::is_none")]
    frequency_mode: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PitchMatch {
    dictionary_id: i64,
    dictionary_title: String,
    data: Value,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TermGroup {
    expression: String,
    reading: String,
    /// The start of the query the group matched, exactly or as an inflection. Empty from an
    /// exact lookup of one text.
    text: String,
    /// When the group was reached as an inflection of the matched text, its dictionary form.
    deinflection: Option<Deinflection>,
    terms: Vec<TermMatch>,
    frequencies: Vec<FrequencyMatch>,
    pitches: Vec<PitchMatch>,
    /// The word's pronunciations from the language's `ipa` metadata in the pronunciation sources, each once.
    transcriptions: Vec<String>,
}

/// The groups for a query, or for its longest start that a selected dictionary matches, exactly
/// or as an inflection of a dictionary form: the exact groups first, then each matching
/// dictionary form's groups. Unless the whole query matched exactly, each shorter matching
/// start's groups follow, longest start first, in the same order.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TermLookup {
    /// The text the first groups match: the trimmed query, or its longest matching start. With no
    /// groups, the trimmed query.
    text: String,
    groups: Vec<TermGroup>,
}

/// The dictionary form an inflected text was looked up as.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deinflection {
    form: String,
    /// The inflections applied, from the dictionary form outward (読みました: polite, past).
    inflections: Vec<String>,
}

/// The definition tag marking a form entry (see `TermMatch::is_form_entry`).
const FORM_ENTRY_TAG: &str = "non-lemma";
/// How many of a form entry's names a lookup shows; a German adjective form has dozens.
const MAX_FORM_NAMES: usize = 3;
/// Names Wiktionary gives a form entry that points at a verb's aspect partner (делать:
/// imperfective of сделать): another verb, which a lookup reaching that entry from another word
/// (a rule candidate, or a second step) never follows.
const ASPECT_PARTNERS: &[&str] = &["imperfective", "perfective"];

/// One imported kanji row, with its dictionary.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiMatch {
    dictionary_id: i64,
    dictionary_title: String,
    character: String,
    onyomi: String,
    kunyomi: String,
    /// The original space-separated tag names.
    tags: String,
    meanings: Vec<String>,
    stats: Value,
    /// Each name in `tags` once, resolved against the tags of this row's own dictionary.
    resolved_tags: Vec<TermTag>,
    /// Each stat name in `stats`, resolved against the tags of this row's own dictionary.
    stat_tags: Vec<TermTag>,
}

/// The kanji rows and kanji frequency rows for one kanji, in the reader's dictionary order.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiLookup {
    entries: Vec<KanjiMatch>,
    frequencies: Vec<FrequencyMatch>,
}

pub struct DictionaryStoreState {
    pub(super) database: PathBuf,
    /// Imports, removals, moves, and compaction run one at a time: an import holds
    /// the write transaction for its whole archive, so the others wait for it instead of timing out.
    pub(super) write_lock: Arc<Mutex<()>>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionarySummary {
    id: i64,
    title: String,
    revision: String,
    /// Legacy storage flag, restored to true by v7. Source policies govern choices now.
    enabled: bool,
    term_count: i64,
    term_meta_count: i64,
    kanji_count: i64,
    kanji_meta_count: i64,
    has_definitions: bool,
    has_frequency: bool,
    has_pitch: bool,
    /// Whether it has `ipa` metadata, the pronunciations an entry shows after its reading.
    has_pronunciation: bool,
    /// The lookup language whose lookups use it.
    language: Language,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryImportResult {
    /// The archive's file name only, never its path.
    file_name: String,
    status: ImportStatus,
    /// The dictionary's title once its index has been read.
    title: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportStatus {
    Imported,
    /// A dictionary with the same title and revision is already imported.
    AlreadyImported,
    /// Not a dictionary archive Komori reads: not a ZIP, no or a bad index, format 1, or a
    /// malformed bank.
    Invalid,
    /// Past an archive limit: a bank over its rows or bytes, or too many banks or bytes in all.
    TooLarge,
    /// The file or one of its entries could not be read.
    Unreadable,
    /// The dictionary database could not be written.
    Failed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryImportBatch {
    canceled: bool,
    results: Vec<DictionaryImportResult>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RemovalStatus {
    /// The dictionary and every row keyed by it are gone.
    Removed,
    /// No dictionary has this ID (already removed, or never imported).
    NotFound,
    /// The dictionary database could not be written; nothing was removed.
    Failed,
}

/// Test-only: what `set_chosen` did.
#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChoiceStatus {
    /// The dictionary now has the requested choice (including when it already had it).
    Updated,
    /// No dictionary has this ID (removed, or never imported).
    NotFound,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MoveStatus {
    /// The dictionary is now at the requested place in the order (including when it already was).
    Moved,
    /// No dictionary has this ID (removed, or never imported).
    NotFound,
    /// The dictionary database could not be written; the order is unchanged.
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CompactionResult {
    /// The free pages are gone. Sizes are the database file and its log, in bytes.
    Compacted { size_before: u64, size_after: u64 },
    /// Too little space is free for a rewrite to be worth it; later additions reuse it.
    NotNeeded,
    /// The store could not be compacted; every dictionary and row is unchanged.
    Failed,
}

/// Holds the store's write lock. A write that panicked while holding it was one transaction, rolled
/// back as it unwound, so the lock is taken back rather than refusing every later write.
pub(crate) fn hold_writes(lock: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl DictionaryStoreState {
    pub(crate) fn database(&self) -> &Path {
        &self.database
    }

    /// Held while the store is written, as imports and removals do.
    #[cfg_attr(desktop, allow(dead_code))]
    pub(crate) fn write_lock(&self) -> Arc<Mutex<()>> {
        Arc::clone(&self.write_lock)
    }
}

pub fn initialize_store(app: &AppHandle) -> Result<DictionaryStoreState, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Cannot locate Komori application data: {error}"))?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Cannot create Komori application data: {error}"))?;
    let database = directory.join(DATABASE_FILE_NAME);
    open_store(&database)?;
    Ok(DictionaryStoreState {
        database,
        write_lock: Arc::default(),
    })
}

#[tauri::command]
pub async fn list_dictionaries(
    store: State<'_, DictionaryStoreState>,
) -> Result<Vec<DictionarySummary>, String> {
    let database = store.database.clone();
    tauri::async_runtime::spawn_blocking(move || list_from_store(&open_store(&database)?))
        .await
        .map_err(|error| format!("Dictionary task failed: {error}"))?
}

#[tauri::command]
pub async fn lookup_terms(
    query: String,
    sources: Option<SourcePolicy>,
    max_results: Option<usize>,
    language: Option<Language>,
    reach: Option<usize>,
    store: State<'_, DictionaryStoreState>,
) -> Result<TermLookup, String> {
    let sources = sources.unwrap_or_default();
    let query = checked_term_lookup(&query, &sources, max_results)?;
    let reach = reach.unwrap_or(0);
    if query.is_empty() {
        return Ok(TermLookup {
            text: query,
            groups: Vec::new(),
        });
    }
    let database = store.database.clone();
    let language = language.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_store(&database)?;
        let sources = language_sources(&connection, &sources, language)?;
        lookup_longest_start_reaching(
            &connection,
            &query,
            &sources,
            language,
            max_results,
            GLOSSARY_LIMITS,
            reach,
        )
    })
    .await
    .map_err(|error| format!("Dictionary lookup task failed: {error}"))?
}

/// Looks up one kanji in the selected kanji dictionaries that serve Japanese. Any other query
/// (empty, several characters, or a character that is not a kanji), or another lookup language,
/// matches nothing.
#[tauri::command]
pub async fn lookup_kanji(
    query: String,
    sources: Option<SourcePolicy>,
    language: Option<Language>,
    store: State<'_, DictionaryStoreState>,
) -> Result<KanjiLookup, String> {
    let sources = sources.unwrap_or_default();
    let language = language.unwrap_or_default();
    let Some(query) = checked_kanji_lookup(&query, &sources, language)? else {
        return Ok(KanjiLookup::default());
    };
    let database = store.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_store(&database)?;
        let sources = language_sources(&connection, &sources, language)?;
        lookup_kanji_with_sources(&connection, &query, &sources)
    })
    .await
    .map_err(|error| format!("Dictionary lookup task failed: {error}"))?
}

/// `sources` narrowed to `language`'s dictionaries, or unchanged when every dictionary is in it.
/// A role's selection that names other languages' dictionaries but none of this one's selects all
/// of this one's, so choices made for one language do not empty another.
fn language_sources(
    connection: &Connection,
    sources: &SourcePolicy,
    language: Language,
) -> Result<SourcePolicy, String> {
    let languages = connection
        .prepare("SELECT id, language FROM dictionaries ORDER BY position, id")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(storage_error)?;
    let mut sources = sources.clone();
    let (allowed, others): (Vec<_>, Vec<_>) = languages
        .into_iter()
        .partition(|(_, code)| Language::from_code(code).unwrap_or_default() == language);
    if !others.is_empty() {
        let allowed: Vec<i64> = allowed.into_iter().map(|(id, _)| id).collect();
        let others: Vec<i64> = others.into_iter().map(|(id, _)| id).collect();
        sources.restrict_to(&allowed, &others);
    }
    Ok(sources)
}

/// The trimmed query `lookup_terms` looks up, after refusing invalid sources, a result limit
/// outside `MAX_RESULTS`, and a query past the length bounds.
fn checked_term_lookup(
    query: &str,
    sources: &SourcePolicy,
    max_results: Option<usize>,
) -> Result<String, String> {
    if !sources.is_valid() {
        return Err("Invalid dictionary sources.".into());
    }
    if max_results.is_some_and(|limit| !MAX_RESULTS.contains(&limit)) {
        return Err("Invalid result limit.".into());
    }
    checked_query(query)
}

/// The kanji `lookup_kanji` looks up, after refusing invalid sources and a query past the length
/// bounds; none, without reading the store, for a query that is not one kanji or a lookup
/// language other than Japanese.
fn checked_kanji_lookup(
    query: &str,
    sources: &SourcePolicy,
    language: Language,
) -> Result<Option<String>, String> {
    if !sources.is_valid() {
        return Err("Invalid dictionary sources.".into());
    }
    let query = checked_query(query)?;
    Ok((language.is_japanese() && kanji_query(&query).is_some()).then_some(query))
}

fn checked_query(query: &str) -> Result<String, String> {
    let query = query.trim();
    if query.chars().count() > MAX_QUERY_CHARS || query.len() > MAX_QUERY_BYTES {
        return Err("Search is too long (maximum 256 characters).".into());
    }
    Ok(query.to_owned())
}

#[cfg(test)]
fn lookup_from_store(connection: &Connection, query: &str) -> Result<Vec<TermGroup>, String> {
    lookup_classes_from_store(connection, query, None)
}

impl TermGroup {
    /// Adds the transcriptions of one `ipa` metadata row for this group's reading, or for a row
    /// naming the headword as its reading, as dictionaries do for a word without one.
    fn add_transcriptions(&mut self, data: &Value, language: Language) {
        let Some(reading) = data["reading"].as_str().map(reading_key) else {
            return;
        };
        if reading != reading_key(&self.reading) && reading != reading_key(&self.expression) {
            return;
        }
        for transcription in data["transcriptions"].as_array().into_iter().flatten() {
            let text = transcription["ipa"].as_str().unwrap_or_default();
            let tagged = |name: &str| {
                transcription["tags"]
                    .as_array()
                    .is_some_and(|tags| tags.iter().any(|tag| tag == name))
            };
            if tagged("zh_pron") || tagged("Sinological-IPA") {
                // These rows list every dialect and romanization; Standard Mandarin's IPA is the
                // one that adds to the entry's pinyin.
                if text.starts_with('/') && tagged("Standard-Chinese") {
                    self.add_transcription(text);
                }
            } else if language == Language::Chinese {
                // Chinese "ipa" is pinyin: its commas are the phrase's own, and most of it repeats
                // the reading, in a script `ɡ`.
                let bare = |text: &str| text.replace([' ', '-', ','], "").replace('ɡ', "g");
                if bare(text) != bare(&self.reading) {
                    self.add_transcription(text);
                }
            } else {
                for text in text.split([',', '|']) {
                    // Korean "ipa" can be Hangul, which says nothing new when it repeats the word.
                    let text = text.trim();
                    if language != Language::Korean
                        || (text != self.reading && text != self.expression)
                    {
                        self.add_transcription(text);
                    }
                }
            }
        }
    }

    /// Adds one transcription, unless it is a part of the word's: dictionaries list the endings of
    /// other forms in the same data (`ʃ(ə)val,` then `o`; `-lɛndɪʃ`), which name no whole word.
    /// A phonetic `[x]` after a phonemic `/x/` only says the same word again in more detail.
    fn add_transcription(&mut self, text: &str) {
        let text = text.trim_matches(|c: char| c == ',' || c == '|' || c.is_whitespace());
        let letters = |text: &str| text.chars().filter(|c| c.is_alphabetic()).count();
        let whole = self
            .transcriptions
            .first()
            .map_or(0, |first| letters(first));
        if self.transcriptions.len() < MAX_TRANSCRIPTIONS
            && letters(text) > 0
            && letters(text) * 2 >= whole
            && !text.starts_with('-')
            && !text.ends_with('-')
            && !(text.starts_with('[')
                && self
                    .transcriptions
                    .last()
                    .is_some_and(|last| last.starts_with('/')))
            && !self.transcriptions.iter().any(|seen| seen == text)
        {
            self.transcriptions.push(text.to_owned());
        }
    }
}

/// A reading as groups and `ipa` rows compare it: dictionaries space it (nǐhǎo, nǐ hǎo) and mark its
/// stress (собака, соба́ка) differently without it being another word.
fn reading_key(reading: &str) -> String {
    reading.replace([' ', '\u{301}'], "")
}

impl TermMatch {
    /// Whether this row is a form entry: its glossary only names the dictionary forms it is an
    /// inflection of, as `[lemma, [inflection names]]`.
    fn is_form_entry(&self) -> bool {
        self.definition_tags
            .split_whitespace()
            .any(|tag| tag == FORM_ENTRY_TAG)
    }
}

/// Adds the dictionary forms a form entry names to `lemmas`, each once, with its first few
/// inflection names. Names that are not an inflection, and those cut off in the source's
/// extraction (`present gerund participle and`), are left out.
fn add_form_lemmas(
    term: &TermMatch,
    lemmas: &mut Vec<Deinflection>,
    limits: GlossaryLimits,
) -> Result<(), String> {
    // A glossary that cannot be read names no forms.
    let glossary = parse_glossary(&term.stored, limits.glossary).unwrap_or_default();
    for target in glossary.as_array().into_iter().flatten() {
        let Some(form) = target[0].as_str() else {
            continue;
        };
        let position = lemmas
            .iter()
            .position(|lemma| lemma.form == form)
            .unwrap_or_else(|| {
                lemmas.push(Deinflection {
                    form: form.to_owned(),
                    inflections: Vec::new(),
                });
                lemmas.len() - 1
            });
        let inflections = &mut lemmas[position].inflections;
        for name in target[1].as_array().into_iter().flatten() {
            let name = name.as_str().unwrap_or_default();
            if inflections.len() < MAX_FORM_NAMES
                && !name.is_empty()
                && !name.ends_with(" and")
                && !["alt-of", "alternative", "redirected", "▶"]
                    .iter()
                    .any(|other| name.contains(other))
                && !inflections.iter().any(|seen| seen == name)
            {
                inflections.push(name.to_owned());
            }
        }
    }
    Ok(())
}

/// Whether a form entry names `lemma` only as a verb's aspect partner (see `ASPECT_PARTNERS`).
fn is_aspect_partner(lemma: &Deinflection) -> bool {
    !lemma.inflections.is_empty()
        && lemma
            .inflections
            .iter()
            .all(|name| ASPECT_PARTNERS.contains(&name.as_str()))
}

/// Removes form entries from `groups`, and the groups they leave empty.
fn drop_form_entries(groups: &mut Vec<TermGroup>) {
    for group in groups.iter_mut() {
        group.terms.retain(|term| !term.is_form_entry());
    }
    groups.retain(|group| !group.terms.is_empty());
}

/// Which of the terms an exact lookup finds it keeps.
#[derive(Clone, Copy)]
enum TermFilter {
    All,
    /// Terms whose rules name one of these word classes of the language.
    Classes(Language, u32),
    /// Nouns that take する: terms whose rules or definition tags name `vs`, since JMdict gives
    /// such a noun (勉強) no rules and names `vs` among its part-of-speech tags.
    SuruNoun,
}

impl TermFilter {
    fn keeps(self, rules: &str, definition_tags: &str) -> bool {
        match self {
            Self::All => true,
            Self::Classes(language, classes) => language.rules_allow(rules, classes),
            Self::SuruNoun => {
                (ja::word_classes(rules) | ja::word_classes(definition_tags)) & VS != 0
            }
        }
    }
}

/// The exact lookup, keeping only terms whose rules name one of `classes` when it is given.
#[cfg(test)]
fn lookup_classes_from_store(
    connection: &Connection,
    query: &str,
    classes: Option<u32>,
) -> Result<Vec<TermGroup>, String> {
    lookup_filtered_with_sources(
        connection,
        query,
        classes.map_or(TermFilter::All, |classes| {
            TermFilter::Classes(Language::Japanese, classes)
        }),
        &chosen_sources(connection),
    )
}

/// The exact lookup with its glossaries read, keeping only the terms `filter` keeps.
#[cfg(test)]
fn lookup_filtered_with_sources(
    connection: &Connection,
    query: &str,
    filter: TermFilter,
    sources: &SourcePolicy,
) -> Result<Vec<TermGroup>, String> {
    let mut groups = exact_groups(connection, query, filter, sources, GLOSSARY_LIMITS)?;
    read_glossaries(&mut groups, GLOSSARY_LIMITS)?;
    add_transcriptions(connection, &mut groups, sources, Language::Japanese)?;
    Ok(groups)
}

/// Inflates one stored glossary, or `None` when it reads back as more than `limit` bytes.
fn inflate_glossary(compressed: &[u8], limit: usize) -> Result<Option<String>, String> {
    let mut glossary = Vec::new();
    DeflateDecoder::new(compressed)
        .take(limit as u64 + 1)
        .read_to_end(&mut glossary)
        .map_err(|_| "Dictionary glossary could not be read.".to_string())?;
    // Measured before decoding, so a cut inside a character still reads as too large.
    if glossary.len() > limit {
        return Ok(None);
    }
    String::from_utf8(glossary)
        .map(Some)
        .map_err(|_| "Dictionary glossary could not be read.".to_string())
}

/// One stored glossary, or `None` when it cannot be shown: it does not inflate or parse (as when
/// nested deeper than the parser follows), or it reads back as more than `limit` bytes.
fn parse_glossary(compressed: &[u8], limit: usize) -> Option<Value> {
    serde_json::from_str(&inflate_glossary(compressed, limit).ok()??).ok()
}

/// Reads the glossaries of the groups a lookup returns, in order. One that cannot be shown is
/// marked `unreadable` rather than failing the lookup, so one broken entry never hides the other
/// dictionaries; all of them together reading back as more than `limits` allow refuses it.
fn read_glossaries(groups: &mut [TermGroup], limits: GlossaryLimits) -> Result<(), String> {
    let mut total = 0usize;
    for term in groups.iter_mut().flat_map(|group| &mut group.terms) {
        let glossary = inflate_glossary(&term.stored, limits.glossary)
            .ok()
            .flatten();
        total += glossary.as_ref().map_or(0, String::len);
        if total > limits.lookup {
            return Err(LOOKUP_TOO_LARGE.into());
        }
        match glossary.and_then(|glossary| serde_json::from_str(&glossary).ok()) {
            Some(glossary) => term.glossary = glossary,
            None => {
                term.glossary = Value::Array(Vec::new());
                term.unreadable = true;
            }
        }
        term.stored = Vec::new();
    }
    Ok(())
}

/// The exact lookup, keeping only the terms `filter` keeps. Glossaries stay stored until the
/// caller has chosen the groups it returns (see `read_glossaries`).
fn exact_groups(
    connection: &Connection,
    query: &str,
    filter: TermFilter,
    sources: &SourcePolicy,
    limits: GlossaryLimits,
) -> Result<Vec<TermGroup>, String> {
    let query = checked_query(query)?;
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = connection
        .prepare(
            "SELECT d.id, d.title, t.expression, t.reading, t.definition_tags, t.rules,
                    t.score, t.glossary, t.sequence, t.term_tags, t.written_reading
               FROM terms t JOIN dictionaries d ON d.id = t.dictionary
              WHERE (t.expression = ?1 OR t.reading = ?1 OR
                     (t.reading = t.expression AND t.expression IN
                       (SELECT expression FROM terms WHERE reading = ?1)))
                AND d.has_definitions AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))
              ORDER BY d.position, d.id, t.score DESC, t.rowid",
        )
        .map_err(storage_error)?;
    let mut rows = statement
        .query(params![&query, sources.definitions.sql_ids()])
        .map_err(storage_error)?;
    let mut tag_resolver = TagResolver::new(connection)?;
    let mut matches = Vec::new();
    let mut explicit_readings = HashMap::new();
    while let Some(row) = rows.next().map_err(storage_error)? {
        let rules: String = row.get(5).map_err(storage_error)?;
        let definition_tags: String = row.get(4).map_err(storage_error)?;
        if !filter.keeps(&rules, &definition_tags) {
            continue;
        }
        let expression: String = row.get(2).map_err(storage_error)?;
        let reading: String = row.get(3).map_err(storage_error)?;
        // A Turkish reading kept bare for lookups (daimi) matches the query, but shows as the
        // archive spelled it (daimî).
        let bare_match = reading == query;
        let reading = row
            .get::<_, Option<String>>(10)
            .map_err(storage_error)?
            .unwrap_or(reading);
        if reading != expression {
            explicit_readings
                .entry(expression.clone())
                .or_insert_with(|| reading.clone());
        }
        let dictionary_id: i64 = row.get(0).map_err(storage_error)?;
        let term_tags: String = row.get(9).map_err(storage_error)?;
        let tags = tag_resolver.resolve(dictionary_id, [&definition_tags, &term_tags])?;
        let term = TermMatch {
            dictionary_id,
            dictionary_title: row.get(1).map_err(storage_error)?,
            definition_tags,
            rules,
            score: row.get(6).map_err(storage_error)?,
            glossary: Value::Null,
            stored: row.get(7).map_err(storage_error)?,
            kana_marker: None,
            unreadable: false,
            sequence: row.get(8).map_err(storage_error)?,
            term_tags,
            tags,
        };
        matches.push((expression, reading, bare_match, term));
    }
    let mut groups: Vec<TermGroup> = Vec::new();
    let mut positions: HashMap<(String, String), usize> = HashMap::new();
    for (expression, mut reading, bare_match, term) in matches {
        // The archive reader uses the expression for an omitted reading. Such definitions
        // belong once under the first matching supplied reading, not in a duplicate card.
        // Kana-only headwords already have a reading; genuine supplied variants stay separate.
        if reading == expression && !is_kana(&expression) {
            if let Some(explicit) = explicit_readings.get(&expression) {
                reading.clone_from(explicit);
            }
        }
        // A reading query's extra expression-only rows require an eligible supplied match.
        // Disabled/unselected sources or a rejected word class must not supply that match.
        if expression != query && reading != query && !bare_match {
            continue;
        }
        let key = (expression.clone(), reading_key(&reading));
        let position = *positions.entry(key).or_insert_with(|| {
            groups.push(TermGroup {
                expression,
                reading,
                text: String::new(),
                deinflection: None,
                terms: Vec::new(),
                frequencies: Vec::new(),
                pitches: Vec::new(),
                transcriptions: Vec::new(),
            });
            groups.len() - 1
        });
        groups[position].terms.push(term);
    }
    let mut frequency_statement = connection
        .prepare(
            "SELECT d.id, d.title, m.data, d.frequency_mode FROM term_meta m
               JOIN dictionaries d ON d.id = m.dictionary
              WHERE m.expression = ?1 AND m.mode = 'freq' AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))
              ORDER BY d.position, d.id, m.rowid",
        )
        .map_err(storage_error)?;
    let mut frequency_cache: HashMap<String, Vec<FrequencyMatch>> = HashMap::new();
    for group in &mut groups {
        if !frequency_cache.contains_key(&group.expression) {
            let matches = frequency_statement
                .query_map(
                    params![&group.expression, sources.frequency.sql_ids()],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    },
                )
                .map_err(storage_error)?
                .filter_map(|result| {
                    let (dictionary_id, dictionary_title, data, frequency_mode) = match result {
                        Ok(row) => row,
                        Err(error) => return Some(Err(storage_error(error))),
                    };
                    // One that does not read back is left out, as an unreadable pitch is.
                    let data = serde_json::from_str(&data).ok()?;
                    Some(Ok(FrequencyMatch {
                        dictionary_id,
                        dictionary_title,
                        data,
                        frequency_mode,
                    }))
                })
                .collect::<Result<Vec<_>, String>>()?;
            frequency_cache.insert(group.expression.clone(), matches);
        }
        group.frequencies = frequency_cache[&group.expression]
            .iter()
            .filter(|item| {
                item.data
                    .get("reading")
                    .and_then(Value::as_str)
                    .is_none_or(|reading| reading_key(reading) == reading_key(&group.reading))
            })
            .cloned()
            .collect();
    }
    let mut pitch_statement = connection
        .prepare(
            "SELECT d.id, d.title, m.data FROM term_meta m
               JOIN dictionaries d ON d.id = m.dictionary
              WHERE m.expression = ?1 AND m.mode = 'pitch' AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))
              ORDER BY d.position, d.id, m.rowid",
        )
        .map_err(storage_error)?;
    let mut pitch_cache: HashMap<String, Vec<PitchMatch>> = HashMap::new();
    for group in &mut groups {
        if !pitch_cache.contains_key(&group.expression) {
            let rows = pitch_statement
                .query_map(params![&group.expression, sources.pitch.sql_ids()], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(storage_error)?;
            let mut matches = Vec::new();
            for row in rows {
                let (dictionary_id, dictionary_title, data) = row.map_err(storage_error)?;
                if let Some(data) = serde_json::from_str::<Value>(&data)
                    .ok()
                    .and_then(pitch_data)
                {
                    matches.push(PitchMatch {
                        dictionary_id,
                        dictionary_title,
                        data,
                    });
                }
            }
            pitch_cache.insert(group.expression.clone(), matches);
        }
        group.pitches = pitch_cache[&group.expression]
            .iter()
            .filter(|item| {
                item.data["reading"].as_str().map(reading_key) == Some(reading_key(&group.reading))
            })
            .cloned()
            .collect();
    }
    rank_kana_groups(&query, &mut groups, 0, limits)?;
    Ok(groups)
}

fn is_kana(text: &str) -> bool {
    !text.is_empty()
        && text.chars().all(|c| {
            matches!(
                c,
                '\u{3041}'..='\u{3096}'
                    | '\u{309d}'..='\u{309f}'
                    | '\u{30a1}'..='\u{30fa}'
                    | '\u{30fc}'..='\u{30ff}'
                    | '\u{ff66}'..='\u{ff9f}'
            )
        })
}

/// Jitendex carries JMdict's `uk` sense marker in inert structured content, rather than
/// in the headword tags. Inspect that marker, never arbitrary prose mentioning kana.
fn kana_marker(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(kana_marker),
        Value::Object(node) => {
            let data = node.get("data");
            (data.is_some_and(|data| data["code"] == "uk" && data["content"] == "misc-info"))
                || node.get("content").is_some_and(kana_marker)
        }
        _ => false,
    }
}

/// Whether a glossary's JSON text could hold `kana_marker`'s `misc-info`: it says so as written,
/// or it escapes a character (`\u…`), which could spell it.
fn may_hold_kana_marker(text: &str) -> bool {
    text.contains("misc-info") || text.contains("\\u")
}

/// Whether a term marks its headword as usually written in kana. The glossary is read only when
/// no tag says so, at most once per term, and is not kept: the lookup reads the glossaries it
/// returns later.
fn usually_kana(group: &mut TermGroup, limits: GlossaryLimits) -> Result<bool, String> {
    for term in &mut group.terms {
        if [&term.definition_tags, &term.term_tags]
            .iter()
            .any(|tags| tags.split(' ').any(|tag| tag == "uk"))
            || term.tags.iter().any(|tag| tag.name == "uk")
        {
            return Ok(true);
        }
        let marked = match term.kana_marker {
            Some(marked) => marked,
            None if term.stored.is_empty() => kana_marker(&term.glossary),
            // Only a glossary whose text could spell the marker is parsed: a kana query's
            // candidates are thousands of glossaries, nearly none of them Jitendex's.
            None => inflate_glossary(&term.stored, limits.glossary)
                .ok()
                .flatten()
                .is_some_and(|text| {
                    may_hold_kana_marker(&text)
                        && serde_json::from_str(&text).is_ok_and(|glossary| kana_marker(&glossary))
                }),
        };
        term.kana_marker = Some(marked);
        if marked {
            return Ok(true);
        }
    }
    Ok(false)
}

/// A kana query's groups from `first` on list the most frequent first: by their best rank in the
/// rank-based frequency dictionaries, groups without one after those with one, so よむ lists 読む
/// before a rare kana-written entry. Equal ranks keep stable tiers, which retain native
/// source/score/row and candidate order within each tier. A kanji query keeps its original
/// ranking. For inflections compare the dictionary form.
fn rank_kana_groups(
    query: &str,
    groups: &mut Vec<TermGroup>,
    first: usize,
    limits: GlossaryLimits,
) -> Result<(), String> {
    if !is_kana(query) {
        return Ok(());
    }
    let mut ranked = groups
        .split_off(first)
        .into_iter()
        .map(|mut group| {
            let form = group
                .deinflection
                .as_ref()
                .map_or(query, |form| form.form.as_str());
            let tier = if group.expression == form && is_kana(&group.expression) {
                0
            } else if group.reading == form && usually_kana(&mut group, limits)? {
                1
            } else {
                2
            };
            Ok((best_rank(&group).unwrap_or(f64::INFINITY), tier, group))
        })
        .collect::<Result<Vec<_>, String>>()?;
    ranked.sort_by(|(rank, tier, _), (other_rank, other_tier, _)| {
        rank.total_cmp(other_rank).then(tier.cmp(other_tier))
    });
    groups.extend(ranked.into_iter().map(|(_, _, group)| group));
    Ok(())
}

/// A start's groups from `first` on list their first group with a rank in the rank-based
/// frequency dictionaries first when the groups before it have none, so an exact or less inflected
/// entry no frequency list knows (書いた in a learner's dictionary, an album called 見て) follows the
/// dictionary form it would hide (書く, 見る). The others keep their order; without a ranked group
/// nothing moves.
fn lead_with_ranked_group(groups: &mut [TermGroup], first: usize) {
    let start = &mut groups[first..];
    if let Some(ranked) = start.iter().position(|group| best_rank(group).is_some()) {
        start[..=ranked].rotate_right(1);
    }
}

/// A group's best (lowest) rank in the rank-based frequency dictionaries that list it.
fn best_rank(group: &TermGroup) -> Option<f64> {
    group
        .frequencies
        .iter()
        .filter(|frequency| frequency.frequency_mode.as_deref() == Some("rank-based"))
        .filter_map(|frequency| frequency_number(&frequency.data))
        .filter(|rank| *rank > 0.0)
        .min_by(f64::total_cmp)
}

/// Looks up the trimmed query exactly, or, when no selected dictionary has a term whose
/// expression or reading equals it, its starts (by Unicode character, at most
/// `MAX_SCANNED_START_CHARS` long) that one has. Each start, longest
/// first, is tried exactly and as an inflection of each dictionary form it may be (see
/// `dictionary::deinflect`), whose terms must have rules naming that form's word class. The
/// first start with any match wins and names the lookup's text; within the kana tiers its exact groups come first,
/// then each matching form's groups in candidate order, except that the first group with a rank in
/// the rank-based frequency dictionaries leads when the groups before it have none (書いた lists
/// 書く first when only 書く is ranked). Each shorter start that matches then
/// lists its groups in the same order, within `MAX_LISTED_STARTS` and `MAX_LISTED_GROUPS`. A
/// group reached more than one way is listed once, the first way (so with its longest start).
/// A `vs` candidate ending in する is followed by its nonempty stem as a form of its own,
/// matching only terms whose rules or definition tags name `vs` (JMdict's する-nouns, stored
/// without する and with `vs` only among their part-of-speech tags).
///
/// A longest start that is a shorter matching start plus one trailing particle (誰が, then 誰)
/// lists after that start when its best rank in the rank-based frequency dictionaries is more
/// than `PARTICLE_RARITY` times rarer, or it has none and the shorter start has one; the
/// shorter start then names the lookup's text. `limit`, when given, cuts every group past it.
#[cfg(test)]
fn lookup_longest_start_with_sources(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
) -> Result<TermLookup, String> {
    lookup_longest_start_limited(connection, query, sources, None)
}

#[cfg(test)]
fn lookup_longest_start_limited(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
    limit: Option<usize>,
) -> Result<TermLookup, String> {
    lookup_longest_start_bounded(connection, query, sources, limit, GLOSSARY_LIMITS)
}

/// The Japanese `lookup_longest_start_in`.
#[cfg(test)]
fn lookup_longest_start_bounded(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
    limit: Option<usize>,
    limits: GlossaryLimits,
) -> Result<TermLookup, String> {
    lookup_longest_start_in(
        connection,
        query,
        sources,
        Language::Japanese,
        limit,
        limits,
    )
}

/// The lookup in `language`, reading only the returned groups' glossaries, within `limits`.
/// Each start is also tried as the language's other spellings of it (see `Language::variants`),
/// still naming the start as scanned; in a language that spaces its words, only starts that end
/// a word are tried; and the trailing-particle reorder applies only to Japanese.
#[cfg(test)]
fn lookup_longest_start_in(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
    language: Language,
    limit: Option<usize>,
    limits: GlossaryLimits,
) -> Result<TermLookup, String> {
    lookup_longest_start_reaching(connection, query, sources, language, limit, limits, 0)
}

/// `lookup_longest_start_in`, trying only starts longer than `reach` characters: a scan from a
/// later part of a hyphenated word (the être of peut-être) needs a start that reaches into it.
fn lookup_longest_start_reaching(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
    language: Language,
    limit: Option<usize>,
    limits: GlossaryLimits,
    reach: usize,
) -> Result<TermLookup, String> {
    let query = checked_query(query)?;
    let mut probe = connection
        .prepare(
            "SELECT 1 FROM terms t JOIN dictionaries d ON d.id = t.dictionary
              WHERE (t.expression = ?1 OR t.reading = ?1) AND d.has_definitions AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))
              LIMIT 1",
        )
        .map_err(storage_error)?;
    let mut rules_probe = connection
        .prepare(
            "SELECT t.rules, t.definition_tags FROM terms t JOIN dictionaries d ON d.id = t.dictionary
              WHERE (t.expression = ?1 OR t.reading = ?1) AND d.has_definitions AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))",
        )
        .map_err(storage_error)?;
    // Byte ends of the starts shorter than the query, longest first.
    let ends = query
        .char_indices()
        .skip(1)
        .take(MAX_SCANNED_START_CHARS)
        .map(|(end, _)| end)
        .collect::<Vec<_>>();
    let starts =
        std::iter::once(query.as_str()).chain(ends.into_iter().rev().map(|end| &query[..end]));
    let mut text: Option<&str> = None;
    let mut groups: Vec<TermGroup> = Vec::new();
    let mut listed_starts = 0;
    for start in starts.filter(|start| {
        !start.is_empty()
            && (reach == 0 || start.chars().count() > reach)
            && !query[start.len()..]
                .chars()
                .next()
                .is_some_and(|next| COMBINING_MARK.is_match(next.encode_utf8(&mut [0; 4])))
            && (!language.spaces_words()
                || ends_word(&query, start)
                || (language.elides() && ends_elision(&query, start)))
    }) {
        let mut variants = Vec::new();
        for variant in language.variants(start) {
            let exact = probe
                .exists(params![variant, sources.definitions.sql_ids()])
                .map_err(storage_error)?;
            variants.push((variant, exact));
        }
        let exact = variants.iter().any(|(_, exact)| *exact);
        let listed = groups.len();
        add_start_groups(
            connection,
            &mut rules_probe,
            start,
            &variants,
            &mut groups,
            sources,
            language,
            limits,
        )?;
        if groups.len() == listed {
            continue;
        }
        listed_starts += 1;
        match text {
            None => {
                text = Some(start);
                // A query matched exactly as a whole lists only its own groups.
                if exact && start == query {
                    break;
                }
            }
            Some(_) => groups.truncate(MAX_LISTED_GROUPS),
        }
        if listed_starts == MAX_LISTED_STARTS
            || groups.len() >= MAX_LISTED_GROUPS
            || limit.is_some_and(|limit| groups.len() >= limit)
        {
            break;
        }
    }
    let mut text = text.unwrap_or(&query).to_owned();
    let particle_word = if language.is_japanese() {
        rare_particle_expression(connection, &text, &groups)?
    } else {
        None
    };
    if let Some(word) = particle_word {
        let (mut first, rest): (Vec<_>, Vec<_>) =
            groups.into_iter().partition(|group| group.text == word);
        let (expression, rest): (Vec<_>, Vec<_>) =
            rest.into_iter().partition(|group| group.text == text);
        first.extend(expression);
        first.extend(rest);
        groups = first;
        text = word;
    }
    if let Some(limit) = limit {
        groups.truncate(limit);
    }
    read_glossaries(&mut groups, limits)?;
    add_transcriptions(connection, &mut groups, sources, language)?;
    Ok(TermLookup { text, groups })
}

/// Sets each group's transcriptions from the `ipa` metadata of the language's dictionaries that
/// the pronunciation role selects, in dictionary order.
fn add_transcriptions(
    connection: &Connection,
    groups: &mut [TermGroup],
    sources: &SourcePolicy,
    language: Language,
) -> Result<(), String> {
    let mut statement = connection
        .prepare(
            "SELECT m.data FROM term_meta m JOIN dictionaries d ON d.id = m.dictionary
              WHERE m.expression = ?1 AND m.mode = 'ipa' AND d.language = ?2
                AND (?3 IS NULL OR d.id IN (SELECT value FROM json_each(?3)))
              ORDER BY d.position, d.id, m.rowid",
        )
        .map_err(storage_error)?;
    let chosen = sources.pronunciation.sql_ids();
    for group in groups {
        let rows = statement
            .query_map(params![&group.expression, language.code(), chosen], |row| {
                row.get::<_, String>(0)
            })
            .map_err(storage_error)?;
        for data in rows {
            let data = data.map_err(storage_error)?;
            let Ok(data) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            group.add_transcriptions(&data, language);
        }
    }
    Ok(())
}

/// Whether `start`, a start of `query`, ends a word: it does not end in a space, and the query
/// ends with it or goes on with a character that is not a letter, digit, mark, joiner, soft
/// hyphen or an apostrophe before one of those (`looked` in `looked up`, `up` in `up.`,
/// `nonsense` in `nonsense’ he`, but not `look` in `looked` or `cat` in `cat's`).
static COMBINING_MARK: std::sync::LazyLock<regex::Regex> =
    std::sync::LazyLock::new(|| regex::Regex::new(r"^\p{M}$").expect("valid pattern"));

fn ends_word(query: &str, start: &str) -> bool {
    // Combining marks (a virama, a nukta, Arabic short vowels) and joiners belong to their word.
    let word = |character: char| {
        character.is_alphanumeric()
            || matches!(character, '\u{200C}' | '\u{200D}' | '\u{AD}')
            || COMBINING_MARK.is_match(character.encode_utf8(&mut [0; 4]))
    };
    let mut rest = query[start.len()..].chars();
    !start.ends_with(char::is_whitespace)
        && match rest.next() {
            None => true,
            // An apostrophe belongs to the word only before more of it (cat's); before a space or
            // punctuation it is a closing quote (‘nonsense’), and the word ends before it.
            Some('\'' | '\u{2019}') => !rest.next().is_some_and(word),
            Some(next) => !word(next),
        }
}

/// Whether `start`, a start of `query`, ends with an elided word's apostrophe that a letter
/// follows (cos' in cos'è, quand' in quand'ecco), which French, Italian and Portuguese
/// dictionaries list as words of their own.
fn ends_elision(query: &str, start: &str) -> bool {
    start.ends_with(['\'', '\u{2019}'])
        && start.chars().rev().nth(1).is_some_and(char::is_alphabetic)
        && query[start.len()..]
            .chars()
            .next()
            .is_some_and(char::is_alphabetic)
}

/// The shorter start to list first when `text`, the longest matching start, is that start plus a
/// trailing particle and is much rarer than it (see `lookup_longest_start_with_sources`).
fn rare_particle_expression(
    connection: &Connection,
    text: &str,
    groups: &[TermGroup],
) -> Result<Option<String>, String> {
    let Some(particle) = text.chars().last() else {
        return Ok(None);
    };
    let word = &text[..text.len() - particle.len_utf8()];
    if word.is_empty()
        || !TRAILING_PARTICLES.contains(&particle)
        || groups
            .iter()
            .any(|group| group.text == text && group.deinflection.is_some())
        || !groups.iter().any(|group| group.text == word)
    {
        return Ok(None);
    }
    let ranked = connection
        .prepare("SELECT id FROM dictionaries WHERE frequency_mode = 'rank-based'")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get::<_, i64>(0))?
                .collect::<Result<HashSet<_>, _>>()
        })
        .map_err(storage_error)?;
    let best = |start: &str| {
        groups
            .iter()
            .filter(|group| group.text == start)
            .flat_map(|group| &group.frequencies)
            .filter(|frequency| ranked.contains(&frequency.dictionary_id))
            .filter_map(|frequency| frequency_number(&frequency.data))
            .filter(|rank| *rank > 0.0)
            .min_by(f64::total_cmp)
    };
    Ok(match (best(text), best(word)) {
        (_, None) => None,
        (Some(expression), Some(word_rank)) if expression <= word_rank * PARTICLE_RARITY => None,
        _ => Some(word.to_owned()),
    })
}

/// A frequency row's number: the value itself, its `value`, or its `frequency`'s (with or without
/// a reading).
fn frequency_number(data: &Value) -> Option<f64> {
    match data {
        Value::Number(number) => number.as_f64(),
        Value::Object(fields) => fields
            .get("frequency")
            .and_then(frequency_number)
            .or_else(|| fields.get("value").and_then(Value::as_f64)),
        _ => None,
    }
}

/// Appends `start`'s unseen exact groups, those of each of its `variants` that matches exactly in
/// turn, then the entries its form entries name, then its inflected groups, each variant's in
/// candidate order, each group naming `start`; then, in Japanese, applies the stable kana tiers to that start, and leads it with its first
/// ranked group (see `lead_with_ranked_group`) before the caller enforces its limit.
#[allow(clippy::too_many_arguments)]
fn add_start_groups(
    connection: &Connection,
    rules_probe: &mut rusqlite::Statement,
    start: &str,
    variants: &[(String, bool)],
    groups: &mut Vec<TermGroup>,
    sources: &SourcePolicy,
    language: Language,
    limits: GlossaryLimits,
) -> Result<(), String> {
    let first = groups.len();
    let mut add = |found: Vec<TermGroup>, deinflection: Option<&Deinflection>| {
        for mut group in found {
            if groups
                .iter()
                .any(|seen| seen.expression == group.expression && seen.reading == group.reading)
            {
                continue;
            }
            start.clone_into(&mut group.text);
            group.deinflection = deinflection.cloned();
            groups.push(group);
        }
    };
    let forms = variants
        .iter()
        .flat_map(|(variant, _)| language.deinflect(variant))
        .collect::<Vec<_>>();
    let mut lemmas = Vec::new();
    for (variant, _) in variants.iter().filter(|(_, exact)| *exact) {
        let mut found = exact_groups(connection, variant, TermFilter::All, sources, limits)?;
        for term in found.iter().flat_map(|group| &group.terms) {
            if term.is_form_entry() {
                add_form_lemmas(term, &mut lemmas, limits)?;
            }
        }
        drop_form_entries(&mut found);
        add(found, None);
    }
    let mut resolved = false;
    for lemma in &mut lemmas {
        let mut found = exact_groups(connection, &lemma.form, TermFilter::All, sources, limits)?;
        // A form entry may name another form (faite: fait, a form of faire); one more step
        // follows it when it names an inflection. A verb's aspect partner, which Wiktionary
        // lists the same way (стоять: imperfective of постоять), is another verb, not a form.
        let mut further = Vec::new();
        for term in found.iter().flat_map(|group| &group.terms) {
            if term.is_form_entry() {
                add_form_lemmas(term, &mut further, limits)?;
            }
        }
        further.retain(|next| !next.inflections.is_empty() && !is_aspect_partner(next));
        drop_form_entries(&mut found);
        // A rule candidate's own names are translated, where the dictionary's are its own wording.
        if let Some(form) = forms.iter().find(|form| {
            let filter = TermFilter::Classes(language, form.classes & language.dictionary_forms());
            form.text == lemma.form
                && found
                    .iter()
                    .flat_map(|group| &group.terms)
                    .any(|term| filter.keeps(&term.rules, &term.definition_tags))
        }) {
            lemma.inflections = form.inflections.iter().map(|&name| name.into()).collect();
        }
        resolved |= !found.is_empty();
        add(found, Some(lemma));
        for next in further {
            let mut found = exact_groups(connection, &next.form, TermFilter::All, sources, limits)?;
            drop_form_entries(&mut found);
            resolved |= !found.is_empty();
            // At most `MAX_FORM_NAMES` names, the word's own kept before the form's (at least one).
            let inner = MAX_FORM_NAMES
                .saturating_sub(lemma.inflections.len())
                .max(1);
            let mut inflections = next.inflections.into_iter().take(inner).collect::<Vec<_>>();
            let outer = MAX_FORM_NAMES.saturating_sub(inflections.len());
            inflections.extend(lemma.inflections.iter().take(outer).cloned());
            add(
                found,
                Some(&Deinflection {
                    form: next.form,
                    inflections,
                }),
            );
        }
    }
    // Entries that point nowhere still say what they point at.
    if !lemmas.is_empty() && !resolved {
        for (variant, _) in variants.iter().filter(|(_, exact)| *exact) {
            add(
                exact_groups(connection, variant, TermFilter::All, sources, limits)?,
                None,
            );
        }
    }
    for form in forms {
        let classes = form.classes & language.dictionary_forms();
        if classes == 0 {
            continue;
        }
        // A する verb's candidate is also its noun stored without する (勉強して: 勉強する,
        // then 勉強), as JMdict stores する-nouns.
        let noun = (language.is_japanese() && classes & VS != 0)
            .then(|| form.text.strip_suffix("する"))
            .flatten()
            .filter(|stem| !stem.is_empty());
        let filter = TermFilter::Classes(language, classes);
        for (text, filter) in std::iter::once((form.text.as_str(), filter))
            .chain(noun.map(|stem| (stem, TermFilter::SuruNoun)))
        {
            let mut rows = rules_probe
                .query(params![text, sources.definitions.sql_ids()])
                .map_err(storage_error)?;
            let mut matched = false;
            while let Some(row) = rows.next().map_err(storage_error)? {
                let rules: String = row.get(0).map_err(storage_error)?;
                let definition_tags: String = row.get(1).map_err(storage_error)?;
                if filter.keeps(&rules, &definition_tags) {
                    matched = true;
                    break;
                }
            }
            drop(rows);
            if !matched {
                continue;
            }
            let deinflection = Deinflection {
                form: text.to_owned(),
                inflections: form.inflections.iter().map(|&name| name.into()).collect(),
            };
            let mut found = exact_groups(connection, text, filter, sources, limits)?;
            // A candidate a dictionary lists as a form leads on to the word it is a form of
            // (Finnish talossanikin: talossa, a form of talo), never to a verb's aspect partner
            // (делает: делать, imperfective of сделать).
            let mut candidate_lemmas = Vec::new();
            for term in found.iter().flat_map(|group| &group.terms) {
                if term.is_form_entry() {
                    add_form_lemmas(term, &mut candidate_lemmas, limits)?;
                }
            }
            candidate_lemmas.retain(|lemma| !is_aspect_partner(lemma));
            drop_form_entries(&mut found);
            add(found, Some(&deinflection));
            for lemma in candidate_lemmas {
                let mut found =
                    exact_groups(connection, &lemma.form, TermFilter::All, sources, limits)?;
                drop_form_entries(&mut found);
                let mut inflections = lemma.inflections;
                inflections.extend(deinflection.inflections.iter().cloned());
                let deinflection = Deinflection {
                    form: lemma.form,
                    inflections,
                };
                add(found, Some(&deinflection));
            }
        }
    }
    if language.is_japanese() {
        rank_kana_groups(start, groups, first, limits)?;
    } else {
        // A reading with fewer steps comes first, in the order found otherwise: 눈을 is 눈 with
        // -을 before 누다, which 눈다 is a form of.
        groups[first..].sort_by_key(|group| {
            group
                .deinflection
                .as_ref()
                .map_or(0, |deinflection| deinflection.inflections.len())
        });
    }
    lead_with_ranked_group(groups, first);
    Ok(())
}

/// The format's kanji ranges (the unified ideographs and their extensions, and the
/// compatibility ideographs, as in Yomitan's `isCodePointKanji`) as inclusive hex code point
/// pairs, in a file the frontend reads too, so the Dictionary page offers only kanji this lookup
/// accepts.
static KANJI_RANGES: LazyLock<Vec<(u32, u32)>> = LazyLock::new(|| {
    let ranges: Vec<(String, String)> = serde_json::from_str(include_str!(
        "../../../src/features/dictionary/kanjiRanges.json"
    ))
    .expect("the kanji ranges file is a JSON array of hex pairs");
    let code = |hex: &str| u32::from_str_radix(hex, 16).expect("a hex code point");
    ranges
        .iter()
        .map(|(first, last)| (code(first), code(last)))
        .collect()
});

/// The query's one character when it is a kanji: a CJK ideograph in `KANJI_RANGES`.
fn kanji_query(query: &str) -> Option<char> {
    let mut characters = query.chars();
    let character = characters.next()?;
    let code = u32::from(character);
    (characters.next().is_none()
        && KANJI_RANGES
            .iter()
            .any(|&(first, last)| (first..=last).contains(&code)))
    .then_some(character)
}

fn lookup_kanji_with_sources(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
) -> Result<KanjiLookup, String> {
    lookup_kanji_bounded(connection, query, sources, GLOSSARY_LIMITS)
}

/// `lookup_kanji_with_sources`, refusing a row whose meanings are longer than one glossary may be.
fn lookup_kanji_bounded(
    connection: &Connection,
    query: &str,
    sources: &SourcePolicy,
    limits: GlossaryLimits,
) -> Result<KanjiLookup, String> {
    let query = checked_query(query)?;
    let Some(character) = kanji_query(&query) else {
        return Ok(KanjiLookup::default());
    };
    let character = character.to_string();
    let mut statement = connection
        .prepare(
            "SELECT d.id, d.title, k.character, k.onyomi, k.kunyomi, k.tags,
                    length(CAST(k.meanings AS BLOB)), k.stats, k.meanings
               FROM kanji k JOIN dictionaries d ON d.id = k.dictionary
              WHERE k.character = ?1 AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))
              ORDER BY d.position, d.id, k.rowid",
        )
        .map_err(storage_error)?;
    let mut rows = statement
        .query(params![&character, sources.definitions.sql_ids()])
        .map_err(storage_error)?;
    let mut tag_resolver = TagResolver::new(connection)?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next().map_err(storage_error)? {
        let dictionary_id: i64 = row.get(0).map_err(storage_error)?;
        let tags: String = row.get(5).map_err(storage_error)?;
        // A row too large or that does not read back is left out, so the other dictionaries'
        // entries still show.
        if row.get::<_, usize>(6).map_err(storage_error)? > limits.glossary {
            continue;
        }
        let meanings: String = row.get(8).map_err(storage_error)?;
        let (Ok(meanings), Ok(stats)) = (
            serde_json::from_str::<Vec<String>>(&meanings),
            serde_json::from_str::<Value>(&row.get::<_, String>(7).map_err(storage_error)?),
        ) else {
            continue;
        };
        let resolved_tags = tag_resolver.resolve(dictionary_id, [&tags])?;
        // Stat names are whole object keys, never split.
        let stat_tags = tag_resolver.resolve_names(
            dictionary_id,
            stats
                .as_object()
                .into_iter()
                .flat_map(|stats| stats.keys())
                .map(String::as_str),
        )?;
        entries.push(KanjiMatch {
            dictionary_id,
            dictionary_title: row.get(1).map_err(storage_error)?,
            character: row.get(2).map_err(storage_error)?,
            onyomi: row.get(3).map_err(storage_error)?,
            kunyomi: row.get(4).map_err(storage_error)?,
            tags,
            meanings,
            stats,
            resolved_tags,
            stat_tags,
        });
    }
    // Kanji meta rows only carry frequencies (the archive reader refuses other modes).
    let mut statement = connection
        .prepare(
            "SELECT d.id, d.title, m.data, d.frequency_mode FROM kanji_meta m
               JOIN dictionaries d ON d.id = m.dictionary
              WHERE m.character = ?1 AND (?2 IS NULL OR d.id IN (SELECT value FROM json_each(?2)))
              ORDER BY d.position, d.id, m.rowid",
        )
        .map_err(storage_error)?;
    let frequencies = statement
        .query_map(params![&character, sources.frequency.sql_ids()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(storage_error)?
        .filter_map(|result| {
            let (dictionary_id, dictionary_title, data, frequency_mode) = match result {
                Ok(row) => row,
                Err(error) => return Some(Err(storage_error(error))),
            };
            let data = serde_json::from_str(&data).ok()?;
            Some(Ok(FrequencyMatch {
                dictionary_id,
                dictionary_title,
                data,
                frequency_mode,
            }))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(KanjiLookup {
        entries,
        frequencies,
    })
}

/// Looks up tag names in one dictionary's imported tags, taking the first definition in bank order
/// for each name and remembering it for the rest of the lookup.
struct TagResolver<'a> {
    statement: rusqlite::Statement<'a>,
    cache: HashMap<(i64, String), Option<TagDefinition>>,
}

impl<'a> TagResolver<'a> {
    fn new(connection: &'a Connection) -> Result<Self, String> {
        let statement = connection
            .prepare(
                "SELECT category, sort_order, notes, score FROM tags
                  WHERE dictionary = ?1 AND name = ?2
                  ORDER BY rowid LIMIT 1",
            )
            .map_err(storage_error)?;
        Ok(Self {
            statement,
            cache: HashMap::new(),
        })
    }

    /// The space-separated names in `fields`, in order and once each. only U+0020
    /// separates names: Jitendex's names contain no-break spaces (`priority\u{a0}form`).
    fn resolve<'f>(
        &mut self,
        dictionary: i64,
        fields: impl IntoIterator<Item = &'f String>,
    ) -> Result<Vec<TermTag>, String> {
        self.resolve_names(
            dictionary,
            fields.into_iter().flat_map(|field| field.split(' ')),
        )
    }

    /// Each nonempty name in `names`, in order and once each.
    fn resolve_names<'n>(
        &mut self,
        dictionary: i64,
        names: impl IntoIterator<Item = &'n str>,
    ) -> Result<Vec<TermTag>, String> {
        let mut tags: Vec<TermTag> = Vec::new();
        for name in names.into_iter().filter(|name| !name.is_empty()) {
            if tags.iter().any(|tag| tag.name == name) {
                continue;
            }
            let key = (dictionary, name.to_owned());
            let definition = match self.cache.get(&key) {
                Some(definition) => definition.clone(),
                None => {
                    let definition = self
                        .statement
                        .query_row(params![dictionary, name], |row| {
                            Ok(TagDefinition {
                                category: row.get(0)?,
                                order: row.get(1)?,
                                notes: row.get(2)?,
                                score: row.get(3)?,
                            })
                        })
                        .optional()
                        .map_err(storage_error)?;
                    self.cache.insert(key, definition.clone());
                    definition
                }
            };
            tags.push(TermTag {
                name: name.to_owned(),
                definition,
            });
        }
        Ok(tags)
    }
}

/// A pitch row as lookups return it: a nonempty reading and the pitches with a position, each a
/// nonnegative integer or, as the format also allows, a pattern of H and L morae, given as the
/// position its accent falls after (see `pattern_position`). An entry with neither is left out;
/// a row left without any is not shown.
fn pitch_data(mut data: Value) -> Option<Value> {
    let morae = match data.get("reading").and_then(Value::as_str) {
        Some(reading) if !reading.is_empty() => kana_morae(reading),
        _ => return None,
    };
    let pitches = data.get_mut("pitches")?.as_array_mut()?;
    pitches.retain_mut(|pitch| {
        let position = match pitch.get("position") {
            Some(Value::String(pattern)) => pattern_position(pattern, morae),
            Some(position) => position.as_u64(),
            None => None,
        };
        match (position, pitch.as_object_mut()) {
            (Some(position), Some(entry)) => {
                entry.insert("position".into(), position.into());
                true
            }
            _ => false,
        }
    });
    (!pitches.is_empty()).then_some(data)
}

/// The accent position an H/L pattern draws on a reading of `morae` morae (`None` when the reading
/// is not kana): high on the first mora only (atamadaka, 1), or low, then high to a fall after
/// mora k (k). The format gives a pattern per mora of the word (HHLL for four morae), so one high to
/// its end cannot tell heiban from odaka (はな LH: 0 or 2) and has none; it is heiban (0) only when
/// it carries the particle after the word, high (はな LHH). A single mora alone is H (1) or L (0).
/// Other shapes, and a pattern neither as long as the reading nor one mora longer, have none.
fn pattern_position(pattern: &str, morae: Option<usize>) -> Option<u64> {
    let marks: Vec<char> = pattern.chars().collect();
    if marks.is_empty() || marks.iter().any(|&mark| mark != 'H' && mark != 'L') {
        return None;
    }
    if morae.is_some_and(|morae| marks.len() != morae && marks.len() != morae + 1) {
        return None;
    }
    if morae == Some(1) && marks.len() == 1 {
        return Some(u64::from(marks[0] == 'H'));
    }
    let rise = usize::from(marks[0] == 'L');
    let highs = marks[rise..]
        .iter()
        .take_while(|&&mark| mark == 'H')
        .count();
    let lows = &marks[rise + highs..];
    if highs == 0 || (rise == 0 && highs != 1) || lows.iter().any(|&mark| mark != 'L') {
        return None;
    }
    if !lows.is_empty() {
        return Some((rise + highs) as u64);
    }
    morae
        .is_some_and(|morae| marks.len() == morae + 1)
        .then_some(0)
}

/// A kana reading's mora count, as the popup's pitch drawing counts it (`readingMoras`): a small
/// kana joins the one before it. `None` for any other text.
fn kana_morae(reading: &str) -> Option<usize> {
    const JOINING: &str = "ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ";
    let (mut count, mut joined) = (0, false);
    for kana in reading.chars() {
        if !matches!(kana, 'ぁ'..='ゖ' | 'ァ'..='ヺ' | 'ー') {
            return None;
        }
        if JOINING.contains(kana) {
            if count == 0 || joined {
                return None;
            }
            joined = true;
        } else {
            if kana == 'ー' && count == 0 {
                return None;
            }
            count += 1;
            joined = false;
        }
    }
    (count > 0).then_some(count)
}

/// The archives the reader picks to import; `None` when they closed the picker.
#[cfg(desktop)]
async fn pick_archives(
    catalog: &crate::library::CatalogState,
) -> Result<Option<Vec<PickedArchive>>, String> {
    let language = interface_text::language(&catalog.database);
    let selected = crate::file_dialog::AsyncFileDialog::new()
        .set_title(interface_text::text(language, Text::AddDictionaries))
        .add_filter(
            interface_text::text(language, Text::DictionaryArchives),
            &["zip"],
        )
        .pick_files()
        .await;
    Ok(selected.map(|files| {
        files
            .iter()
            .map(|file| PickedArchive::path(file.path().to_path_buf()))
            .collect()
    }))
}

/// On the phone, ZIP documents from the system picker, whose grant lasts for this import.
#[cfg(mobile)]
async fn pick_archives(
    _: &crate::library::CatalogState,
) -> Result<Option<Vec<PickedArchive>>, String> {
    Ok(crate::android::pick_dictionaries()
        .await?
        .map(|documents| documents.into_iter().map(PickedArchive::document).collect()))
}

#[tauri::command]
pub async fn import_dictionaries(
    app: AppHandle,
    store: State<'_, DictionaryStoreState>,
    catalog: State<'_, crate::library::CatalogState>,
    language: Option<Language>,
    operation_id: Option<String>,
) -> Result<DictionaryImportBatch, String> {
    let into = language.unwrap_or_default();
    let mut progress = BatchProgress::for_app(app, operation_id)?;
    progress.phase("picking");
    let Some(picked) = pick_archives(&catalog).await? else {
        return Ok(DictionaryImportBatch {
            canceled: true,
            results: Vec::new(),
        });
    };
    let database = store.database.clone();
    let write_lock = Arc::clone(&store.write_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _importing = hold_writes(&write_lock);
        let mut connection = open_store(&database)?;
        Ok(DictionaryImportBatch {
            canceled: false,
            results: import_picked_with_progress(&mut connection, &picked, into, &mut progress),
        })
    })
    .await
    .map_err(|error| format!("Dictionary import task failed: {error}"))?
}

/// Removes one imported dictionary by its ID. The archive it came from is not involved: Komori
/// keeps no reference to it.
#[tauri::command]
pub async fn remove_dictionary(
    app: AppHandle,
    id: i64,
    store: State<'_, DictionaryStoreState>,
    operation_id: Option<String>,
) -> Result<RemovalBatch<RemovalStatus>, String> {
    let mut progress = BatchProgress::for_app(app, operation_id)?;
    let database = store.database.clone();
    let write_lock = Arc::clone(&store.write_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _removing = hold_writes(&write_lock);
        let batch = remove_at_path(&database, &[id], &mut progress, COMPACTION_MINIMUM_FREE);
        Ok(RemovalBatch {
            results: batch.results[0].status,
            maintenance: batch.maintenance,
        })
    })
    .await
    .map_err(|error| format!("Dictionary removal task failed: {error}"))?
}

/// One requested ID's outcome in a bulk removal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryRemovalResult {
    id: i64,
    status: RemovalStatus,
}

/// Removes several imported dictionaries by their IDs under one lock, each in its own
/// transaction, so a failure keeps the other removals. Returns one result per requested ID, in
/// request order; a repeated ID is reported as not found once it has been removed.
#[tauri::command]
pub async fn remove_dictionaries(
    app: AppHandle,
    ids: Vec<i64>,
    store: State<'_, DictionaryStoreState>,
    operation_id: Option<String>,
) -> Result<RemovalBatch<Vec<DictionaryRemovalResult>>, String> {
    let mut progress = BatchProgress::for_app(app, operation_id)?;
    let database = store.database.clone();
    let write_lock = Arc::clone(&store.write_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _removing = hold_writes(&write_lock);
        Ok(remove_at_path(
            &database,
            &ids,
            &mut progress,
            COMPACTION_MINIMUM_FREE,
        ))
    })
    .await
    .map_err(|error| format!("Dictionary removal task failed: {error}"))?
}

#[cfg(test)]
fn remove_many_from_store(
    connection: &mut Connection,
    ids: &[i64],
) -> Vec<DictionaryRemovalResult> {
    remove_many_with_progress(connection, ids, &mut BatchProgress::silent())
}

fn remove_many_with_progress(
    connection: &mut Connection,
    ids: &[i64],
    progress: &mut BatchProgress,
) -> Vec<DictionaryRemovalResult> {
    progress.start(ids.len());
    ids.iter()
        .map(|&id| {
            let result = DictionaryRemovalResult {
                id,
                status: remove_from_store(connection, id).unwrap_or_else(|error| {
                    if cfg!(debug_assertions) {
                        eprintln!("Komori dictionary removal failed for {id}: {error}");
                    }
                    RemovalStatus::Failed
                }),
            };
            progress.completed_one();
            result
        })
        .collect()
}

fn remove_and_reclaim(
    connection: &mut Connection,
    database: &Path,
    ids: &[i64],
    progress: &mut BatchProgress,
    minimum_free: u64,
) -> RemovalBatch<Vec<DictionaryRemovalResult>> {
    let results = remove_many_with_progress(connection, ids, progress);
    let maintenance = reclaim(
        progress,
        results
            .iter()
            .any(|result| result.status == RemovalStatus::Removed),
        || store_compaction_needed(connection, database, minimum_free),
        || compact_store(connection, database),
    );
    RemovalBatch {
        results,
        maintenance,
    }
}

fn remove_at_path(
    database: &Path,
    ids: &[i64],
    progress: &mut BatchProgress,
    minimum_free: u64,
) -> RemovalBatch<Vec<DictionaryRemovalResult>> {
    match open_store(database) {
        Ok(mut connection) => {
            remove_and_reclaim(&mut connection, database, ids, progress, minimum_free)
        }
        Err(_) => {
            progress.start(ids.len());
            let results = ids
                .iter()
                .map(|&id| {
                    progress.completed_one();
                    DictionaryRemovalResult {
                        id,
                        status: RemovalStatus::Failed,
                    }
                })
                .collect();
            RemovalBatch {
                results,
                maintenance: None,
            }
        }
    }
}

/// Deletes the dictionary and its terms, term meta, kanji, kanji meta, and tags in one
/// transaction, so a failure leaves every row in place. Its title and revision can then be
/// imported again. The owning command reclaims freed pages after the batch finishes.
fn remove_from_store(
    connection: &mut Connection,
    id: i64,
) -> Result<RemovalStatus, rusqlite::Error> {
    let transaction = connection.transaction()?;
    if transaction.execute("DELETE FROM dictionaries WHERE id = ?1", [id])? == 0 {
        return Ok(RemovalStatus::NotFound);
    }
    for table in ["terms", "term_meta", "kanji", "kanji_meta", "tags"] {
        transaction.execute(&format!("DELETE FROM {table} WHERE dictionary = ?1"), [id])?;
    }
    transaction.commit()?;
    Ok(RemovalStatus::Removed)
}

#[cfg(test)]
thread_local! {
    /// The dictionaries a test left out of its lookups' sources (see `set_chosen`).
    static LEFT_OUT: std::cell::RefCell<Vec<i64>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Test-only: leaves a dictionary out of, or back in, every role of the sources the test lookups
/// use (`chosen_sources`), as a reader's popup source choices do.
#[cfg(test)]
fn set_chosen(
    connection: &Connection,
    id: i64,
    chosen: bool,
) -> Result<ChoiceStatus, rusqlite::Error> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM dictionaries WHERE id = ?1)",
        [id],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(ChoiceStatus::NotFound);
    }
    LEFT_OUT.with(|left_out| {
        let mut left_out = left_out.borrow_mut();
        left_out.retain(|other| *other != id);
        if !chosen {
            left_out.push(id);
        }
    });
    Ok(ChoiceStatus::Updated)
}

/// Test-only: every dictionary but those `set_chosen` left out, in every role.
#[cfg(test)]
fn chosen_sources(connection: &Connection) -> SourcePolicy {
    let left_out = LEFT_OUT.with(|left_out| left_out.borrow().clone());
    if left_out.is_empty() {
        return SourcePolicy::default();
    }
    let ids: Vec<i64> = connection
        .prepare("SELECT id FROM dictionaries ORDER BY position, id")
        .and_then(|mut statement| statement.query_map([], |row| row.get(0))?.collect())
        .unwrap();
    let selection = super::sources::SourceSelection::Selected {
        ids: ids
            .into_iter()
            .filter(|id| !left_out.contains(id))
            .collect(),
    };
    SourcePolicy {
        definitions: selection.clone(),
        frequency: selection.clone(),
        pitch: selection.clone(),
        pronunciation: selection,
    }
}

/// Moves one imported dictionary to `position` (zero-based; past the end means last) in the order
/// that the list and lookups follow. Its rows are untouched.
#[tauri::command]
pub async fn move_dictionary(
    id: i64,
    position: u32,
    store: State<'_, DictionaryStoreState>,
) -> Result<MoveStatus, String> {
    let database = store.database.clone();
    let write_lock = Arc::clone(&store.write_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _moving = hold_writes(&write_lock);
        open_store(&database)
            .and_then(|mut connection| {
                move_in_store(&mut connection, id, position as usize).map_err(storage_error)
            })
            .unwrap_or_else(|error| {
                if cfg!(debug_assertions) {
                    eprintln!("Komori dictionary move failed for {id}: {error}");
                }
                MoveStatus::Failed
            })
    })
    .await
    .map_err(|error| format!("Dictionary move task failed: {error}"))
}

/// Renumbers every dictionary's position from 1 in the new order, in one transaction, so a
/// failure keeps the old order.
fn move_in_store(
    connection: &mut Connection,
    id: i64,
    position: usize,
) -> Result<MoveStatus, rusqlite::Error> {
    let transaction = connection.transaction()?;
    let mut order: Vec<i64> = transaction
        .prepare("SELECT id FROM dictionaries ORDER BY position, id")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let Some(current) = order.iter().position(|&candidate| candidate == id) else {
        return Ok(MoveStatus::NotFound);
    };
    order.remove(current);
    order.insert(position.min(order.len()), id);
    let mut statement =
        transaction.prepare("UPDATE dictionaries SET position = ?2 WHERE id = ?1")?;
    for (index, id) in order.iter().enumerate() {
        statement.execute(params![id, index + 1])?;
    }
    drop(statement);
    transaction.commit()?;
    Ok(MoveStatus::Moved)
}

/// Puts the dictionaries with these IDs in `language`, so only its lookups use them. Their rows,
/// order and source choices are untouched. Returns how many it found.
#[tauri::command]
pub async fn set_dictionary_language(
    ids: Vec<i64>,
    language: Language,
    store: State<'_, DictionaryStoreState>,
) -> Result<usize, String> {
    let database = store.database.clone();
    let write_lock = Arc::clone(&store.write_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _writing = hold_writes(&write_lock);
        let connection = open_store(&database)?;
        set_language_in_store(&connection, &ids, language).map_err(storage_error)
    })
    .await
    .map_err(|error| format!("Dictionary language task failed: {error}"))?
}

fn set_language_in_store(
    connection: &Connection,
    ids: &[i64],
    language: Language,
) -> Result<usize, rusqlite::Error> {
    let transaction = connection.unchecked_transaction()?;
    let mut changed = 0;
    {
        let mut current = transaction.prepare("SELECT language FROM dictionaries WHERE id = ?1")?;
        let mut statement =
            transaction.prepare("UPDATE dictionaries SET language = ?2 WHERE id = ?1")?;
        for id in ids {
            let Some(was) = current
                .query_row(params![id], |row| row.get::<_, String>(0))
                .optional()?
            else {
                continue;
            };
            changed += statement.execute(params![id, language.code()])?;
            let turkish = language == Language::Turkish;
            if turkish != (was == Language::Turkish.code()) {
                turkish_readings(&transaction, *id, turkish)?;
            }
        }
    }
    transaction.commit()?;
    Ok(changed)
}

/// The store's size on disk in bytes: the database file and its write-ahead log.
#[tauri::command]
pub async fn get_dictionary_store_size(
    store: State<'_, DictionaryStoreState>,
) -> Result<u64, String> {
    let database = store.database.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store_size(&database).map_err(|_| "The dictionary store size could not be read.".into())
    })
    .await
    .map_err(|error| format!("Dictionary size task failed: {error}"))?
}

fn store_size(database: &Path) -> std::io::Result<u64> {
    let mut wal = database.as_os_str().to_owned();
    wal.push("-wal");
    let wal = match std::fs::metadata(PathBuf::from(wal)) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error),
    };
    Ok(std::fs::metadata(database)?.len() + wal)
}

/// Removals leave free pages that later imports reuse; only a large share is worth a rewrite.
fn store_compaction_needed(connection: &Connection, database: &Path, minimum: u64) -> bool {
    let size = std::fs::metadata(database).map_or(0, |metadata| metadata.len());
    compaction_needed(connection, size, minimum)
}

/// `VACUUM` builds a copy of the database without free pages (in the temporary directory) and, in
/// WAL mode, writes it back through the log, so it needs free disk space of up to about twice the
/// store while it runs. A truncating checkpoint then copies the log into the database file, which
/// shrinks, and empties the log. `VACUUM` keeps every row and, for rows without an integer primary
/// key, their relative order, which lookups follow. A failure leaves the store as it was.
fn compact_store(connection: &Connection, database: &Path) -> Result<CompactionResult, String> {
    let size = |database| store_size(database).map_err(|error| error.to_string());
    let size_before = size(database)?;
    crate::bulk_progress::interruptible(connection, || connection.execute_batch("VACUUM"))
        .map_err(storage_error)?;
    let busy: i64 = connection
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .map_err(storage_error)?;
    if busy != 0 {
        // A reader kept the log from being copied back; a later checkpoint will do it.
        return Err("The compacted dictionary store could not be checkpointed yet.".into());
    }
    Ok(CompactionResult::Compacted {
        size_before,
        size_after: size(database)?,
    })
}

pub(crate) fn open_store(path: &Path) -> Result<Connection, String> {
    let connection = Connection::open(path).map_err(storage_error)?;
    // Read first, so a store from a newer Komori is refused before anything in it changes.
    let version: i64 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(storage_error)?;
    if version > SCHEMA_VERSION {
        return Err(crate::failure::DICTIONARY_NEWER.into());
    }
    // WAL keeps the store readable (the list now, lookups later) while an import writes.
    connection
        .execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA journal_size_limit = 67108864;",
        )
        .map_err(storage_error)?;
    if version < 1 {
        connection
            .execute_batch(
                "BEGIN;
                 CREATE TABLE IF NOT EXISTS dictionaries (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   title TEXT NOT NULL,
                   revision TEXT NOT NULL,
                   format INTEGER NOT NULL,
                   sequenced INTEGER NOT NULL,
                   author TEXT,
                   url TEXT,
                   description TEXT,
                   attribution TEXT,
                   source_language TEXT,
                   target_language TEXT,
                   frequency_mode TEXT,
                   term_count INTEGER NOT NULL DEFAULT 0,
                   term_meta_count INTEGER NOT NULL DEFAULT 0,
                   kanji_count INTEGER NOT NULL DEFAULT 0,
                   kanji_meta_count INTEGER NOT NULL DEFAULT 0,
                   imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                   UNIQUE (title, revision)
                 );
                 CREATE TABLE IF NOT EXISTS terms (
                   dictionary INTEGER NOT NULL,
                   expression TEXT NOT NULL,
                   reading TEXT NOT NULL,
                   definition_tags TEXT NOT NULL,
                   rules TEXT NOT NULL,
                   score REAL NOT NULL,
                   glossary BLOB NOT NULL,
                   sequence INTEGER NOT NULL,
                   term_tags TEXT NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS term_meta (
                   dictionary INTEGER NOT NULL,
                   expression TEXT NOT NULL,
                   mode TEXT NOT NULL,
                   data TEXT NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS kanji (
                   dictionary INTEGER NOT NULL,
                   character TEXT NOT NULL,
                   onyomi TEXT NOT NULL,
                   kunyomi TEXT NOT NULL,
                   tags TEXT NOT NULL,
                   meanings TEXT NOT NULL,
                   stats TEXT NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS kanji_meta (
                   dictionary INTEGER NOT NULL,
                   character TEXT NOT NULL,
                   data TEXT NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS terms_expression ON terms (expression);
                 CREATE INDEX IF NOT EXISTS terms_reading ON terms (reading);
                 CREATE INDEX IF NOT EXISTS term_meta_expression ON term_meta (expression);
                 CREATE INDEX IF NOT EXISTS kanji_character ON kanji (character);
                 CREATE INDEX IF NOT EXISTS kanji_meta_character ON kanji_meta (character);
                 PRAGMA user_version = 1;
                 COMMIT;",
            )
            .map_err(storage_error)?;
    }
    if version < 2 {
        // Dictionaries imported before version 2 keep no tag rows: their archives are not kept.
        connection
            .execute_batch(
                "BEGIN;
                 CREATE TABLE IF NOT EXISTS tags (
                   dictionary INTEGER NOT NULL,
                   name TEXT NOT NULL,
                   category TEXT NOT NULL,
                   sort_order REAL NOT NULL,
                   notes TEXT NOT NULL,
                   score REAL NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS tags_dictionary_name ON tags (dictionary, name);
                 PRAGMA user_version = 2;
                 COMMIT;",
            )
            .map_err(storage_error)?;
    }
    if version < 3 {
        // Removal deletes by dictionary; without these it scans every row of every table.
        // Building them reads an existing store once.
        connection
            .execute_batch(
                "BEGIN;
                 CREATE INDEX IF NOT EXISTS terms_dictionary ON terms (dictionary);
                 CREATE INDEX IF NOT EXISTS term_meta_dictionary ON term_meta (dictionary);
                 CREATE INDEX IF NOT EXISTS kanji_dictionary ON kanji (dictionary);
                 CREATE INDEX IF NOT EXISTS kanji_meta_dictionary ON kanji_meta (dictionary);
                 PRAGMA user_version = 3;
                 COMMIT;",
            )
            .map_err(storage_error)?;
    }
    if version < 4 {
        // Every dictionary already imported stays on.
        connection
            .execute_batch(
                "BEGIN;
                 ALTER TABLE dictionaries ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
                 PRAGMA user_version = 4;
                 COMMIT;",
            )
            .map_err(storage_error)?;
    }
    if version < 5 {
        // Dictionaries already imported keep import order.
        connection
            .execute_batch(
                "BEGIN;
                 ALTER TABLE dictionaries ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
                 UPDATE dictionaries SET position = id;
                 PRAGMA user_version = 5;
                 COMMIT;",
            )
            .map_err(storage_error)?;
    }
    if version < 6 {
        // Empty term-bank placeholders (e.g. TMW) do not supply definitions. Derive
        // eligibility once from stored content; no archive or re-import is required.
        let transaction = connection.unchecked_transaction().map_err(storage_error)?;
        transaction
            .execute_batch(
                "ALTER TABLE dictionaries ADD COLUMN has_definitions INTEGER NOT NULL DEFAULT 0;",
            )
            .map_err(storage_error)?;
        let ids = transaction
            .prepare("SELECT id FROM dictionaries")
            .map_err(storage_error)?
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        for id in ids {
            let has_definitions = stored_has_definitions(&transaction, id)?;
            transaction
                .execute(
                    "UPDATE dictionaries SET has_definitions = ?2 WHERE id = ?1",
                    params![id, has_definitions],
                )
                .map_err(storage_error)?;
        }
        transaction
            .execute_batch("PRAGMA user_version = 6;")
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
    }
    if version < 7 {
        // Retire the global switch without stranding imported sources. Only this
        // legacy flag changes: rows, eligibility, IDs, order and role policies stay.
        let transaction = connection.unchecked_transaction().map_err(storage_error)?;
        transaction
            .execute_batch(
                "UPDATE dictionaries SET enabled = 1 WHERE enabled <> 1; PRAGMA user_version = 7;",
            )
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
    }
    if version < 8 {
        // Listing walked every metadata row of a dictionary without pitch on each call. Derive the
        // frequency and pitch roles once from stored rows; imports record them from then on.
        let transaction = connection.unchecked_transaction().map_err(storage_error)?;
        transaction
            .execute_batch(
                "ALTER TABLE dictionaries ADD COLUMN has_frequency INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE dictionaries ADD COLUMN has_pitch INTEGER NOT NULL DEFAULT 0;
                 UPDATE dictionaries SET
                   has_frequency = EXISTS(SELECT 1 FROM term_meta WHERE dictionary = dictionaries.id AND mode = 'freq')
                     OR EXISTS(SELECT 1 FROM kanji_meta WHERE dictionary = dictionaries.id),
                   has_pitch = EXISTS(SELECT 1 FROM term_meta WHERE dictionary = dictionaries.id AND mode = 'pitch');
                 PRAGMA user_version = 8;",
            )
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
    }
    if version < 9 {
        // Each dictionary belongs to one lookup language: the one its index declared, if Komori
        // has it, and otherwise Japanese, the only language before this.
        let transaction = connection.unchecked_transaction().map_err(storage_error)?;
        transaction
            .execute_batch(
                "ALTER TABLE dictionaries ADD COLUMN language TEXT NOT NULL DEFAULT 'ja';",
            )
            .map_err(storage_error)?;
        let declared = transaction
            .prepare("SELECT id, source_language FROM dictionaries")
            .map_err(storage_error)?
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        for (id, tag) in declared {
            let language = Language::declared(tag.as_deref()).unwrap_or_default();
            transaction
                .execute(
                    "UPDATE dictionaries SET language = ?2 WHERE id = ?1",
                    params![id, language.code()],
                )
                .map_err(storage_error)?;
        }
        transaction
            .execute_batch("PRAGMA user_version = 9;")
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
    }
    if version < 10 {
        // Turkish dictionaries keep the bare spelling of a reading with a circumflex, as imports
        // into Turkish do from now on, and the archive's beside it (version 11).
        let transaction = connection.unchecked_transaction().map_err(storage_error)?;
        add_column(&transaction, "terms", "written_reading", "TEXT")?;
        let turkish = transaction
            .prepare("SELECT id FROM dictionaries WHERE language = 'tr'")
            .map_err(storage_error)?
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        for id in turkish {
            turkish_readings(&transaction, id, true).map_err(storage_error)?;
        }
        transaction
            .execute_batch("PRAGMA user_version = 10;")
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
    }
    if version < 11 {
        // Pronunciation dictionaries get a source role of their own, derived once from stored
        // rows. A Turkish reading keeps the archive's spelling beside its bare one; a version 10
        // store kept none, so a reading that is only its expression's bare spelling had the
        // expression, as moving out of Turkish then assumed.
        let transaction = connection.unchecked_transaction().map_err(storage_error)?;
        add_column(
            &transaction,
            "dictionaries",
            "has_pronunciation",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        add_column(&transaction, "terms", "written_reading", "TEXT")?;
        transaction
            .execute_batch(
                "UPDATE dictionaries SET has_pronunciation =
                   EXISTS(SELECT 1 FROM term_meta WHERE dictionary = dictionaries.id AND mode = 'ipa');",
            )
            .map_err(storage_error)?;
        if version == 10 {
            let bare = sql_without_circumflex("expression");
            transaction
                .execute_batch(&format!(
                    "UPDATE terms SET written_reading = expression
                      WHERE written_reading IS NULL AND reading <> expression AND reading = {bare}
                        AND dictionary IN (SELECT id FROM dictionaries WHERE language = 'tr');"
                ))
                .map_err(storage_error)?;
        }
        transaction
            .execute_batch("PRAGMA user_version = 11;")
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
    }
    Ok(connection)
}

/// `column` with â, î and û (and their capitals) as a, i and u, in SQL, as
/// `without_turkish_circumflex` spells it.
fn sql_without_circumflex(column: &str) -> String {
    format!(
        "replace(replace(replace(replace(replace(replace({column}, 'â', 'a'), 'î', 'i'), 'û', 'u'),
                 'Â', 'A'), 'Î', 'I'), 'Û', 'U')"
    )
}

/// Into Turkish, a dictionary's readings with a circumflex take their bare spelling (daimî:
/// daimi), which Turkish lookups match, and keep the one they had as `written_reading`; out of it,
/// each such reading is the one it had again.
fn turkish_readings(
    transaction: &Transaction<'_>,
    dictionary: i64,
    turkish: bool,
) -> Result<usize, rusqlite::Error> {
    let sql = if turkish {
        let bare = sql_without_circumflex("reading");
        format!(
            "UPDATE terms SET written_reading = coalesce(written_reading, reading), reading = {bare}
              WHERE dictionary = ?1 AND reading <> {bare}"
        )
    } else {
        "UPDATE terms SET reading = written_reading, written_reading = NULL
          WHERE dictionary = ?1 AND written_reading IS NOT NULL"
            .to_owned()
    };
    transaction.execute(&sql, params![dictionary])
}

/// Adds `column` to `table` unless it is there (a store rolled back to an earlier version by hand
/// keeps it).
fn add_column(
    transaction: &Transaction<'_>,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    let present = transaction
        .prepare(&format!(
            "SELECT 1 FROM pragma_table_info('{table}') WHERE name = ?1"
        ))
        .and_then(|mut statement| statement.exists([column]))
        .map_err(storage_error)?;
    if !present {
        transaction
            .execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN {column} {definition};"
            ))
            .map_err(storage_error)?;
    }
    Ok(())
}

/// Whether a term row has anything to show. A glossary longer than `MAX_GLOSSARY_BYTES` is not
/// an empty list and is not parsed.
fn has_term_content(glossary: &str, rules: &str, definition_tags: &str, term_tags: &str) -> bool {
    !rules.trim().is_empty()
        || !definition_tags.trim().is_empty()
        || !term_tags.trim().is_empty()
        || glossary.len() > MAX_GLOSSARY_BYTES
        || !serde_json::from_str::<Vec<Value>>(glossary).is_ok_and(|items| items.is_empty())
}

fn stored_has_definitions(connection: &Connection, id: i64) -> Result<bool, String> {
    if connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM kanji WHERE dictionary = ?1)",
            [id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(storage_error)?
    {
        return Ok(true);
    }
    let mut statement = connection
        .prepare(
            "SELECT glossary, rules, definition_tags, term_tags FROM terms WHERE dictionary = ?1",
        )
        .map_err(storage_error)?;
    let mut rows = statement.query([id]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let compressed: Vec<u8> = row.get(0).map_err(storage_error)?;
        let Some(glossary) = inflate_glossary(&compressed, MAX_GLOSSARY_BYTES)? else {
            return Ok(true);
        };
        if has_term_content(
            &glossary,
            &row.get::<_, String>(1).map_err(storage_error)?,
            &row.get::<_, String>(2).map_err(storage_error)?,
            &row.get::<_, String>(3).map_err(storage_error)?,
        ) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn list_from_store(connection: &Connection) -> Result<Vec<DictionarySummary>, String> {
    let mut statement = connection
        .prepare(
            "SELECT id, title, revision, enabled, term_count, term_meta_count, kanji_count,
                    kanji_meta_count, has_frequency, has_pitch, has_definitions, language,
                    has_pronunciation
               FROM dictionaries ORDER BY position, id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok(DictionarySummary {
                id: row.get(0)?,
                title: row.get(1)?,
                revision: row.get(2)?,
                enabled: row.get(3)?,
                term_count: row.get(4)?,
                term_meta_count: row.get(5)?,
                kanji_count: row.get(6)?,
                kanji_meta_count: row.get(7)?,
                has_frequency: row.get(8)?,
                has_pitch: row.get(9)?,
                has_definitions: row.get(10)?,
                language: Language::from_code(&row.get::<_, String>(11)?).unwrap_or_default(),
                has_pronunciation: row.get(12)?,
            })
        })
        .map_err(storage_error)?;
    rows.collect::<Result<_, _>>().map_err(storage_error)
}

#[cfg(test)]
fn import_paths(connection: &mut Connection, paths: &[PathBuf]) -> Vec<DictionaryImportResult> {
    import_paths_with_progress(
        connection,
        paths,
        Language::Japanese,
        &mut BatchProgress::silent(),
    )
}

/// An archive picked for import: its file name, and how to open it.
struct PickedArchive {
    file_name: String,
    open: Box<dyn Fn() -> Result<DictionaryArchive, DictionaryArchiveError> + Send>,
}

impl PickedArchive {
    #[cfg(any(desktop, test))]
    fn path(path: PathBuf) -> Self {
        Self {
            file_name: path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Selected file".into()),
            open: Box::new(move || DictionaryArchive::open(&path)),
        }
    }

    /// A document the phone's picker granted, read once through that grant.
    #[cfg(mobile)]
    fn document(document: crate::android::Document) -> Self {
        Self {
            file_name: document.name,
            open: Box::new(move || {
                crate::android::open_document(&document.uri)
                    .map_err(|_| DictionaryArchiveError::Unreadable)
                    .and_then(DictionaryArchive::read)
            }),
        }
    }
}

/// Imports each archive into `language`, unless its index declares another language Komori has.
#[cfg(test)]
fn import_paths_with_progress(
    connection: &mut Connection,
    paths: &[PathBuf],
    language: Language,
    progress: &mut BatchProgress,
) -> Vec<DictionaryImportResult> {
    let picked: Vec<PickedArchive> = paths.iter().cloned().map(PickedArchive::path).collect();
    import_picked_with_progress(connection, &picked, language, progress)
}

fn import_picked_with_progress(
    connection: &mut Connection,
    picked: &[PickedArchive],
    language: Language,
    progress: &mut BatchProgress,
) -> Vec<DictionaryImportResult> {
    progress.start(picked.len());
    let mut results = Vec::with_capacity(picked.len());
    for archive in picked {
        // Asked to stop: the archives imported so far stay, and the rest are not read.
        if progress.stopped() {
            break;
        }
        let (status, title) = import_archive_into(connection, (archive.open)(), language);
        results.push(DictionaryImportResult {
            file_name: archive.file_name.clone(),
            status,
            title,
        });
        progress.completed_one();
    }
    results
}

enum ImportError {
    Archive(DictionaryArchiveError),
    Storage(rusqlite::Error),
}

impl From<DictionaryArchiveError> for ImportError {
    fn from(error: DictionaryArchiveError) -> Self {
        Self::Archive(error)
    }
}

impl From<rusqlite::Error> for ImportError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Storage(error)
    }
}

/// Imports one archive into Japanese, unless its index declares another language Komori has.
pub(super) fn import_one(
    connection: &mut Connection,
    path: &Path,
) -> (ImportStatus, Option<String>) {
    import_archive_into(
        connection,
        DictionaryArchive::open(path),
        Language::Japanese,
    )
}

#[cfg(test)]
fn import_one_into(
    connection: &mut Connection,
    path: &Path,
    language: Language,
) -> (ImportStatus, Option<String>) {
    import_archive_into(connection, DictionaryArchive::open(path), language)
}

/// Imports one archive into `language`, unless its index declares another language Komori has.
fn import_archive_into(
    connection: &mut Connection,
    archive: Result<DictionaryArchive, DictionaryArchiveError>,
    language: Language,
) -> (ImportStatus, Option<String>) {
    let mut archive = match archive {
        Ok(archive) => archive,
        Err(error) => return (archive_status(&error), None),
    };
    let title = archive.index().title.clone();
    let result = connection
        .transaction()
        .map_err(ImportError::from)
        .and_then(|transaction| {
            let status = write_dictionary(&transaction, &mut archive, language)?;
            transaction.commit()?;
            Ok(status)
        });
    // Dropping an uncommitted transaction rolls it back, so a failure leaves no rows.
    let status = match result {
        Ok(status) => status,
        Err(ImportError::Archive(error)) => {
            // cfg! keeps the error used in release builds without logging there.
            if cfg!(debug_assertions) {
                eprintln!("Komori dictionary import refused {title:?}: {error}");
            }
            archive_status(&error)
        }
        Err(ImportError::Storage(error)) => {
            if cfg!(debug_assertions) {
                eprintln!("Komori dictionary import failed for {title:?}: {error}");
            }
            ImportStatus::Failed
        }
    };
    (status, Some(title))
}

fn archive_status(error: &DictionaryArchiveError) -> ImportStatus {
    match error {
        DictionaryArchiveError::Unreadable | DictionaryArchiveError::UnreadableEntry { .. } => {
            ImportStatus::Unreadable
        }
        DictionaryArchiveError::NotArchive
        | DictionaryArchiveError::MissingIndex
        | DictionaryArchiveError::InvalidIndex
        | DictionaryArchiveError::UnsupportedFormat(_)
        | DictionaryArchiveError::InvalidBank { .. } => ImportStatus::Invalid,
        DictionaryArchiveError::EntryTooLarge { .. } | DictionaryArchiveError::TooLarge => {
            ImportStatus::TooLarge
        }
    }
}

/// Writes the whole archive inside `transaction`, reading and checking one bank before writing
/// it, so at most one bank is in memory.
fn write_dictionary(
    transaction: &Transaction<'_>,
    archive: &mut DictionaryArchive,
    language: Language,
) -> Result<ImportStatus, ImportError> {
    let index = archive.index();
    let exists: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM dictionaries WHERE title = ?1 AND revision = ?2)",
        params![index.title, index.revision],
        |row| row.get(0),
    )?;
    if exists {
        return Ok(ImportStatus::AlreadyImported);
    }
    let language = Language::declared(index.source_language.as_deref()).unwrap_or(language);
    // A new dictionary goes last in the reader's order.
    transaction.execute(
        "INSERT INTO dictionaries (title, revision, format, sequenced, author, url, description,
             attribution, source_language, target_language, frequency_mode, language, position)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                 (SELECT COALESCE(MAX(position), 0) + 1 FROM dictionaries))",
        params![
            index.title,
            index.revision,
            index.format,
            index.sequenced,
            index.author,
            index.url,
            index.description,
            index.attribution,
            index.source_language,
            index.target_language,
            index.frequency_mode.map(|mode| mode.as_str()),
            language.code(),
        ],
    )?;
    let dictionary = transaction.last_insert_rowid();
    let mut counts = [0usize; 4];
    let mut has_definitions = false;

    let mut statement = transaction.prepare(
        "INSERT INTO terms (dictionary, expression, reading, definition_tags, rules, score,
             glossary, sequence, term_tags, written_reading)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )?;
    for bank in 0..archive.bank_count(BankKind::Term) {
        let terms = archive.read_term_bank(bank)?;
        let glossaries = deflate_glossaries(&terms);
        for (term, glossary) in terms.iter().zip(&glossaries) {
            if !has_definitions {
                has_definitions = has_term_content(
                    term.glossary.get(),
                    &term.rules,
                    &term.definition_tags,
                    &term.term_tags,
                );
            }
            // A Turkish reading is stored bare for lookups, keeping the archive's own spelling
            // for a move to another language.
            let (reading, written) = if language == Language::Turkish {
                match without_turkish_circumflex(&term.reading) {
                    Some(bare) => (bare, Some(term.reading.as_str())),
                    None => (term.reading.clone(), None),
                }
            } else {
                (
                    without_arabic_marks(&term.reading).unwrap_or_else(|| term.reading.clone()),
                    None,
                )
            };
            statement.execute(params![
                dictionary,
                term.expression,
                reading,
                term.definition_tags,
                term.rules,
                term.score,
                glossary,
                term.sequence,
                term.term_tags,
                written,
            ])?;
        }
        counts[0] += terms.len();
    }

    let (mut has_frequency, mut has_pitch, mut has_pronunciation) = (false, false, false);
    let mut statement = transaction.prepare(
        "INSERT INTO term_meta (dictionary, expression, mode, data) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for bank in 0..archive.bank_count(BankKind::TermMeta) {
        let meta = archive.read_term_meta_bank(bank)?;
        for entry in &meta {
            has_frequency |= entry.mode == TermMetaMode::Frequency;
            has_pitch |= entry.mode == TermMetaMode::Pitch;
            has_pronunciation |= entry.mode == TermMetaMode::Ipa;
            statement.execute(params![
                dictionary,
                entry.expression,
                entry.mode.as_str(),
                entry.data.get()
            ])?;
        }
        counts[1] += meta.len();
    }

    let mut statement = transaction.prepare(
        "INSERT INTO kanji (dictionary, character, onyomi, kunyomi, tags, meanings, stats)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )?;
    for bank in 0..archive.bank_count(BankKind::Kanji) {
        let kanji = archive.read_kanji_bank(bank)?;
        for entry in &kanji {
            let meanings = serde_json::to_string(&entry.meanings)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
            statement.execute(params![
                dictionary,
                entry.character,
                entry.onyomi,
                entry.kunyomi,
                entry.tags,
                meanings,
                entry.stats.get(),
            ])?;
        }
        counts[2] += kanji.len();
    }

    let mut statement = transaction
        .prepare("INSERT INTO kanji_meta (dictionary, character, data) VALUES (?1, ?2, ?3)")?;
    for bank in 0..archive.bank_count(BankKind::KanjiMeta) {
        let meta = archive.read_kanji_meta_bank(bank)?;
        for entry in &meta {
            statement.execute(params![dictionary, entry.character, entry.data.get()])?;
        }
        counts[3] += meta.len();
    }

    let mut statement = transaction.prepare(
        "INSERT INTO tags (dictionary, name, category, sort_order, notes, score)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for bank in 0..archive.bank_count(BankKind::Tag) {
        for tag in archive.read_tag_bank(bank)? {
            statement.execute(params![
                dictionary,
                tag.name,
                tag.category,
                tag.order,
                tag.notes,
                tag.score,
            ])?;
        }
    }
    for tag in &archive.index().tag_meta {
        statement.execute(params![
            dictionary,
            tag.name,
            tag.category,
            tag.order,
            tag.notes,
            tag.score,
        ])?;
    }

    transaction.execute(
        "UPDATE dictionaries
            SET term_count = ?2, term_meta_count = ?3, kanji_count = ?4, kanji_meta_count = ?5, has_definitions = ?6,
                has_frequency = ?7, has_pitch = ?8, has_pronunciation = ?9
          WHERE id = ?1",
        params![
            dictionary,
            counts[0],
            counts[1],
            counts[2],
            counts[3],
            has_definitions || counts[2] > 0,
            has_frequency || counts[3] > 0,
            has_pitch,
            has_pronunciation
        ],
    )?;
    Ok(ImportStatus::Imported)
}

/// Deflates a bank's glossaries at the default level, spread over the available cores:
/// compression dominates import time, and each glossary is compressed on its own.
fn deflate_glossaries(terms: &[TermEntry]) -> Vec<Vec<u8>> {
    let threads = std::thread::available_parallelism().map_or(1, |count| count.get());
    let chunk_size = terms.len().div_ceil(threads).max(1);
    std::thread::scope(|scope| {
        let workers: Vec<_> = terms
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|term| deflate(term.glossary.get().as_bytes()))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| {
                worker
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
            })
            .collect()
    })
}

fn deflate(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    // Writing into a Vec cannot fail.
    let _ = encoder.write_all(bytes);
    encoder.finish().unwrap_or_default()
}

fn storage_error(error: rusqlite::Error) -> String {
    format!("Dictionary storage error: {error}")
}

#[cfg(test)]
fn lookup_longest_start_from_store(
    connection: &Connection,
    query: &str,
) -> Result<TermLookup, String> {
    lookup_longest_start_with_sources(connection, query, &chosen_sources(connection))
}
#[cfg(test)]
fn lookup_kanji_from_store(connection: &Connection, query: &str) -> Result<KanjiLookup, String> {
    lookup_kanji_with_sources(connection, query, &chosen_sources(connection))
}

#[cfg(test)]
fn lookup_filtered_from_store(
    connection: &Connection,
    query: &str,
    filter: TermFilter,
) -> Result<Vec<TermGroup>, String> {
    lookup_filtered_with_sources(connection, query, filter, &chosen_sources(connection))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictionary::archive::tests::{fixture_entries, write_archive, INDEX};
    use flate2::read::DeflateDecoder;
    use sha2::{Digest, Sha256};
    use std::{io::Read, time::Instant};
    use tempfile::tempdir;

    #[test]
    fn a_start_ends_a_word_only_before_a_letter_free_boundary() {
        assert!(ends_word("cat sat", "cat"));
        assert!(!ends_word("cats", "cat"));
        // A virama, an Arabic short vowel or a joiner still belongs to the word before it.
        assert!(!ends_word("नमस्ते", "नमस"));
        assert!(!ends_word("كِتَاب", "ك"));
        assert!(!ends_word("می\u{200C}روم", "می"));
        assert!(ends_word("كتاب جديد", "كتاب"));
    }

    #[test]
    fn bulk_progress_counts_refused_imports_and_automatically_reclaims_partial_removals() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let mut connection = open_store(&database).unwrap();
        let large = large_dictionary(directory.path());
        let kept = second_dictionary(directory.path());
        let invalid = directory.path().join("invalid.zip");
        std::fs::write(&invalid, "invalid").unwrap();
        let (mut progress, events) = crate::bulk_progress::recording();
        let results = import_paths_with_progress(
            &mut connection,
            &[large.clone(), invalid, large, kept],
            Language::Japanese,
            &mut progress,
        );
        assert_eq!(
            results.iter().map(|item| item.status).collect::<Vec<_>>(),
            [
                ImportStatus::Imported,
                ImportStatus::Invalid,
                ImportStatus::AlreadyImported,
                ImportStatus::Imported
            ]
        );
        assert_eq!(
            events
                .lock()
                .unwrap()
                .iter()
                .map(|event| (event.completed, event.total))
                .collect::<Vec<_>>(),
            [
                (0, Some(4)),
                (1, Some(4)),
                (2, Some(4)),
                (3, Some(4)),
                (4, Some(4))
            ]
        );
        move_in_store(&mut connection, 2, 0).unwrap();
        let lookup = lookup_from_store(&connection, "読む").unwrap();
        let states = stored_states(&connection);
        connection.execute_batch("CREATE TRIGGER refuse BEFORE DELETE ON tags WHEN OLD.dictionary = 2 BEGIN SELECT RAISE(ABORT, 'refused'); END;").unwrap();
        let (mut progress, events) = crate::bulk_progress::recording();
        let batch =
            remove_and_reclaim(&mut connection, &database, &[1, 2, 99, 1], &mut progress, 0);
        assert_eq!(
            batch.results,
            [
                removal(1, RemovalStatus::Removed),
                removal(2, RemovalStatus::Failed),
                removal(99, RemovalStatus::NotFound),
                removal(1, RemovalStatus::NotFound)
            ]
        );
        let Some(CompactionResult::Compacted {
            size_before,
            size_after,
        }) = batch.maintenance
        else {
            panic!("automatic reclamation failed")
        };
        assert!(size_after < size_before);
        assert_eq!(pragma(&connection, "freelist_count"), 0);
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), lookup);
        assert_eq!(
            stored_states(&connection),
            states
                .into_iter()
                .filter(|row| row.0 != 1)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            events
                .lock()
                .unwrap()
                .iter()
                .map(|event| event.completed)
                .collect::<Vec<_>>(),
            [0, 1, 2, 3, 4, 4]
        );
        drop(connection);
        assert_eq!(
            lookup_from_store(&open_store(&database).unwrap(), "読む").unwrap(),
            lookup
        );
    }

    #[test]
    fn automatic_reclamation_failure_keeps_deletions_and_surviving_lookups() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let mut connection = open_store(&database).unwrap();
        let large = large_dictionary(directory.path());
        let second = second_dictionary(directory.path());
        import_paths(&mut connection, &[large, second]);
        let survivor = only_from(&lookup_from_store(&connection, "読む").unwrap(), 2);
        let reader = open_store(&database).unwrap();
        reader
            .execute_batch("BEGIN; SELECT * FROM dictionaries;")
            .unwrap();
        connection
            .busy_timeout(std::time::Duration::from_millis(10))
            .unwrap();
        let batch = remove_and_reclaim(
            &mut connection,
            &database,
            &[1],
            &mut BatchProgress::silent(),
            0,
        );
        assert_eq!(batch.results, [removal(1, RemovalStatus::Removed)]);
        assert_eq!(batch.maintenance, Some(CompactionResult::Failed));
        assert_eq!(listed_ids(&connection), [2]);
        assert_eq!(
            only_from(&lookup_from_store(&connection, "読む").unwrap(), 2),
            survivor
        );
        drop(reader);
        assert!(matches!(
            compact_store(&connection, &database).unwrap(),
            CompactionResult::Compacted { .. }
        ));
    }

    #[test]
    fn unavailable_store_reports_every_requested_removal_without_maintenance() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        std::fs::write(&database, b"not a database").unwrap();
        let (mut progress, events) = crate::bulk_progress::recording();
        let batch = remove_at_path(&database, &[10, 30], &mut progress, 0);
        assert_eq!(
            batch.results,
            [
                removal(10, RemovalStatus::Failed),
                removal(30, RemovalStatus::Failed)
            ]
        );
        assert_eq!(batch.maintenance, None);
        assert_eq!(
            events
                .lock()
                .unwrap()
                .iter()
                .map(|event| event.completed)
                .collect::<Vec<_>>(),
            [0, 1, 2]
        );
        assert_eq!(std::fs::read(database).unwrap(), b"not a database");
    }

    fn inflate(bytes: &[u8]) -> String {
        let mut text = String::new();
        DeflateDecoder::new(bytes)
            .read_to_string(&mut text)
            .unwrap();
        text
    }

    fn fixture_with(directory: &Path, name: &str, entries: &[(&str, &str)]) -> PathBuf {
        let path = directory.join(name);
        write_archive(&path, entries);
        path
    }

    fn replaced(name: &'static str, contents: &'static str) -> Vec<(&'static str, &'static str)> {
        let mut entries: Vec<_> = fixture_entries()
            .into_iter()
            .filter(|(entry, _)| *entry != name)
            .collect();
        entries.push((name, contents));
        entries
    }

    fn row_counts(connection: &Connection) -> [i64; 6] {
        [
            "dictionaries",
            "terms",
            "term_meta",
            "kanji",
            "kanji_meta",
            "tags",
        ]
        .map(|table| {
            connection
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap()
        })
    }

    fn summary(id: i64, revision: &str) -> DictionarySummary {
        DictionarySummary {
            id,
            title: "Fixture".into(),
            revision: revision.into(),
            enabled: true,
            term_count: 5,
            term_meta_count: 4,
            kanji_count: 1,
            kanji_meta_count: 1,
            has_frequency: true,
            has_pitch: true,
            has_definitions: true,
            has_pronunciation: true,
            language: Language::Japanese,
        }
    }

    #[test]
    fn version_six_restores_disabled_sources_without_changing_data_or_role_choices() {
        use super::super::sources::SourceSelection::{All, None, Selected};
        let directory = tempdir().unwrap();
        let archive = fixture_with(directory.path(), "legacy.zip", &fixture_entries());
        let other = second_dictionary(directory.path());
        let database = directory.path().join(DATABASE_FILE_NAME);
        let hash = Sha256::digest(std::fs::read(&archive).unwrap());
        let mut connection = open_store(&database).unwrap();
        import_paths(&mut connection, &[archive.clone(), other]);
        move_in_store(&mut connection, 2, 0).unwrap();
        let expected = store_contents(&connection);
        // Capture every stored cell, including compressed glossaries and metadata.
        let data = |connection: &Connection| {
            ["terms", "term_meta", "kanji", "kanji_meta", "tags"].map(|table| {
                let mut statement = connection
                    .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
                    .unwrap();
                let columns = statement.column_count();
                statement
                    .query_map([], |row| {
                        Ok((0..columns)
                            .map(|index| format!("{:?}", row.get_ref(index).unwrap()))
                            .collect::<Vec<_>>())
                    })
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap()
            })
        };
        let rows = data(&connection);
        connection
            .execute_batch(
                "UPDATE dictionaries SET enabled = 0;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 6;",
            )
            .unwrap();
        drop(connection);
        let connection = open_store(&database).unwrap();
        assert_eq!(pragma(&connection, "user_version"), SCHEMA_VERSION);
        assert_eq!(store_contents(&connection), expected);
        assert_eq!(data(&connection), rows);
        assert!(list_from_store(&connection)
            .unwrap()
            .iter()
            .all(|source| source.enabled));
        let policy = SourcePolicy {
            definitions: Selected { ids: vec![1, 99] },
            frequency: None,
            pitch: All,
            pronunciation: All,
        };
        let lookup = lookup_longest_start_with_sources(&connection, "読む", &policy).unwrap();
        assert!(lookup.groups[0]
            .terms
            .iter()
            .all(|term| term.dictionary_id == 1));
        assert!(lookup.groups[0].frequencies.is_empty());
        assert!(!lookup.groups[0].pitches.is_empty());
        for selection in [None, Selected { ids: vec![] }, Selected { ids: vec![99] }] {
            let policy = SourcePolicy {
                definitions: selection,
                frequency: All,
                pitch: All,
                pronunciation: All,
            };
            assert!(
                lookup_longest_start_with_sources(&connection, "読む", &policy)
                    .unwrap()
                    .groups
                    .is_empty()
            );
            assert!(lookup_kanji_with_sources(&connection, "本", &policy)
                .unwrap()
                .entries
                .is_empty());
        }
        drop(connection);
        let connection = open_store(&database).unwrap();
        assert_eq!(store_contents(&connection), expected);
        assert_eq!(data(&connection), rows);
        assert_eq!(Sha256::digest(std::fs::read(archive).unwrap()), hash);
    }

    #[test]
    fn source_roles_filter_before_matching_and_survive_dictionary_lifecycle() {
        use super::super::sources::SourceSelection::{All, None, Selected};
        let directory = tempdir().unwrap();
        let first = fixture_with(
            directory.path(),
            "first.zip",
            &replaced(
                "term_bank_10.json",
                r#"[["本語","ほんご","excluded","",0,["excluded long match"],4,""],["読んだ","よんだ","excluded","",0,["excluded exact match"],5,""]]"#,
            ),
        );
        let second = fixture_with(
            directory.path(),
            "second.zip",
            &replaced(
                "index.json",
                r#"{"title":"Second","revision":"1","format":3}"#,
            ),
        );
        let database = directory.path().join("sources.sqlite3");
        let mut connection = open_store(&database).unwrap();
        import_paths(&mut connection, &[first, second.clone()]);
        let selected = |ids: Vec<i64>| Selected { ids };
        let mut policy = SourcePolicy {
            definitions: selected(vec![2]),
            frequency: selected(vec![1]),
            pitch: selected(vec![2]),
            pronunciation: selected(vec![]),
        };
        let lookup = lookup_longest_start_with_sources(&connection, "本語", &policy).unwrap();
        assert_eq!(lookup.text, "本");
        assert!(lookup
            .groups
            .iter()
            .flat_map(|g| &g.terms)
            .all(|t| t.dictionary_id == 2 && !t.definition_tags.contains("excluded")));
        let lookup = lookup_longest_start_with_sources(&connection, "読んだ", &policy).unwrap();
        assert_eq!(lookup.groups[0].expression, "読む");
        assert!(lookup.groups[0].deinflection.is_some());
        assert!(!lookup.groups[0].frequencies.is_empty());
        assert!(lookup.groups[0]
            .frequencies
            .iter()
            .all(|f| f.dictionary_id == 1));
        assert_eq!(lookup.groups[0].pitches[0].dictionary_id, 2);
        let kanji = lookup_kanji_with_sources(&connection, "本", &policy).unwrap();
        assert_eq!(kanji.entries[0].dictionary_id, 2);
        assert_eq!(kanji.frequencies[0].dictionary_id, 1);
        for empty in [None, selected(vec![]), selected(vec![999])] {
            policy.definitions = empty;
            assert!(
                lookup_longest_start_with_sources(&connection, "読んだ", &policy)
                    .unwrap()
                    .groups
                    .is_empty()
            );
            let kanji = lookup_kanji_with_sources(&connection, "本", &policy).unwrap();
            assert!(kanji.entries.is_empty());
            assert_eq!(kanji.frequencies.len(), 1);
        }
        policy.definitions = selected(vec![2]);
        for empty in [None, selected(vec![]), selected(vec![999])] {
            policy.frequency = empty.clone();
            policy.pitch = empty;
            let word = lookup_longest_start_with_sources(&connection, "読む", &policy).unwrap();
            assert!(!word.groups.is_empty());
            assert!(word
                .groups
                .iter()
                .all(|g| g.frequencies.is_empty() && g.pitches.is_empty()));
            assert!(lookup_kanji_with_sources(&connection, "本", &policy)
                .unwrap()
                .frequencies
                .is_empty());
        }
        policy = SourcePolicy::default();
        move_in_store(&mut connection, 2, 0).unwrap();
        let ids = |c: &Connection, p: &SourcePolicy| {
            lookup_longest_start_with_sources(c, "読む", p)
                .unwrap()
                .groups[0]
                .terms
                .iter()
                .map(|t| t.dictionary_id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(&connection, &policy), [2, 1]);
        policy.definitions = selected(vec![1, 2]);
        assert_eq!(ids(&connection, &policy), [2, 1]);
        policy.definitions = selected(vec![1]);
        assert_eq!(ids(&connection, &policy), [1]);
        policy.definitions = selected(vec![1, 2]);
        assert_eq!(ids(&connection, &policy), [2, 1]);
        drop(connection);
        let mut connection = open_store(&database).unwrap();
        assert_eq!(ids(&connection, &policy), [2, 1]);
        remove_from_store(&mut connection, 2).unwrap();
        import_paths(&mut connection, &[second]);
        assert_eq!(ids(&connection, &policy), [1]);
        policy.definitions = All;
        assert_eq!(ids(&connection, &policy), [1, 3]);
    }

    #[test]
    fn kana_ranking_prefers_surface_and_usually_kana_for_plain_and_inflected_text() {
        let directory = tempdir().unwrap();
        let archive = fixture_with(
            directory.path(),
            "kana.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Kana","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[
                ["歯","は","","",100,["tooth"],1,""],
                ["葉","は","","",90,["leaf"],2,""],
                ["は","は","","",0,["particle"],3,""],
                ["等","など","uk","",100,["etc"],4,""],
                ["抔","など","","",200,["rare"],5,""],
                ["など","など","","",0,["etc kana"],6,""],
                ["琴","こと","","",200,["koto"],7,""],
                ["事","こと","","",100,[{"type":"structured-content","content":{"tag":"span","data":{"code":"uk","content":"misc-info"},"content":"kana"}}],8,""],
                ["板","いた","","",200,["board"],9,""],
                ["射る","いる","","v1",100,["shoot"],10,""],
                ["居る","いる","uk","v1",90,["exist"],11,""],
                ["いる","いる","","v1",0,["exist kana"],12,""],
                ["為る","する","uk","vs",0,["do"],13,""],
                ["下","した","","",200,["below"],14,""],
                ["する","する","","vs",0,["do kana"],15,""]
            ]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_paths(&mut connection, &[archive]);
        let expressions = |query: &str, limit| {
            lookup_longest_start_limited(&connection, query, &SourcePolicy::default(), limit)
                .unwrap()
                .groups
                .into_iter()
                .map(|g| g.expression)
                .collect::<Vec<_>>()
        };
        assert_eq!(expressions("は", None), ["は", "歯", "葉"]);
        assert_eq!(expressions("など", None), ["など", "等", "抔"]);
        assert_eq!(expressions("こと", None), ["事", "琴"]);
        assert_eq!(expressions("いる", None), ["いる", "居る", "射る"]);
        assert_eq!(expressions("いた", None), ["いる", "居る", "板", "射る"]);
        assert_eq!(expressions("した", None), ["する", "為る", "下"]);
        assert_eq!(expressions("は", Some(1)), ["は"]);
        assert_eq!(expressions("いたよ", Some(1)), ["いる"]);
        assert_eq!(expressions("歯", None), ["歯"]);
        assert_eq!(expressions("射た", None), ["射る"]);
        assert_eq!(expressions("居た", None), ["居る"]);
        assert!(lookup_longest_start_limited(
            &connection,
            "いた",
            &SourcePolicy::default(),
            Some(1)
        )
        .unwrap()
        .groups[0]
            .deinflection
            .is_some());
        // A mention of uk/kana in prose is not a sense marker.
        assert!(!kana_marker(&serde_json::json!([
            "uk: word usually written using kana alone"
        ])));
    }

    /// A glossary is parsed for the kana marker only when its text could hold it, and every text
    /// that does hold it passes, escaped or not; most glossaries are never parsed.
    #[test]
    fn only_a_glossary_that_could_hold_the_kana_marker_is_parsed() {
        let marked = [
            r#"[{"type":"structured-content","content":{"tag":"span","data":{"code":"uk","content":"misc-info"},"content":"kana"}}]"#,
            r#"[{"type":"structured-content","content":{"tag":"span","data":{"code":"\u0075k","content":"misc\u002dinfo"},"content":"kana"}}]"#,
        ];
        for text in marked {
            assert!(kana_marker(&serde_json::from_str(text).unwrap()), "{text}");
            assert!(may_hold_kana_marker(text), "{text}");
        }
        for text in [
            r#"["tooth"]"#,
            r#"[{"type":"structured-content","content":{"tag":"span","data":{"code":"uk"},"content":"kana"}}]"#,
        ] {
            assert!(!may_hold_kana_marker(text), "{text}");
        }
    }

    /// With rank-based frequencies, a kana query lists the most frequent word first, even one
    /// written in kanji before a rarer kana-written entry; occurrence counts never rank, and
    /// groups without a rank keep their tiers after the ranked ones.
    #[test]
    fn kana_ranking_lists_the_most_frequent_word_first() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["よむ","よむ","","",0,["to count (dialect)"],1,""],
                        ["余無","よむ","","",0,["unranked"],2,""],
                        ["詠む","よむ","","v5",0,["to compose"],3,""],
                        ["読む","よむ","","v5",0,["to read"],4,""]]"#,
                ),
            ],
        );
        let ranks = fixture_with(
            directory.path(),
            "ranks.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Ranks","revision":"1","format":3,"frequencyMode":"rank-based"}"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",{"reading":"よむ","frequency":{"value":312}}],
                        ["詠む","freq",9800],
                        ["よむ","freq",21000]]"#,
                ),
            ],
        );
        let counts = fixture_with(
            directory.path(),
            "counts.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Counts","revision":"1","format":3}"#,
                ),
                ("term_meta_bank_1.json", r#"[["余無","freq",1]]"#),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&words, &ranks, &counts] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let expressions = |groups: Vec<TermGroup>| {
            groups
                .into_iter()
                .map(|group| group.expression)
                .collect::<Vec<_>>()
        };
        let expected = ["読む", "詠む", "よむ", "余無"];
        assert_eq!(
            expressions(lookup_from_store(&connection, "よむ").unwrap()),
            expected
        );
        assert_eq!(
            expressions(
                lookup_longest_start_with_sources(&connection, "よむ", &SourcePolicy::default())
                    .unwrap()
                    .groups
            ),
            expected
        );
    }

    /// Small budgets stand in for the real ones. A group of 1,000 rows is refused whole, never
    /// cut or reordered, and a group the result limit drops costs nothing.
    #[test]
    fn lookups_read_only_the_returned_glossaries_within_their_budgets() {
        let directory = tempdir().unwrap();
        let rows = std::iter::once(r#"["語","ご","","",100,["word"],1,""]"#.to_string())
            .chain(
                (0..1000)
                    .map(|n| format!(r#"["五","ご","","",{},["sense {n:04}"],{},""]"#, -n, n + 2)),
            )
            .collect::<Vec<_>>()
            .join(",");
        let bank = format!("[{rows}]");
        let archive = fixture_with(
            directory.path(),
            "many.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Many","revision":"1","format":3}"#,
                ),
                ("term_bank_1.json", &bank),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_paths(&mut connection, &[archive]);
        let lookup = |limit, lookup| {
            lookup_longest_start_bounded(
                &connection,
                "ご",
                &SourcePolicy::default(),
                limit,
                GlossaryLimits {
                    glossary: 64,
                    lookup,
                },
            )
        };
        // Each of the 1,000 glossaries reads back as 14 bytes.
        assert_eq!(lookup(None, 10_000).unwrap_err(), LOOKUP_TOO_LARGE);
        let first = lookup(Some(1), 10_000).unwrap();
        assert_eq!(first.groups.len(), 1);
        assert_eq!(
            first.groups[0].terms[0].glossary,
            serde_json::json!(["word"])
        );
        let all = lookup(None, 20_000).unwrap();
        assert_eq!(all.groups[1].expression, "五");
        let senses = all.groups[1]
            .terms
            .iter()
            .map(|term| term.glossary[0].as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            senses,
            (0..1000)
                .map(|n| format!("sense {n:04}"))
                .collect::<Vec<_>>()
        );
        assert!(all
            .groups
            .iter()
            .flat_map(|group| &group.terms)
            .all(|term| term.stored.is_empty()));
    }

    #[test]
    fn an_entry_too_large_or_unreadable_shows_as_such_without_hiding_the_others() {
        let directory = tempdir().unwrap();
        let long = "x".repeat(5_000);
        // Nested deeper than the JSON parser follows (128), as a hostile dictionary may be.
        let nested = format!(
            "{}\"deep\"{}",
            r#"{"tag":"span","content":"#.repeat(130),
            "}".repeat(130)
        );
        let deep = format!(r#"[{{"type":"structured-content","content":{nested}}}]"#);
        let terms = format!(
            r#"[["長","ちょう","","",0,["{long}"],1,""],["深","しん","","",0,{deep},2,""],["短","たん","","",0,["short"],3,""]]"#
        );
        let kanji = format!(
            r#"[["長","チョウ","なが","",["{long}"],{{}}],["深","シン","ふか","",["deep"],{{"deep":{nested}}}],["短","タン","みじか","",["short"],{{}}]]"#
        );
        let meta = format!(
            r#"[["深","freq",{{"value":1,"displayValue":"1","deep":{nested}}}],["深","freq",5]]"#
        );
        let large = fixture_with(
            directory.path(),
            "large.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Large","revision":"1","format":3}"#,
                ),
                ("term_bank_1.json", &terms),
                ("kanji_bank_1.json", &kanji),
                ("term_meta_bank_1.json", &meta),
            ],
        );
        let good = fixture_with(
            directory.path(),
            "good.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Good","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["長","ちょう","","",0,["long"],1,""],["深","しん","","",0,["deep"],2,""]]"#,
                ),
                (
                    "kanji_bank_1.json",
                    r#"[["長","チョウ","なが","",["long"],{}],["深","シン","ふか","",["deep"],{}]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let imported = import_paths(&mut connection, &[large, good]);
        assert!(imported
            .iter()
            .all(|result| result.status == ImportStatus::Imported));
        let limits = GlossaryLimits {
            glossary: 4_096,
            lookup: 1 << 20,
        };
        let sources = SourcePolicy::default();
        for word in ["長", "深"] {
            let lookup =
                lookup_longest_start_bounded(&connection, word, &sources, None, limits).unwrap();
            let terms = &lookup.groups[0].terms;
            // The broken entry says it cannot be shown; the other dictionary's still shows.
            assert_eq!(terms.len(), 2, "{word}");
            assert!(terms[0].unreadable);
            assert_eq!(terms[0].glossary, serde_json::json!([]));
            assert!(!terms[1].unreadable);
            assert_eq!(
                terms[1].glossary,
                serde_json::json!([if word == "長" { "long" } else { "deep" }])
            );
            assert_eq!(
                serde_json::to_value(&terms[0]).unwrap()["unreadable"],
                serde_json::json!(true)
            );
            assert!(serde_json::to_value(&terms[1])
                .unwrap()
                .get("unreadable")
                .is_none());
            // A kanji row too large or unreadable is left out.
            let kanji = lookup_kanji_bounded(&connection, word, &sources, limits).unwrap();
            assert_eq!(kanji.entries.len(), 1, "{word}");
            assert_eq!(kanji.entries[0].dictionary_title, "Good");
        }
        // An unreadable frequency is left out; the readable one stays.
        let deep_word =
            lookup_longest_start_bounded(&connection, "深", &sources, None, limits).unwrap();
        assert_eq!(
            deep_word.groups[0]
                .frequencies
                .iter()
                .map(|item| item.data.clone())
                .collect::<Vec<_>>(),
            [serde_json::json!(5)]
        );
        assert_eq!(
            lookup_longest_start_bounded(&connection, "短", &sources, None, limits)
                .unwrap()
                .groups[0]
                .terms[0]
                .glossary,
            serde_json::json!(["short"])
        );
        assert_eq!(
            lookup_kanji_bounded(&connection, "短", &sources, limits)
                .unwrap()
                .entries[0]
                .meanings,
            ["short"]
        );
        // A limit inside a character is still too large, not unreadable.
        let wide = deflate(format!(r#"["{}"]"#, "あ".repeat(1_400)).as_bytes());
        assert_eq!(inflate_glossary(&wide, 4_095).unwrap(), None);
        // Reading stops one byte past the limit; such a glossary is content, never an empty list.
        let stored = deflate(format!(r#"["{long}"]"#).as_bytes());
        assert_eq!(inflate_glossary(&stored, 4_096).unwrap(), None);
        assert!(inflate_glossary(&stored, 8_192).unwrap().is_some());
        assert!(has_term_content(
            &format!(r#"["{}"]"#, "x".repeat(MAX_GLOSSARY_BYTES)),
            "",
            "",
            ""
        ));
        assert!(!has_term_content("[]", "", "", ""));
    }

    #[test]
    fn empty_term_placeholders_have_only_their_metadata_roles_after_import_and_v5_migration() {
        let directory = tempdir().unwrap();
        let archive = fixture_with(
            directory.path(),
            "empty.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Frequency placeholders","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","","",0,[],1,""],["phantom","phantom","","",0,[],2,""]]"#,
                ),
                ("term_meta_bank_1.json", r#"[["読む","freq",3]]"#),
            ],
        );
        let forms = fixture_with(
            directory.path(),
            "forms.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Forms","revision":"1","format":3}"#,
                ),
                ("term_bank_1.json", r#"[["読む","よむ","","v5",0,[],1,""]]"#),
            ],
        );
        let database = directory.path().join(DATABASE_FILE_NAME);
        let mut connection = open_store(&database).unwrap();
        import_paths(&mut connection, &[archive, forms]);
        let expected = list_from_store(&connection).unwrap();
        assert!(
            !expected[0].has_definitions && expected[0].has_frequency && !expected[0].has_pitch
        );
        assert!(expected[1].has_definitions && !expected[1].has_frequency);
        assert_eq!(expected[0].term_count, 2);
        let lookup =
            lookup_longest_start_with_sources(&connection, "読む", &SourcePolicy::default())
                .unwrap();
        assert_eq!(lookup.groups[0].terms.len(), 1);
        assert_eq!(lookup.groups[0].terms[0].dictionary_id, 2);
        assert_eq!(lookup.groups[0].frequencies[0].dictionary_id, 1);
        assert!(lookup_longest_start_with_sources(
            &connection,
            "phantom",
            &SourcePolicy::default()
        )
        .unwrap()
        .groups
        .is_empty());
        let counts = row_counts(&connection);
        connection
            .execute_batch(
                "ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 5;",
            )
            .unwrap();
        drop(connection);
        let connection = open_store(&database).unwrap();
        assert_eq!(list_from_store(&connection).unwrap(), expected);
        assert_eq!(row_counts(&connection), counts);
        assert_eq!(
            lookup_longest_start_with_sources(&connection, "読む", &SourcePolicy::default())
                .unwrap(),
            lookup
        );
        drop(connection);
        assert_eq!(
            list_from_store(&open_store(&database).unwrap()).unwrap(),
            expected
        );
    }

    #[test]
    fn source_availability_distinguishes_metadata_modes_and_kanji_roles() {
        let directory = tempdir().unwrap();
        let archive = fixture_with(
            directory.path(),
            "freq.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Frequency only","revision":"1","format":3}"#,
                ),
                ("term_meta_bank_1.json", r#"[["読む","freq",1]]"#),
            ],
        );
        let pitch = fixture_with(
            directory.path(),
            "pitch.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Pitch only","revision":"1","format":3}"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","pitch",{"reading":"よむ","pitches":[{"position":0}]}]]"#,
                ),
            ],
        );
        let kanji = fixture_with(
            directory.path(),
            "kanji.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Kanji only","revision":"1","format":3}"#,
                ),
                ("kanji_meta_bank_1.json", r#"[["本","freq",2]]"#),
            ],
        );
        let database = directory.path().join("sources.sqlite3");
        let mut connection = open_store(&database).unwrap();
        import_paths(&mut connection, &[archive, pitch, kanji]);
        let sources = list_from_store(&connection).unwrap();
        assert!(sources[0].has_frequency && !sources[0].has_pitch);
        assert!(!sources[1].has_frequency && sources[1].has_pitch);
        assert!(sources[2].has_frequency && !sources[2].has_pitch);
        assert!(sources
            .iter()
            .all(|s| s.term_count == 0 && s.kanji_count == 0));
        // The roles are stored at import, so listing reads them without walking metadata rows.
        let stored = |connection: &Connection| -> Vec<(bool, bool)> {
            connection
                .prepare("SELECT has_frequency, has_pitch FROM dictionaries ORDER BY id")
                .unwrap()
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        assert_eq!(
            stored(&connection),
            [(true, false), (false, true), (true, false)]
        );
        // A v7 store derives them once from its stored rows.
        let counts = row_counts(&connection);
        connection
            .execute_batch(
                "ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 7;",
            )
            .unwrap();
        drop(connection);
        let connection = open_store(&database).unwrap();
        assert_eq!(pragma(&connection, "user_version"), SCHEMA_VERSION);
        assert_eq!(list_from_store(&connection).unwrap(), sources);
        assert_eq!(row_counts(&connection), counts);
    }

    #[test]
    fn omitted_readings_join_the_first_supplied_reading_without_merging_variants() {
        use super::super::sources::SourceSelection::Selected;
        let directory = tempdir().unwrap();
        let plain = fixture_with(
            directory.path(),
            "plain.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Plain","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[
                ["状態","","n","vs",10,["condition"],1,""],
                ["状態","","n","",1,["state"],2,""],
                ["生","","n","",0,["life or raw"],3,""],
                ["よむ","","","",0,["read"],4,""],
                ["孤独","","n","",0,["alone"],5,""]
            ]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[
                ["状態","freq",{"reading":"じょうたい","frequency":7}],
                ["状態","freq",{"reading":"じゃうたい","frequency":9}],
                ["状態","pitch",{"reading":"じょうたい","pitches":[{"position":0}]}]
            ]"#,
                ),
            ],
        );
        let supplied = fixture_with(
            directory.path(),
            "supplied.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Supplied","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[
                ["状態","じょうたい","n","",10,["situation"],1,""],
                ["状態","じゃうたい","n","",0,["historical reading"],2,""],
                ["生","せい","n","",10,["life"],3,""],
                ["生","なま","n","",0,["raw"],4,""],
                ["よむ","ヨム","","",0,["read with supplied katakana"],5,""]
            ]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_paths(&mut connection, &[plain.clone(), supplied.clone()]);
        let before = store_contents(&connection);
        let archive_hashes =
            [&plain, &supplied].map(|path| Sha256::digest(std::fs::read(path).unwrap()));
        for query in ["状態", "じょうたい"] {
            let groups = lookup_from_store(&connection, query).unwrap();
            assert_eq!(groups.len(), if query == "状態" { 2 } else { 1 });
            assert_eq!(groups[0].reading, "じょうたい");
            assert_eq!(
                groups[0]
                    .terms
                    .iter()
                    .map(|term| (term.dictionary_id, term.score))
                    .collect::<Vec<_>>(),
                vec![(1, 10.0), (1, 1.0), (2, 10.0)]
            );
            assert_eq!(groups[0].frequencies.len(), 1);
            assert_eq!(groups[0].frequencies[0].data["frequency"], 7);
            assert_eq!(groups[0].pitches.len(), 1);
        }
        let historical = lookup_from_store(&connection, "じゃうたい").unwrap();
        assert_eq!(historical.len(), 1);
        assert_eq!(historical[0].terms.len(), 3);
        assert_eq!(historical[0].frequencies[0].data["frequency"], 9);
        assert!(historical[0].pitches.is_empty());
        let homographs = lookup_from_store(&connection, "生").unwrap();
        assert_eq!(
            homographs
                .iter()
                .map(|group| group.reading.as_str())
                .collect::<Vec<_>>(),
            vec!["せい", "なま"]
        );
        assert_eq!(homographs[0].terms.len(), 2);
        assert_eq!(homographs[1].terms.len(), 1);
        assert_eq!(lookup_from_store(&connection, "よむ").unwrap().len(), 2);
        assert_eq!(
            lookup_from_store(&connection, "孤独").unwrap()[0].reading,
            "孤独"
        );
        let plain_only = SourcePolicy {
            definitions: Selected { ids: vec![1] },
            ..Default::default()
        };
        assert_eq!(
            lookup_filtered_with_sources(&connection, "状態", TermFilter::All, &plain_only)
                .unwrap()[0]
                .reading,
            "状態"
        );
        assert!(lookup_filtered_with_sources(
            &connection,
            "じょうたい",
            TermFilter::All,
            &plain_only
        )
        .unwrap()
        .is_empty());
        // The plain `vs` row matches its class by its expression, but by the supplied reading only
        // through a supplied row, which has no class: a rejected word class supplies nothing.
        let by_class = lookup_classes_from_store(&connection, "状態", Some(VS)).unwrap();
        assert_eq!(by_class.len(), 1);
        assert_eq!(
            by_class[0]
                .terms
                .iter()
                .map(|term| (term.dictionary_id, term.rules.as_str()))
                .collect::<Vec<_>>(),
            [(1, "vs")]
        );
        assert!(
            lookup_classes_from_store(&connection, "じょうたい", Some(VS))
                .unwrap()
                .is_empty()
        );
        set_chosen(&connection, 2, false).unwrap();
        assert!(lookup_from_store(&connection, "じょうたい")
            .unwrap()
            .is_empty());
        set_chosen(&connection, 2, true).unwrap();
        assert_eq!(store_contents(&connection), before);
        assert_eq!(
            [&plain, &supplied].map(|path| Sha256::digest(std::fs::read(path).unwrap())),
            archive_hashes
        );
        assert_eq!(
            lookup_longest_start_from_store(&connection, "状態です")
                .unwrap()
                .groups[0]
                .terms
                .len(),
            3
        );
    }

    #[test]
    fn exact_lookup_groups_imported_terms_and_metadata_in_order() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = fixture_with(
            directory.path(),
            "second.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Second","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","rule",99,["second high"],5,"tag"],["読む","よむ","v5","rule",2,["second low"],6,"tag"]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",{"reading":"よむ","frequency":3}],["読む","freq",{"reading":"other","frequency":4}],["読む","pitch",{"reading":"other","pitches":[{"position":2}]}],["読む","pitch",{"reading":"よむ","pitches":[{"position":0}]}]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_one(&mut connection, &first).0,
            ImportStatus::Imported
        );
        assert_eq!(
            import_one(&mut connection, &second).0,
            ImportStatus::Imported
        );

        let by_expression = lookup_from_store(&connection, "読む").unwrap();
        assert_eq!(by_expression.len(), 1);
        let group = &by_expression[0];
        assert_eq!(
            (&group.expression[..], &group.reading[..]),
            ("読む", "よむ")
        );
        assert_eq!(
            group
                .terms
                .iter()
                .map(|term| (term.dictionary_id, term.score))
                .collect::<Vec<_>>(),
            vec![(1, 10.0), (2, 99.0), (2, 2.0)]
        );
        assert_eq!(group.terms[0].glossary, serde_json::json!(["to read"]));
        assert_eq!(group.terms[1].rules, "rule");
        assert_eq!(group.terms[1].term_tags, "tag");
        assert_eq!(
            group
                .frequencies
                .iter()
                .map(|item| item.dictionary_id)
                .collect::<Vec<_>>(),
            vec![1, 1, 2]
        );
        assert_eq!(
            group.frequencies[2].data,
            serde_json::json!({"reading":"よむ","frequency":3})
        );
        assert_eq!(group.pitches.len(), 2);
        assert_eq!(group.pitches[0].dictionary_id, 1);
        assert_eq!(group.pitches[0].dictionary_title, "Fixture");
        assert_eq!(group.pitches[1].dictionary_id, 2);
        assert_eq!(group.pitches[1].dictionary_title, "Second");
        assert_eq!(
            group.pitches[0].data,
            serde_json::json!({"reading":"よむ","pitches":[{"position":1}]})
        );
        assert_eq!(
            serde_json::to_value(group).unwrap()["pitches"],
            serde_json::json!([
                {
                    "dictionaryId": 1,
                    "dictionaryTitle": "Fixture",
                    "data": {"reading":"よむ","pitches":[{"position":1}]}
                },
                {
                    "dictionaryId": 2,
                    "dictionaryTitle": "Second",
                    "data": {"reading":"よむ","pitches":[{"position":0}]}
                }
            ])
        );

        let by_reading = lookup_from_store(&connection, "よむ").unwrap();
        assert_eq!(by_reading.len(), 3);
        assert_eq!(by_reading[0].expression, "よむ");
        assert_eq!(by_reading[1].expression, "読む");
        assert_eq!(by_reading[2].expression, "詠む");
        assert!(by_reading[0].pitches.is_empty());
        assert!(by_reading[2].pitches.is_empty());
        assert_eq!(
            lookup_from_store(&connection, "missing").unwrap(),
            Vec::<TermGroup>::new()
        );
        assert!(lookup_from_store(&connection, &"あ".repeat(MAX_QUERY_CHARS + 1)).is_err());
    }

    #[test]
    fn a_query_without_an_exact_match_looks_up_its_longest_matching_start() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let long_start = "か".repeat(MAX_SCANNED_START_CHARS);
        let too_long_start = "き".repeat(MAX_SCANNED_START_CHARS + 1);
        let scan_terms = format!(
            r#"[["読書","どくしょ","n","",0,["reading"],1,""],
                ["読","よみ","n","",0,["reading (short)"],2,""],
                ["𠮟","しつ","n","",0,["scolding"],3,""],
                ["𠮟る","しかる","v5","v5",0,["to scold"],4,""],
                ["{long_start}","","n","",0,["long"],5,""],
                ["{too_long_start}","","n","",0,["too long"],6,""]]"#
        );
        let scan = fixture_with(
            directory.path(),
            "scan.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Scan","revision":"1","format":3}"#,
                ),
                ("term_bank_1.json", &scan_terms),
                ("term_meta_bank_1.json", r#"[["読書","freq",42]]"#),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["本棚","ほんだな","n","",0,["bookshelf"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&first, &scan, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 3, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let matched = |text: &str| TermLookup {
            text: text.into(),
            groups: lookup_from_store(&connection, text).unwrap(),
        };

        // An exact match returns exactly the exact lookup, by expression or by reading.
        for query in ["読む", "よむ", "本", " 読書 "] {
            let expected = matched(query.trim());
            assert!(!expected.groups.is_empty());
            assert_eq!(lookup(query), expected);
        }
        // A longer query returns its longest matching start, with its metadata.
        let longer = lookup("読書する");
        assert_eq!(longer, matched("読書"));
        assert_eq!(longer.groups.len(), 1);
        assert_eq!(longer.groups[0].frequencies[0].data, serde_json::json!(42));
        assert_eq!(lookup("読むのが好き"), matched("読む"));
        assert_eq!(lookup("よむよむ"), matched("よむ"));
        assert_eq!(lookup("読の"), matched("読"));
        // A start matched only by a left-out dictionary is skipped.
        assert_eq!(lookup("本棚です"), matched("本"));
        // Starts end on character boundaries, supplementary-plane characters included.
        assert_eq!(lookup("𠮟の"), matched("𠮟"));
        assert_eq!(lookup("𠮟るの"), matched("𠮟る"));
        // No start matching returns the query with no groups.
        let none = TermLookup {
            text: "xyz 読".into(),
            groups: Vec::new(),
        };
        assert_eq!(lookup("xyz 読"), none);
        // Starts longer than the bound are not tried; an exact match of any length still is.
        let beyond = format!("{long_start}x");
        assert_eq!(lookup(&beyond), matched(&long_start));
        let beyond_too_long = format!("{too_long_start}x");
        assert_eq!(
            lookup(&beyond_too_long),
            TermLookup {
                text: beyond_too_long.clone(),
                groups: Vec::new(),
            }
        );
        assert_eq!(lookup(&too_long_start), matched(&too_long_start));
        // Existing query bounds apply; an empty query matches nothing.
        assert_eq!(
            lookup("  "),
            TermLookup {
                text: String::new(),
                groups: Vec::new(),
            }
        );
        assert!(
            lookup_longest_start_from_store(&connection, &"あ".repeat(MAX_QUERY_CHARS + 1))
                .is_err()
        );
        assert_eq!(
            serde_json::to_value(lookup("読書する")).unwrap(),
            serde_json::json!({
                "text": "読書",
                "groups": serde_json::to_value(lookup_from_store(&connection, "読書").unwrap()).unwrap(),
            })
        );
        // Turning the dictionary back on makes its longer start the longest match.
        assert_eq!(
            set_chosen(&connection, 3, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            winning_start(lookup_longest_start_from_store(&connection, "本棚です").unwrap()).text,
            "本棚"
        );
    }

    /// `lookup` with only its longest matching start's groups, without the start each names, as
    /// the lookups before shorter starts were listed returned it.
    fn winning_start(mut lookup: TermLookup) -> TermLookup {
        lookup.groups.retain(|group| group.text == lookup.text);
        for group in &mut lookup.groups {
            group.text.clear();
        }
        lookup
    }

    /// `groups` as reached by deinflecting to `form` with `inflections`.
    fn as_form(mut groups: Vec<TermGroup>, form: &str, inflections: &[&str]) -> Vec<TermGroup> {
        for group in &mut groups {
            group.deinflection = Some(Deinflection {
                form: form.into(),
                inflections: inflections.iter().map(|&name| name.into()).collect(),
            });
        }
        groups
    }

    #[test]
    fn an_inflected_query_looks_up_its_dictionary_form() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let inflect = fixture_with(
            directory.path(),
            "inflect.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Inflect","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["高い","たかい","adj-i","adj-i",0,["high"],1,""],
                        ["食べる","たべる","v1","v1 vt",0,["to eat"],2,""],
                        ["来る","くる","vk","vk",0,["to come"],3,""],
                        ["勉強","べんきょう","n","vs",0,["study"],4,""],
                        ["勉強する","べんきょうする","vs","vs",0,["to study"],5,""],
                        ["書く","かく","v1","v1",0,["wrong class"],6,""],
                        ["余務","よむ","n","n",0,["spare duty"],7,""],
                        ["読","よみ","n","",0,["reading (short)"],8,""],
                        ["北","きた","n","",0,["north"],9,""],
                        ["書いた本","","n","",0,["a written book"],10,""],
                        ["𠮟る","しかる","v5","v5",0,["to scold"],11,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["高い","freq",5],["高い","pitch",{"reading":"たかい","pitches":[{"position":2}]}]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["泳ぐ","およぐ","v5","v5",0,["to swim"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&first, &inflect, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 3, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let deinflected = |text: &str, form: &str, classes: u32, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_classes_from_store(&connection, form, Some(classes)).unwrap(),
                form,
                inflections,
            ),
        };
        let nothing = |text: &str| TermLookup {
            text: text.into(),
            groups: Vec::new(),
        };
        use super::super::deinflect::{ADJ_I, V1, V5, VK};

        // Each supported ending reaches its dictionary form, with its metadata.
        let past = lookup("読んだ");
        assert_eq!(past, deinflected("読んだ", "読む", V5, &["past"]));
        assert_eq!(
            past.groups,
            as_form(
                lookup_from_store(&connection, "読む").unwrap(),
                "読む",
                &["past"]
            )
        );
        assert_eq!(past.groups[0].frequencies.len(), 2);
        assert_eq!(past.groups[0].pitches.len(), 1);
        for (query, form, classes, inflections) in [
            ("読みます", "読む", V5, &["polite"][..]),
            ("読みました", "読む", V5, &["polite", "past"]),
            (
                "読みませんでした",
                "読む",
                V5,
                &["polite", "negative", "past"],
            ),
            ("読まない", "読む", V5, &["negative"]),
            ("読まなかった", "読む", V5, &["negative", "past"]),
            ("読んで", "読む", V5, &["-te"]),
            ("食べた", "食べる", V1, &["past"]),
            ("食べない", "食べる", V1, &["negative"]),
            ("食べて", "食べる", V1, &["-te"]),
            ("来ました", "来る", VK, &["polite", "past"]),
            ("こない", "くる", VK, &["negative"]),
            ("高かった", "高い", ADJ_I, &["past"]),
            ("高くない", "高い", ADJ_I, &["negative"]),
            ("高くて", "高い", ADJ_I, &["-te"]),
            ("高くなかった", "高い", ADJ_I, &["negative", "past"]),
            ("𠮟った", "𠮟る", V5, &["past"]),
        ] {
            let result = lookup(query);
            assert_eq!(
                result,
                deinflected(query, form, classes, inflections),
                "{query}"
            );
            assert!(!result.groups.is_empty(), "{query}");
        }
        assert_eq!(
            lookup("高かった").groups[0].frequencies[0].data,
            serde_json::json!(5)
        );
        assert_eq!(lookup("高かった").groups[0].pitches.len(), 1);
        // Only terms whose rules name the form's class match: 余務 (a noun read よむ) is left
        // out, and 書く, stored as v1, is refused for the godan 書いた.
        let reading = lookup("よんだ");
        assert_eq!(reading, deinflected("よんだ", "よむ", V5, &["past"]));
        assert!(reading
            .groups
            .iter()
            .all(|group| group.expression != "余務"));
        assert_eq!(reading.groups.len(), 3);
        assert!(lookup_from_store(&connection, "よむ")
            .unwrap()
            .iter()
            .any(|group| group.expression == "余務"));
        assert_eq!(lookup("書いた"), nothing("書いた"));
        // An exact match is unchanged and comes before a deinflected one of the same length.
        let exact = lookup("読む");
        assert_eq!(
            exact.groups,
            lookup_from_store(&connection, "読む").unwrap()
        );
        assert!(exact
            .groups
            .iter()
            .all(|group| group.deinflection.is_none()));
        let kita = lookup("きた");
        assert_eq!(kita.text, "きた");
        assert_eq!(kita.groups[0].expression, "北");
        assert_eq!(kita.groups[0].deinflection, None);
        assert_eq!(kita.groups[1].expression, "来る");
        assert!(kita.groups[1].deinflection.is_some());
        // The longest start wins, exact or deinflected.
        assert_eq!(
            lookup("読んでみる"),
            deinflected("読んで", "読む", V5, &["-te"])
        );
        assert_eq!(
            lookup("高かったです"),
            deinflected("高かった", "高い", ADJ_I, &["past"])
        );
        let longer_exact = lookup("書いた本です");
        assert_eq!(longer_exact.text, "書いた本");
        assert_eq!(
            longer_exact.groups,
            lookup_from_store(&connection, "書いた本").unwrap()
        );
        // A form matched only by a left-out dictionary is skipped until it is chosen again.
        assert_eq!(lookup("泳いだ"), nothing("泳いだ"));
        // Chains are bounded: six steps are followed, seven are not, so the longest start
        // within six steps matches (here as the adverbial く).
        assert_eq!(
            lookup("高くなくなくなくなくなくない"),
            deinflected(
                "高くなくなくなくなくなくない",
                "高い",
                ADJ_I,
                &["negative"; 6]
            )
        );
        assert_eq!(
            lookup("高くなくなくなくなくなくなくない"),
            deinflected(
                "高くなくなくなくなくなく",
                "高い",
                ADJ_I,
                &[
                    "negative",
                    "negative",
                    "negative",
                    "negative",
                    "negative",
                    "adverbial"
                ]
            )
        );
        assert_eq!(
            serde_json::to_value(lookup("読んだ")).unwrap(),
            serde_json::json!({
                "text": "読んだ",
                "groups": serde_json::to_value(as_form(
                    lookup_from_store(&connection, "読む").unwrap(),
                    "読む",
                    &["past"],
                ))
                .unwrap(),
            })
        );
        assert_eq!(
            set_chosen(&connection, 3, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            winning_start(lookup_longest_start_from_store(&connection, "泳いだ").unwrap()),
            deinflected("泳いだ", "泳ぐ", V5, &["past"])
        );
    }

    #[test]
    fn a_suru_verb_candidate_also_looks_up_its_noun() {
        let directory = tempdir().unwrap();
        let nouns = fixture_with(
            directory.path(),
            "nouns.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Nouns","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["勉強","べんきょう","n vs vt","",0,["study"],1,""],
                        ["研究","けんきゅう","n","vs",0,["research"],2,""],
                        ["研究する","けんきゅうする","vs","vs",0,["to research"],3,""],
                        ["散歩","さんぽ","n vs-s","",0,["walk (no vs)"],4,""],
                        ["する","","vs","vs",0,["to do"],5,""],
                        ["勉強","べんきょう","n","",0,["study (no vs)"],6,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["勉強","freq",11],["勉強","pitch",{"reading":"べんきょう","pitches":[{"position":0}]}]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["勉強","べんきょう","n vs","",0,["study (off)"],1,""],
                        ["料理","りょうり","n vs vt","",0,["cooking"],2,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&nouns, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let as_noun = |text: &str, noun: &str, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_filtered_from_store(&connection, noun, TermFilter::SuruNoun).unwrap(),
                noun,
                inflections,
            ),
        };

        // Each supported ending of a する verb reaches the noun stored without する, as that
        // noun, with its metadata: 勉強 as JMdict stores it, with no rules and vs among its
        // part-of-speech tags.
        for (query, inflections) in [
            ("勉強して", &["-te"][..]),
            ("勉強した", &["past"]),
            ("勉強します", &["polite"]),
            ("勉強しました", &["polite", "past"]),
            ("勉強しません", &["polite", "negative"]),
            ("勉強しませんでした", &["polite", "negative", "past"]),
            ("勉強しましょう", &["polite", "volitional"]),
            ("勉強しまして", &["polite", "-te"]),
            ("勉強しない", &["negative"]),
            ("勉強しなかった", &["negative", "past"]),
            ("べんきょうして", &["-te"]),
        ] {
            let form = if query.starts_with('べ') {
                "べんきょう"
            } else {
                "勉強"
            };
            let result = lookup(query);
            assert_eq!(result, as_noun(query, form, inflections), "{query}");
            assert_eq!(result.groups.len(), 1, "{query}");
        }
        let shite = lookup("勉強して");
        assert_eq!(shite.groups[0].expression, "勉強");
        // Only its terms that name vs are kept.
        assert_eq!(shite.groups[0].terms.len(), 1);
        assert_eq!(shite.groups[0].terms[0].definition_tags, "n vs vt");
        assert_eq!(shite.groups[0].frequencies[0].data, serde_json::json!(11));
        assert_eq!(shite.groups[0].pitches.len(), 1);
        // Within the step bound: six steps are followed, seven are not (the longest start
        // within six steps matches, here as the adverbial く).
        assert_eq!(
            lookup("勉強しなくなくなくなくなくない"),
            as_noun("勉強しなくなくなくなくなくない", "勉強", &["negative"; 6])
        );
        assert_eq!(
            lookup("勉強しなくなくなくなくなくなくない"),
            as_noun(
                "勉強しなくなくなくなくなく",
                "勉強",
                &[
                    "negative",
                    "negative",
                    "negative",
                    "negative",
                    "negative",
                    "adverbial"
                ]
            )
        );
        // A term stored with する keeps matching, then the bare noun (here naming vs in its
        // rules), each listed once.
        let research = lookup("研究して");
        assert_eq!(
            research
                .groups
                .iter()
                .map(|group| (
                    group.expression.as_str(),
                    group.deinflection.as_ref().unwrap().form.as_str()
                ))
                .collect::<Vec<_>>(),
            [("研究する", "研究する"), ("研究", "研究")]
        );
        let mut expected = as_noun("研究して", "研究する", &["-te"]);
        expected
            .groups
            .extend(as_noun("研究して", "研究", &["-te"]).groups);
        assert_eq!(research, expected);
        // An exact match of the whole start is unchanged: 研究する stays its stored term alone,
        // and 勉強する, stored without する, still matches its start 勉強 exactly.
        assert_eq!(
            lookup("研究する").groups,
            lookup_from_store(&connection, "研究する").unwrap()
        );
        let dictionary_form = lookup("勉強する");
        assert_eq!(dictionary_form.text, "勉強");
        assert_eq!(
            dictionary_form.groups,
            lookup_from_store(&connection, "勉強").unwrap()
        );
        // A noun naming vs in neither its rules nor its definition tags (vs-s is another name)
        // is refused; only its start matches, exactly.
        let walk = lookup("散歩して");
        assert_eq!(walk.text, "散歩");
        assert!(walk.groups.iter().all(|group| group.deinflection.is_none()));
        // する itself has no stem to look up.
        assert_eq!(lookup("して"), as_noun("して", "する", &["-te"]));
        // A left-out dictionary is skipped: its 勉強 term is left out, and 料理 is not found.
        assert!(shite.groups[0]
            .terms
            .iter()
            .all(|term| term.dictionary_id == 1));
        assert!(lookup("料理して").groups.is_empty());
        assert_eq!(
            serde_json::to_value(&shite).unwrap()["groups"][0]["deinflection"],
            serde_json::json!({"form": "勉強", "inflections": ["-te"]})
        );
        // Turned back on, its terms join the same group, which is still listed once.
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        let both = lookup("勉強して");
        assert_eq!(both, as_noun("勉強して", "勉強", &["-te"]));
        assert_eq!(both.groups.len(), 1);
        assert_eq!(
            both.groups[0]
                .terms
                .iter()
                .map(|term| term.dictionary_id)
                .collect::<Vec<_>>(),
            [1, 2]
        );
        assert_eq!(lookup("料理して"), as_noun("料理して", "料理", &["-te"]));
    }

    #[test]
    fn a_progressive_form_looks_up_its_dictionary_form() {
        let directory = tempdir().unwrap();
        let verbs = fixture_with(
            directory.path(),
            "verbs.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Verbs","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","v5",0,["to read"],1,""],
                        ["食べる","たべる","v1","v1",0,["to eat"],2,""],
                        ["来る","くる","vk","vk",0,["to come"],3,""],
                        ["する","","vs","vs",0,["to do"],4,""],
                        ["勉強","べんきょう","n vs vt","",0,["study"],5,""],
                        ["着る","きる","v1","v1",0,["to wear"],6,""],
                        ["捨てる","すてる","v1","v1",0,["to throw away"],7,""],
                        ["居る","いる","v1","v1",0,["to be"],8,""],
                        ["出る","でる","v1","v1",0,["to leave"],9,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",3],["読む","pitch",{"reading":"よむ","pitches":[{"position":1}]}]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["泳ぐ","およぐ","v5","v5",0,["to swim"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&verbs, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let deinflected = |text: &str, form: &str, classes: u32, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_classes_from_store(&connection, form, Some(classes)).unwrap(),
                form,
                inflections,
            ),
        };
        let as_noun = |text: &str, noun: &str, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_filtered_from_store(&connection, noun, TermFilter::SuruNoun).unwrap(),
                noun,
                inflections,
            ),
        };
        use super::super::deinflect::{V1, V5, VK, VS};

        // Each ending, and its chains through the polite, past, and negative rules, reaches a
        // godan, ichidan, 来る, or する verb's dictionary form through its て form.
        for (query, form, classes, inflections) in [
            ("読んでいる", "読む", V5, &["-te", "progressive"][..]),
            ("読んでる", "読む", V5, &["-te", "progressive"]),
            ("読んでいた", "読む", V5, &["-te", "progressive", "past"]),
            ("読んでた", "読む", V5, &["-te", "progressive", "past"]),
            (
                "読んでいます",
                "読む",
                V5,
                &["-te", "progressive", "polite"],
            ),
            (
                "読んでいない",
                "読む",
                V5,
                &["-te", "progressive", "negative"],
            ),
            (
                "読んでいました",
                "読む",
                V5,
                &["-te", "progressive", "polite", "past"],
            ),
            ("食べている", "食べる", V1, &["-te", "progressive"]),
            ("食べてる", "食べる", V1, &["-te", "progressive"]),
            (
                "食べています",
                "食べる",
                V1,
                &["-te", "progressive", "polite"],
            ),
            ("捨てている", "捨てる", V1, &["-te", "progressive"]),
            ("来ている", "来る", VK, &["-te", "progressive"]),
            ("来てた", "来る", VK, &["-te", "progressive", "past"]),
            ("している", "する", VS, &["-te", "progressive"]),
            ("よんでいる", "よむ", V5, &["-te", "progressive"]),
        ] {
            let result = lookup(query);
            assert_eq!(
                result,
                deinflected(query, form, classes, inflections),
                "{query}"
            );
            assert_eq!(result.groups.len(), 1, "{query}");
        }
        let reading = lookup("読んでいる");
        assert_eq!(reading.groups[0].frequencies[0].data, serde_json::json!(3));
        assert_eq!(reading.groups[0].pitches.len(), 1);
        assert_eq!(
            serde_json::to_value(&reading).unwrap()["groups"][0]["deinflection"],
            serde_json::json!({"form": "読む", "inflections": ["-te", "progressive"]})
        );
        // A する-noun is reached through its する verb, as in Task 0104.
        for (query, inflections) in [
            ("勉強している", &["-te", "progressive"][..]),
            ("勉強してる", &["-te", "progressive"]),
            ("勉強しています", &["-te", "progressive", "polite"]),
            (
                "勉強していました",
                &["-te", "progressive", "polite", "past"],
            ),
        ] {
            assert_eq!(
                lookup(query),
                as_noun(query, "勉強", inflections),
                "{query}"
            );
        }
        // Every form, in candidate order: きている is 来る's and the ichidan 着る's.
        let kiteiru = lookup("きている");
        assert_eq!(
            kiteiru
                .groups
                .iter()
                .map(|group| (
                    group.expression.as_str(),
                    group.deinflection.as_ref().unwrap().form.as_str()
                ))
                .collect::<Vec<_>>(),
            [("来る", "くる"), ("着る", "きる")]
        );
        let mut expected = deinflected("きている", "くる", VK, &["-te", "progressive"]);
        expected
            .groups
            .extend(deinflected("きている", "きる", V1, &["-te", "progressive"]).groups);
        assert_eq!(kiteiru, expected);
        // A longer query keeps its longest start; five and six steps are followed, seven are
        // not, so the longest start of 読んでいていませんでした is 読んでいていません.
        assert_eq!(
            lookup("読んでいるよ"),
            deinflected("読んでいる", "読む", V5, &["-te", "progressive"])
        );
        assert_eq!(
            lookup("読んでいませんでした"),
            deinflected(
                "読んでいませんでした",
                "読む",
                V5,
                &["-te", "progressive", "polite", "negative", "past"]
            )
        );
        assert_eq!(
            lookup("読んでいていませんでした"),
            deinflected(
                "読んでいていません",
                "読む",
                V5,
                &[
                    "-te",
                    "progressive",
                    "-te",
                    "progressive",
                    "polite",
                    "negative"
                ]
            )
        );
        // Exact matches are unchanged: an ichidan verb ending in てる or でる, and いる itself.
        for query in ["捨てる", "出る", "でる", "居る", "いる"] {
            let exact = lookup(query);
            assert_eq!(exact.text, query);
            assert_eq!(
                exact.groups,
                lookup_from_store(&connection, query).unwrap(),
                "{query}"
            );
        }
        // A form matched only by a left-out dictionary is skipped until it is chosen again.
        assert_eq!(
            lookup("泳いでいる"),
            TermLookup {
                text: "泳いでいる".into(),
                groups: Vec::new(),
            }
        );
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            winning_start(lookup_longest_start_from_store(&connection, "泳いでいる").unwrap()),
            deinflected("泳いでいる", "泳ぐ", V5, &["-te", "progressive"])
        );
    }

    #[test]
    fn a_completive_form_looks_up_its_dictionary_form() {
        let directory = tempdir().unwrap();
        let verbs = fixture_with(
            directory.path(),
            "verbs.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Verbs","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","v5",0,["to read"],1,""],
                        ["食べる","たべる","v1","v1",0,["to eat"],2,""],
                        ["来る","くる","vk","vk",0,["to come"],3,""],
                        ["する","","vs","vs",0,["to do"],4,""],
                        ["勉強","べんきょう","n vs vt","",0,["study"],5,""],
                        ["着る","きる","v1","v1",0,["to wear"],6,""],
                        ["行く","いく","v5","v5",0,["to go"],7,""],
                        ["忘れる","わすれる","v1","v1",0,["to forget"],8,""],
                        ["仕舞う","しまう","v5","v5",0,["to finish"],9,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",3],["読む","pitch",{"reading":"よむ","pitches":[{"position":1}]}]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["泳ぐ","およぐ","v5","v5",0,["to swim"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&verbs, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let deinflected = |text: &str, form: &str, classes: u32, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_classes_from_store(&connection, form, Some(classes)).unwrap(),
                form,
                inflections,
            ),
        };
        let as_noun = |text: &str, noun: &str, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_filtered_from_store(&connection, noun, TermFilter::SuruNoun).unwrap(),
                noun,
                inflections,
            ),
        };
        use super::super::deinflect::{V1, V5, VK, VS};

        // Each ending, and its chains through the past, polite, and negative rules, reaches a
        // godan, ichidan, 来る, or する verb's dictionary form: てしまう through its て form, the
        // contracted ちゃう/じゃう directly.
        for (query, form, classes, inflections) in [
            ("読んでしまう", "読む", V5, &["-te", "completive"][..]),
            ("読んでしまった", "読む", V5, &["-te", "completive", "past"]),
            (
                "読んでしまいます",
                "読む",
                V5,
                &["-te", "completive", "polite"],
            ),
            (
                "読んでしまわない",
                "読む",
                V5,
                &["-te", "completive", "negative"],
            ),
            (
                "読んでしまいました",
                "読む",
                V5,
                &["-te", "completive", "polite", "past"],
            ),
            ("読んじゃう", "読む", V5, &["completive"]),
            ("読んじゃった", "読む", V5, &["completive", "past"]),
            ("食べてしまう", "食べる", V1, &["-te", "completive"]),
            ("食べちゃう", "食べる", V1, &["completive"]),
            ("食べちゃった", "食べる", V1, &["completive", "past"]),
            ("忘れちゃった", "忘れる", V1, &["completive", "past"]),
            ("行っちゃう", "行く", V5, &["completive"]),
            ("行ってしまった", "行く", V5, &["-te", "completive", "past"]),
            ("来てしまった", "来る", VK, &["-te", "completive", "past"]),
            ("来ちゃった", "来る", VK, &["completive", "past"]),
            ("してしまう", "する", VS, &["-te", "completive"]),
            ("しちゃった", "する", VS, &["completive", "past"]),
            ("よんでしまった", "よむ", V5, &["-te", "completive", "past"]),
        ] {
            let result = lookup(query);
            assert_eq!(
                result,
                deinflected(query, form, classes, inflections),
                "{query}"
            );
            assert_eq!(result.groups.len(), 1, "{query}");
        }
        let reading = lookup("読んでしまった");
        assert_eq!(reading.groups[0].frequencies[0].data, serde_json::json!(3));
        assert_eq!(reading.groups[0].pitches.len(), 1);
        assert_eq!(
            serde_json::to_value(&reading).unwrap()["groups"][0]["deinflection"],
            serde_json::json!({"form": "読む", "inflections": ["-te", "completive", "past"]})
        );
        // A する-noun is reached through its する verb, as in Task 0104.
        for (query, inflections) in [
            ("勉強してしまう", &["-te", "completive"][..]),
            ("勉強してしまった", &["-te", "completive", "past"]),
            (
                "勉強してしまいました",
                &["-te", "completive", "polite", "past"],
            ),
            ("勉強しちゃう", &["completive"]),
            ("勉強しちゃった", &["completive", "past"]),
        ] {
            assert_eq!(
                lookup(query),
                as_noun(query, "勉強", inflections),
                "{query}"
            );
        }
        // Every form, in candidate order: きちゃう is 来る's and the ichidan 着る's.
        let kichau = lookup("きちゃう");
        let mut expected = deinflected("きちゃう", "くる", VK, &["completive"]);
        expected
            .groups
            .extend(deinflected("きちゃう", "きる", V1, &["completive"]).groups);
        assert_eq!(
            kichau
                .groups
                .iter()
                .map(|group| group.expression.as_str())
                .collect::<Vec<_>>(),
            ["来る", "着る"]
        );
        assert_eq!(kichau, expected);
        // A longer query keeps its longest start; five steps are followed, seven are not, so
        // the longest start of 読んでしまっていませんでした is 読んでしまっていません.
        assert_eq!(
            lookup("読んでしまったよ"),
            deinflected("読んでしまった", "読む", V5, &["-te", "completive", "past"])
        );
        assert_eq!(
            lookup("読んでしまいませんでした"),
            deinflected(
                "読んでしまいませんでした",
                "読む",
                V5,
                &["-te", "completive", "polite", "negative", "past"]
            )
        );
        assert_eq!(
            lookup("読んでしまっていませんでした"),
            deinflected(
                "読んでしまっていません",
                "読む",
                V5,
                &[
                    "-te",
                    "completive",
                    "-te",
                    "progressive",
                    "polite",
                    "negative"
                ]
            )
        );
        // Exact matches are unchanged, the progressive too.
        for query in ["しまう", "仕舞う", "読む"] {
            let exact = lookup(query);
            assert_eq!(exact.text, query);
            assert_eq!(
                exact.groups,
                lookup_from_store(&connection, query).unwrap(),
                "{query}"
            );
        }
        assert_eq!(
            lookup("読んでいる"),
            deinflected("読んでいる", "読む", V5, &["-te", "progressive"])
        );
        // A form matched only by a left-out dictionary is skipped until it is chosen again.
        for query in ["泳いでしまった", "泳いじゃった"] {
            assert_eq!(
                lookup(query),
                TermLookup {
                    text: query.into(),
                    groups: Vec::new(),
                }
            );
        }
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            winning_start(lookup_longest_start_from_store(&connection, "泳いでしまった").unwrap()),
            deinflected("泳いでしまった", "泳ぐ", V5, &["-te", "completive", "past"])
        );
        assert_eq!(
            winning_start(lookup_longest_start_from_store(&connection, "泳いじゃった").unwrap()),
            deinflected("泳いじゃった", "泳ぐ", V5, &["completive", "past"])
        );
    }

    #[test]
    fn form_entries_lead_to_the_entries_they_name() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["mouse","","n","n",0,["a rodent"],1,""],
                        ["cat","","n","n",0,["a feline"],2,""],
                        ["leaf","","n","n",0,["of a tree"],3,""],
                        ["leave","","v","v",0,["to go"],4,""],
                        ["mice","","non-lemma","",0,[["mouse",["plural"]]],5,""],
                        ["cats","","non-lemma","",0,[["cat",["alt-of"]]],6,""],
                        ["leaves","","non-lemma","",0,[["leaf",["plural","plural"]],["leave",["third-person"]]],7,""],
                        ["left","","non-lemma","",0,[["leave",["a","b","a","c","d"]]],12,""],
                        ["ran","","non-lemma","",0,[["leave",["past past participle simple and","alternative"]]],8,""],
                        ["ghost","","non-lemma","",0,[["nowhere",["plural"]]],9,""],
                        ["hide","","n","n",0,["an animal skin"],10,""],
                        ["hide","","non-lemma","",0,[["mouse",["plural"]]],11,""],
                        ["faire","","v","v",0,["to do"],13,""],
                        ["fait","","non-lemma","",0,[["faire",["past participle"]]],14,""],
                        ["faite","","non-lemma","",0,[["fait",["feminine singular"]]],15,""],
                        ["стоять","","v","v",0,["to stand"],16,""],
                        ["постоять","","v","v",0,["to stand for a while"],17,""],
                        ["стоять","","non-lemma","",0,[["постоять",["imperfective"]]],18,""],
                        ["стоит","","non-lemma","",0,[["стоять",["third-person singular present"]]],19,""],
                        ["zero","","n","n",0,["nothing"],20,""],
                        ["zeroa","","non-lemma","",0,[["zero",["d","e"]]],21,""],
                        ["zeroas","","non-lemma","",0,[["zeroa",["a","b","c"]]],22,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let (status, _) = import_one_into(&mut connection, &words, Language::English);
        assert_eq!(status, ImportStatus::Imported);
        let look = |query: &str| {
            let sources =
                language_sources(&connection, &SourcePolicy::default(), Language::English).unwrap();
            lookup_longest_start_in(
                &connection,
                query,
                &sources,
                Language::English,
                None,
                GLOSSARY_LIMITS,
            )
            .unwrap()
            .groups
            .into_iter()
            .map(|group| {
                let deinflection = group.deinflection.map(|item| item.inflections);
                (group.expression, group.text, deinflection)
            })
            .collect::<Vec<_>>()
        };
        let group = |expression: &str, text: &str, names: &[&str]| {
            (
                expression.to_owned(),
                text.to_owned(),
                Some(names.iter().map(ToString::to_string).collect::<Vec<_>>()),
            )
        };
        assert_eq!(look("mice"), [group("mouse", "mice", &["plural"])]);
        // The rule set's own name replaces the dictionary's, and it stays one group.
        assert_eq!(look("cats"), [group("cat", "cats", &["plural"])]);
        // Each form keeps its first names, once; names that say nothing leave none.
        assert_eq!(
            look("leaves"),
            [
                group("leaf", "leaves", &["plural"]),
                group("leave", "leaves", &["third person singular"])
            ]
        );
        assert_eq!(look("left"), [group("leave", "left", &["a", "b", "c"])]);
        assert_eq!(look("ran"), [group("leave", "ran", &[])]);
        // A target no entry has stays as the entry's own text.
        assert_eq!(
            look("ghost"),
            [("ghost".to_owned(), "ghost".to_owned(), None)]
        );
        // A real entry of the same spelling comes first, without the form entry's row.
        let hide = look("hide");
        assert_eq!(hide[0], ("hide".to_owned(), "hide".to_owned(), None));
        assert_eq!(hide[1], group("mouse", "hide", &["plural"]));
        // A form entry naming another form leads on through it, the names from the word out.
        assert_eq!(
            look("faite"),
            [group(
                "faire",
                "faite",
                &["past participle", "feminine singular"]
            )]
        );
        // Never to a verb's aspect partner, which is another verb.
        assert_eq!(
            look("стоит"),
            [group("стоять", "стоит", &["third-person singular present"])]
        );
        // The chain keeps at most three names, the word's own after one of its form's.
        assert_eq!(look("zeroas"), [group("zero", "zeroas", &["d", "a", "b"])]);
    }

    #[test]
    fn a_rule_candidate_listed_as_a_form_leads_to_the_word_it_is_a_form_of() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "fi.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"fi","revision":"1","format":3,"sourceLanguage":"fi"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["talo","","","",0,["house"],1,""],
                        ["talossa","","non-lemma","",0,[["talo",["singular inessive"]]],2,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let (status, _) = import_one_into(&mut connection, &words, Language::Japanese);
        assert_eq!(status, ImportStatus::Imported);
        let sources =
            language_sources(&connection, &SourcePolicy::default(), Language::Finnish).unwrap();
        let found = lookup_longest_start_in(
            &connection,
            "talossanikin",
            &sources,
            Language::Finnish,
            None,
            GLOSSARY_LIMITS,
        )
        .unwrap();
        let groups: Vec<_> = found
            .groups
            .into_iter()
            .map(|group| (group.expression, group.deinflection))
            .collect();
        assert_eq!(
            groups,
            [(
                "talo".to_owned(),
                Some(Deinflection {
                    form: "talo".into(),
                    inflections: vec![
                        "singular inessive".into(),
                        "possessive".into(),
                        "-kin".into()
                    ],
                })
            )]
        );
    }

    /// Greek perfectives and Arabic defective plurals reach their verbs through a real store, and
    /// a two-letter stem without a plural reaches no defective verb (قلت: قال, never قلى).
    #[test]
    fn greek_perfectives_and_arabic_defective_plurals_reach_their_verbs() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for (file, language, terms) in [
            (
                "el.zip",
                "el",
                r#"[["γράφω","","v","",0,["to write"],1,""],
                    ["διαβάζω","","v","",0,["to read"],2,""],
                    ["αγαπώ","","v","",0,["to love"],3,""]]"#,
            ),
            (
                "ar.zip",
                "ar",
                r#"[["أتى","","v","",0,["to come"],1,""],
                    ["مشى","","v","",0,["to walk"],2,""],
                    ["قال","","v","",0,["to say"],3,""],
                    ["قلى","","v","",0,["to fry"],4,""]]"#,
            ),
        ] {
            let index = format!(
                r#"{{"title":"{language}","revision":"1","format":3,"sourceLanguage":"{language}"}}"#
            );
            let archive = fixture_with(
                directory.path(),
                file,
                &[("index.json", index.as_str()), ("term_bank_1.json", terms)],
            );
            import_one_into(&mut connection, &archive, Language::Japanese);
        }
        let look = |query: &str, language: Language| {
            let sources =
                language_sources(&connection, &SourcePolicy::default(), language).unwrap();
            lookup_longest_start_in(
                &connection,
                query,
                &sources,
                language,
                None,
                GLOSSARY_LIMITS,
            )
            .unwrap()
            .groups
            .into_iter()
            .map(|group| group.expression)
            .collect::<Vec<_>>()
        };
        assert_eq!(look("γράψω", Language::Greek), ["γράφω"]);
        assert_eq!(look("διαβάσει", Language::Greek), ["διαβάζω"]);
        assert_eq!(look("αγαπήσουμε", Language::Greek), ["αγαπώ"]);
        assert_eq!(look("έγραψα", Language::Greek), ["γράφω"]);
        assert_eq!(look("يأتون", Language::Arabic), ["أتى"]);
        assert_eq!(look("مشوا", Language::Arabic), ["مشى"]);
        assert_eq!(look("قلت", Language::Arabic), ["قال"]);
        assert_eq!(look("يأتي", Language::Arabic), ["أتى"]);
    }

    #[test]
    fn a_rule_candidate_never_leads_to_its_aspect_partner() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "ru.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"ru","revision":"1","format":3,"sourceLanguage":"ru"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["делать","","","",0,["to do"],1,""],
                        ["сделать","","","",0,["to do (perfective)"],2,""],
                        ["делать","","non-lemma","",0,[["сделать",["imperfective"]]],3,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_one_into(&mut connection, &words, Language::Japanese);
        let sources =
            language_sources(&connection, &SourcePolicy::default(), Language::Russian).unwrap();
        let look = |query: &str| {
            lookup_longest_start_in(
                &connection,
                query,
                &sources,
                Language::Russian,
                None,
                GLOSSARY_LIMITS,
            )
            .unwrap()
            .groups
            .into_iter()
            .map(|group| group.expression)
            .collect::<Vec<_>>()
        };
        // делает is a form of делать only; сделать is its aspect partner, another verb.
        assert_eq!(look("делает"), ["делать"]);
        // The infinitive itself still shows what its own entry names.
        assert_eq!(look("делать"), ["делать", "сделать"]);
    }

    #[test]
    fn entries_carry_their_languages_selected_transcriptions() {
        let directory = tempdir().unwrap();
        let archive = |name: &str, bank: &str, data: &str| {
            fixture_with(
                directory.path(),
                name,
                &[
                    (
                        "index.json",
                        &format!(r#"{{"title":"{name}","revision":"1","format":3}}"#),
                    ),
                    (bank, data),
                ],
            )
        };
        let words = archive(
            "words.zip",
            "term_bank_1.json",
            r#"[["Kind","Kind","n","n",0,["child"],1,""],
                ["pass","pass","n","n",0,["passport"],2,""],
                ["谷歌","gǔ gē","","",0,["Google"],3,""],
                ["falar","","","",0,["to speak"],5,""],
                ["собака","собака","","",0,["dog"],6,""],
                ["먹다","","","",0,["to eat"],7,""],
                ["你好","nǐhǎo","","",0,["hello"],8,""],
                ["一心一意","yīxīn","","",0,["wholeheartedly"],4,""],
                ["Haus","Haus","n","n",0,["house"],9,""]]"#,
        );
        let sounds = archive(
            "sounds.zip",
            "term_meta_bank_1.json",
            r#"[["Kind","ipa",{"reading":"Kind","transcriptions":[{"ipa":" kɪnt, ","tags":[]},{"ipa":"|  |","tags":[]},{"ipa":"","tags":[]}]}],
                ["Kind","ipa",{"reading":"Kind","transcriptions":[{"ipa":"kɪnt","tags":[]}]}],
                ["Kind","ipa",{"reading":"Kind","transcriptions":[{"ipa":"t","tags":[]},{"ipa":"-ɪnd","tags":[]},{"ipa":"kɪn-","tags":[]}]}],
                ["Kind","ipa",{"reading":"Kind","transcriptions":[{"ipa":"kɪnd | kɪndɐ, kɪ-","tags":[]}]}],
                ["Kind","ipa",{"reading":"other","transcriptions":[{"ipa":"nope","tags":[]}]}],
                ["pass","ipa",{"reading":"pass","transcriptions":[{"ipa":"pass","tags":[]}]}],
                ["Haus","ipa",{"reading":"Haus","transcriptions":[{"ipa":"haʊs","tags":[]},{"ipa":"haʊ̯s","tags":[]},{"ipa":"hɑʊs","tags":[]}]}],
                ["Haus","ipa",{"reading":"Haus","transcriptions":[{"ipa":"haos","tags":[]},{"ipa":"hɔʏs","tags":[]}]}],
                ["falar","ipa",{"reading":"falar","transcriptions":[{"ipa":"/faˈlaʁ/","tags":[]},{"ipa":"[faˈlah]","tags":[]},{"ipa":"/faˈlaɾ/","tags":[]}]}],
                ["собака","ipa",{"reading":"соба́ка","transcriptions":[{"ipa":"sɐˈbakə","tags":[]}]}],
                ["먹다","ipa",{"reading":"먹다","transcriptions":[{"ipa":"먹다, 먹따","tags":[]}]}],
                ["你好","ipa",{"reading":"nǐ hǎo","transcriptions":[{"ipa":"nǐ hǎo","tags":["zh_pron","Mandarin","Pinyin"]},{"ipa":"ㄋㄧˇ ㄏㄠˇ","tags":["zh_pron","Mandarin","Standard-Chinese"]},{"ipa":"/ni²¹ xɑʊ̯²¹/","tags":["Mandarin","Standard-Chinese","Sinological-IPA"]},{"ipa":"/nei̯¹³ hou̯³⁵/","tags":["Cantonese","Sinological-IPA"]}]}],
                ["谷歌","ipa",{"reading":"谷歌","transcriptions":[{"ipa":"ɡǔɡē","tags":[]}]}],
                ["一心一意","ipa",{"reading":"一心一意","transcriptions":[{"ipa":"yīxīn, yīyì","tags":[]}]}]]"#,
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let (status, _) = import_one_into(&mut connection, &words, Language::German);
        assert_eq!(status, ImportStatus::Imported);
        let (status, _) = import_one_into(&mut connection, &sounds, Language::German);
        assert_eq!(status, ImportStatus::Imported);
        let transcriptions = |connection: &Connection, query: &str, language| {
            let sources = language_sources(connection, &SourcePolicy::default(), language).unwrap();
            lookup_longest_start_in(connection, query, &sources, language, None, GLOSSARY_LIMITS)
                .unwrap()
                .groups
                .into_iter()
                .next()
                .map(|group| group.transcriptions)
        };
        let some = |values: &[&str]| {
            Some(
                values
                    .iter()
                    .map(|value| value.to_string())
                    .collect::<Vec<_>>(),
            )
        };
        // Each once, without a form's ending or part, alternatives apart.
        assert_eq!(
            transcriptions(&connection, "Kind", Language::German),
            some(&["kɪnt", "kɪnd", "kɪndɐ"])
        );
        // A deinflected word carries its dictionary form's.
        assert_eq!(
            transcriptions(&connection, "Kinder", Language::German),
            some(&["kɪnt", "kɪnd", "kɪndɐ"])
        );
        // At most four, the first ones, across rows.
        assert_eq!(
            transcriptions(&connection, "Haus", Language::German),
            some(&["haʊs", "haʊ̯s", "hɑʊs", "haos"])
        );
        // A pronunciation spelled as its word is still one.
        assert_eq!(
            transcriptions(&connection, "pass", Language::German),
            some(&["pass"])
        );
        // A phonetic value after a phonemic one is left out.
        assert_eq!(
            transcriptions(&connection, "falar", Language::German),
            some(&["/faˈlaʁ/", "/faˈlaɾ/"])
        );
        // A row's reading can differ from the group's in stress.
        assert_eq!(
            transcriptions(&connection, "собака", Language::German),
            some(&["sɐˈbakə"])
        );
        // Korean Hangul repeating the word adds nothing.
        connection
            .execute("UPDATE dictionaries SET language = 'ko'", [])
            .unwrap();
        assert_eq!(
            transcriptions(&connection, "먹다", Language::Korean),
            some(&["먹따"])
        );
        // Chinese pinyin repeating the reading adds nothing; a phrase's stays whole.
        connection
            .execute("UPDATE dictionaries SET language = 'zh'", [])
            .unwrap();
        // A row of every dialect keeps Standard Mandarin's IPA, whatever spacing its reading has.
        assert_eq!(
            transcriptions(&connection, "你好", Language::Chinese),
            some(&["/ni²¹ xɑʊ̯²¹/"])
        );
        assert_eq!(
            transcriptions(&connection, "谷歌", Language::Chinese),
            some(&[])
        );
        assert_eq!(
            transcriptions(&connection, "一心一意", Language::Chinese),
            some(&["yīxīn, yīyì"])
        );
        // Only the lookup language's dictionaries count.
        connection
            .execute(
                "UPDATE dictionaries SET language = 'de' WHERE title = 'words.zip'",
                [],
            )
            .unwrap();
        assert_eq!(
            transcriptions(&connection, "Kind", Language::German),
            some(&[])
        );
    }

    #[test]
    fn the_pronunciation_role_chooses_which_dictionaries_give_pronunciations() {
        use super::super::sources::SourceSelection::{None, Selected};
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["Kind","Kind","n","n",0,["child"],1,""]]"#,
                ),
            ],
        );
        let sounds = |name: &str, ipa: &str| {
            fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    (
                        "index.json",
                        &format!(r#"{{"title":"{name}","revision":"1","format":3}}"#),
                    ),
                    (
                        "term_meta_bank_1.json",
                        &format!(
                            r#"[["Kind","ipa",{{"reading":"Kind","transcriptions":[{{"ipa":"{ipa}","tags":[]}}]}}]]"#
                        ),
                    ),
                ],
            )
        };
        let (first, second) = (sounds("First", "kɪnt"), sounds("Second", "kɪnd"));
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&words, &first, &second] {
            let (status, _) = import_one_into(&mut connection, path, Language::German);
            assert_eq!(status, ImportStatus::Imported);
        }
        let listed = list_from_store(&connection).unwrap();
        assert_eq!(
            listed
                .iter()
                .map(|source| source.has_pronunciation)
                .collect::<Vec<_>>(),
            [false, true, true]
        );
        let transcriptions = |pronunciation| {
            let policy = SourcePolicy {
                pronunciation,
                ..SourcePolicy::default()
            };
            let sources = language_sources(&connection, &policy, Language::German).unwrap();
            lookup_longest_start_in(
                &connection,
                "Kind",
                &sources,
                Language::German,
                Option::None,
                GLOSSARY_LIMITS,
            )
            .unwrap()
            .groups[0]
                .transcriptions
                .clone()
        };
        // All gives both, in the dictionaries' order.
        assert_eq!(
            transcriptions(SourcePolicy::default().pronunciation),
            ["kɪnt", "kɪnd"]
        );
        assert_eq!(
            transcriptions(Selected {
                ids: vec![listed[2].id]
            }),
            ["kɪnd"]
        );
        assert!(transcriptions(None).is_empty());
        assert!(transcriptions(Selected { ids: vec![] }).is_empty());
    }

    #[test]
    fn readings_differing_only_in_spacing_are_one_group() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["你好","nǐhǎo","","",0,["hello"],1,""],
                        ["你好","nǐ hǎo","","",0,["hi"],2,""],
                        ["好","hǎo","","",0,["good"],3,""],
                        ["好","hào","","",0,["to like"],4,""]]"#,
                ),
                // Metadata spelling the group's reading another way still belongs to it.
                (
                    "term_meta_bank_1.json",
                    r#"[["你好","freq",{"reading":"nǐ hǎo","frequency":12}],
                        ["你好","pitch",{"reading":"nǐ hǎo","pitches":[{"position":0}]}],
                        ["你好","freq",{"reading":"nǐ hào","frequency":99}]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_paths(&mut connection, &[words])[0].status,
            ImportStatus::Imported
        );
        let groups = lookup_from_store(&connection, "你好").unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].reading, "nǐhǎo");
        assert_eq!(groups[0].terms.len(), 2);
        assert_eq!(groups[0].frequencies.len(), 1);
        assert_eq!(groups[0].frequencies[0].data["frequency"], 12);
        assert_eq!(groups[0].pitches.len(), 1);
        assert_eq!(lookup_from_store(&connection, "好").unwrap().len(), 2);
    }

    #[test]
    fn the_rest_of_the_japanese_transforms_look_up_their_dictionary_forms() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","v5",0,["to read"],1,""],
                        ["食べる","たべる","v1","v1",0,["to eat"],2,""],
                        ["来る","くる","vk","vk",0,["to come"],3,""],
                        ["する","","vs","vs",0,["to do"],4,""],
                        ["信ずる","しんずる","vz","vz",0,["to believe"],5,""],
                        ["高い","たかい","adj-i","adj-i",0,["high"],6,""],
                        ["寒い","さむい","adj-i","adj-i",0,["cold"],7,""],
                        ["勉強","べんきょう","n vs vt","",0,["study"],8,""],
                        ["問う","とう","v5","v5",0,["to ask"],9,""],
                        ["いらっしゃる","","v5","v5",0,["to come (honorific)"],10,""],
                        ["置く","おく","v5","v5",0,["to put"],11,""],
                        ["解く","とく","v5","v5",0,["to solve"],12,""],
                        ["しまう","","v5","v5",0,["to finish"],13,""],
                        ["いる","","v1","v1",0,["to be"],14,""],
                        ["捨てる","すてる","v1","v1",0,["to throw away"],15,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",3],["読む","pitch",{"reading":"よむ","pitches":[{"position":1}]}]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["泳ぐ","およぐ","v5","v5",0,["to swim"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&words, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let deinflected = |text: &str, form: &str, classes: u32, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_classes_from_store(&connection, form, Some(classes)).unwrap(),
                form,
                inflections,
            ),
        };
        let as_noun = |text: &str, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_filtered_from_store(&connection, "勉強", TermFilter::SuruNoun).unwrap(),
                "勉強",
                inflections,
            ),
        };
        use super::super::deinflect::{ADJ_I, V1, V5, VK, VS, VZ};

        // Each group reaches a godan, ichidan, 来る, する, or ずる verb's or an i-adjective's
        // dictionary form, with its metadata, by expression or by reading.
        for (query, form, classes, inflections) in [
            // Auxiliaries and contractions.
            ("読んじまう", "読む", V5, &["completive"][..]),
            ("食べちまった", "食べる", V1, &["completive", "past"]),
            ("来ちまう", "来る", VK, &["completive"]),
            ("しちまう", "する", VS, &["completive"]),
            ("信じちまう", "信ずる", VZ, &["completive"]),
            ("読んじゃ", "読む", V5, &["-cha"]),
            ("読まないでおく", "読む", V5, &["negative", "preparatory"]),
            ("食べないでいる", "食べる", V1, &["negative", "progressive"]),
            ("食べておる", "食べる", V1, &["-te", "progressive"]),
            // Conditionals and connectives.
            ("読めば", "読む", V5, &["conditional"]),
            ("食べれば", "食べる", V1, &["conditional"]),
            ("来れば", "来る", VK, &["conditional"]),
            ("すれば", "する", VS, &["conditional"]),
            ("高ければ", "高い", ADJ_I, &["conditional"]),
            ("読みゃ", "読む", V5, &["conditional", "contracted"]),
            ("読んだら", "読む", V5, &["-tara"]),
            ("食べたり", "食べる", V1, &["-tari"]),
            ("高かったら", "高い", ADJ_I, &["-tara"]),
            ("読まず", "読む", V5, &["-zu"]),
            ("信ぜず", "信ずる", VZ, &["-zu"]),
            ("読まん", "読む", V5, &["-n"]),
            ("食べねば", "食べる", V1, &["-neba"]),
            ("せねば", "する", VS, &["-neba"]),
            ("読むまい", "読む", V5, &["negative volitional"]),
            // Desire, appearance, degree, and requests.
            ("食べたかった", "食べる", V1, &["desiderative", "past"]),
            ("信じたい", "信ずる", VZ, &["desiderative"]),
            ("読みそう", "読む", V5, &["-sou"]),
            ("高そう", "高い", ADJ_I, &["-sou"]),
            ("食べすぎた", "食べる", V1, &["-sugiru", "past"]),
            ("読みなさい", "読む", V5, &["-nasai"]),
            ("寒がる", "寒い", ADJ_I, &["-garu"]),
            ("しやがる", "する", VS, &["-yagaru"]),
            ("高さ", "高い", ADJ_I, &["-sa"]),
            ("高く", "高い", ADJ_I, &["adverbial"]),
            // Voice and mood.
            ("食べさせる", "食べる", V1, &["causative"]),
            ("読ませる", "読む", V5, &["causative"]),
            ("読まれる", "読む", V5, &["passive"]),
            ("される", "する", VS, &["passive"]),
            ("読める", "読む", V5, &["potential"]),
            ("食べられる", "食べる", V1, &["potential or passive"]),
            ("来られる", "来る", VK, &["potential or passive"]),
            ("読め", "読む", V5, &["imperative"]),
            ("食べろ", "食べる", V1, &["imperative"]),
            ("読むな", "読む", V5, &["negative imperative"]),
            ("読もう", "読む", V5, &["volitional"]),
            ("食べよう", "食べる", V1, &["volitional"]),
            ("来よう", "来る", VK, &["volitional"]),
            ("しよう", "する", VS, &["volitional"]),
            ("読み", "読む", V5, &["continuative"]),
            ("食べ", "食べる", V1, &["continuative"]),
            // Archaic, slang, and Kansai-ben.
            ("読まむ", "読む", V5, &["-mu"]),
            ("高き", "高い", ADJ_I, &["attributive"]),
            ("たけえ", "たかい", ADJ_I, &["-e"]),
            ("食べんな", "食べる", V1, &["negative imperative slang"]),
            ("読まへん", "読む", V5, &["negative", "kansai-ben"]),
            ("高うて", "高い", ADJ_I, &["-te", "kansai-ben"]),
            // Special cases.
            ("信じた", "信ずる", VZ, &["past"]),
            ("問うた", "問う", V5, &["past"]),
            ("いらっしゃいます", "いらっしゃる", V5, &["polite"]),
            // Kana readings.
            ("よめば", "よむ", V5, &["conditional"]),
            ("しんじた", "しんずる", VZ, &["past"]),
        ] {
            let result = lookup(query);
            assert_eq!(
                result,
                deinflected(query, form, classes, inflections),
                "{query}"
            );
            assert_eq!(result.groups.len(), 1, "{query}");
        }
        let reading = lookup("読まされていました");
        assert_eq!(reading.text, "読まされていました");
        assert_eq!(reading.groups[0].frequencies[0].data, serde_json::json!(3));
        assert_eq!(reading.groups[0].pitches.len(), 1);
        assert_eq!(
            serde_json::to_value(&reading).unwrap()["groups"][0]["deinflection"],
            serde_json::json!({
                "form": "読む",
                "inflections": ["short causative", "passive", "-te", "progressive", "polite", "past"]
            })
        );
        // A する-noun is reached through its する verb.
        for (query, inflections) in [
            ("勉強させる", &["causative"][..]),
            ("勉強すれば", &["conditional"]),
            ("勉強したい", &["desiderative"]),
            ("勉強しなさい", &["-nasai"]),
            ("勉強しよう", &["volitional"]),
        ] {
            assert_eq!(lookup(query), as_noun(query, inflections), "{query}");
        }
        // Six steps are followed, seven are not: the longest start within six steps matches.
        assert_eq!(
            lookup("読まされていませんでした"),
            deinflected(
                "読まされていません",
                "読む",
                V5,
                &[
                    "short causative",
                    "passive",
                    "-te",
                    "progressive",
                    "polite",
                    "negative"
                ]
            )
        );
        // Exact matches are unchanged, with no other forms after them.
        for query in [
            "置く",
            "解く",
            "しまう",
            "いる",
            "捨てる",
            "読む",
            "高い",
            "食べる",
        ] {
            let exact = lookup(query);
            assert_eq!(exact.text, query);
            assert!(!exact.groups.is_empty(), "{query}");
            assert_eq!(
                exact.groups,
                lookup_from_store(&connection, query).unwrap(),
                "{query}"
            );
        }
        // A form matched only by a left-out dictionary is skipped until it is chosen again.
        assert_eq!(lookup("泳げば").groups, Vec::new());
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        let swim = lookup("泳げば");
        assert_eq!(swim, deinflected("泳げば", "泳ぐ", V5, &["conditional"]));
        assert_eq!(swim.groups[0].terms[0].dictionary_title, "Off");
    }

    #[test]
    fn a_preparatory_form_looks_up_its_dictionary_form() {
        let directory = tempdir().unwrap();
        let verbs = fixture_with(
            directory.path(),
            "verbs.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Verbs","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","v5",0,["to read"],1,""],
                        ["食べる","たべる","v1","v1",0,["to eat"],2,""],
                        ["来る","くる","vk","vk",0,["to come"],3,""],
                        ["する","","vs","vs",0,["to do"],4,""],
                        ["勉強","べんきょう","n vs vt","",0,["study"],5,""],
                        ["着る","きる","v1","v1",0,["to wear"],6,""],
                        ["書く","かく","v5","v5",0,["to write"],7,""],
                        ["買う","かう","v5","v5",0,["to buy"],8,""],
                        ["置く","おく","v5","v5",0,["to put"],9,""],
                        ["解く","とく","v5","v5",0,["to solve"],10,""],
                        ["説く","とく","v5","v5",0,["to explain"],11,""],
                        ["退く","どく","v5","v5",0,["to step aside"],12,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",3],["読む","pitch",{"reading":"よむ","pitches":[{"position":1}]}]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["泳ぐ","およぐ","v5","v5",0,["to swim"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&verbs, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        let deinflected = |text: &str, form: &str, classes: u32, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_classes_from_store(&connection, form, Some(classes)).unwrap(),
                form,
                inflections,
            ),
        };
        let as_noun = |text: &str, noun: &str, inflections: &[&str]| TermLookup {
            text: text.into(),
            groups: as_form(
                lookup_filtered_from_store(&connection, noun, TermFilter::SuruNoun).unwrap(),
                noun,
                inflections,
            ),
        };
        use super::super::deinflect::{V1, V5, VK, VS};

        // Each ending, and its chains through the past, polite, and negative rules, reaches a
        // godan, ichidan, 来る, or する verb's dictionary form through its て form, contracted or
        // not.
        for (query, form, classes, inflections) in [
            ("読んでおく", "読む", V5, &["-te", "preparatory"][..]),
            ("読んでおいた", "読む", V5, &["-te", "preparatory", "past"]),
            (
                "読んでおきます",
                "読む",
                V5,
                &["-te", "preparatory", "polite"],
            ),
            (
                "読んでおかない",
                "読む",
                V5,
                &["-te", "preparatory", "negative"],
            ),
            (
                "読んでおきました",
                "読む",
                V5,
                &["-te", "preparatory", "polite", "past"],
            ),
            ("読んどく", "読む", V5, &["-te", "preparatory"]),
            ("読んどいた", "読む", V5, &["-te", "preparatory", "past"]),
            ("買っておいた", "買う", V5, &["-te", "preparatory", "past"]),
            ("書いとく", "書く", V5, &["-te", "preparatory"]),
            ("書いといた", "書く", V5, &["-te", "preparatory", "past"]),
            ("置いておく", "置く", V5, &["-te", "preparatory"]),
            ("置いとく", "置く", V5, &["-te", "preparatory"]),
            ("食べておく", "食べる", V1, &["-te", "preparatory"]),
            ("食べとく", "食べる", V1, &["-te", "preparatory"]),
            ("来ておいた", "来る", VK, &["-te", "preparatory", "past"]),
            ("来とく", "来る", VK, &["-te", "preparatory"]),
            ("しておく", "する", VS, &["-te", "preparatory"]),
            ("しといた", "する", VS, &["-te", "preparatory", "past"]),
            ("よんでおいた", "よむ", V5, &["-te", "preparatory", "past"]),
        ] {
            let result = lookup(query);
            assert_eq!(
                result,
                deinflected(query, form, classes, inflections),
                "{query}"
            );
            assert_eq!(result.groups.len(), 1, "{query}");
        }
        let reading = lookup("読んでおいた");
        assert_eq!(reading.groups[0].frequencies[0].data, serde_json::json!(3));
        assert_eq!(reading.groups[0].pitches.len(), 1);
        assert_eq!(
            serde_json::to_value(&reading).unwrap()["groups"][0]["deinflection"],
            serde_json::json!({"form": "読む", "inflections": ["-te", "preparatory", "past"]})
        );
        // A する-noun is reached through its する verb, as in Task 0104.
        for (query, inflections) in [
            ("勉強しておく", &["-te", "preparatory"][..]),
            ("勉強しておきます", &["-te", "preparatory", "polite"]),
            ("勉強しておいた", &["-te", "preparatory", "past"]),
            ("勉強しとく", &["-te", "preparatory"]),
            ("勉強しといた", &["-te", "preparatory", "past"]),
        ] {
            assert_eq!(
                lookup(query),
                as_noun(query, "勉強", inflections),
                "{query}"
            );
        }
        // Every form, in candidate order: きとく is 来る's and the ichidan 着る's.
        let kitoku = lookup("きとく");
        let mut expected = deinflected("きとく", "くる", VK, &["-te", "preparatory"]);
        expected
            .groups
            .extend(deinflected("きとく", "きる", V1, &["-te", "preparatory"]).groups);
        assert_eq!(
            kitoku
                .groups
                .iter()
                .map(|group| group.expression.as_str())
                .collect::<Vec<_>>(),
            ["来る", "着る"]
        );
        assert_eq!(kitoku, expected);
        // A longer query keeps its longest start; five steps are followed, seven are not, so
        // the longest start of 読んでおいていませんでした is 読んでおいていません.
        assert_eq!(
            lookup("読んでおいたよ"),
            deinflected("読んでおいた", "読む", V5, &["-te", "preparatory", "past"])
        );
        assert_eq!(
            lookup("読んでおきませんでした"),
            deinflected(
                "読んでおきませんでした",
                "読む",
                V5,
                &["-te", "preparatory", "polite", "negative", "past"]
            )
        );
        assert_eq!(
            lookup("読んでおいていませんでした"),
            deinflected(
                "読んでおいていません",
                "読む",
                V5,
                &[
                    "-te",
                    "preparatory",
                    "-te",
                    "progressive",
                    "polite",
                    "negative"
                ]
            )
        );
        // Exact matches are unchanged, the progressive and the completive too.
        for query in [
            "置く", "おく", "解く", "説く", "とく", "退く", "どく", "読む",
        ] {
            let exact = lookup(query);
            assert_eq!(exact.text, query);
            assert!(!exact.groups.is_empty(), "{query}");
            assert_eq!(
                exact.groups,
                lookup_from_store(&connection, query).unwrap(),
                "{query}"
            );
        }
        assert_eq!(
            lookup("読んでいる"),
            deinflected("読んでいる", "読む", V5, &["-te", "progressive"])
        );
        assert_eq!(
            lookup("読んでしまった"),
            deinflected("読んでしまった", "読む", V5, &["-te", "completive", "past"])
        );
        // A form matched only by a left-out dictionary is skipped until it is chosen again.
        for query in ["泳いでおいた", "泳いどいた"] {
            assert_eq!(
                lookup(query),
                TermLookup {
                    text: query.into(),
                    groups: Vec::new(),
                }
            );
        }
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        for query in ["泳いでおいた", "泳いどいた"] {
            assert_eq!(
                winning_start(lookup_longest_start_from_store(&connection, query).unwrap()),
                deinflected(query, "泳ぐ", V5, &["-te", "preparatory", "past"]),
                "{query}"
            );
        }
    }

    #[test]
    fn a_start_lists_every_dictionary_form_it_matches() {
        let directory = tempdir().unwrap();
        let forms = fixture_with(
            directory.path(),
            "forms.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Forms","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["下","した","n","",0,["below"],1,""],
                        ["する","","vs","vs",0,["to do"],2,""],
                        ["北","きた","n","",0,["north"],3,""],
                        ["来る","くる","vk","vk",0,["to come"],4,""],
                        ["着る","きる","v1","v1",0,["to wear"],5,""],
                        ["切る","きる","v5","v5",0,["to cut"],6,""],
                        ["行く","いく","v5","v5",0,["to go"],7,""],
                        ["言う","いう","v5","v5",0,["to say"],8,""],
                        ["要る","いる","v5","v5",0,["to need"],9,""],
                        ["居る","いる","v1","v1",0,["to be"],10,""]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["言う","freq",7],["言う","pitch",{"reading":"いう","pitches":[{"position":0}]}]]"#,
                ),
            ],
        );
        // A second way to reach 来る: stored as v1, which 来て's て ending also reaches.
        let twice = fixture_with(
            directory.path(),
            "twice.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Twice","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["来る","くる","v1","v1",0,["to come (as v1)"],1,""]]"#,
                ),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["逝く","いく","v5","v5",0,["to pass away"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&forms, &twice, &off] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 3, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| {
            winning_start(lookup_longest_start_from_store(&connection, query).unwrap())
        };
        // Each group as (expression, dictionary form, inflections), in order.
        let listed = |lookup: &TermLookup| {
            lookup
                .groups
                .iter()
                .map(|group| {
                    let (form, inflections) = group.deinflection.as_ref().map_or(
                        (String::new(), String::new()),
                        |deinflection| {
                            (
                                deinflection.form.clone(),
                                deinflection.inflections.join(", "),
                            )
                        },
                    );
                    (group.expression.clone(), form, inflections)
                })
                .collect::<Vec<_>>()
        };
        let row = |expression: &str, form: &str, inflections: &str| {
            (
                expression.to_owned(),
                form.to_owned(),
                inflections.to_owned(),
            )
        };
        use super::super::deinflect::{V1, V5, VK, VS};

        // Kana dictionary forms precede kanji-only exact reading matches.
        let shita = lookup("した");
        assert_eq!(shita.text, "した");
        assert_eq!(
            listed(&shita),
            [row("する", "する", "past"), row("下", "", "")]
        );
        let mut expected = as_form(
            lookup_classes_from_store(&connection, "する", Some(VS)).unwrap(),
            "する",
            &["past"],
        );
        expected.extend(lookup_from_store(&connection, "した").unwrap());
        assert_eq!(shita.groups, expected);
        // Only terms whose rules name a form's class are listed: 切る (v5) is not the ichidan
        // きる that た leaves.
        assert_eq!(
            listed(&lookup("きた")),
            [
                row("北", "", ""),
                row("来る", "くる", "past"),
                row("着る", "きる", "past"),
            ]
        );
        // Several dictionary forms, without an exact match, each with its own metadata; 居る
        // (v1) is not the godan いる, and 逝く is in a left-out dictionary.
        let itta = lookup("いった");
        assert_eq!(
            listed(&itta),
            [
                row("行く", "いく", "past"),
                row("言う", "いう", "past"),
                row("要る", "いる", "past"),
            ]
        );
        assert_eq!(
            itta.groups,
            [
                as_form(
                    lookup_classes_from_store(&connection, "いく", Some(V5)).unwrap(),
                    "いく",
                    &["past"]
                ),
                as_form(
                    lookup_classes_from_store(&connection, "いう", Some(V5)).unwrap(),
                    "いう",
                    &["past"]
                ),
                as_form(
                    lookup_classes_from_store(&connection, "いる", Some(V5)).unwrap(),
                    "いる",
                    &["past"]
                ),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
        );
        assert_eq!(itta.groups[1].frequencies[0].data, serde_json::json!(7));
        assert_eq!(itta.groups[1].pitches.len(), 1);
        // The longest matching start still wins, with all of its forms.
        let longer = lookup("いったよ");
        assert_eq!(longer.text, "いった");
        assert_eq!(longer.groups, itta.groups);
        // A group reached more than one way is listed once, the first way: 来て reaches 来る
        // as 来る (vk) and then as an ichidan verb (v1), which the second dictionary stores.
        let kite = lookup("来て");
        assert_eq!(listed(&kite), [row("来る", "来る", "-te")]);
        assert_eq!(
            kite.groups,
            as_form(
                lookup_classes_from_store(&connection, "来る", Some(VK)).unwrap(),
                "来る",
                &["-te"]
            )
        );
        assert_eq!(
            lookup_classes_from_store(&connection, "来る", Some(V1)).unwrap()[0].terms[0]
                .dictionary_id,
            2
        );
        assert_eq!(
            listed(&lookup("きて")),
            [row("来る", "くる", "-te"), row("着る", "きる", "-te")]
        );
        assert!(lookup("きて").groups[0]
            .terms
            .iter()
            .all(|term| term.dictionary_id == 1));
        assert_eq!(
            serde_json::to_value(&shita).unwrap()["groups"][0]["deinflection"],
            serde_json::json!({"form": "する", "inflections": ["past"]})
        );
        assert_eq!(
            serde_json::to_value(&shita).unwrap()["groups"][1]["deinflection"],
            serde_json::Value::Null
        );
        // Turning the dictionary back on lists its form's terms with the others of that form.
        assert_eq!(
            set_chosen(&connection, 3, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            listed(&winning_start(
                lookup_longest_start_from_store(&connection, "いった").unwrap()
            )),
            [
                row("行く", "いく", "past"),
                row("逝く", "いく", "past"),
                row("言う", "いう", "past"),
                row("要る", "いる", "past"),
            ]
        );
    }

    #[test]
    fn a_rare_word_and_particle_lists_after_its_word() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["誰が","たが","exp","",0,["whose (poetical)"],1,""],
                        ["誰","だれ","pn","",0,["who"],2,""],
                        ["特に","とくに","adv","",0,["especially"],3,""],
                        ["特","とく","n","",0,["special"],4,""],
                        ["今日","きょう","n","",0,["today"],5,""],
                        ["今日は","こんにちは","int","",0,["hello"],6,""],
                        ["嗅ぐ","かぐ","v5","v5",0,["to smell"],7,""],
                        ["会","かい","n","",0,["meeting"],8,""],
                        ["何","なに","pn","",0,["what"],9,""],
                        ["何も","なにも","adv","",0,["nothing"],10,""],
                        ["彼","かれ","pn","",0,["he"],11,""],
                        ["彼は","かれは","exp","",0,["as for him"],12,""]]"#,
                ),
            ],
        );
        let ranks = fixture_with(
            directory.path(),
            "ranks.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Ranks","revision":"1","format":3,"frequencyMode":"rank-based"}"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["誰","freq",{"reading":"だれ","frequency":{"value":60,"displayValue":"60"}}],
                        ["誰が","freq",{"reading":"たが","frequency":48528}],
                        ["特","freq",550],
                        ["特に","freq",{"value":390}],
                        ["今日","freq",94],
                        ["会","freq",50],
                        ["嗅ぐ","freq",20000],
                        ["何","freq",100],
                        ["何も","freq",1000],
                        ["彼","freq",0],
                        ["彼","freq",{"value":-5}],
                        ["彼は","freq",5000]]"#,
                ),
            ],
        );
        let counts = fixture_with(
            directory.path(),
            "counts.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Counts","revision":"1","format":3}"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["誰が","freq",1],["誰","freq",900000]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&words, &ranks, &counts] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let order = |query: &str| {
            let lookup = lookup_longest_start_from_store(&connection, query).unwrap();
            (
                lookup.text,
                lookup
                    .groups
                    .iter()
                    .map(|group| (group.text.clone(), group.reading.clone()))
                    .collect::<Vec<_>>(),
            )
        };
        let pairs = |items: &[(&str, &str)]| {
            items
                .iter()
                .map(|(text, reading)| (text.to_string(), reading.to_string()))
                .collect::<Vec<_>>()
        };
        // 誰が is 800 times rarer than 誰: the word comes first and names the lookup.
        assert_eq!(
            order("誰がやった"),
            ("誰".into(), pairs(&[("誰", "だれ"), ("誰が", "たが")]))
        );
        // A rank of 0 or below is no rank: 彼 has none, so the ranked 彼は stays first.
        assert_eq!(
            order("彼はいい"),
            ("彼は".into(), pairs(&[("彼は", "かれは"), ("彼", "かれ")]))
        );
        // 特に is more common than 特, and 今日は has no rank: the longest start stays first
        // for the first, the word moves up for the second.
        assert_eq!(
            order("特にない"),
            ("特に".into(), pairs(&[("特に", "とくに"), ("特", "とく")]))
        );
        assert_eq!(
            order("今日は晴れ"),
            (
                "今日".into(),
                pairs(&[("今日", "きょう"), ("今日は", "こんにちは")])
            )
        );
        // An exact whole query keeps only its own groups.
        assert_eq!(order("誰が"), ("誰が".into(), pairs(&[("誰が", "たが")])));
        // A longest start reached as an inflection never yields: かいで is 嗅ぐ (-te), however
        // much rarer than 会 (かい) and で.
        assert_eq!(
            order("かいで"),
            (
                "かいで".into(),
                pairs(&[("かいで", "かぐ"), ("かい", "かい")])
            )
        );
        // Exactly ten times rarer is not more than ten times: the longest start stays first.
        assert_eq!(
            order("何もない"),
            ("何も".into(), pairs(&[("何も", "なにも"), ("何", "なに")]))
        );
        // Each frequency row carries its source's declared mode, or none.
        let modes = serde_json::to_value(
            &lookup_longest_start_from_store(&connection, "誰が")
                .unwrap()
                .groups[0]
                .frequencies,
        )
        .unwrap();
        assert_eq!(modes[0]["frequencyMode"], "rank-based");
        assert!(modes[1].get("frequencyMode").is_none());
        // Without a rank-based dictionary (occurrence counts only) the longest start leads.
        let ranks: i64 = connection
            .query_row(
                "SELECT id FROM dictionaries WHERE title = 'Ranks'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        set_chosen(&connection, ranks, false).unwrap();
        assert_eq!(
            order("誰がやった"),
            ("誰が".into(), pairs(&[("誰が", "たが"), ("誰", "だれ")]))
        );
        // A result limit cuts every group past it.
        let limited = lookup_longest_start_limited(
            &connection,
            "誰がやった",
            &SourcePolicy::default(),
            Some(1),
        )
        .unwrap();
        assert_eq!(limited.groups.len(), 1);
    }

    #[test]
    fn an_unranked_exact_or_less_inflected_entry_follows_the_ranked_dictionary_form() {
        let directory = tempdir().unwrap();
        let words = fixture_with(
            directory.path(),
            "words.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Words","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["書いた","かいた","","",0,["past of 書く (learner's entry)"],1,""],
                        ["書く","かく","v5","v5",0,["to write"],2,""],
                        ["見て","みて","","",0,["an album"],3,""],
                        ["見る","みる","v1","v1",0,["to see"],4,""],
                        ["高さ","たかさ","n","",0,["height"],5,""],
                        ["高い","たかい","adj-i","adj-i",0,["high"],6,""],
                        ["食べさせる","たべさせる","v1","v1",0,["to feed"],7,""],
                        ["食べる","たべる","v1","v1",0,["to eat"],8,""],
                        ["ございます","ございます","exp","",0,["to be (polite)"],9,""],
                        ["ござる","ござる","v5","v5",0,["to be (archaic)"],10,""]]"#,
                ),
            ],
        );
        let ranks = fixture_with(
            directory.path(),
            "ranks.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Ranks","revision":"1","format":3,"frequencyMode":"rank-based"}"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["書く","freq",263],["見る","freq",36],["高さ","freq",2903],
                        ["高い","freq",265],["食べる","freq",184],["ございます","freq",917],
                        ["ござる","freq",1431]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&words, &ranks] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let order = |query: &str| {
            let lookup = lookup_longest_start_from_store(&connection, query).unwrap();
            (
                lookup.text,
                lookup
                    .groups
                    .iter()
                    .map(|group| group.expression.clone())
                    .collect::<Vec<_>>(),
            )
        };
        // An exact entry no frequency list knows follows the ranked dictionary form, which keeps
        // naming the same start.
        assert_eq!(
            order("書いた。"),
            ("書いた".into(), vec!["書く".into(), "書いた".into()])
        );
        assert_eq!(
            order("見て"),
            ("見て".into(), vec!["見る".into(), "見て".into()])
        );
        // So does a less inflected candidate.
        assert_eq!(
            order("食べさせられた"),
            (
                "食べさせられた".into(),
                vec!["食べる".into(), "食べさせる".into()]
            )
        );
        // A ranked exact entry leads, however much rarer than the dictionary form.
        assert_eq!(
            order("高さ"),
            ("高さ".into(), vec!["高さ".into(), "高い".into()])
        );
        assert_eq!(
            order("ございます"),
            (
                "ございます".into(),
                vec!["ございます".into(), "ござる".into()]
            )
        );
        // Without a rank-based dictionary nothing moves.
        let ranks: i64 = connection
            .query_row(
                "SELECT id FROM dictionaries WHERE title = 'Ranks'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        set_chosen(&connection, ranks, false).unwrap();
        assert_eq!(
            order("書いた。"),
            ("書いた".into(), vec!["書いた".into(), "書く".into()])
        );
        assert_eq!(
            order("食べさせられた"),
            (
                "食べさせられた".into(),
                vec!["食べさせる".into(), "食べる".into()]
            )
        );
    }

    /// Each group of a lookup in `language` as (text, expression).
    fn language_lookup(
        connection: &Connection,
        query: &str,
        language: Language,
    ) -> Vec<(String, String)> {
        let sources = language_sources(connection, &SourcePolicy::default(), language).unwrap();
        lookup_longest_start_in(connection, query, &sources, language, None, GLOSSARY_LIMITS)
            .unwrap()
            .groups
            .into_iter()
            .map(|group| (group.text, group.expression))
            .collect()
    }

    fn pairs(groups: &[(&str, &str)]) -> Vec<(String, String)> {
        groups
            .iter()
            .map(|&(text, expression)| (text.to_owned(), expression.to_owned()))
            .collect()
    }

    #[test]
    fn text_in_another_normal_form_or_wrapped_in_the_source_meets_its_headword() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for (name, language, terms) in [
            (
                "fr",
                "fr",
                r#"[["café","","n","n",0,["coffee"],1,""],["école","","n","n",0,["school"],2,""]]"#,
            ),
            ("vi", "vi", r#"[["Tiếng","","n","n",0,["language"],1,""]]"#),
            // A Hindi dictionary that writes ढ़ precomposed (U+095D) is stored in NFC.
            (
                "hi",
                "hi",
                "[[\"प\u{95D}ना\",\"\",\"v\",\"v\",0,[\"to read\"],1,\"\"]]",
            ),
            (
                "en",
                "en",
                r#"[["look","","v","v",0,["to see"],1,""],["look up","","v","v",0,["to search"],2,""],["hyphen","","n","n",0,["a mark"],3,""]]"#,
            ),
        ] {
            let archive = fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    (
                        "index.json",
                        &format!(
                            r#"{{"title":"{name}","revision":"1","format":3,"sourceLanguage":"{language}"}}"#
                        ),
                    ),
                    ("term_bank_1.json", terms),
                ],
            );
            assert_eq!(
                import_one_into(&mut connection, &archive, Language::Japanese).0,
                ImportStatus::Imported
            );
        }
        let stored: String = connection
            .query_row(
                "SELECT expression FROM terms t JOIN dictionaries d ON d.id = t.dictionary WHERE d.language = 'hi'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, "पढ\u{93C}ना");
        // Decomposed text (a macOS-made book) names its matched text as scanned.
        assert_eq!(
            language_lookup(&connection, "cafe\u{301} noir", Language::French),
            pairs(&[("cafe\u{301}", "café")])
        );
        assert_eq!(
            language_lookup(&connection, "E\u{301}cole", Language::French),
            pairs(&[("E\u{301}cole", "école")])
        );
        assert_eq!(
            language_lookup(
                &connection,
                "Tie\u{302}\u{301}ng Việt",
                Language::Vietnamese
            ),
            pairs(&[("Tie\u{302}\u{301}ng", "Tiếng")])
        );
        // Precomposed ढ़ in the book, through the Hindi rules (written decomposed).
        assert_eq!(
            language_lookup(&connection, "प\u{95D}ता है", Language::Hindi),
            pairs(&[("प\u{95D}ता", "पढ\u{93C}ना")])
        );
        // A line break and the source's indentation between a phrasal verb's words, a tab, a
        // no-break space; the matched text covers them as the book has them.
        assert_eq!(
            language_lookup(&connection, "looked\n   up at him", Language::English),
            pairs(&[("looked\n   up", "look up"), ("looked", "look")])
        );
        assert_eq!(
            language_lookup(&connection, "looked\tup", Language::English),
            pairs(&[("looked\tup", "look up"), ("looked", "look")])
        );
        assert_eq!(
            language_lookup(&connection, "look\u{A0}up", Language::English),
            pairs(&[("look\u{A0}up", "look up")])
        );
        // A soft hyphen stays inside its word.
        assert_eq!(
            language_lookup(&connection, "hy\u{AD}phen.", Language::English),
            pairs(&[("hy\u{AD}phen", "hyphen")])
        );
    }

    #[test]
    fn a_ranked_group_leads_its_start_outside_japanese_too() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for (name, language, bank, rows) in [
            (
                "en",
                "en",
                "term_bank_1.json",
                r#"[["running","","n","n",0,["the act"],1,""],["run","","v","v",0,["to move fast"],2,""]]"#,
            ),
            (
                "en-ranks",
                "en",
                "term_meta_bank_1.json",
                r#"[["run","freq",120]]"#,
            ),
        ] {
            let archive = fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    (
                        "index.json",
                        &format!(
                            r#"{{"title":"{name}","revision":"1","format":3,"sourceLanguage":"{language}","frequencyMode":"rank-based"}}"#
                        ),
                    ),
                    (bank, rows),
                ],
            );
            assert_eq!(
                import_one_into(&mut connection, &archive, Language::Japanese).0,
                ImportStatus::Imported
            );
        }
        // A start's first ranked group leads, in every language (architecture.md, Lookup
        // language): an unranked exact word follows a ranked dictionary form.
        assert_eq!(
            language_lookup(&connection, "Running fast", Language::English),
            pairs(&[("Running", "run"), ("Running", "running")])
        );
    }

    #[test]
    fn an_elided_word_is_a_start_and_an_e_stem_leads_its_bare_stem() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for (name, language, terms) in [
            (
                "it",
                "it",
                r#"[["cos'","","n","n",0,["what"],1,""],["essere","","v","v",0,["to be"],2,""],["quand'","","adv","adv",0,["when"],3,""]]"#,
            ),
            (
                "it2",
                "it",
                r#"[["dov'è","","adv","adv",0,["where is"],1,""],["dov'","","adv","adv",0,["where"],2,""]]"#,
            ),
            (
                "fr",
                "fr",
                r#"[["homme","","n","n",0,["man"],1,""],["aujourd'hui","","adv","adv",0,["today"],2,""],["aujourd","","n","n",0,["not a word"],3,""]]"#,
            ),
            (
                "en",
                "en",
                r#"[["hop","","v","v",0,["to jump"],1,""],["hope","","v","v",0,["to wish"],2,""],["us","","pron","",0,["we"],3,""],["use","","v","v",0,["to employ"],4,""]]"#,
            ),
        ] {
            let archive = fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    (
                        "index.json",
                        &format!(
                            r#"{{"title":"{name}","revision":"1","format":3,"sourceLanguage":"{language}"}}"#
                        ),
                    ),
                    ("term_bank_1.json", terms),
                ],
            );
            import_one_into(&mut connection, &archive, Language::Japanese);
        }
        let first = |query: &str, language| {
            language_lookup(&connection, query, language)
                .into_iter()
                .next()
        };
        let pair = |text: &str, expression: &str| Some((text.to_owned(), expression.to_owned()));
        assert_eq!(
            first("cos'è successo", Language::Italian),
            pair("cos'", "cos'")
        );
        assert_eq!(
            first("Quand\u{2019}ecco", Language::Italian),
            pair("Quand\u{2019}", "quand'")
        );
        // A whole contraction the dictionary lists wins.
        assert_eq!(
            first("dov'è andato", Language::Italian),
            pair("dov'è", "dov'è")
        );
        // French elision and a whole word with an apostrophe are unchanged.
        assert_eq!(
            language_lookup(&connection, "l'homme", Language::French),
            pairs(&[("l'homme", "homme")])
        );
        assert_eq!(
            language_lookup(&connection, "aujourd'hui il", Language::French),
            pairs(&[("aujourd'hui", "aujourd'hui")])
        );
        // English: a verb in -e before the bare stem it also looks like.
        for (query, expression) in [("hoped", "hope"), ("hoping", "hope"), ("using", "use")] {
            assert_eq!(first(query, Language::English), pair(query, expression));
        }
    }

    #[test]
    fn a_word_before_a_closing_quote_is_looked_up_by_itself() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let archive = fixture_with(
            directory.path(),
            "en.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"en","revision":"1","format":3,"sourceLanguage":"en"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["nonsense","","n","n",0,["silly talk"],1,""],
                        ["see","","v","v",0,["to look"],2,""],
                        ["cat","","n","n",0,["an animal"],3,""],
                        ["dog","","n","n",0,["an animal"],4,""]]"#,
                ),
            ],
        );
        import_one_into(&mut connection, &archive, Language::Japanese);
        let first = |query: &str| {
            language_lookup(&connection, query, Language::English)
                .into_iter()
                .next()
        };
        let pair = |text: &str, expression: &str| Some((text.to_owned(), expression.to_owned()));
        assert_eq!(
            first("nonsense\u{2019} he said"),
            pair("nonsense", "nonsense")
        );
        assert_eq!(first("see' and"), pair("see", "see"));
        assert_eq!(first("see\u{2019}"), pair("see", "see"));
        // An apostrophe before a letter stays inside its word: cat's is the possessive of cat,
        // never cat alone.
        assert_eq!(first("cat's tail"), pair("cat's", "cat"));
        assert_eq!(first("dogs' tails"), pair("dogs'", "dog"));
    }

    #[test]
    fn a_scan_from_a_later_part_of_a_hyphenated_word_tries_only_starts_reaching_into_it() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for (name, terms) in [
            (
                "whole",
                r#"[["peut-être","","adv","",0,["maybe"],1,""],
                    ["être","","v","",0,["to be"],2,""],
                    ["est","","v","",0,["is"],3,""]]"#,
            ),
            (
                "parts",
                r#"[["peut","","v","",0,["can"],1,""],
                    ["dis","","v","",0,["say"],2,""],
                    ["moi","","pron","",0,["me"],3,""]]"#,
            ),
        ] {
            let archive = fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    (
                        "index.json",
                        &format!(
                            r#"{{"title":"{name}","revision":"1","format":3,"sourceLanguage":"fr"}}"#
                        ),
                    ),
                    ("term_bank_1.json", terms),
                ],
            );
            import_one_into(&mut connection, &archive, Language::Japanese);
        }
        let reaching = |query: &str, reach| {
            let sources =
                language_sources(&connection, &SourcePolicy::default(), Language::French).unwrap();
            lookup_longest_start_reaching(
                &connection,
                query,
                &sources,
                Language::French,
                None,
                GLOSSARY_LIMITS,
                reach,
            )
            .unwrap()
            .groups
            .into_iter()
            .map(|group| (group.text, group.expression))
            .collect::<Vec<_>>()
        };
        // On the ê of peut-être: the whole word, never peut.
        assert_eq!(
            reaching("peut-être est", 5),
            pairs(&[("peut-être", "peut-être")])
        );
        // On dis of dis-moi nothing changes; on moi, no start reaching into it matches, so the
        // Reader looks moi up alone.
        assert_eq!(reaching("dis-moi", 0), pairs(&[("dis", "dis")]));
        assert!(reaching("dis-moi", 4).is_empty());
        assert_eq!(reaching("moi", 0), pairs(&[("moi", "moi")]));
    }

    #[test]
    fn japanese_is_looked_up_as_written_and_a_decomposed_kana_is_one_character() {
        let directory = tempdir().unwrap();
        let archive = fixture_with(
            directory.path(),
            "ja.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"ja","revision":"1","format":3,"sourceLanguage":"ja"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["ファン","","n","",0,["fan"],1,""],
                        ["踏む","ふむ","v5","v5",0,["to step on"],2,""],
                        ["シーン","","n","",0,["scene"],3,""],
                        ["死ぬ","しぬ","v5","v5",0,["to die"],4,""],
                        ["か","","prt","",0,["question particle"],5,""],
                        ["が","","prt","",0,["subject particle"],6,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_one_into(&mut connection, &archive, Language::Japanese);
        // A katakana word before a particle is that word, never a kana reading of the two
        // (ファンで is not ふんで, a form of 踏む).
        assert_eq!(
            language_lookup(&connection, "ファンです", Language::Japanese),
            pairs(&[("ファン", "ファン")])
        );
        assert_eq!(
            language_lookup(&connection, "シーンで", Language::Japanese),
            pairs(&[("シーン", "シーン")])
        );
        // A decomposed が is one character: no start ends before its mark.
        assert_eq!(
            language_lookup(&connection, "か\u{3099}", Language::Japanese),
            pairs(&[("か\u{3099}", "が")])
        );
    }

    #[test]
    fn an_english_lookup_deinflects_tries_other_spellings_and_uses_english_dictionaries() {
        let directory = tempdir().unwrap();
        let english = fixture_with(
            directory.path(),
            "english.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"English","revision":"1","format":3,"sourceLanguage":"en"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["walk","","v","v",0,["to move on foot"],1,""],
                        ["run","","v","v",0,["to move fast"],2,""],
                        ["running","","n","n",0,["the act of running"],3,""],
                        ["look","","v","v",0,["to use one's eyes"],4,""],
                        ["look up","","v","v",0,["to search for"],5,""],
                        ["give up","","v","v_phr",0,["to stop trying"],6,""],
                        ["city","","n","n",0,["a large town"],7,""],
                        ["London","","n","n",0,["a city"],8,""],
                        ["lo","","intj","",0,["look!"],9,""],
                        ["cat","","n","n",0,["a feline"],10,""],
                        ["happy","","adj","adj",0,["glad"],11,""],
                        ["walk","","","",0,["not a verb"],12,""]]"#,
                ),
            ],
        );
        let japanese = fixture_with(
            directory.path(),
            "japanese.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Japanese","revision":"1","format":3,"sourceLanguage":"ja"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["walk","","","",0,["ウォーク"],1,""],
                        ["読む","よむ","v5","v5",0,["to read"],2,""]]"#,
                ),
            ],
        );
        let untagged = fixture_with(
            directory.path(),
            "untagged.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Untagged","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["happy","","adj","adj",0,["untagged glad"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        // A declared language wins over the one imported into; an undeclared dictionary goes
        // where it was imported.
        assert_eq!(
            import_one_into(&mut connection, &english, Language::Japanese).0,
            ImportStatus::Imported
        );
        assert_eq!(
            import_one_into(&mut connection, &japanese, Language::English).0,
            ImportStatus::Imported
        );
        assert_eq!(
            import_one_into(&mut connection, &untagged, Language::English).0,
            ImportStatus::Imported
        );
        assert_eq!(
            list_from_store(&connection)
                .unwrap()
                .into_iter()
                .map(|dictionary| (dictionary.title, dictionary.language))
                .collect::<Vec<_>>(),
            [
                ("English".to_owned(), Language::English),
                ("Japanese".to_owned(), Language::Japanese),
                ("Untagged".to_owned(), Language::English),
            ]
        );
        let lookup = |connection: &Connection, query: &str, language| {
            let sources = language_sources(connection, &SourcePolicy::default(), language).unwrap();
            lookup_longest_start_in(connection, query, &sources, language, None, GLOSSARY_LIMITS)
                .unwrap()
        };
        // Each group as (text, expression, its dictionary form's inflections, dictionaries).
        let english_groups = |query: &str| {
            lookup(&connection, query, Language::English)
                .groups
                .into_iter()
                .map(|group| {
                    (
                        group.text,
                        group.expression,
                        group
                            .deinflection
                            .map(|deinflection| deinflection.inflections)
                            .unwrap_or_default(),
                        group
                            .terms
                            .into_iter()
                            .map(|term| term.dictionary_title)
                            .collect::<Vec<_>>(),
                    )
                })
                .collect::<Vec<_>>()
        };
        let group = |text: &str, expression: &str, inflections: &[&str], titles: &[&str]| {
            (
                text.to_owned(),
                expression.to_owned(),
                inflections.iter().map(|&name| name.to_owned()).collect(),
                titles.iter().map(|&title| title.to_owned()).collect(),
            )
        };
        // An inflection reaches terms of its word class and terms naming none, and a start must
        // end a word, so walked is never also look's lo or wal.
        assert_eq!(
            english_groups("walked"),
            [group("walked", "walk", &["past"], &["English", "English"])]
        );
        assert_eq!(
            english_groups("looked"),
            [group("looked", "look", &["past"], &["English"])]
        );
        // A capitalized word matches its lowercase entries, exact ones first, naming the text as
        // scanned.
        assert_eq!(
            english_groups("Running fast"),
            [
                group("Running", "running", &[], &["English"]),
                group("Running", "run", &["-ing"], &["English"]),
            ]
        );
        assert_eq!(
            english_groups("london's"),
            [group("london's", "London", &["possessive"], &["English"])]
        );
        assert_eq!(
            english_groups("cat\u{2019}s"),
            [group("cat\u{2019}s", "cat", &["possessive"], &["English"])]
        );
        assert_eq!(
            english_groups("cities"),
            [group("cities", "city", &["plural"], &["English"])]
        );
        // Phrasal verbs, with or without an interposed object, before their shorter starts.
        assert_eq!(
            english_groups("looked it up."),
            [
                group(
                    "looked it up",
                    "look up",
                    &["past", "interposed object"],
                    &["English"]
                ),
                group("looked", "look", &["past"], &["English"]),
            ]
        );
        assert_eq!(
            english_groups("gives up"),
            [group(
                "gives up",
                "give up",
                &["third person singular"],
                &["English"]
            ),]
        );
        // A lookup uses only its language's dictionaries.
        assert_eq!(
            english_groups("unhappy"),
            [group(
                "unhappy",
                "happy",
                &["un-"],
                &["English", "Untagged"]
            )]
        );
        assert_eq!(
            english_groups("walk"),
            [group("walk", "walk", &[], &["English", "English"])]
        );
        let japanese_walk = lookup(&connection, "walk", Language::Japanese);
        assert_eq!(japanese_walk.groups.len(), 1);
        assert_eq!(japanese_walk.groups[0].terms.len(), 1);
        assert_eq!(
            japanese_walk.groups[0].terms[0].dictionary_title,
            "Japanese"
        );
        assert!(lookup(&connection, "happy", Language::Japanese)
            .groups
            .is_empty());
        // English applies no Japanese rule, and Japanese no English one.
        assert!(english_groups("読んだ").is_empty());
        assert!(lookup(&connection, "walked", Language::Japanese)
            .groups
            .iter()
            .all(|group| group.deinflection.is_none()));
        assert_eq!(
            lookup(&connection, "読んだ", Language::Japanese).groups[0].expression,
            "読む"
        );
        // Moving a dictionary moves its entries to the other language's lookups.
        let untagged_id = list_from_store(&connection).unwrap()[2].id;
        assert_eq!(
            set_language_in_store(&connection, &[untagged_id, 999], Language::Japanese).unwrap(),
            1
        );
        assert!(lookup(&connection, "happy", Language::Japanese).groups[0]
            .terms
            .iter()
            .all(|term| term.dictionary_title == "Untagged"));
        assert_eq!(
            english_groups("unhappy"),
            [group("unhappy", "happy", &["un-"], &["English"])]
        );
        // A selection made of Japanese dictionaries selects all of English's for English.
        let japanese_ids = list_from_store(&connection)
            .unwrap()
            .into_iter()
            .filter(|dictionary| dictionary.language == Language::Japanese)
            .map(|dictionary| dictionary.id)
            .collect::<Vec<_>>();
        let chosen = SourcePolicy {
            definitions: super::super::sources::SourceSelection::Selected {
                ids: japanese_ids.clone(),
            },
            ..SourcePolicy::default()
        };
        assert_eq!(
            language_sources(&connection, &chosen, Language::English)
                .unwrap()
                .definitions,
            super::super::sources::SourceSelection::Selected {
                ids: vec![list_from_store(&connection).unwrap()[0].id]
            }
        );
        assert_eq!(
            language_sources(&connection, &chosen, Language::Japanese)
                .unwrap()
                .definitions,
            super::super::sources::SourceSelection::Selected { ids: japanese_ids }
        );
        // With every dictionary in the language, the sources stay as chosen.
        connection
            .execute("UPDATE dictionaries SET language = 'en'", [])
            .unwrap();
        assert_eq!(
            language_sources(&connection, &SourcePolicy::default(), Language::English)
                .unwrap()
                .definitions,
            super::super::sources::SourceSelection::All
        );
    }

    #[test]
    fn a_reading_with_fewer_steps_comes_first() {
        let directory = tempdir().unwrap();
        let korean = fixture_with(
            directory.path(),
            "korean.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Korean","revision":"1","format":3,"sourceLanguage":"ko"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["누다","","v","v",0,["to urinate"],1,""],
                        ["눈다","","non-lemma","v",0,[["누다",["formal non-past indicative"]]],2,""],
                        ["눈","","n","n",0,["eye"],3,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_one_into(&mut connection, &korean, Language::Korean).0,
            ImportStatus::Imported
        );
        let sources =
            language_sources(&connection, &SourcePolicy::default(), Language::Korean).unwrap();
        let lookup = lookup_longest_start_in(
            &connection,
            "눈을",
            &sources,
            Language::Korean,
            None,
            GLOSSARY_LIMITS,
        )
        .unwrap();
        // 눈 with the object particle takes one step; 누다, through its form 눈다, takes two.
        let found: Vec<_> = lookup
            .groups
            .iter()
            .map(|group| {
                let deinflection = group.deinflection.as_ref().unwrap();
                (
                    group.text.as_str(),
                    group.expression.as_str(),
                    deinflection.form.as_str(),
                    deinflection.inflections.join(", "),
                )
            })
            .collect();
        assert_eq!(
            found,
            [
                ("눈을", "눈", "눈", "-을".to_owned()),
                (
                    "눈을",
                    "누다",
                    "누다",
                    "formal non-past indicative, -(으)ㄹ".to_owned()
                ),
            ]
        );
    }

    /// A Turkish dictionary with circumflex spellings and a word the bare one could be read as.
    fn turkish_fixture(directory: &Path, declared: bool) -> PathBuf {
        let index = if declared {
            r#"{"title":"Turkish","revision":"1","format":3,"sourceLanguage":"tr"}"#
        } else {
            r#"{"title":"Turkish","revision":"1","format":3}"#
        };
        fixture_with(
            directory,
            "turkish.zip",
            &[
                ("index.json", index),
                (
                    "term_bank_1.json",
                    r#"[["daimî","","adj","",0,["permanent"],1,""],
                        ["kağıt","","n","n",0,["paper"],2,""],
                        ["da","","conj","",0,["too"],3,""],
                        ["Hâlâ","hâlâ","adv","",0,["still"],4,""],
                        ["kâr","kar","n","n",0,["profit"],5,""]]"#,
                ),
            ],
        )
    }

    fn stored_reading(connection: &Connection, expression: &str) -> String {
        connection
            .query_row(
                "SELECT reading FROM terms WHERE expression = ?1",
                params![expression],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn turkish_lookups_find_a_circumflex_spelling_without_it_and_with_it() {
        let directory = tempdir().unwrap();
        let turkish = turkish_fixture(directory.path(), true);
        let french = fixture_with(
            directory.path(),
            "french.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"French","revision":"1","format":3,"sourceLanguage":"fr"}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["pâte","","n","n",0,["dough"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&turkish, &french] {
            assert_eq!(
                import_one_into(&mut connection, path, Language::English).0,
                ImportStatus::Imported
            );
        }
        assert_eq!(stored_reading(&connection, "daimî"), "daimi");
        assert_eq!(stored_reading(&connection, "pâte"), "pâte");
        let lookup = |text: &str, language: Language| {
            let sources =
                language_sources(&connection, &SourcePolicy::default(), language).unwrap();
            lookup_longest_start_in(&connection, text, &sources, language, None, GLOSSARY_LIMITS)
                .unwrap()
                .groups
                .into_iter()
                .map(|group| (group.expression, group.reading))
                .collect::<Vec<_>>()
        };
        // daimi is daimî before da with a possessive ending; the reading shows as written.
        assert_eq!(
            lookup("daimi", Language::Turkish).first(),
            Some(&("daimî".to_owned(), "daimî".to_owned()))
        );
        assert_eq!(
            lookup("kâğıt", Language::Turkish).first(),
            Some(&("kağıt".to_owned(), "kağıt".to_owned()))
        );
        assert!(lookup("pate", Language::French).is_empty());
    }

    #[test]
    fn turkish_readings_follow_a_dictionary_into_turkish_and_out_and_version_10_keeps_them() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let undeclared = turkish_fixture(directory.path(), false);
        {
            let mut connection = open_store(&database).unwrap();
            assert_eq!(
                import_one_into(&mut connection, &undeclared, Language::Japanese).0,
                ImportStatus::Imported
            );
            assert_eq!(stored_reading(&connection, "daimî"), "daimî");
            let id: i64 = connection
                .query_row("SELECT id FROM dictionaries", [], |row| row.get(0))
                .unwrap();
            assert_eq!(
                set_language_in_store(&connection, &[id], Language::Turkish).unwrap(),
                1
            );
            assert_eq!(stored_reading(&connection, "daimî"), "daimi");
            assert_eq!(stored_reading(&connection, "kağıt"), "kağıt");
            assert_eq!(stored_reading(&connection, "Hâlâ"), "hala");
            assert_eq!(stored_reading(&connection, "kâr"), "kar");
            set_language_in_store(&connection, &[id], Language::English).unwrap();
            // Each reading is the archive's again: one that differs from its headword, and a bare
            // one the archive gave.
            assert_eq!(stored_reading(&connection, "daimî"), "daimî");
            assert_eq!(stored_reading(&connection, "Hâlâ"), "hâlâ");
            assert_eq!(stored_reading(&connection, "kâr"), "kar");
            // A store from before version 10 with a Turkish dictionary.
            connection
                .execute_batch("UPDATE dictionaries SET language = 'tr'; PRAGMA user_version = 9;")
                .unwrap();
        }
        // A step that fails part way leaves version 9 and every reading as it was; the next
        // open retries it.
        {
            let connection = Connection::open(&database).unwrap();
            connection
                .execute_batch(
                    "CREATE TRIGGER refuse BEFORE UPDATE ON terms BEGIN SELECT RAISE(ABORT, 'x'); END;",
                )
                .unwrap();
        }
        assert!(open_store(&database).is_err());
        {
            let connection = Connection::open(&database).unwrap();
            assert_eq!(pragma(&connection, "user_version"), 9);
            assert_eq!(stored_reading(&connection, "daimî"), "daimî");
            connection.execute_batch("DROP TRIGGER refuse;").unwrap();
        }
        let connection = open_store(&database).unwrap();
        assert_eq!(pragma(&connection, "user_version"), SCHEMA_VERSION);
        assert_eq!(stored_reading(&connection, "daimî"), "daimi");
        let id: i64 = connection
            .query_row("SELECT id FROM dictionaries", [], |row| row.get(0))
            .unwrap();
        // Version 10 now keeps the archive's readings too.
        set_language_in_store(&connection, &[id], Language::English).unwrap();
        assert_eq!(stored_reading(&connection, "Hâlâ"), "hâlâ");
        assert_eq!(stored_reading(&connection, "kâr"), "kar");
        set_language_in_store(&connection, &[id], Language::Turkish).unwrap();
        // A version 10 store kept no spelling beside a bare reading; moving out gives a reading
        // that is only its expression's bare spelling the expression, as it did then.
        connection
            .execute_batch(
                "ALTER TABLE terms DROP COLUMN written_reading;
                 ALTER TABLE dictionaries DROP COLUMN has_pronunciation;
                 PRAGMA user_version = 10;",
            )
            .unwrap();
        drop(connection);
        let connection = open_store(&database).unwrap();
        assert_eq!(pragma(&connection, "user_version"), SCHEMA_VERSION);
        set_language_in_store(&connection, &[id], Language::English).unwrap();
        assert_eq!(stored_reading(&connection, "daimî"), "daimî");
        assert_eq!(stored_reading(&connection, "Hâlâ"), "hala");
        assert_eq!(stored_reading(&connection, "kâr"), "kâr");
    }

    #[test]
    fn a_turkish_lookup_shows_the_archives_reading() {
        let directory = tempdir().unwrap();
        let turkish = turkish_fixture(directory.path(), true);
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_one_into(&mut connection, &turkish, Language::Turkish);
        let lookup = |text: &str| {
            let sources =
                language_sources(&connection, &SourcePolicy::default(), Language::Turkish).unwrap();
            let group = lookup_longest_start_in(
                &connection,
                text,
                &sources,
                Language::Turkish,
                None,
                GLOSSARY_LIMITS,
            )
            .unwrap()
            .groups
            .remove(0);
            (group.expression, group.reading)
        };
        assert_eq!(lookup("hala"), ("Hâlâ".to_owned(), "hâlâ".to_owned()));
        assert_eq!(lookup("kar"), ("kâr".to_owned(), "kar".to_owned()));
    }

    #[test]
    fn version_9_puts_each_dictionary_in_its_declared_language_or_japanese() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let tagged = |name: &str, language: Option<&str>| {
            let index = match language {
                Some(language) => format!(
                    r#"{{"title":"{name}","revision":"1","format":3,"sourceLanguage":"{language}"}}"#
                ),
                None => format!(r#"{{"title":"{name}","revision":"1","format":3}}"#),
            };
            fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    ("index.json", &index),
                    ("term_bank_1.json", r#"[["walk","","","",0,["x"],1,""]]"#),
                ],
            )
        };
        let paths = [
            tagged("English", Some("en-US")),
            tagged("Japanese", Some("ja")),
            tagged("French", Some("fr")),
            tagged("Spanish", Some("es")),
            tagged("German", Some("de")),
            tagged("Javanese", Some("jv")),
            tagged("Untagged", None),
        ];
        {
            let mut connection = open_store(&database).unwrap();
            for path in &paths {
                assert_eq!(
                    import_one_into(&mut connection, path, Language::English).0,
                    ImportStatus::Imported
                );
            }
            connection
                .execute_batch(
                    "ALTER TABLE dictionaries DROP COLUMN language; PRAGMA user_version = 8;",
                )
                .unwrap();
        }
        let connection = open_store(&database).unwrap();
        assert_eq!(pragma(&connection, "user_version"), SCHEMA_VERSION);
        assert_eq!(
            list_from_store(&connection)
                .unwrap()
                .into_iter()
                .map(|dictionary| (dictionary.title, dictionary.language))
                .collect::<Vec<_>>(),
            [
                ("English".to_owned(), Language::English),
                ("Japanese".to_owned(), Language::Japanese),
                ("French".to_owned(), Language::French),
                ("Spanish".to_owned(), Language::Spanish),
                ("German".to_owned(), Language::German),
                ("Javanese".to_owned(), Language::Japanese),
                ("Untagged".to_owned(), Language::Japanese),
            ]
        );
    }

    #[test]
    fn arabic_headwords_keep_their_bare_spelling_as_the_reading_lookups_match() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let tagged = |name: &str, language: &str, terms: &str| {
            let index = format!(
                r#"{{"title":"{name}","revision":"1","format":3,"sourceLanguage":"{language}"}}"#
            );
            fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[("index.json", &index), ("term_bank_1.json", terms)],
            )
        };
        let paths = [tagged(
            "Arabic",
            "ar",
            r#"[["كِتَابٌ","","n","",0,["book"],1,""],["قلم","","n","",0,["pen"],2,""]]"#,
        )];
        let readings = |connection: &Connection| {
            connection
                .prepare("SELECT expression, reading FROM terms ORDER BY rowid")
                .unwrap()
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .collect::<Result<Vec<(String, String)>, _>>()
                .unwrap()
        };
        {
            let mut connection = open_store(&database).unwrap();
            for path in &paths {
                assert_eq!(
                    import_one_into(&mut connection, path, Language::Japanese).0,
                    ImportStatus::Imported
                );
            }
            assert_eq!(
                readings(&connection),
                [
                    ("كِتَابٌ".to_owned(), "كتاب".to_owned()),
                    ("قلم".to_owned(), "قلم".to_owned()),
                ]
            );
            let sources =
                language_sources(&connection, &SourcePolicy::default(), Language::Arabic).unwrap();
            for query in ["كتاب", "الكتاب", "كِتَابٌ"] {
                let found = lookup_longest_start_in(
                    &connection,
                    query,
                    &sources,
                    Language::Arabic,
                    None,
                    GLOSSARY_LIMITS,
                )
                .unwrap();
                // The article and the short vowels are spelling variants, not inflections.
                assert_eq!(found.text, query);
                assert_eq!(found.groups.len(), 1, "{query}");
                let group = &found.groups[0];
                assert_eq!(
                    (group.text.as_str(), group.expression.as_str()),
                    (query, "كِتَابٌ")
                );
                assert_eq!(group.reading, "كتاب");
                assert!(group.deinflection.is_none());
                assert_eq!(group.terms[0].glossary, serde_json::json!(["book"]));
            }
        }
    }

    #[test]
    fn a_scanned_query_lists_each_shorter_starts_groups_after_the_longest() {
        let directory = tempdir().unwrap();
        let starts = fixture_with(
            directory.path(),
            "starts.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Starts","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読書","どくしょ","n vs","",0,["reading"],1,""],
                        ["読","よみ","n","",0,["reading (short)"],2,""],
                        ["読","とく","n","",0,["reading (on)"],3,""],
                        ["読む","よむ","v5","v5",0,["to read"],4,""],
                        ["読み","よみ","n","",0,["a reading"],5,""],
                        ["読み方","よみかた","n","",0,["way of reading"],6,""]]"#,
                ),
                ("term_meta_bank_1.json", r#"[["読","freq",9]]"#),
            ],
        );
        let off = fixture_with(
            directory.path(),
            "off.zip",
            &[
                ("index.json", r#"{"title":"Off","revision":"1","format":3}"#),
                (
                    "term_bank_1.json",
                    r#"[["読","どく","n","",0,["reading (off)"],1,""]]"#,
                ),
            ],
        );
        // Every start of あ×10 matches, one group each; うう and う have 20 groups each, and いい
        // has more than the group bound on its own.
        let mut many = (1..=10)
            .map(|length| {
                format!(
                    r#"["{}","","n","",0,["a"],{length},""]"#,
                    "あ".repeat(length)
                )
            })
            .collect::<Vec<_>>();
        for (reading, count) in [("うう", 20), ("う", 20), ("いい", 40)] {
            many.extend((0..count).map(|index| {
                format!(r#"["{reading}{index}","{reading}","n","",0,["x"],{index},""]"#)
            }));
        }
        let many = fixture_with(
            directory.path(),
            "many.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Many","revision":"1","format":3}"#,
                ),
                ("term_bank_1.json", &format!("[{}]", many.join(","))),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&starts, &off, &many] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let lookup = |query: &str| lookup_longest_start_from_store(&connection, query).unwrap();
        // Each group as (start, expression, reading, inflections), in order.
        let listed = |lookup: &TermLookup| {
            lookup
                .groups
                .iter()
                .map(|group| {
                    (
                        group.text.clone(),
                        group.expression.clone(),
                        group.reading.clone(),
                        group
                            .deinflection
                            .as_ref()
                            .map_or(String::new(), |found| found.inflections.join(", ")),
                    )
                })
                .collect::<Vec<_>>()
        };
        let row = |start: &str, expression: &str, reading: &str, inflections: &str| {
            (
                start.to_owned(),
                expression.to_owned(),
                reading.to_owned(),
                inflections.to_owned(),
            )
        };
        // `groups` as `start` lists them.
        let from = |start: &str, mut groups: Vec<TermGroup>| {
            for group in &mut groups {
                group.text = start.into();
            }
            groups
        };

        // The longest start's groups come first, then each shorter start's, with its metadata.
        let reading = lookup("読書する");
        assert_eq!(reading.text, "読書");
        assert_eq!(
            listed(&reading),
            [
                row("読書", "読書", "どくしょ", ""),
                row("読", "読", "よみ", ""),
                row("読", "読", "とく", ""),
            ]
        );
        assert_eq!(
            reading.groups,
            [
                from("読書", lookup_from_store(&connection, "読書").unwrap()),
                from("読", lookup_from_store(&connection, "読").unwrap()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
        );
        assert_eq!(reading.groups[1].frequencies[0].data, serde_json::json!(9));
        // A shorter start's forms follow its exact groups: 読み lists its own 読み, then 読む
        // (continuative).
        assert_eq!(
            listed(&lookup("読み方を")),
            [
                row("読み方", "読み方", "よみかた", ""),
                row("読み", "読み", "よみ", ""),
                row("読み", "読む", "よむ", "continuative"),
                row("読", "読", "よみ", ""),
                row("読", "読", "とく", ""),
            ]
        );
        // A group reached by two starts is listed once, with the longer start and its way:
        // 読みます reaches 読む as polite, and its start 読み reaches it again as continuative.
        let polite = lookup("読みますよ");
        assert_eq!(polite.text, "読みます");
        assert_eq!(
            listed(&polite),
            [
                row("読みます", "読む", "よむ", "polite"),
                row("読み", "読み", "よみ", ""),
                row("読", "読", "よみ", ""),
                row("読", "読", "とく", ""),
            ]
        );
        // A deinflected whole query also lists its shorter starts.
        assert_eq!(listed(&lookup("読みます"))[1..], listed(&polite)[1..]);
        // A query matched exactly as a whole is unchanged: its own groups and forms only.
        for query in ["読む", "読書", " 読み方 ", "読"] {
            let text = query.trim();
            assert_eq!(
                lookup(query),
                TermLookup {
                    text: text.into(),
                    groups: from(text, lookup_from_store(&connection, text).unwrap()),
                }
            );
        }
        assert_eq!(
            listed(&lookup("読み")),
            [
                row("読み", "読み", "よみ", ""),
                row("読み", "読む", "よむ", "continuative"),
            ]
        );
        // A start matched only by a left-out dictionary is skipped until it is chosen,
        // then listed after that start's other groups.
        assert!(!listed(&lookup("読書する")).contains(&row("読", "読", "どく", "")));
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            listed(&lookup("読書する"))[1..],
            [
                row("読", "読", "よみ", ""),
                row("読", "読", "とく", ""),
                row("読", "読", "どく", ""),
            ]
        );
        // At most `MAX_LISTED_STARTS` starts are listed, longest first.
        let a = lookup(&format!("{}x", "あ".repeat(10)));
        assert_eq!(a.text, "あ".repeat(10));
        assert_eq!(
            a.groups
                .iter()
                .map(|group| group.text.chars().count())
                .collect::<Vec<_>>(),
            (10 - MAX_LISTED_STARTS + 1..=10).rev().collect::<Vec<_>>()
        );
        // Shorter starts fill the list up to `MAX_LISTED_GROUPS` groups...
        let u = lookup("ううx");
        assert_eq!(u.groups.len(), MAX_LISTED_GROUPS);
        assert_eq!(
            u.groups.iter().filter(|group| group.text == "うう").count(),
            20
        );
        assert_eq!(
            u.groups[20..],
            from("う", lookup_from_store(&connection, "う").unwrap())[..MAX_LISTED_GROUPS - 20]
        );
        // ...but never cut the longest start's own groups.
        let i = lookup("いいx");
        assert_eq!(i.groups.len(), 40);
        assert!(i.groups.iter().all(|group| group.text == "いい"));
        // No start matching returns the query with no groups.
        assert_eq!(
            lookup("xyz 読"),
            TermLookup {
                text: "xyz 読".into(),
                groups: Vec::new(),
            }
        );
        // Each group names its start in the JSON.
        let json = serde_json::to_value(lookup("読書する")).unwrap();
        assert_eq!(json["text"], "読書");
        assert_eq!(
            json["groups"]
                .as_array()
                .unwrap()
                .iter()
                .map(|group| (group["text"].clone(), group["expression"].clone()))
                .collect::<Vec<_>>(),
            [
                (serde_json::json!("読書"), serde_json::json!("読書")),
                (serde_json::json!("読"), serde_json::json!("読")),
                (serde_json::json!("読"), serde_json::json!("読")),
                (serde_json::json!("読"), serde_json::json!("読")),
            ]
        );
        assert_eq!(json["groups"][1]["deinflection"], serde_json::Value::Null);
    }

    fn kanji_sources(lookup: &KanjiLookup) -> (Vec<(i64, &str)>, Vec<i64>) {
        (
            lookup
                .entries
                .iter()
                .map(|entry| (entry.dictionary_id, entry.onyomi.as_str()))
                .collect(),
            lookup
                .frequencies
                .iter()
                .map(|frequency| frequency.dictionary_id)
                .collect(),
        )
    }

    #[test]
    fn kanji_lookup_returns_selected_rows_in_the_readers_order() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = fixture_with(
            directory.path(),
            "second.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Kanji Second","revision":"1","format":3}"#,
                ),
                (
                    "kanji_bank_1.json",
                    r#"[
                        ["本","ホン2","もと2","common grade1",["book (2)"],{"grade":"1","freq":10}],
                        ["日","ニチ","ひ","",["day"],{}],
                        ["本","ホン3","","",[],{}],
                        ["よ","ヨ","","",["kana"],{}],
                        ["𠮟","シツ","しか.る","",["scold"],{}]
                    ]"#,
                ),
                (
                    "kanji_meta_bank_1.json",
                    r#"[["日","freq",1],["本","freq",{"value":3,"displayValue":"3rd"}]]"#,
                ),
            ],
        );
        let frequency_only = fixture_with(
            directory.path(),
            "third.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Kanji Frequency","revision":"1","format":3}"#,
                ),
                ("kanji_meta_bank_1.json", r#"[["本","freq","30"]]"#),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for archive in [&first, &second, &frequency_only] {
            assert_eq!(
                import_one(&mut connection, archive).0,
                ImportStatus::Imported
            );
        }

        let book = lookup_kanji_from_store(&connection, "本").unwrap();
        assert_eq!(
            kanji_sources(&book),
            (vec![(1, "ホン"), (2, "ホン2"), (2, "ホン3")], vec![1, 2, 3])
        );
        assert_eq!(
            serde_json::to_value(&book).unwrap(),
            serde_json::json!({
                "entries": [
                    {
                        "dictionaryId": 1,
                        "dictionaryTitle": "Fixture",
                        "character": "本",
                        "onyomi": "ホン",
                        "kunyomi": "もと",
                        "tags": "jouyou",
                        "meanings": ["book", "origin"],
                        "stats": {"strokes": "5"},
                        "resolvedTags": [{
                            "name": "jouyou",
                            "category": "frequent",
                            "order": 0.0,
                            "notes": "Jōyō kanji",
                            "score": -1.0
                        }],
                        "statTags": [{"name": "strokes"}]
                    },
                    {
                        "dictionaryId": 2,
                        "dictionaryTitle": "Kanji Second",
                        "character": "本",
                        "onyomi": "ホン2",
                        "kunyomi": "もと2",
                        "tags": "common grade1",
                        "meanings": ["book (2)"],
                        "stats": {"grade": "1", "freq": 10},
                        "resolvedTags": [{"name": "common"}, {"name": "grade1"}],
                        "statTags": [{"name": "freq"}, {"name": "grade"}]
                    },
                    {
                        "dictionaryId": 2,
                        "dictionaryTitle": "Kanji Second",
                        "character": "本",
                        "onyomi": "ホン3",
                        "kunyomi": "",
                        "tags": "",
                        "meanings": [],
                        "stats": {},
                        "resolvedTags": [],
                        "statTags": []
                    }
                ],
                "frequencies": [
                    {"dictionaryId": 1, "dictionaryTitle": "Fixture", "data": 10},
                    {
                        "dictionaryId": 2,
                        "dictionaryTitle": "Kanji Second",
                        "data": {"value": 3, "displayValue": "3rd"}
                    },
                    {"dictionaryId": 3, "dictionaryTitle": "Kanji Frequency", "data": "30"}
                ]
            })
        );
        // Surrounding whitespace is trimmed, as for term lookups.
        assert_eq!(lookup_kanji_from_store(&connection, " 本\t").unwrap(), book);

        // Another kanji returns only its own rows; one outside the Basic Multilingual Plane reads.
        assert_eq!(
            kanji_sources(&lookup_kanji_from_store(&connection, "日").unwrap()),
            (vec![(2, "ニチ")], vec![2])
        );
        assert_eq!(
            kanji_sources(&lookup_kanji_from_store(&connection, "𠮟").unwrap()),
            (vec![(2, "シツ")], vec![])
        );
        assert_eq!(
            lookup_kanji_from_store(&connection, "木").unwrap(),
            KanjiLookup::default()
        );

        // A character that is not a kanji matches nothing, even with a stored row, and so do
        // several characters, an empty query, and words.
        for query in ["よ", "本本", "本日", "読む", "", " ", "A"] {
            assert_eq!(
                lookup_kanji_from_store(&connection, query).unwrap(),
                KanjiLookup::default(),
                "{query:?}"
            );
        }
        assert!(lookup_kanji_from_store(&connection, &"本".repeat(MAX_QUERY_CHARS + 1)).is_err());
        assert_eq!(kanji_query("々"), None);
        assert_eq!(kanji_query("\u{f900}"), Some('\u{f900}'));
        // The ranges shared with the frontend are the format's kanji ranges.
        assert_eq!(
            *KANJI_RANGES,
            [
                (0x4e00, 0x9fff),
                (0x3400, 0x4dbf),
                (0x20000, 0x2a6df),
                (0x2a700, 0x2b73f),
                (0x2b740, 0x2b81f),
                (0x2b820, 0x2ceaf),
                (0x2ceb0, 0x2ebef),
                (0x2ebf0, 0x2ee5f),
                (0x30000, 0x3134f),
                (0x31350, 0x323af),
                (0xf900, 0xfaff),
                (0x2f800, 0x2fa1f),
            ]
        );

        // A left-out dictionary contributes nothing until it is chosen again.
        set_chosen(&connection, 1, false).unwrap();
        assert_eq!(
            kanji_sources(&lookup_kanji_from_store(&connection, "本").unwrap()),
            (vec![(2, "ホン2"), (2, "ホン3")], vec![2, 3])
        );
        set_chosen(&connection, 2, false).unwrap();
        set_chosen(&connection, 3, false).unwrap();
        assert_eq!(
            lookup_kanji_from_store(&connection, "本").unwrap(),
            KanjiLookup::default()
        );
        for id in [1, 2, 3] {
            set_chosen(&connection, id, true).unwrap();
        }
        assert_eq!(lookup_kanji_from_store(&connection, "本").unwrap(), book);

        // Rows follow the reader's order, each dictionary's own rows in stored order.
        assert_eq!(
            move_in_store(&mut connection, 3, 0).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(
            move_in_store(&mut connection, 2, 1).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(
            kanji_sources(&lookup_kanji_from_store(&connection, "本").unwrap()),
            (vec![(2, "ホン2"), (2, "ホン3"), (1, "ホン")], vec![3, 2, 1])
        );
    }

    #[test]
    fn kanji_lookup_resolves_tags_and_stats_against_their_own_dictionary() {
        let directory = tempdir().unwrap();
        // Defines `strokes` twice, and none of `ucs`, `unknown`, or `Stroke count`.
        let first = fixture_with(
            directory.path(),
            "first.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Kanji First","revision":"1","format":3}"#,
                ),
                (
                    "kanji_bank_1.json",
                    r#"[["本","ホン","もと","jouyou  jouyou unknown",["book"],
                        {"strokes":"5","skip":"4-1-4","ucs":"672c","Stroke count":"5"}]]"#,
                ),
                (
                    "tag_bank_1.json",
                    r#"[
                        ["jouyou","frequent",-5,"included in the jouyou list",0],
                        ["strokes","misc",1,"Stroke count",0],
                        ["skip","class",2,"SKIP code",0]
                    ]"#,
                ),
                ("tag_bank_2.json", r#"[["strokes","other",9,"later",0]]"#),
            ],
        );
        // Defines `ucs` and `unknown`, which the first dictionary's row uses, and has no row of its
        // own that they would resolve.
        let second = fixture_with(
            directory.path(),
            "second.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Kanji Second","revision":"1","format":3}"#,
                ),
                (
                    "kanji_bank_1.json",
                    r#"[["本","ホン","","jouyou",[],{"strokes":"5"}]]"#,
                ),
                (
                    "tag_bank_1.json",
                    r#"[["ucs","code",0,"Unicode",0],["unknown","misc",0,"defined here",0]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for archive in [&first, &second] {
            assert_eq!(
                import_one(&mut connection, archive).0,
                ImportStatus::Imported
            );
        }

        let lookup =
            serde_json::to_value(lookup_kanji_from_store(&connection, "本").unwrap()).unwrap();
        let entries = lookup["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        // Tag names once each in source order; the original strings are unchanged.
        assert_eq!(entries[0]["tags"], "jouyou  jouyou unknown");
        assert_eq!(
            entries[0]["resolvedTags"],
            serde_json::json!([
                {
                    "name": "jouyou",
                    "category": "frequent",
                    "order": -5.0,
                    "notes": "included in the jouyou list",
                    "score": 0.0
                },
                {"name": "unknown"}
            ])
        );
        // Stat names are whole keys, in the returned stats object's order; the first definition
        // in bank order wins.
        assert_eq!(
            entries[0]["stats"],
            serde_json::json!({"strokes":"5","skip":"4-1-4","ucs":"672c","Stroke count":"5"})
        );
        assert_eq!(
            entries[0]["statTags"],
            serde_json::json!([
                {"name": "Stroke count"},
                {
                    "name": "skip",
                    "category": "class",
                    "order": 2.0,
                    "notes": "SKIP code",
                    "score": 0.0
                },
                {
                    "name": "strokes",
                    "category": "misc",
                    "order": 1.0,
                    "notes": "Stroke count",
                    "score": 0.0
                },
                {"name": "ucs"}
            ])
        );
        // The second dictionary never borrows the first one's definitions.
        assert_eq!(
            entries[1]["resolvedTags"],
            serde_json::json!([{"name": "jouyou"}])
        );
        assert_eq!(
            entries[1]["statTags"],
            serde_json::json!([{"name": "strokes"}])
        );
    }

    #[test]
    fn lookup_resolves_term_tags_against_their_own_dictionary() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        // Repeats names, uses a name only the first dictionary defines, and defines `v5` twice.
        let second = fixture_with(
            directory.path(),
            "second.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Second","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5  v5 rare","v5",1,["second"],5,"common v5"]]"#,
                ),
                (
                    "tag_bank_1.json",
                    r#"[["v5","verb",2,"five-row verb",1],["v5","other",3,"later",4]]"#,
                ),
            ],
        );
        let untagged = fixture_with(
            directory.path(),
            "untagged.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Untagged","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","v5",1,["untagged"],6,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&first, &second, &untagged] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }

        let groups = lookup_from_store(&connection, "読む").unwrap();
        let terms = &groups[0].terms;
        assert_eq!(terms.len(), 3);
        let defined = |name: &str, category: &str, order: f64, notes: &str, score: f64| TermTag {
            name: name.into(),
            definition: Some(TagDefinition {
                category: category.into(),
                order,
                notes: notes.into(),
                score,
            }),
        };
        let bare = |name: &str| TermTag {
            name: name.into(),
            definition: None,
        };
        assert_eq!(
            terms[0].tags,
            [
                defined("v5", "partOfSpeech", -3.0, "Godan verb", 0.0),
                defined("common", "popular", -10.5, "", 5.0),
            ]
        );
        // The first `v5` definition in bank order, each name once, and `common` not borrowed from
        // the first dictionary.
        assert_eq!(
            terms[1].tags,
            [
                defined("v5", "verb", 2.0, "five-row verb", 1.0),
                bare("rare"),
                bare("common"),
            ]
        );
        assert_eq!(
            (&terms[1].definition_tags[..], &terms[1].term_tags[..]),
            ("v5  v5 rare", "common v5")
        );
        // A dictionary without tags still returns its names.
        assert_eq!(terms[2].tags, [bare("v5")]);
        assert_eq!(
            serde_json::to_value(&terms[1]).unwrap()["tags"],
            serde_json::json!([
                {"name":"v5","category":"verb","order":2.0,"notes":"five-row verb","score":1.0},
                {"name":"rare"},
                {"name":"common"}
            ])
        );

        // Terms without tags return none.
        let by_reading = lookup_from_store(&connection, "よむ").unwrap();
        let composed = by_reading
            .iter()
            .find(|group| group.expression == "詠む")
            .unwrap();
        assert!(composed.terms[0].tags.is_empty());
    }

    #[test]
    fn pitch_lookup_keeps_matching_readings_and_skips_malformed_rows() {
        let directory = tempdir().unwrap();
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );

        for (expression, mode, data) in [
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":0}]}"#,
            ),
            (
                "本",
                "pitch",
                r#"{"reading":"もと","pitches":[{"position":2,"tags":["x"]}]}"#,
            ),
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":1}]}"#,
            ),
            (
                "本",
                "pitch",
                r#"{"reading":"other","pitches":[{"position":1}]}"#,
            ),
            (
                "本",
                "ipa",
                r#"{"reading":"ほん","pitches":[{"position":1}]}"#,
            ),
            ("本", "pitch", r#"{"reading":"ほん","pitches":[]}"#),
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":-1}]}"#,
            ),
            ("本", "pitch", r#"{"reading":4,"pitches":[{"position":1}]}"#),
            ("本", "pitch", r#"{"reading":"ほん","pitches":[{}]}"#),
            ("本", "pitch", "not json"),
            // H/L patterns are positions too; an entry that draws none is left out alone.
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":"HL"}]}"#,
            ),
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":"LHH"}]}"#,
            ),
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":"HLH"},{"position":"LHL","tags":["y"]}]}"#,
            ),
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":"HH"}]}"#,
            ),
            // One high to the end of the word alone: heiban or odaka, so not shown.
            (
                "本",
                "pitch",
                r#"{"reading":"ほん","pitches":[{"position":"LH"}]}"#,
            ),
        ] {
            connection
                .execute(
                    "INSERT INTO term_meta (dictionary, expression, mode, data) VALUES (1, ?1, ?2, ?3)",
                    params![expression, mode, data],
                )
                .unwrap();
        }

        let groups = lookup_from_store(&connection, "本").unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].reading, "ほん");
        assert_eq!(groups[1].reading, "もと");
        assert_eq!(
            groups[0]
                .pitches
                .iter()
                .map(|pitch| pitch.data["pitches"][0]["position"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            vec![0, 1, 1, 0, 2]
        );
        assert_eq!(
            groups[0].pitches[4].data["pitches"],
            serde_json::json!([{"position": 2, "tags": ["y"]}])
        );
        assert_eq!(groups[1].pitches.len(), 1);
        assert_eq!(groups[1].pitches[0].data["pitches"][0]["position"], 2);
    }

    #[test]
    fn an_hl_pattern_is_a_position_only_when_the_readings_morae_tell_one() {
        let position =
            |pattern: &str, reading: &str| pattern_position(pattern, kana_morae(reading));
        // Per mora of the word, as the format gives it.
        assert_eq!(position("HL", "はし"), Some(1));
        assert_eq!(position("LHL", "おとこ"), Some(2));
        assert_eq!(position("LHHL", "いもうと"), Some(3));
        assert_eq!(position("H", "き"), Some(1));
        assert_eq!(position("L", "ひ"), Some(0));
        // Heiban or odaka: はな (鼻 0, 花 2) is LH either way.
        assert_eq!(position("LH", "はな"), None);
        assert_eq!(position("LHHH", "さくらんぼ"), None);
        // With the particle after the word, its pitch tells them apart.
        assert_eq!(position("LHH", "はな"), Some(0));
        assert_eq!(position("LHL", "はな"), Some(2));
        assert_eq!(position("LH", "ひ"), Some(0));
        assert_eq!(position("HL", "き"), Some(1));
        // A small kana joins the mora before it, and ー is one.
        assert_eq!(kana_morae("きょねん"), Some(3));
        assert_eq!(position("HLL", "きょねん"), Some(1));
        assert_eq!(kana_morae("コーヒー"), Some(4));
        assert_eq!(position("LHHHH", "コーヒー"), Some(0));
        assert_eq!(position("LHHH", "コーヒー"), None);
        // A length the reading does not fit, or a shape with no Tokyo accent.
        assert_eq!(position("HLLL", "はし"), None);
        assert_eq!(position("L", "はし"), None);
        assert_eq!(position("HH", "はし"), None);
        assert_eq!(position("HLH", "はしら"), None);
        assert_eq!(position("LL", "はし"), None);
        assert_eq!(position("", "はし"), None);
        assert_eq!(position("hl", "はし"), None);
        // Without a kana reading only a fall tells the position.
        assert_eq!(kana_morae("hashi"), None);
        assert_eq!(kana_morae("ょう"), None);
        assert_eq!(kana_morae("ーい"), None);
        assert_eq!(kana_morae("きょょ"), None);
        assert_eq!(position("LHL", "hashi"), Some(2));
        assert_eq!(position("LHH", "hashi"), None);
        assert_eq!(position("H", "hashi"), None);
    }

    #[test]
    #[ignore = "requires an imported dictionary database; read-only real-data check"]
    fn real_dictionary_kanji_lookup() {
        let path = std::env::var_os("KOMORI_DICTIONARY_DATABASE")
            .expect("set KOMORI_DICTIONARY_DATABASE to an imported dictionary database");
        let connection =
            Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let query = std::env::var("KOMORI_KANJI_QUERY").unwrap_or_else(|_| "本".into());
        let japanese_kanji: i64 = connection
            .query_row(
                "SELECT count(*) FROM dictionaries
                 WHERE language = 'ja' AND (kanji_count > 0 OR kanji_meta_count > 0)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            japanese_kanji > 0,
            "the store has no Japanese kanji dictionary (lookups ignore other languages' ones)"
        );
        let result =
            lookup_kanji_with_sources(&connection, &query, &real_japanese_sources(&connection))
                .unwrap();
        let described = |tag: &TermTag| match &tag.definition {
            Some(definition) => format!(
                "{} ({}, {}: {:?})",
                tag.name, definition.category, definition.order, definition.notes
            ),
            None => format!("{} (undefined)", tag.name),
        };
        for entry in &result.entries {
            println!(
                "{} {}: on {:?}, kun {:?}, tags {:?}, {} meanings, {} stats",
                entry.dictionary_title,
                entry.character,
                entry.onyomi,
                entry.kunyomi,
                entry.tags,
                entry.meanings.len(),
                entry.stats.as_object().map_or(0, |stats| stats.len()),
            );
            for tag in &entry.resolved_tags {
                println!("  tag {}", described(tag));
            }
            for tag in &entry.stat_tags {
                println!("  stat {} = {}", described(tag), entry.stats[&tag.name]);
            }
        }
        for frequency in &result.frequencies {
            println!(
                "{} frequency: {}",
                frequency.dictionary_title, frequency.data
            );
        }
        assert!(
            !result.entries.is_empty() || !result.frequencies.is_empty(),
            "no selected kanji rows matched {query:?}"
        );
        assert!(
            result
                .entries
                .iter()
                .all(|entry| entry.character == query && !entry.meanings.is_empty()),
            "a kanji row for another character, or without meanings, was returned"
        );
    }

    /// The sources the app's Japanese lookups use on a real store: every dictionary, narrowed to
    /// the Japanese ones as `lookup_terms` and `lookup_kanji` narrow them.
    fn real_japanese_sources(connection: &Connection) -> SourcePolicy {
        language_sources(connection, &SourcePolicy::default(), Language::Japanese).unwrap()
    }

    /// The slowest median a real lookup may take: the store's indexed queries take a few
    /// milliseconds at most on the 55-dictionary test store, in a debug build too.
    const REAL_LOOKUP_BOUND: std::time::Duration = std::time::Duration::from_millis(250);

    /// Looks up each `|`-separated query in `KOMORI_TERM_QUERY` (読書する by default) in the
    /// Japanese dictionaries, printing the matched text, the median time of five lookups after a
    /// first one, and each group with the start it matched and the form and inflections it was
    /// reached as. Each query must match a start of itself, with groups, within
    /// `REAL_LOOKUP_BOUND`; `query=form` also requires `form` as the first group's expression.
    #[test]
    #[ignore = "requires an imported dictionary database; read-only real-data check"]
    fn real_dictionary_longest_start_lookup() {
        let path = std::env::var_os("KOMORI_DICTIONARY_DATABASE")
            .expect("set KOMORI_DICTIONARY_DATABASE to an imported dictionary database");
        // URI input permits immutable=1 for evidence reads without creating WAL sidecars.
        let connection = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
        )
        .unwrap();
        let queries = std::env::var("KOMORI_TERM_QUERY").unwrap_or_else(|_| "読書する=読書".into());
        let sources = real_japanese_sources(&connection);
        let mut evidence = std::collections::BTreeMap::new();
        let mut failures = Vec::new();
        for item in queries.split('|') {
            let (query, form) = item
                .split_once('=')
                .map_or((item, None), |(query, form)| (query, Some(form)));
            let result = lookup_longest_start_with_sources(&connection, query, &sources).unwrap();
            let mut times: Vec<_> = (0..5)
                .map(|_| {
                    let started = Instant::now();
                    lookup_longest_start_with_sources(&connection, query, &sources).unwrap();
                    started.elapsed()
                })
                .collect();
            times.sort();
            let first = result.groups.first().map(|group| group.expression.as_str());
            if result.groups.is_empty()
                || !query.starts_with(&result.text)
                || form.is_some_and(|form| first != Some(form))
                || times[2] > REAL_LOOKUP_BOUND
            {
                failures.push(format!("{query:?}: first {first:?} in {:?}", times[2]));
            }
            println!(
                "{query:?} ({} characters) matched {:?} in {:?}",
                query.chars().count(),
                result.text,
                times[2]
            );
            for group in &result.groups {
                let form = group
                    .deinflection
                    .as_ref()
                    .map_or(String::new(), |deinflection| {
                        format!(
                            " as {:?} ({})",
                            deinflection.form,
                            deinflection.inflections.join(", ")
                        )
                    });
                println!(
                    "  {}: {} [{}]{form}: {} terms from {:?}",
                    group.text,
                    group.expression,
                    group.reading,
                    group.terms.len(),
                    group
                        .terms
                        .iter()
                        .map(|term| term.dictionary_title.as_str())
                        .collect::<Vec<_>>()
                );
            }
            evidence.insert(query, result);
        }
        if let Some(output) = std::env::var_os("KOMORI_TERM_LOOKUP_OUTPUT") {
            std::fs::write(output, serde_json::to_vec(&evidence).unwrap()).unwrap();
        }
        assert!(failures.is_empty(), "lookups that missed: {failures:#?}");
    }

    #[test]
    #[ignore = "requires an imported dictionary database; read-only real-data check"]
    fn real_popup_anki_lookup_evidence() {
        let path =
            std::env::var_os("KOMORI_DICTIONARY_DATABASE").expect("set KOMORI_DICTIONARY_DATABASE");
        let connection =
            Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let sources = real_japanese_sources(&connection);
        let lookups: std::collections::BTreeMap<_, _> = ["記憶", "白髪の", "読む"]
            .into_iter()
            .map(|query| {
                (
                    query,
                    lookup_longest_start_with_sources(&connection, query, &sources).unwrap(),
                )
            })
            .collect();
        // Popup card fixtures go only where asked, never into the repository's evidence folders.
        if let Some(output) = std::env::var_os("KOMORI_POPUP_LOOKUP_OUTPUT") {
            std::fs::write(output, serde_json::to_vec(&lookups).unwrap()).unwrap();
        }
        for (term, result) in &lookups {
            println!("{term}: {} result groups", result.groups.len());
        }
        for (term, form) in [("記憶", "記憶"), ("白髪の", "白髪"), ("読む", "読む")] {
            let first = lookups[term].groups.first();
            assert_eq!(first.map(|group| group.expression.as_str()), Some(form));
            assert!(
                first.is_some_and(|group| !group.terms.is_empty()),
                "{term} has no definitions"
            );
        }
    }

    #[test]
    #[ignore = "requires an imported dictionary database; read-only real-data check"]
    fn real_dictionary_pitch_lookup() {
        let path = std::env::var_os("KOMORI_DICTIONARY_DATABASE")
            .expect("set KOMORI_DICTIONARY_DATABASE to an imported dictionary database");
        let connection =
            Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let sources = real_japanese_sources(&connection);
        let mut expressions: Vec<String> = connection
            .prepare(
                "SELECT DISTINCT m.expression FROM term_meta m
                 JOIN dictionaries d ON d.id = m.dictionary
                 WHERE m.mode = 'pitch' AND d.language = 'ja' LIMIT 100",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let has_pitch_rows = !expressions.is_empty();
        if !has_pitch_rows {
            expressions = connection
                .prepare(
                    "SELECT DISTINCT t.expression FROM terms t
                     JOIN dictionaries d ON d.id = t.dictionary
                     WHERE d.language = 'ja' LIMIT 10",
                )
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
        }
        assert!(
            !expressions.is_empty(),
            "the store has no Japanese terms to look up"
        );
        let mut matched = 0;
        let mut groups = 0;
        let (mut tag_names, mut defined_tags) = (0, 0);
        for expression in &expressions {
            if expression.chars().count() > MAX_QUERY_CHARS || expression.len() > MAX_QUERY_BYTES {
                continue;
            }
            let result = lookup_longest_start_with_sources(&connection, expression, &sources)
                .unwrap()
                .groups;
            groups += result.len();
            for tag in result
                .iter()
                .flat_map(|group| &group.terms)
                .flat_map(|term| &term.tags)
            {
                tag_names += 1;
                defined_tags += usize::from(tag.definition.is_some());
            }
            matched += result.into_iter().flat_map(|group| group.pitches).count();
        }
        assert!(groups > 0, "no imported term groups matched");
        if has_pitch_rows {
            assert!(matched > 0, "no pitch rows matched imported term groups");
        }
        println!(
            "Looked up {} real expressions and {groups} groups; matched {matched} pitch rows (pitch data present: {has_pitch_rows}); resolved {defined_tags} of {tag_names} term tag names",
            expressions.len(),
        );
    }

    #[test]
    fn import_stores_every_row_kind_and_reads_it_back() {
        let directory = tempdir().unwrap();
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();

        assert_eq!(
            import_one(&mut connection, &archive),
            (ImportStatus::Imported, Some("Fixture".into()))
        );
        assert_eq!(
            list_from_store(&connection).unwrap(),
            vec![summary(1, "fixture-1")]
        );
        let (format, sequenced, author): (i64, bool, Option<String>) = connection
            .query_row(
                "SELECT format, sequenced, author FROM dictionaries",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((format, sequenced, author), (3, true, None));

        // Rows keep bank-number order, and each glossary inflates to its original JSON text.
        type TermRow = (
            i64,
            String,
            String,
            String,
            String,
            f64,
            String,
            i64,
            String,
        );
        let terms: Vec<TermRow> = connection
            .prepare(
                "SELECT dictionary, expression, reading, definition_tags, rules, score, glossary,
                        sequence, term_tags FROM terms ORDER BY rowid",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    inflate(&row.get::<_, Vec<u8>>(6)?),
                    row.get(7)?,
                    row.get(8)?,
                ))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let term = |expression: &str, reading: &str, tags: &str, score: f64, glossary: &str| {
            (
                expression.to_string(),
                reading.to_string(),
                tags.to_string(),
                score,
                glossary.to_string(),
            )
        };
        assert_eq!(
            terms
                .iter()
                .map(|row| (
                    row.1.clone(),
                    row.2.clone(),
                    row.3.clone(),
                    row.5,
                    row.6.clone()
                ))
                .collect::<Vec<_>>(),
            vec![
                term("読む", "よむ", "v5", 10.0, r#"["to read"]"#),
                term(
                    "詠む",
                    "よむ",
                    "",
                    -1.0,
                    r#"[{"type":"structured-content","content":"to compose"}]"#
                ),
                term("よむ", "よむ", "", 0.0, r#"["to read (kana)"]"#),
                term("本", "ほん", "n", 0.0, r#"["book"]"#),
                term("本", "もと", "n", 0.0, r#"["origin"]"#),
            ]
        );
        assert_eq!(
            (
                terms[0].0,
                terms[0].4.as_str(),
                terms[0].7,
                terms[0].8.as_str()
            ),
            (1, "v5", 1, "common")
        );

        let meta: Vec<(String, String, String)> = connection
            .prepare("SELECT expression, mode, data FROM term_meta ORDER BY rowid")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(meta.len(), 4);
        assert_eq!(meta[0], ("読む".into(), "freq".into(), "120".into()));
        assert_eq!(
            meta[3],
            (
                "本".into(),
                "ipa".into(),
                r#"{"reading":"ほん","transcriptions":[{"ipa":"hoɴ","tags":[]}]}"#.into()
            )
        );

        let kanji: (String, String, String, String, String, String) = connection
            .query_row(
                "SELECT character, onyomi, kunyomi, tags, meanings, stats FROM kanji",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            kanji,
            (
                "本".into(),
                "ホン".into(),
                "もと".into(),
                "jouyou".into(),
                r#"["book","origin"]"#.into(),
                r#"{"strokes":"5"}"#.into()
            )
        );
        let kanji_meta: (String, String) = connection
            .query_row("SELECT character, data FROM kanji_meta", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(kanji_meta, ("本".into(), "10".into()));

        assert_eq!(
            stored_tags(&connection),
            vec![
                tag(1, "v5", "partOfSpeech", -3.0, "Godan verb", 0.0),
                tag(1, "common", "popular", -10.5, "", 5.0),
                tag(1, "jouyou", "frequent", 0.0, "Jōyō kanji", -1.0),
            ]
        );
    }

    type TagRow = (i64, String, String, f64, String, f64);

    fn tag(
        dictionary: i64,
        name: &str,
        category: &str,
        order: f64,
        notes: &str,
        score: f64,
    ) -> TagRow {
        (
            dictionary,
            name.into(),
            category.into(),
            order,
            notes.into(),
            score,
        )
    }

    fn stored_tags(connection: &Connection) -> Vec<TagRow> {
        connection
            .prepare(
                "SELECT dictionary, name, category, sort_order, notes, score FROM tags
                  ORDER BY rowid",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    #[test]
    fn lookup_splits_tag_names_on_spaces_only() {
        let directory = tempdir().unwrap();
        // Jitendex names its tags with no-break spaces; fields split on U+0020 only.
        let archive = fixture_with(
            directory.path(),
            "spaced.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Spaced","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ"," ★  priority form ","",1,["read"],1,"a\tb"]]"#,
                ),
                (
                    "tag_bank_1.json",
                    r#"[["priority form","frequent",1,"high priority spelling",1],["★","popular",2,"high priority entry",2]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );

        let groups = lookup_from_store(&connection, "読む").unwrap();
        let tags = &groups[0].terms[0].tags;
        let names: Vec<&str> = tags.iter().map(|tag| tag.name.as_str()).collect();
        assert_eq!(names, ["★", "priority\u{a0}form", "a\tb"]);
        assert_eq!(
            tags[1].definition.as_ref().unwrap().notes,
            "high priority spelling"
        );
        assert!(tags[2].definition.is_none());
    }

    #[test]
    fn index_tag_meta_is_appended_after_banks_and_resolves_in_lookup() {
        let directory = tempdir().unwrap();
        let tagged = fixture_with(
            directory.path(),
            "index-tags.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Index tags","revision":"1","format":3,"tagMeta":{"index":{"category":"popular","order":-2,"notes":"From index","score":4},"bank":{"category":"frequent","order":2,"notes":"Index duplicate","score":1}}}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","bank index","",1,["read"],1,""]]"#,
                ),
                (
                    "tag_bank_1.json",
                    r#"[["bank","partOfSpeech",-3,"From bank",0]]"#,
                ),
            ],
        );
        let untagged = fixture_with(
            directory.path(),
            "no-tags.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"No tags","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","index","",1,["read"],1,""]]"#,
                ),
            ],
        );
        let index_only = fixture_with(
            directory.path(),
            "index-only.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Index only","revision":"1","format":3,"tagMeta":{"only":{"notes":"Only in index"}}}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["行く","いく","only","",1,["go"],1,""]]"#,
                ),
            ],
        );
        let invalid = fixture_with(
            directory.path(),
            "bad-index-tags.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Bad index tags","revision":"1","format":3,"tagMeta":{"bad":{"score":"high"}}}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","bad","",1,["read"],1,""]]"#,
                ),
            ],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_one(&mut connection, &tagged).0,
            ImportStatus::Imported
        );
        assert_eq!(
            import_one(&mut connection, &untagged).0,
            ImportStatus::Imported
        );
        assert_eq!(
            import_one(&mut connection, &index_only).0,
            ImportStatus::Imported
        );
        assert_eq!(
            import_one(&mut connection, &invalid).0,
            ImportStatus::Invalid
        );
        assert_eq!(row_counts(&connection), [3, 3, 0, 0, 0, 4]);
        assert_eq!(
            stored_tags(&connection),
            [
                tag(1, "bank", "partOfSpeech", -3.0, "From bank", 0.0),
                tag(1, "index", "popular", -2.0, "From index", 4.0),
                tag(1, "bank", "frequent", 2.0, "Index duplicate", 1.0),
                tag(3, "only", "", 0.0, "Only in index", 0.0),
            ]
        );
        let groups = lookup_from_store(&connection, "読む").unwrap();
        let terms = &groups[0].terms;
        assert_eq!(
            terms[0].tags[0].definition.as_ref().unwrap().notes,
            "From bank"
        );
        assert_eq!(
            terms[0].tags[1].definition.as_ref().unwrap().notes,
            "From index"
        );
        assert!(terms[1].tags[0].definition.is_none());
        let index_only = lookup_from_store(&connection, "行く").unwrap();
        assert_eq!(
            index_only[0].terms[0].tags[0]
                .definition
                .as_ref()
                .unwrap()
                .notes,
            "Only in index"
        );
    }

    #[test]
    fn tags_are_kept_per_dictionary() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = fixture_with(
            directory.path(),
            "second.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Second","revision":"1","format":3}"#,
                ),
                // The same name as a first-dictionary tag, with other details, and a duplicate.
                (
                    "tag_bank_1.json",
                    r#"[["v5","verb",1,"five-row verb",2],["v5","verb",1,"five-row verb",2]]"#,
                ),
            ],
        );
        let untagged = fixture_with(
            directory.path(),
            "untagged.zip",
            &[(
                "index.json",
                r#"{"title":"Untagged","revision":"1","format":3}"#,
            )],
        );
        for path in [&first, &second, &untagged] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }

        let tags = stored_tags(&connection);
        assert_eq!(tags.len(), 5);
        assert_eq!(
            tags[3..],
            [
                tag(2, "v5", "verb", 1.0, "five-row verb", 2.0),
                tag(2, "v5", "verb", 1.0, "five-row verb", 2.0),
            ]
        );
        let first_v5: Vec<String> = connection
            .prepare("SELECT notes FROM tags WHERE dictionary = 1 AND name = 'v5'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(first_v5, ["Godan verb"]);
        // Existing row kinds and their counts are unchanged by tags.
        assert_eq!(
            list_from_store(&connection).unwrap()[0],
            summary(1, "fixture-1")
        );
    }

    #[test]
    fn version_one_stores_gain_an_empty_tag_table() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
        // What a version 1 store holds: the same rows without the tag table.
        connection
            .execute_batch(
                "DROP TABLE tags;
                 ALTER TABLE dictionaries DROP COLUMN enabled;
                 ALTER TABLE dictionaries DROP COLUMN position;
                 ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 1;",
            )
            .unwrap();
        drop(connection);

        let connection = open_store(&database).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(row_counts(&connection), [1, 5, 4, 1, 1, 0]);
        assert_eq!(
            list_from_store(&connection).unwrap(),
            vec![summary(1, "fixture-1")]
        );
        assert_eq!(
            lookup_from_store(&connection, "本").unwrap()[0].terms[0].glossary,
            serde_json::json!(["book"])
        );
    }

    /// Each of `id`'s term, term meta, kanji, kanji meta, and tag row counts.
    fn rows_of(connection: &Connection, id: i64) -> [i64; 5] {
        ["terms", "term_meta", "kanji", "kanji_meta", "tags"].map(|table| {
            connection
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE dictionary = ?1"),
                    [id],
                    |row| row.get(0),
                )
                .unwrap()
        })
    }

    /// A second dictionary with a row of every kind that the fixture also has.
    fn second_dictionary(directory: &Path) -> PathBuf {
        fixture_with(
            directory,
            "second.zip",
            &[
                (
                    "index.json",
                    r#"{"title":"Second","revision":"1","format":3}"#,
                ),
                (
                    "term_bank_1.json",
                    r#"[["読む","よむ","v5","v5",1,["second"],5,"common"]]"#,
                ),
                (
                    "term_meta_bank_1.json",
                    r#"[["読む","freq",3],["読む","pitch",{"reading":"よむ","pitches":[{"position":0}]}]]"#,
                ),
                ("kanji_bank_1.json", r#"[["本","ホン","","",["book"],{}]]"#),
                ("kanji_meta_bank_1.json", r#"[["本","freq",2]]"#),
                ("tag_bank_1.json", r#"[["v5","verb",2,"five-row verb",1]]"#),
            ],
        )
    }

    #[test]
    fn removal_deletes_only_that_dictionary_and_allows_importing_it_again() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let hash = || Sha256::digest(std::fs::read(&first).unwrap());
        let hash_before = hash();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&first, &second] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(rows_of(&connection, 1), [5, 4, 1, 1, 3]);
        assert_eq!(rows_of(&connection, 2), [1, 2, 1, 1, 1]);
        let second_tags: Vec<TagRow> = stored_tags(&connection)
            .into_iter()
            .filter(|tag| tag.0 == 2)
            .collect();
        // What the second dictionary contributes to a lookup that both dictionaries match.
        let mut expected = lookup_from_store(&connection, "読む").unwrap();
        for group in &mut expected {
            group.terms.retain(|term| term.dictionary_id == 2);
            group.frequencies.retain(|item| item.dictionary_id == 2);
            group.pitches.retain(|item| item.dictionary_id == 2);
        }
        assert_eq!(expected[0].terms.len(), 1);

        assert_eq!(
            remove_from_store(&mut connection, 1).unwrap(),
            RemovalStatus::Removed
        );
        assert_eq!(rows_of(&connection, 1), [0; 5]);
        assert_eq!(row_counts(&connection), [1, 1, 2, 1, 1, 1]);
        assert_eq!(stored_tags(&connection), second_tags);
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), expected);
        assert_eq!(
            expected[0].terms[0].tags[0].definition,
            Some(TagDefinition {
                category: "verb".into(),
                order: 2.0,
                notes: "five-row verb".into(),
                score: 1.0,
            })
        );
        // Terms only the removed dictionary had no longer match.
        assert!(lookup_from_store(&connection, "詠む").unwrap().is_empty());
        assert_eq!(list_from_store(&connection).unwrap().len(), 1);

        // An ID that is gone, or never existed, changes nothing.
        for id in [1, 3, 0, -1, i64::MAX] {
            assert_eq!(
                remove_from_store(&mut connection, id).unwrap(),
                RemovalStatus::NotFound
            );
        }
        assert_eq!(row_counts(&connection), [1, 1, 2, 1, 1, 1]);
        assert_eq!(
            serde_json::to_string(&[
                RemovalStatus::Removed,
                RemovalStatus::NotFound,
                RemovalStatus::Failed
            ])
            .unwrap(),
            r#"["removed","notFound","failed"]"#
        );

        // The same title and revision imports again, after the remaining dictionary.
        assert_eq!(
            import_one(&mut connection, &first).0,
            ImportStatus::Imported
        );
        let listed: Vec<(i64, String)> = list_from_store(&connection)
            .unwrap()
            .into_iter()
            .map(|dictionary| (dictionary.id, dictionary.title))
            .collect();
        assert_eq!(listed, [(2, "Second".into()), (3, "Fixture".into())]);
        assert_eq!(rows_of(&connection, 3), [5, 4, 1, 1, 3]);
        let terms = &lookup_from_store(&connection, "読む").unwrap()[0].terms;
        assert_eq!(
            terms
                .iter()
                .map(|term| term.dictionary_id)
                .collect::<Vec<_>>(),
            [2, 3]
        );
        assert_eq!(
            terms[1].tags[0].definition.as_ref().unwrap().notes,
            "Godan verb"
        );
        assert_eq!(hash(), hash_before);
    }

    #[test]
    fn a_failing_removal_leaves_every_row() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        for path in [&first, &second_dictionary(directory.path())] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let listed = list_from_store(&connection).unwrap();
        // Tags are deleted last, after the dictionary row and every other row kind.
        connection
            .execute_batch(
                "CREATE TRIGGER refuse BEFORE DELETE ON tags BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .unwrap();

        assert!(remove_from_store(&mut connection, 1).is_err());
        assert_eq!(row_counts(&connection), [2, 6, 6, 2, 2, 4]);
        assert_eq!(list_from_store(&connection).unwrap(), listed);
        assert_eq!(lookup_from_store(&connection, "詠む").unwrap().len(), 1);
    }

    /// Each dictionary's ID and stored position, by ID.
    fn stored_states(connection: &Connection) -> Vec<(i64, i64)> {
        connection
            .prepare("SELECT id, position FROM dictionaries ORDER BY id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn removal(id: i64, status: RemovalStatus) -> DictionaryRemovalResult {
        DictionaryRemovalResult { id, status }
    }

    #[test]
    fn bulk_removal_reports_each_id_and_keeps_the_other_dictionaries() {
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let third = third_dictionary(directory.path());
        let hash = |path: &Path| Sha256::digest(std::fs::read(path).unwrap());
        let hashes_before = [hash(&first), hash(&third)];
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        for path in [&first, &second, &third] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        // The dictionary that stays is moved first and left out of the sources.
        assert_eq!(
            move_in_store(&mut connection, 2, 0).unwrap(),
            MoveStatus::Moved
        );
        let kept = only_from(&lookup_from_store(&connection, "読む").unwrap(), 2);
        assert_eq!(
            set_chosen(&connection, 2, false).unwrap(),
            ChoiceStatus::Updated
        );
        let kept_tags: Vec<TagRow> = stored_tags(&connection)
            .into_iter()
            .filter(|tag| tag.0 == 2)
            .collect();
        assert_eq!(stored_states(&connection), [(1, 2), (2, 1), (3, 3)]);

        // Found, unknown, and repeated IDs each get a result, in request order.
        let results = remove_many_from_store(&mut connection, &[1, 99, 1, 3, 0, -1]);
        assert_eq!(
            results,
            [
                removal(1, RemovalStatus::Removed),
                removal(99, RemovalStatus::NotFound),
                removal(1, RemovalStatus::NotFound),
                removal(3, RemovalStatus::Removed),
                removal(0, RemovalStatus::NotFound),
                removal(-1, RemovalStatus::NotFound),
            ]
        );
        assert_eq!(
            serde_json::to_string(&results[..2]).unwrap(),
            r#"[{"id":1,"status":"removed"},{"id":99,"status":"notFound"}]"#
        );
        for id in [1, 3] {
            assert_eq!(rows_of(&connection, id), [0; 5]);
        }
        // The remaining dictionary keeps its rows, tags, and position.
        assert_eq!(rows_of(&connection, 2), [1, 2, 1, 1, 1]);
        assert_eq!(row_counts(&connection), [1, 1, 2, 1, 1, 1]);
        assert_eq!(stored_tags(&connection), kept_tags);
        assert_eq!(stored_states(&connection), [(2, 1)]);
        assert!(lookup_from_store(&connection, "読む").unwrap().is_empty());
        assert_eq!(
            set_chosen(&connection, 2, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(
            only_from(&lookup_from_store(&connection, "読む").unwrap(), 2),
            kept
        );
        assert!(remove_many_from_store(&mut connection, &[]).is_empty());

        // Both archives are unchanged and import again, after the remaining dictionary.
        assert_eq!([hash(&first), hash(&third)], hashes_before);
        for path in [&first, &third] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(listed_ids(&connection), [2, 4, 5]);
        assert_eq!(rows_of(&connection, 4), [5, 4, 1, 1, 3]);
    }

    #[test]
    fn a_failing_bulk_removal_keeps_the_other_removals() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let third = third_dictionary(directory.path());
        for path in [&first, &second, &third] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let second_rows = rows_of(&connection, 2);
        // Only the second dictionary's tags, deleted last, refuse to go.
        connection
            .execute_batch(
                "CREATE TRIGGER refuse BEFORE DELETE ON tags WHEN OLD.dictionary = 2 \
                 BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .unwrap();

        assert_eq!(
            remove_many_from_store(&mut connection, &[1, 2, 3]),
            [
                removal(1, RemovalStatus::Removed),
                removal(2, RemovalStatus::Failed),
                removal(3, RemovalStatus::Removed),
            ]
        );
        assert_eq!(listed_ids(&connection), [2]);
        assert_eq!(rows_of(&connection, 1), [0; 5]);
        assert_eq!(rows_of(&connection, 2), second_rows);
        assert_eq!(stored_states(&connection), [(2, 2)]);
    }

    #[test]
    fn version_two_stores_gain_dictionary_indexes() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
        // What a version 2 store holds: the same rows without the dictionary indexes.
        connection
            .execute_batch(
                "DROP INDEX terms_dictionary;
                 DROP INDEX term_meta_dictionary;
                 DROP INDEX kanji_dictionary;
                 DROP INDEX kanji_meta_dictionary;
                 ALTER TABLE dictionaries DROP COLUMN enabled;
                 ALTER TABLE dictionaries DROP COLUMN position;
                 ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 2;",
            )
            .unwrap();
        drop(connection);

        let mut connection = open_store(&database).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        let indexes: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name LIKE '%_dictionary'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!((version, indexes), (SCHEMA_VERSION, 4));
        assert_eq!(row_counts(&connection), [1, 5, 4, 1, 1, 3]);
        assert_eq!(
            remove_from_store(&mut connection, 1).unwrap(),
            RemovalStatus::Removed
        );
        assert_eq!(row_counts(&connection), [0; 6]);
    }

    #[test]
    fn version_three_stores_keep_every_dictionary_on() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
        let expected = lookup_from_store(&connection, "読む").unwrap();
        // What a version 3 store holds: the same rows without the enabled and position columns.
        connection
            .execute_batch(
                "ALTER TABLE dictionaries DROP COLUMN enabled;
                 ALTER TABLE dictionaries DROP COLUMN position;
                 ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 3;",
            )
            .unwrap();
        drop(connection);

        let connection = open_store(&database).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(
            list_from_store(&connection).unwrap(),
            vec![summary(1, "fixture-1")]
        );
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), expected);
    }

    #[test]
    fn a_failing_migration_step_leaves_the_store_at_its_last_version() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            import_one(&mut connection, &first).0,
            ImportStatus::Imported
        );
        let columns = |connection: &Connection| -> Vec<String> {
            connection
                .prepare("SELECT name FROM pragma_table_info('dictionaries')")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        let version = |connection: &Connection| -> i64 {
            connection
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap()
        };
        // A version 4 store that already has a position column: step 5's ALTER fails inside
        // its transaction.
        connection
            .execute_batch(
                "ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 4;",
            )
            .unwrap();
        let before = columns(&connection);
        let terms: i64 = connection
            .query_row("SELECT count(*) FROM terms", [], |row| row.get(0))
            .unwrap();
        drop(connection);
        assert!(open_store(&database).is_err());
        let connection = Connection::open(&database).unwrap();
        assert_eq!(version(&connection), 4);
        assert_eq!(columns(&connection), before);
        let after: i64 = connection
            .query_row("SELECT count(*) FROM terms", [], |row| row.get(0))
            .unwrap();
        assert_eq!(after, terms);
        // A version 5 store with a glossary that cannot be read: step 6 fails, and no
        // has_definitions column is left behind.
        let database = directory.path().join("five.sqlite3");
        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            import_one(&mut connection, &first).0,
            ImportStatus::Imported
        );
        connection
            .execute_batch(
                "ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 DELETE FROM kanji;
                 UPDATE terms SET glossary = 'damaged';
                 PRAGMA user_version = 5;",
            )
            .unwrap();
        let before = columns(&connection);
        drop(connection);
        assert!(open_store(&database).is_err());
        let connection = Connection::open(&database).unwrap();
        assert_eq!(version(&connection), 5);
        assert_eq!(columns(&connection), before);
    }

    #[test]
    fn version_four_stores_keep_import_order() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let mut connection = open_store(&database).unwrap();
        for path in [&first, &second] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let expected = lookup_from_store(&connection, "読む").unwrap();
        // What a version 4 store holds: the same rows without the position column.
        connection
            .execute_batch(
                "ALTER TABLE dictionaries DROP COLUMN position;
                 ALTER TABLE dictionaries DROP COLUMN has_definitions;
                 ALTER TABLE dictionaries DROP COLUMN has_frequency;
                 ALTER TABLE dictionaries DROP COLUMN has_pitch;
                 ALTER TABLE dictionaries DROP COLUMN language;
                 PRAGMA user_version = 4;",
            )
            .unwrap();
        drop(connection);

        let mut connection = open_store(&database).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(listed_ids(&connection), [1, 2]);
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), expected);
        // A later import still goes last, and moving works on the migrated order.
        let third = third_dictionary(directory.path());
        assert_eq!(
            import_one(&mut connection, &third).0,
            ImportStatus::Imported
        );
        assert_eq!(listed_ids(&connection), [1, 2, 3]);
        assert_eq!(
            move_in_store(&mut connection, 1, 2).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(listed_ids(&connection), [2, 3, 1]);
    }

    fn listed_ids(connection: &Connection) -> Vec<i64> {
        list_from_store(connection)
            .unwrap()
            .into_iter()
            .map(|dictionary| dictionary.id)
            .collect()
    }

    fn third_dictionary(directory: &Path) -> PathBuf {
        fixture_with(
            directory,
            "third.zip",
            &[(
                "index.json",
                r#"{"title":"Third","revision":"1","format":3}"#,
            )],
        )
    }

    /// The dictionary IDs of a lookup's terms, frequency rows, and pitch rows, in returned order.
    fn lookup_sources(groups: &[TermGroup]) -> [Vec<i64>; 3] {
        [
            groups
                .iter()
                .flat_map(|group| group.terms.iter().map(|term| term.dictionary_id))
                .collect(),
            groups
                .iter()
                .flat_map(|group| group.frequencies.iter().map(|item| item.dictionary_id))
                .collect(),
            groups
                .iter()
                .flat_map(|group| group.pitches.iter().map(|item| item.dictionary_id))
                .collect(),
        ]
    }

    /// A group's expression with one dictionary's term scores, frequency data, and pitch data.
    type Contribution = (String, Vec<f64>, Vec<Value>, Vec<Value>);

    /// `groups` with only `id`'s terms, frequency rows, and pitch rows.
    fn only_from(groups: &[TermGroup], id: i64) -> Vec<Contribution> {
        groups
            .iter()
            .map(|group| {
                (
                    group.expression.clone(),
                    group
                        .terms
                        .iter()
                        .filter(|term| term.dictionary_id == id)
                        .map(|term| term.score)
                        .collect(),
                    group
                        .frequencies
                        .iter()
                        .filter(|item| item.dictionary_id == id)
                        .map(|item| item.data.clone())
                        .collect(),
                    group
                        .pitches
                        .iter()
                        .filter(|item| item.dictionary_id == id)
                        .map(|item| item.data.clone())
                        .collect(),
                )
            })
            .collect()
    }

    #[test]
    fn moving_a_dictionary_reorders_the_list_and_lookups() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let mut connection = open_store(&database).unwrap();
        for path in [&first, &second] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let before = lookup_from_store(&connection, "読む").unwrap();
        assert_eq!(
            lookup_sources(&before),
            [vec![1, 2], vec![1, 1, 2], vec![1, 2]]
        );
        let counts = row_counts(&connection);

        // Moving the second dictionary above the first puts its rows first in every lookup;
        // each dictionary's own rows keep their order.
        assert_eq!(
            move_in_store(&mut connection, 2, 0).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(listed_ids(&connection), [2, 1]);
        let after = lookup_from_store(&connection, "読む").unwrap();
        assert_eq!(
            lookup_sources(&after),
            [vec![2, 1], vec![2, 1, 1], vec![2, 1]]
        );
        for id in [1, 2] {
            assert_eq!(only_from(&after, id), only_from(&before, id));
        }
        assert_eq!(after[0].terms[0].tags, before[0].terms[1].tags);
        assert_eq!(row_counts(&connection), counts);
        // Moving it to where it already is changes nothing.
        assert_eq!(
            move_in_store(&mut connection, 2, 0).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), after);

        // The order survives a restart; a new import goes last.
        drop(connection);
        let mut connection = open_store(&database).unwrap();
        assert_eq!(listed_ids(&connection), [2, 1]);
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), after);
        let third = third_dictionary(directory.path());
        assert_eq!(
            import_one(&mut connection, &third).0,
            ImportStatus::Imported
        );
        assert_eq!(listed_ids(&connection), [2, 1, 3]);
        assert_eq!(
            move_in_store(&mut connection, 3, 1).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(listed_ids(&connection), [2, 3, 1]);
        // A position past the end means last.
        assert_eq!(
            move_in_store(&mut connection, 2, u32::MAX as usize).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(listed_ids(&connection), [3, 1, 2]);

        // Removing one keeps the others' order; importing it again puts it last.
        assert_eq!(
            remove_from_store(&mut connection, 1).unwrap(),
            RemovalStatus::Removed
        );
        assert_eq!(listed_ids(&connection), [3, 2]);
        assert_eq!(
            import_one(&mut connection, &first).0,
            ImportStatus::Imported
        );
        assert_eq!(listed_ids(&connection), [3, 2, 4]);
        assert_eq!(
            lookup_sources(&lookup_from_store(&connection, "読む").unwrap()),
            [vec![2, 4], vec![2, 4, 4], vec![2, 4]]
        );

        // Turning one off and on keeps its place.
        set_chosen(&connection, 2, false).unwrap();
        assert_eq!(listed_ids(&connection), [3, 2, 4]);
        assert_eq!(
            lookup_sources(&lookup_from_store(&connection, "読む").unwrap()),
            [vec![4], vec![4, 4], vec![4]]
        );
        set_chosen(&connection, 2, true).unwrap();
        assert_eq!(listed_ids(&connection), [3, 2, 4]);
        assert_eq!(
            lookup_sources(&lookup_from_store(&connection, "読む").unwrap()),
            [vec![2, 4], vec![2, 4, 4], vec![2, 4]]
        );

        // An ID that is gone, or never existed, changes nothing.
        for id in [1, 0, -1, i64::MAX] {
            assert_eq!(
                move_in_store(&mut connection, id, 0).unwrap(),
                MoveStatus::NotFound
            );
        }
        assert_eq!(listed_ids(&connection), [3, 2, 4]);
        assert_eq!(
            serde_json::to_string(&[MoveStatus::Moved, MoveStatus::NotFound, MoveStatus::Failed])
                .unwrap(),
            r#"["moved","notFound","failed"]"#
        );
    }

    #[test]
    fn a_failing_move_keeps_the_order() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        for path in [&first, &second] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let expected = lookup_from_store(&connection, "読む").unwrap();
        let states = stored_states(&connection);
        // The first renumbered row is written, then the second is refused.
        connection
            .execute_batch(
                "CREATE TRIGGER refuse BEFORE UPDATE ON dictionaries WHEN NEW.id = 1
                 BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .unwrap();

        assert!(move_in_store(&mut connection, 2, 0).is_err());
        assert_eq!(listed_ids(&connection), [1, 2]);
        // Every position as before: a half-applied renumbering would leave 2 at position 1 too,
        // which the order by position, then ID, would hide.
        assert_eq!(stored_states(&connection), states);
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), expected);
    }

    /// A dictionary large enough that removing it frees whole pages.
    fn large_dictionary(directory: &Path) -> PathBuf {
        let terms: Vec<String> = (0..2000)
            .map(|row| format!(r#"["大{row}","だい{row}","","",{row},["gloss {row}"],{row},""]"#))
            .collect();
        let meta: Vec<String> = (0..2000)
            .map(|row| format!(r#"["大{row}","freq",{row}]"#))
            .collect();
        let (terms, meta) = (
            format!("[{}]", terms.join(",")),
            format!("[{}]", meta.join(",")),
        );
        let path = directory.join("large.zip");
        write_archive(
            &path,
            &[
                (
                    "index.json",
                    r#"{"title":"Large","revision":"1","format":3}"#,
                ),
                ("term_bank_1.json", &terms),
                ("term_meta_bank_1.json", &meta),
            ],
        );
        path
    }

    /// Everything compaction must keep: the list, the stored order and states, every row count,
    /// each table's rows in stored order, and lookups.
    fn store_contents(connection: &Connection) -> String {
        let dictionaries: Vec<(i64, i64, bool)> = connection
            .prepare("SELECT id, position, enabled FROM dictionaries ORDER BY id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let rows = |sql: &str| -> Vec<(i64, String)> {
            connection
                .prepare(sql)
                .unwrap()
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        format!(
            "{:?}\n{dictionaries:?}\n{:?}\n{:?}\n{:?}\n{:?}\n{:?}\n{:?}\n{:?}",
            list_from_store(connection).unwrap(),
            row_counts(connection),
            rows("SELECT dictionary, expression || reading FROM terms ORDER BY rowid"),
            rows("SELECT dictionary, expression || data FROM term_meta ORDER BY rowid"),
            rows("SELECT dictionary, character FROM kanji ORDER BY rowid"),
            stored_tags(connection),
            lookup_from_store(connection, "読む").unwrap(),
            lookup_from_store(connection, "詠む").unwrap(),
        )
    }

    fn pragma(connection: &Connection, name: &str) -> i64 {
        connection
            .query_row(&format!("PRAGMA {name}"), [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn compaction_reclaims_removed_rows_and_keeps_every_dictionary() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let large = large_dictionary(directory.path());
        let hash = || Sha256::digest(std::fs::read(&large).unwrap());
        let hash_before = hash();
        let mut connection = open_store(&database).unwrap();
        for path in [
            &large,
            &fixture_with(directory.path(), "first.zip", &fixture_entries()),
            &second_dictionary(directory.path()),
            &third_dictionary(directory.path()),
        ] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        // Reordered, one left out of the sources, and the first-imported (lowest rows) removed.
        move_in_store(&mut connection, 3, 0).unwrap();
        set_chosen(&connection, 4, false).unwrap();
        assert_eq!(
            remove_from_store(&mut connection, 1).unwrap(),
            RemovalStatus::Removed
        );
        assert!(pragma(&connection, "freelist_count") > 10);
        let contents = store_contents(&connection);
        assert_eq!(
            lookup_sources(&lookup_from_store(&connection, "読む").unwrap()),
            [vec![3, 2], vec![3, 2, 2], vec![3, 2]]
        );
        let size_before = store_size(&database).unwrap();

        let CompactionResult::Compacted {
            size_before: reported_before,
            size_after,
        } = compact_store(&connection, &database).unwrap()
        else {
            panic!("the store was not compacted");
        };
        assert_eq!(reported_before, size_before);
        assert!(size_after < size_before, "{size_after} < {size_before}");
        // The log is emptied into a database file that has no free pages left.
        assert_eq!(size_after, store_size(&database).unwrap());
        assert_eq!(size_after, std::fs::metadata(&database).unwrap().len());
        assert_eq!(pragma(&connection, "freelist_count"), 0);
        assert_eq!(
            size_after as i64,
            pragma(&connection, "page_count") * pragma(&connection, "page_size")
        );
        assert_eq!(store_contents(&connection), contents);

        // Compacting again, and restarting, change nothing.
        assert!(matches!(
            compact_store(&connection, &database).unwrap(),
            CompactionResult::Compacted { size_after: again, .. } if again == size_after
        ));
        drop(connection);
        let mut connection = open_store(&database).unwrap();
        assert_eq!(store_contents(&connection), contents);
        // The removed dictionary imports again, last, under a new ID.
        assert_eq!(
            import_one(&mut connection, &large).0,
            ImportStatus::Imported
        );
        assert_eq!(listed_ids(&connection), [3, 2, 4, 5]);
        assert_eq!(lookup_from_store(&connection, "大7").unwrap().len(), 1);
        assert_eq!(hash(), hash_before);

        assert_eq!(
            serde_json::to_string(&[
                CompactionResult::Compacted {
                    size_before: 3,
                    size_after: 2
                },
                CompactionResult::Failed
            ])
            .unwrap(),
            r#"[{"status":"compacted","sizeBefore":3,"sizeAfter":2},{"status":"failed"}]"#
        );
    }

    #[test]
    fn a_small_removal_keeps_every_lookup_and_skips_compaction() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let large = large_dictionary(directory.path());
        let mut connection = open_store(&database).unwrap();
        for path in [
            &large,
            &fixture_with(directory.path(), "first.zip", &fixture_entries()),
            &second_dictionary(directory.path()),
        ] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let survivor = only_from(&lookup_from_store(&connection, "読む").unwrap(), 3);
        let batch = remove_and_reclaim(
            &mut connection,
            &database,
            &[1],
            &mut BatchProgress::silent(),
            COMPACTION_MINIMUM_FREE,
        );
        assert_eq!(batch.results, [removal(1, RemovalStatus::Removed)]);
        assert_eq!(batch.maintenance, Some(CompactionResult::NotNeeded));
        let free = pragma(&connection, "freelist_count");
        assert!(free > 0);
        assert_eq!(listed_ids(&connection), [2, 3]);
        assert!(lookup_from_store(&connection, "大7").unwrap().is_empty());
        assert_eq!(
            only_from(&lookup_from_store(&connection, "読む").unwrap(), 3),
            survivor
        );
        let contents = store_contents(&connection);
        drop(connection);
        let mut connection = open_store(&database).unwrap();
        assert_eq!(store_contents(&connection), contents);
        // The next import reuses the free pages and the removed dictionary comes back.
        assert_eq!(
            import_one(&mut connection, &large).0,
            ImportStatus::Imported
        );
        assert!(pragma(&connection, "freelist_count") < free);
        assert_eq!(listed_ids(&connection), [2, 3, 4]);
        assert_eq!(lookup_from_store(&connection, "大7").unwrap().len(), 1);
    }

    #[test]
    fn a_failing_compaction_keeps_the_store_usable() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let mut connection = open_store(&database).unwrap();
        for path in [
            &large_dictionary(directory.path()),
            &fixture_with(directory.path(), "first.zip", &fixture_entries()),
        ] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        remove_from_store(&mut connection, 1).unwrap();
        let contents = store_contents(&connection);
        connection.busy_timeout(std::time::Duration::ZERO).unwrap();
        let other = Connection::open(&database).unwrap();

        // Another writer keeps VACUUM from starting; a reader past the busy timeout keeps the
        // log from being copied back after VACUUM finished. Either way the store is unchanged
        // and stays usable.
        let blocked = "The compacted dictionary store could not be checkpointed yet.";
        for (hold, checkpoint) in [
            ("BEGIN IMMEDIATE", false),
            ("BEGIN; SELECT COUNT(*) FROM terms;", true),
        ] {
            other.execute_batch(hold).unwrap();
            let error = compact_store(&connection, &database).unwrap_err();
            assert_eq!(error == blocked, checkpoint, "{hold}: {error}");
            assert_eq!(store_contents(&connection), contents);
            other.execute_batch("ROLLBACK").unwrap();
            assert_eq!(store_contents(&other), contents);
        }
        // A reader that finishes within the busy timeout only delays the checkpoint.
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        remove_from_store(&mut connection, 2).unwrap();
        import_one(
            &mut connection,
            &fixture_with(directory.path(), "again.zip", &fixture_entries()),
        );
        let contents = store_contents(&connection);
        let reader = std::thread::spawn({
            let database = database.clone();
            move || {
                let other = Connection::open(&database).unwrap();
                other
                    .execute_batch("BEGIN; SELECT COUNT(*) FROM terms;")
                    .unwrap();
                std::thread::sleep(std::time::Duration::from_millis(300));
                other.execute_batch("ROLLBACK").unwrap();
            }
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(matches!(
            compact_store(&connection, &database).unwrap(),
            CompactionResult::Compacted { .. }
        ));
        reader.join().unwrap();
        assert_eq!(store_contents(&connection), contents);
        connection.busy_timeout(std::time::Duration::ZERO).unwrap();
        let second = second_dictionary(directory.path());
        assert_eq!(
            import_one(&mut connection, &second).0,
            ImportStatus::Imported
        );
        assert_eq!(listed_ids(&connection), [3, 4]);
        remove_from_store(&mut connection, 4).unwrap();
        assert!(matches!(
            compact_store(&connection, &database).unwrap(),
            CompactionResult::Compacted { .. }
        ));
        assert_eq!(store_contents(&connection), contents);
        assert_eq!(pragma(&connection, "freelist_count"), 0);
    }

    #[test]
    fn a_dictionary_left_out_of_the_sources_matches_nothing_until_chosen_again() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let mut connection = open_store(&database).unwrap();
        for path in [&first, &second] {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let both = lookup_from_store(&connection, "読む").unwrap();
        let only_first = lookup_from_store(&connection, "詠む").unwrap();
        // What the second dictionary alone contributes to a lookup that both match.
        let mut second_only = lookup_from_store(&connection, "読む").unwrap();
        for group in &mut second_only {
            group.terms.retain(|term| term.dictionary_id == 2);
            group.frequencies.retain(|item| item.dictionary_id == 2);
            group.pitches.retain(|item| item.dictionary_id == 2);
        }
        assert_eq!(second_only[0].terms.len(), 1);
        assert_eq!(second_only[0].frequencies.len(), 1);
        assert_eq!(second_only[0].pitches.len(), 1);
        second_only.retain(|group| !group.terms.is_empty());
        let counts = row_counts(&connection);

        assert_eq!(
            set_chosen(&connection, 1, false).unwrap(),
            ChoiceStatus::Updated
        );
        // Its terms, frequencies, pitches, and tags leave the lookup; its rows stay.
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), second_only);
        assert!(lookup_from_store(&connection, "詠む").unwrap().is_empty());
        assert_eq!(row_counts(&connection), counts);
        // Leaving it out again is not an error.
        assert_eq!(
            set_chosen(&connection, 1, false).unwrap(),
            ChoiceStatus::Updated
        );

        // The choice survives a restart, another import, and another removal.
        drop(connection);
        let mut connection = open_store(&database).unwrap();
        let third = fixture_with(
            directory.path(),
            "third.zip",
            &[(
                "index.json",
                r#"{"title":"Third","revision":"1","format":3}"#,
            )],
        );
        assert_eq!(
            import_one(&mut connection, &third).0,
            ImportStatus::Imported
        );
        assert_eq!(
            remove_from_store(&mut connection, 3).unwrap(),
            RemovalStatus::Removed
        );
        assert!(lookup_from_store(&connection, "詠む").unwrap().is_empty());

        // Choosing it again restores the same lookup.
        assert_eq!(
            set_chosen(&connection, 1, true).unwrap(),
            ChoiceStatus::Updated
        );
        assert_eq!(lookup_from_store(&connection, "読む").unwrap(), both);
        assert_eq!(lookup_from_store(&connection, "詠む").unwrap(), only_first);

        // Leaving both out leaves no match at all.
        for id in [1, 2] {
            set_chosen(&connection, id, false).unwrap();
        }
        assert!(lookup_from_store(&connection, "読む").unwrap().is_empty());

        // An ID that is gone, or never existed, changes nothing.
        for id in [3, 0, -1, i64::MAX] {
            assert_eq!(
                set_chosen(&connection, id, true).unwrap(),
                ChoiceStatus::NotFound
            );
        }
    }

    #[test]
    fn lookup_commands_refuse_bad_input_before_reading_the_store() {
        use super::super::sources::SourceSelection::Selected;
        let all = SourcePolicy::default();
        let invalid = SourcePolicy {
            pitch: Selected { ids: vec![0] },
            ..Default::default()
        };
        // Terms: sources, the result limit (1 to 64), then the query's bounds, trimmed.
        assert_eq!(checked_term_lookup(" 読む ", &all, None), Ok("読む".into()));
        for limit in [1, 64] {
            assert!(checked_term_lookup("読む", &all, Some(limit)).is_ok());
        }
        for limit in [0, 65] {
            assert_eq!(
                checked_term_lookup("読む", &all, Some(limit)),
                Err("Invalid result limit.".into())
            );
        }
        assert_eq!(
            checked_term_lookup("読む", &invalid, None),
            Err("Invalid dictionary sources.".into())
        );
        assert!(checked_term_lookup(&"あ".repeat(MAX_QUERY_CHARS), &all, None).is_ok());
        assert!(checked_term_lookup(&"あ".repeat(MAX_QUERY_CHARS + 1), &all, None).is_err());
        assert_eq!(checked_term_lookup("  ", &all, None), Ok(String::new()));
        // Kanji: one kanji in a Japanese lookup, else nothing to read.
        assert_eq!(
            checked_kanji_lookup(" 本 ", &all, Language::Japanese),
            Ok(Some("本".into()))
        );
        for (query, language) in [
            ("本", Language::English),
            ("本日", Language::Japanese),
            ("ほ", Language::Japanese),
            ("々", Language::Japanese),
            ("", Language::Japanese),
        ] {
            assert_eq!(
                checked_kanji_lookup(query, &all, language),
                Ok(None),
                "{query}"
            );
        }
        assert_eq!(
            checked_kanji_lookup("本", &invalid, Language::Japanese),
            Err("Invalid dictionary sources.".into())
        );
        assert!(
            checked_kanji_lookup(&"本".repeat(MAX_QUERY_CHARS + 1), &all, Language::Japanese)
                .is_err()
        );
    }

    #[test]
    fn a_dictionary_with_an_unknown_language_code_serves_japanese() {
        use super::super::sources::SourceSelection::Selected;
        let directory = tempdir().unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_paths(&mut connection, &[first, second]);
        connection
            .execute_batch(
                "UPDATE dictionaries SET language = 'xx' WHERE id = 1;
                 UPDATE dictionaries SET language = 'en' WHERE id = 2;",
            )
            .unwrap();
        let japanese =
            language_sources(&connection, &SourcePolicy::default(), Language::Japanese).unwrap();
        assert_eq!(japanese.definitions, Selected { ids: vec![1] });
        let english =
            language_sources(&connection, &SourcePolicy::default(), Language::English).unwrap();
        assert_eq!(english.definitions, Selected { ids: vec![2] });
    }

    #[test]
    fn an_omitted_reading_joins_the_first_supplied_reading_in_the_readers_order() {
        let directory = tempdir().unwrap();
        let bank = |name: &str, rows: &str| {
            fixture_with(
                directory.path(),
                &format!("{name}.zip"),
                &[
                    (
                        "index.json",
                        &format!(r#"{{"title":"{name}","revision":"1","format":3}}"#),
                    ),
                    ("term_bank_1.json", rows),
                ],
            )
        };
        let plain = bank("Plain", r#"[["状態","","n","",0,["condition"],1,""]]"#);
        let historical = bank(
            "Historical",
            r#"[["状態","じゃうたい","n","",0,["historical reading"],1,""]]"#,
        );
        let modern = bank(
            "Modern",
            r#"[["状態","じょうたい","n","",0,["situation"],1,""]]"#,
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        import_paths(&mut connection, &[plain, historical, modern]);
        let joined = |connection: &Connection| {
            lookup_from_store(connection, "状態")
                .unwrap()
                .into_iter()
                .map(|group| {
                    (
                        group.reading,
                        group
                            .terms
                            .iter()
                            .map(|term| term.dictionary_id)
                            .collect::<Vec<_>>(),
                    )
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(
            joined(&connection),
            [
                ("じゃうたい".to_owned(), vec![1, 2]),
                ("じょうたい".to_owned(), vec![3])
            ]
        );
        // Moving the modern dictionary before the historical one moves the plain row with it.
        assert_eq!(
            move_in_store(&mut connection, 3, 1).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(
            joined(&connection),
            [
                ("じょうたい".to_owned(), vec![1, 3]),
                ("じゃうたい".to_owned(), vec![2])
            ]
        );
    }

    #[test]
    fn large_banks_keep_their_row_order_through_parallel_compression() {
        let directory = tempdir().unwrap();
        let rows: Vec<String> = (0..1001)
            .map(|row| format!(r#"["語{row}","ご","","",{row},["gloss {row}"],{row},""]"#))
            .collect();
        let bank = format!("[{}]", rows.join(","));
        let archive = fixture_with(
            directory.path(),
            "large.zip",
            &[("index.json", INDEX), ("term_bank_1.json", &bank)],
        );
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );

        let stored: Vec<(String, String)> = connection
            .prepare("SELECT expression, glossary FROM terms ORDER BY rowid")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, inflate(&row.get::<_, Vec<u8>>(1)?)))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(stored.len(), 1001);
        for (row, (expression, glossary)) in stored.iter().enumerate() {
            assert_eq!(expression, &format!("語{row}"));
            assert_eq!(glossary, &format!(r#"["gloss {row}"]"#));
        }
    }

    #[test]
    fn a_failing_bank_rolls_back_the_whole_archive() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        // Earlier term banks and later bank kinds would be written in the same transaction.
        for (name, contents) in [
            ("term_bank_10.json", r#"[["本"]]"#),
            ("kanji_meta_bank_1.json", r#"[["本","pitch",10]]"#),
            // Tags are written last, after every other bank kind.
            ("tag_bank_2.json", r#"[["jouyou","frequent",0,""]]"#),
        ] {
            let archive = fixture_with(directory.path(), "broken.zip", &replaced(name, contents));
            assert_eq!(
                import_one(&mut connection, &archive),
                (ImportStatus::Invalid, Some("Fixture".into()))
            );
            assert_eq!(row_counts(&connection), [0; 6]);
        }

        // The same title and revision imports once fixed; the refusal left nothing behind.
        let archive = fixture_with(directory.path(), "fixed.zip", &fixture_entries());
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
        assert_eq!(row_counts(&connection), [1, 5, 4, 1, 1, 3]);
    }

    #[test]
    fn a_stopped_import_keeps_the_archives_done_and_reads_no_more() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        let second = second_dictionary(directory.path());
        let id = "6a1f0c52-58d4-4a45-9b0e-2f2d4c1e8a17";
        // Stop is pressed while the first archive is imported.
        let mut progress = crate::bulk_progress::BatchProgress::new(id.into(), move |event| {
            if event.completed == 1 {
                crate::bulk_progress::stop_bulk_operation(id.into());
            }
        });
        let results = import_paths_with_progress(
            &mut connection,
            &[first, second],
            Language::Japanese,
            &mut progress,
        );
        assert_eq!(
            results
                .iter()
                .map(|result| (result.file_name.as_str(), result.status))
                .collect::<Vec<_>>(),
            [("first.zip", ImportStatus::Imported)]
        );
        assert_eq!(listed_ids(&connection), [1]);
    }

    #[test]
    fn an_archive_past_a_limit_is_refused_as_too_large() {
        assert_eq!(
            archive_status(&DictionaryArchiveError::TooLarge),
            ImportStatus::TooLarge
        );
        assert_eq!(
            archive_status(&DictionaryArchiveError::EntryTooLarge {
                entry: "term_bank_1.json".into()
            }),
            ImportStatus::TooLarge
        );
        assert_eq!(
            serde_json::to_value(ImportStatus::TooLarge).unwrap(),
            "tooLarge"
        );
        assert_eq!(
            archive_status(&DictionaryArchiveError::InvalidIndex),
            ImportStatus::Invalid
        );
    }

    #[test]
    fn a_storage_failure_fails_the_import_and_keeps_nothing() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        // The kanji bank is written after the term and term-meta banks, in the same transaction.
        connection
            .execute_batch(
                "CREATE TRIGGER refuse BEFORE INSERT ON kanji BEGIN SELECT RAISE(ABORT, 'full'); END;",
            )
            .unwrap();
        assert_eq!(
            import_one(&mut connection, &archive),
            (ImportStatus::Failed, Some("Fixture".into()))
        );
        assert_eq!(row_counts(&connection), [0; 6]);
        connection.execute_batch("DROP TRIGGER refuse;").unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
    }

    #[test]
    fn a_crash_during_a_write_leaves_the_store_as_it_was_before_it() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let mut connection = open_store(&database).unwrap();
        // A crash loses nothing committed and needs no repair: full syncs in WAL mode.
        assert_eq!(
            connection
                .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "wal"
        );
        assert_eq!(pragma(&connection, "synchronous"), 2);
        let first = fixture_with(directory.path(), "first.zip", &fixture_entries());
        assert_eq!(
            import_one(&mut connection, &first).0,
            ImportStatus::Imported
        );
        let before = store_contents(&connection);
        // An import part way through, its pages spilled into the log, when the power goes.
        connection.execute_batch("PRAGMA cache_size = 1;").unwrap();
        let log = directory.path().join(format!("{DATABASE_FILE_NAME}-wal"));
        let logged = std::fs::metadata(&log).unwrap().len();
        let transaction = connection.transaction().unwrap();
        transaction
            .execute(
                "INSERT INTO dictionaries (title, revision, format, sequenced) VALUES ('Half', '1', 3, 0)",
                [],
            )
            .unwrap();
        for row in 0..2000 {
            transaction
                .execute(
                    "INSERT INTO terms (dictionary, expression, reading, definition_tags, rules,
                         score, glossary, sequence, term_tags)
                     VALUES (last_insert_rowid(), ?1, '', '', '', 0, x'00', 0, '')",
                    [format!("half {row}")],
                )
                .unwrap();
        }
        let crashed = directory.path().join("crashed");
        std::fs::create_dir(&crashed).unwrap();
        // The shared-memory index is rebuilt from the log on the next open, as after a crash
        // (and Windows will not copy it while SQLite holds its locks).
        for suffix in ["", "-wal"] {
            let name = format!("{DATABASE_FILE_NAME}{suffix}");
            std::fs::copy(directory.path().join(&name), crashed.join(&name)).unwrap();
        }
        assert!(std::fs::metadata(&log).unwrap().len() > logged);
        drop(transaction);
        let reopened = open_store(&crashed.join(DATABASE_FILE_NAME)).unwrap();
        assert_eq!(
            reopened
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert_eq!(store_contents(&reopened), before);
    }

    #[test]
    fn duplicates_are_refused_by_title_and_revision() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let copy = fixture_with(directory.path(), "copy.zip", &fixture_entries());
        let revised = fixture_with(
            directory.path(),
            "revised.zip",
            &replaced(
                "index.json",
                r#"{"title":"Fixture","revision":"fixture-2","format":3}"#,
            ),
        );

        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
        for path in [&archive, &copy] {
            assert_eq!(
                import_one(&mut connection, path),
                (ImportStatus::AlreadyImported, Some("Fixture".into()))
            );
        }
        assert_eq!(row_counts(&connection), [1, 5, 4, 1, 1, 3]);

        assert_eq!(
            import_one(&mut connection, &revised).0,
            ImportStatus::Imported
        );
        assert_eq!(
            list_from_store(&connection).unwrap(),
            vec![summary(1, "fixture-1"), summary(2, "fixture-2")]
        );
    }

    #[test]
    fn batch_reports_each_archive_by_file_name_only() {
        let directory = tempdir().unwrap();
        let mut connection = open_store(&directory.path().join(DATABASE_FILE_NAME)).unwrap();
        let valid = fixture_with(directory.path(), "valid.zip", &fixture_entries());
        let not_zip = directory.path().join("notes.zip");
        std::fs::write(&not_zip, "not an archive").unwrap();
        let format_one = fixture_with(
            directory.path(),
            "old.zip",
            &[("index.json", r#"{"title":"Old","revision":"1","format":1}"#)],
        );
        let missing = directory.path().join("missing.zip");

        let results = import_paths(
            &mut connection,
            &[valid.clone(), not_zip, format_one, missing, valid],
        );
        let result = |file_name: &str, status, title: Option<&str>| DictionaryImportResult {
            file_name: file_name.into(),
            status,
            title: title.map(Into::into),
        };
        assert_eq!(
            results,
            vec![
                result("valid.zip", ImportStatus::Imported, Some("Fixture")),
                result("notes.zip", ImportStatus::Invalid, None),
                result("old.zip", ImportStatus::Invalid, None),
                result("missing.zip", ImportStatus::Unreadable, None),
                result("valid.zip", ImportStatus::AlreadyImported, Some("Fixture")),
            ]
        );

        let json = serde_json::to_string(&DictionaryImportBatch {
            canceled: false,
            results,
        })
        .unwrap();
        assert!(json.starts_with(
            r#"{"canceled":false,"results":[{"fileName":"valid.zip","status":"imported","title":"Fixture"}"#
        ));
        assert!(json.contains(r#""status":"alreadyImported""#));
        let private = directory.path().to_string_lossy().replace('\\', "\\\\");
        assert!(!json.contains(&private));
        let list = serde_json::to_string(&list_from_store(&connection).unwrap()).unwrap();
        assert_eq!(
            list,
            r#"[{"id":1,"title":"Fixture","revision":"fixture-1","enabled":true,"termCount":5,"termMetaCount":4,"kanjiCount":1,"kanjiMetaCount":1,"hasDefinitions":true,"hasFrequency":true,"hasPitch":true,"hasPronunciation":true,"language":"ja"}]"#
        );
    }

    #[test]
    fn imports_persist_across_restart_and_leave_archives_unchanged() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let archive = fixture_with(directory.path(), "fixture.zip", &fixture_entries());
        let hash = || Sha256::digest(std::fs::read(&archive).unwrap());
        let modified = || std::fs::metadata(&archive).unwrap().modified().unwrap();
        let (hash_before, modified_before) = (hash(), modified());

        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::Imported
        );
        drop(connection);

        let mut connection = open_store(&database).unwrap();
        assert_eq!(
            list_from_store(&connection).unwrap(),
            vec![summary(1, "fixture-1")]
        );
        assert_eq!(row_counts(&connection), [1, 5, 4, 1, 1, 3]);
        assert_eq!(
            import_one(&mut connection, &archive).0,
            ImportStatus::AlreadyImported
        );
        assert_eq!((hash(), modified()), (hash_before, modified_before));
    }

    #[test]
    fn schema_is_created_once_and_newer_versions_are_refused() {
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let connection = open_store(&database).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        let journal: String = connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        let indexes: Vec<String> = connection
            .prepare(
                "SELECT name FROM sqlite_master
                  WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!((version, journal.as_str()), (SCHEMA_VERSION, "wal"));
        assert_eq!(
            indexes,
            [
                "kanji_character",
                "kanji_dictionary",
                "kanji_meta_character",
                "kanji_meta_dictionary",
                "tags_dictionary_name",
                "term_meta_dictionary",
                "term_meta_expression",
                "terms_dictionary",
                "terms_expression",
                "terms_reading"
            ]
        );
        // Removal finds a dictionary's rows through an index instead of scanning every row.
        for table in ["terms", "term_meta", "kanji", "kanji_meta", "tags"] {
            let plan: String = connection
                .query_row(
                    &format!("EXPLAIN QUERY PLAN DELETE FROM {table} WHERE dictionary = 1"),
                    [],
                    |row| row.get(3),
                )
                .unwrap();
            assert!(
                plan.contains("USING INDEX") || plan.contains("USING COVERING INDEX"),
                "{plan}"
            );
        }
        assert!(list_from_store(&connection).unwrap().is_empty());
        drop(connection);

        assert!(open_store(&database).is_ok());
        // A newer Komori's store, in another journal mode: refused for its version, untouched.
        let newer = Connection::open(&database).unwrap();
        newer
            .execute_batch(&format!(
                "PRAGMA journal_mode = DELETE; PRAGMA user_version = {}",
                SCHEMA_VERSION + 1
            ))
            .unwrap();
        drop(newer);
        let bytes = std::fs::read(&database).unwrap();
        assert_eq!(
            open_store(&database).unwrap_err(),
            crate::failure::DICTIONARY_NEWER
        );
        assert_eq!(std::fs::read(&database).unwrap(), bytes);
        assert!(!directory
            .path()
            .join(format!("{DATABASE_FILE_NAME}-wal"))
            .exists());
        assert_eq!(
            Connection::open(&database)
                .unwrap()
                .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "delete"
        );
    }

    /// Exercises maintenance with real archives in a temporary store only. Unlike the import
    /// helper, this deliberately never accepts KOMORI_DICTIONARY_DATABASE.
    #[test]
    #[ignore = "requires overlapping term, kanji, and kanji-frequency archives; temporary store only"]
    fn real_dictionary_maintenance() {
        let archives = std::env::var("KOMORI_DICTIONARY_SAMPLES")
            .expect("set KOMORI_DICTIONARY_SAMPLES to |-separated archive paths");
        let paths: Vec<PathBuf> = archives.split('|').map(PathBuf::from).collect();
        assert!(paths.len() >= 3, "supply at least three distinct archives");
        let hashes: Vec<_> = paths
            .iter()
            .map(|path| Sha256::digest(std::fs::read(path).unwrap()))
            .collect();
        let directory = tempdir().unwrap();
        let database = directory.path().join(DATABASE_FILE_NAME);
        let mut connection = open_store(&database).unwrap();
        for path in &paths {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        let original_list = list_from_store(&connection).unwrap();
        // Audit the Reader policy on real imports in this disposable store too.
        use super::super::sources::SourceSelection::{None, Selected};
        let definition_ids: Vec<_> = original_list
            .iter()
            .filter(|s| s.term_count > 0 || s.kanji_count > 0)
            .map(|s| s.id)
            .collect();
        let frequency_ids: Vec<_> = original_list
            .iter()
            .filter(|s| s.has_frequency)
            .map(|s| s.id)
            .collect();
        let pitch_ids: Vec<_> = original_list
            .iter()
            .filter(|s| s.has_pitch)
            .map(|s| s.id)
            .collect();
        let explicit = SourcePolicy {
            definitions: Selected {
                ids: definition_ids.clone(),
            },
            frequency: Selected { ids: frequency_ids },
            pitch: Selected { ids: pitch_ids },
            pronunciation: super::super::sources::SourceSelection::All,
        };
        for query in ["読む", "読んだ", "日本語です", "本"] {
            let all = lookup_longest_start_from_store(&connection, query).unwrap();
            assert_eq!(
                lookup_longest_start_with_sources(&connection, query, &explicit).unwrap(),
                all
            );
            let mut policy = explicit.clone();
            policy.frequency = None;
            policy.pitch = None;
            let definitions =
                lookup_longest_start_with_sources(&connection, query, &policy).unwrap();
            assert_eq!(definitions.text, all.text);
            assert!(definitions
                .groups
                .iter()
                .all(|g| g.frequencies.is_empty() && g.pitches.is_empty()));
            policy.definitions = None;
            assert!(
                lookup_longest_start_with_sources(&connection, query, &policy)
                    .unwrap()
                    .groups
                    .is_empty()
            );
        }
        for id in definition_ids {
            let mut policy = explicit.clone();
            policy.definitions = Selected { ids: vec![id] };
            assert!(
                lookup_longest_start_with_sources(&connection, "読んだ", &policy)
                    .unwrap()
                    .groups
                    .iter()
                    .flat_map(|g| &g.terms)
                    .all(|row| row.dictionary_id == id)
            );
        }
        assert_eq!(
            lookup_kanji_with_sources(&connection, "本", &explicit).unwrap(),
            lookup_kanji_from_store(&connection, "本").unwrap()
        );
        println!("Real Reader source policies: all/explicit/none, exact/inflected/shorter starts and kanji passed.");
        let queries = std::env::var("KOMORI_TERM_QUERY")
            .unwrap_or_else(|_| "読む|読まされていました|日本語で|本".into());
        let terms = |connection: &Connection| {
            queries
                .split('|')
                .map(|query| lookup_longest_start_from_store(connection, query).unwrap())
                .collect::<Vec<_>>()
        };
        let original_terms = terms(&connection);
        assert!(original_terms
            .iter()
            .all(|result| !result.groups.is_empty()));
        let original_kanji = lookup_kanji_from_store(&connection, "本").unwrap();
        assert!(!original_kanji.entries.is_empty());
        assert!(!original_kanji.frequencies.is_empty());

        // Each real source disappears from every result kind while disabled, then returns
        // byte-for-byte in the DTOs without losing rows or its position.
        let counts = row_counts(&connection);
        for dictionary in &original_list {
            let id = dictionary.id;
            assert_eq!(
                set_chosen(&connection, id, false).unwrap(),
                ChoiceStatus::Updated
            );
            for result in terms(&connection) {
                for group in result.groups {
                    assert!(group.terms.iter().all(|row| row.dictionary_id != id));
                    assert!(group.frequencies.iter().all(|row| row.dictionary_id != id));
                    assert!(group.pitches.iter().all(|row| row.dictionary_id != id));
                }
            }
            let kanji = lookup_kanji_from_store(&connection, "本").unwrap();
            assert!(kanji.entries.iter().all(|row| row.dictionary_id != id));
            assert!(kanji.frequencies.iter().all(|row| row.dictionary_id != id));
            assert_eq!(
                set_chosen(&connection, id, true).unwrap(),
                ChoiceStatus::Updated
            );
            assert_eq!(terms(&connection), original_terms);
            assert_eq!(
                lookup_kanji_from_store(&connection, "本").unwrap(),
                original_kanji
            );
            assert_eq!(row_counts(&connection), counts);
        }
        assert_eq!(list_from_store(&connection).unwrap(), original_list);

        // Use a shared headword from the smallest term source, rather than assuming that
        // a corpus contains a particular word in two dictionaries.
        let shared_id = original_list
            .iter()
            .filter(|row| row.term_count > 0)
            .min_by_key(|row| row.term_count)
            .unwrap()
            .id;
        let shared_query: String = connection
            .query_row(
                "SELECT a.expression FROM terms a WHERE a.dictionary = ?1 AND EXISTS (
                SELECT 1 FROM terms b WHERE b.expression = a.expression
                AND b.reading = a.reading AND b.dictionary <> a.dictionary) LIMIT 1",
                [shared_id],
                |row| row.get(0),
            )
            .expect("supply two term dictionaries with a shared expression and reading");
        let shared_before = lookup_from_store(&connection, &shared_query).unwrap();
        let last_id = shared_id;
        assert_eq!(
            move_in_store(&mut connection, last_id, 0).unwrap(),
            MoveStatus::Moved
        );
        assert_eq!(listed_ids(&connection)[0], last_id);
        let shared_after = lookup_from_store(&connection, &shared_query).unwrap();
        for group in &shared_after {
            if group.terms.iter().any(|row| row.dictionary_id == shared_id) {
                assert_eq!(group.terms[0].dictionary_id, shared_id);
            }
        }
        for dictionary in &original_list {
            assert_eq!(
                only_from(&shared_after, dictionary.id),
                only_from(&shared_before, dictionary.id)
            );
        }
        let reordered = list_from_store(&connection).unwrap();
        let reordered_terms = terms(&connection);
        let reordered_kanji = lookup_kanji_from_store(&connection, "本").unwrap();
        drop(connection);
        connection = open_store(&database).unwrap();
        assert_eq!(list_from_store(&connection).unwrap(), reordered);
        assert_eq!(terms(&connection), reordered_terms);
        assert_eq!(
            lookup_kanji_from_store(&connection, "本").unwrap(),
            reordered_kanji
        );

        let removed_ids: Vec<_> = original_list.iter().take(2).map(|row| row.id).collect();
        let removed = remove_many_from_store(&mut connection, &removed_ids);
        assert!(removed
            .iter()
            .all(|row| row.status == RemovalStatus::Removed));
        for table in ["terms", "term_meta", "kanji", "kanji_meta", "tags"] {
            for id in &removed_ids {
                let remaining: i64 = connection
                    .query_row(
                        &format!("SELECT COUNT(*) FROM {table} WHERE dictionary = ?1"),
                        [id],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(remaining, 0);
            }
        }
        let retained_list = list_from_store(&connection).unwrap();
        let retained_terms = terms(&connection);
        let retained_kanji = lookup_kanji_from_store(&connection, "本").unwrap();
        let CompactionResult::Compacted {
            size_before,
            size_after,
        } = compact_store(&connection, &database).unwrap()
        else {
            panic!("the store was not compacted");
        };
        assert!(size_after < size_before);
        assert_eq!(list_from_store(&connection).unwrap(), retained_list);
        assert_eq!(terms(&connection), retained_terms);
        assert_eq!(
            lookup_kanji_from_store(&connection, "本").unwrap(),
            retained_kanji
        );
        for path in paths.iter().take(2) {
            assert_eq!(import_one(&mut connection, path).0, ImportStatus::Imported);
        }
        assert_eq!(row_counts(&connection), counts);
        for original in &original_list {
            let reimported = list_from_store(&connection)
                .unwrap()
                .into_iter()
                .find(|row| row.title == original.title && row.revision == original.revision)
                .unwrap();
            assert_eq!(reimported.term_count, original.term_count);
            assert_eq!(reimported.term_meta_count, original.term_meta_count);
            assert_eq!(reimported.kanji_count, original.kanji_count);
            assert_eq!(reimported.kanji_meta_count, original.kanji_meta_count);
        }
        for (path, hash) in paths.iter().zip(hashes) {
            assert_eq!(Sha256::digest(std::fs::read(path).unwrap()), hash);
        }
        println!("{} archives: disable/enable, reorder/reopen, remove two, compact ({size_before} → {size_after} bytes), reimport; SHA-256 unchanged", paths.len());
    }

    /// Follows the plan file `KOMORI_LANGUAGE_PLAN` against the store `KOMORI_DICTIONARY_DATABASE`:
    /// a line `import<TAB>code<TAB>path` imports an archive into a language and `look<TAB>code<TAB>
    /// query<TAB>form` looks up a query, printing `ok` or `MISS` for whether its first group is
    /// `form`, then what it found. Any miss fails the run, after every line has been tried. Every
    /// archive's bytes must stay unchanged.
    #[test]
    #[ignore = "requires explicit real dictionary archives; run with --release"]
    fn real_language_lookups() {
        let plan =
            std::fs::read_to_string(std::env::var_os("KOMORI_LANGUAGE_PLAN").unwrap()).unwrap();
        let database = std::env::var_os("KOMORI_DICTIONARY_DATABASE").unwrap();
        let mut connection = open_store(Path::new(&database)).unwrap();
        let mut misses = Vec::new();
        for line in plan.lines() {
            let fields: Vec<&str> = line.split('\t').collect();
            match fields.as_slice() {
                ["import", code, path] => {
                    let before = Sha256::digest(std::fs::read(path).unwrap());
                    let started = Instant::now();
                    let language = Language::from_code(code).unwrap();
                    let (status, title) =
                        import_one_into(&mut connection, Path::new(path), language);
                    assert_eq!(before, Sha256::digest(std::fs::read(path).unwrap()));
                    println!(
                        "import {code} {} {status:?} {:.1} s",
                        title.unwrap_or_default(),
                        started.elapsed().as_secs_f64()
                    );
                }
                ["look", code, query, form] => {
                    let language = Language::from_code(code).unwrap();
                    let sources =
                        language_sources(&connection, &SourcePolicy::default(), language).unwrap();
                    let lookup = lookup_longest_start_in(
                        &connection,
                        query,
                        &sources,
                        language,
                        None,
                        GLOSSARY_LIMITS,
                    )
                    .unwrap();
                    let first = lookup.groups.first().map(|group| group.expression.as_str());
                    let found = lookup
                        .groups
                        .iter()
                        .take(6)
                        .map(|group| {
                            let inflections = group
                                .deinflection
                                .as_ref()
                                .map(|each| each.inflections.join("+"))
                                .unwrap_or_default();
                            format!(
                                "{}[{}]({}){{{}}}<{}>#{}f:{}",
                                group.expression,
                                group.reading,
                                inflections,
                                group.pitches.len(),
                                group.transcriptions.join(" "),
                                group.terms.len(),
                                group.frequencies.len()
                            )
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    let verdict = if first == Some(*form) {
                        "ok  "
                    } else {
                        misses.push(format!("{code} {query} -> {form} (first {first:?})"));
                        "MISS"
                    };
                    println!(
                        "{verdict} {code} {query} -> {form} : text={} {found}",
                        lookup.text
                    );
                }
                _ => panic!("bad plan line: {line}"),
            }
        }
        assert!(misses.is_empty(), "lookups that missed: {misses:#?}");
    }

    /// Imports `KOMORI_DICTIONARY_SAMPLES` (`|`-separated archive paths) into a temporary store,
    /// or into `KOMORI_DICTIONARY_DATABASE` when set, printing each title, status, and time, then
    /// each stored dictionary's row counts and the store's size (never paths). Every archive's
    /// bytes must stay unchanged.
    #[test]
    #[ignore = "requires explicit real dictionary archives; run with --release"]
    fn real_dictionary_import() {
        let archives = std::env::var("KOMORI_DICTIONARY_SAMPLES")
            .expect("set KOMORI_DICTIONARY_SAMPLES to |-separated archive paths");
        let directory = tempdir().unwrap();
        let database = std::env::var_os("KOMORI_DICTIONARY_DATABASE")
            .map_or_else(|| directory.path().join(DATABASE_FILE_NAME), PathBuf::from);
        let paths: Vec<PathBuf> = archives.split('|').map(PathBuf::from).collect();
        let hashes: Vec<_> = paths
            .iter()
            .map(|path| Sha256::digest(std::fs::read(path).unwrap()))
            .collect();
        let mut connection = open_store(&database).unwrap();
        for path in &paths {
            let started = Instant::now();
            let (status, title) = import_one(&mut connection, path);
            println!(
                "{} | {status:?} | {:.1} s",
                title.unwrap_or_default(),
                started.elapsed().as_secs_f64()
            );
        }
        for dictionary in list_from_store(&connection).unwrap() {
            let tags: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM tags WHERE dictionary = ?1",
                    [dictionary.id],
                    |row| row.get(0),
                )
                .unwrap();
            println!(
                "{} | {} | [{}, {}, {}, {}] | {tags} tags",
                dictionary.id,
                dictionary.title,
                dictionary.term_count,
                dictionary.term_meta_count,
                dictionary.kanji_count,
                dictionary.kanji_meta_count
            );
        }
        drop(connection);
        println!(
            "store: {:.0} MiB",
            std::fs::metadata(&database).unwrap().len() as f64 / 1_048_576.0
        );
        for (path, hash) in paths.iter().zip(hashes) {
            assert_eq!(Sha256::digest(std::fs::read(path).unwrap()), hash);
        }
    }
}
