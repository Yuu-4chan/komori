//! Word audio: recorded pronunciations of a headword from the sources the reader chose in
//! Settings, in order. Native code owns every request: the frontend names only the headword
//! and reading, and gets back bounded audio of a recognized type, never a URL or an error.

use crate::dictionary::language::Language;
use crate::library::CatalogState;
use base64::{engine::general_purpose::STANDARD, Engine};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::Path,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::State;

/// Sources a reader can list; each is tried in order until one has the word.
pub(crate) const MAX_SOURCES: usize = 8;
const MAX_URL: usize = 2048;
const MAX_AUDIO: usize = 4 * 1024 * 1024;
const MAX_LIST: usize = 256 * 1024;
/// Entries of an audio list response that are tried.
const MAX_LIST_ENTRIES: usize = 8;
const MAX_TERM: usize = 256;
const CACHED: usize = 16;
/// How long one lookup may take over all its sources and requests, so the audio button learns
/// within this that there is no recording, on any connection.
const LOOKUP_TIME: Duration = Duration::from_secs(20);
const MAX_REDIRECTS: usize = 4;
const JPOD101: &str = "https://assets.languagepod101.com/dictionary/japanese/audiomp3.php";
/// JapanesePod101 answers a word it has no recording of with this clip ("the audio for this
/// clip is currently not available").
const JPOD101_MISSING: &str = "ae6398b5a27bc8c0a771df6c907ade794be15518174773c58c7c7ddd17098906";
const COMMONS: &str = "https://commons.wikimedia.org/w/api.php";
/// What `encodeURIComponent` leaves as is, as audio servers expect.
const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum AudioSource {
    #[serde(rename = "jpod101")]
    JapanesePod101,
    /// Wikimedia Commons' pronunciation recordings, for every language.
    #[serde(rename = "commons")]
    Commons,
    /// A URL answering with the audio itself.
    Url { url: String },
    /// A URL answering with an audio list: `{"audioSources":[{"url":…}]}`.
    List { url: String },
}

impl AudioSource {
    fn template(&self) -> Option<&str> {
        match self {
            Self::JapanesePod101 | Self::Commons => None,
            Self::Url { url } | Self::List { url } => Some(url),
        }
    }
}

/// The sources new readers start with.
pub(crate) fn default_sources() -> Vec<AudioSource> {
    vec![AudioSource::JapanesePod101, AudioSource::Commons]
}

/// A source URL is http(s), bounded, and may use `{term}`, `{reading}` and `{language}`.
fn valid_template(template: &str) -> bool {
    template.len() <= MAX_URL
        && !template.chars().any(char::is_control)
        && Url::parse(&expand(template, "x", "x", Language::Japanese))
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
}

pub(crate) fn valid_sources(sources: &[AudioSource]) -> bool {
    sources.len() <= MAX_SOURCES
        && sources
            .iter()
            .enumerate()
            .all(|(index, source)| !sources[..index].contains(source))
        && sources
            .iter()
            .filter_map(AudioSource::template)
            .all(valid_template)
}

/// `template` with the word, its reading and the lookup language's code filled in.
fn expand(template: &str, term: &str, reading: &str, language: Language) -> String {
    let encode = |text: &str| utf8_percent_encode(text, COMPONENT).to_string();
    template
        .replace("{term}", &encode(term))
        .replace("{reading}", &encode(reading))
        .replace("{language}", language.code())
}

fn kana(text: &str) -> bool {
    text.chars()
        .all(|c| matches!(c, '\u{3041}'..='\u{3096}' | '\u{309d}'..='\u{309f}' | '\u{30a1}'..='\u{30fa}' | '\u{30fc}'..='\u{30ff}'))
}

fn jpod101_url(term: &str, reading: &str) -> Url {
    let mut url = Url::parse(JPOD101).expect("JapanesePod101 URL");
    {
        let mut query = url.query_pairs_mut();
        // A kana-only word is asked for by its kana alone.
        if !(term == reading && kana(term)) {
            query.append_pair("kanji", term);
        }
        if !reading.is_empty() {
            query.append_pair("kana", reading);
        }
    }
    url
}

/// The file names Wiktionary's recordings use for a word, in order of preference.
fn commons_names(term: &str, language: Language) -> Vec<String> {
    if term.contains(['|', '#', '<', '>', '[', ']', '{', '}', '_']) {
        return Vec::new();
    }
    let code = language.code();
    let prefix = code[..1].to_uppercase() + &code[1..];
    let regions: &[&str] = match language {
        Language::English => &["us-", "uk-", "au-", ""],
        Language::French => &["", "fr-", "ca-"],
        Language::Spanish => &["", "es-", "mx-"],
        Language::Portuguese => &["", "br-", "pt-"],
        Language::Chinese => &["", "cn-"],
        _ => &[""],
    };
    regions
        .iter()
        .map(|region| format!("File:{prefix}-{region}{term}.ogg"))
        .collect()
}

/// A plain search for Lingua Libre's recordings, whose names end in the word.
fn commons_search(term: &str, language: Language) -> Option<String> {
    if term.contains(['"', '\\']) {
        return None;
    }
    let item = match language {
        Language::Japanese => "5287",
        Language::English => "1860",
        Language::French => "150",
        Language::Portuguese => "5146",
        Language::Italian => "652",
        Language::Spanish => "1321",
        Language::Korean => "9176",
        Language::Chinese => "9192",
        Language::German => "188",
        Language::Russian => "7737",
        Language::Dutch => "7411",
        Language::Polish => "809",
        Language::Swedish => "9027",
        Language::Norwegian => "25167",
        Language::Danish => "9035",
        Language::Finnish => "1412",
        Language::Greek => "36510",
        Language::Turkish => "256",
        Language::Arabic => "13955",
        Language::Hindi => "1568",
        Language::Thai => "9217",
        Language::Vietnamese => "9199",
        Language::Indonesian => "9240",
    };
    Some(format!(r#"intitle:"LL-Q{item}" intitle:"{term}.wav""#))
}

/// The titles and URLs of the files in a Commons response, most relevant first.
fn commons_pages(bytes: &[u8]) -> Vec<(String, String)> {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return Vec::new();
    };
    let mut pages: Vec<&Value> = value
        .pointer("/query/pages")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|pages| pages.values())
        .collect();
    pages.sort_by_key(|page| {
        page.get("index")
            .and_then(Value::as_i64)
            .unwrap_or(i64::MAX)
    });
    pages
        .into_iter()
        .filter_map(|page| {
            let title = page.get("title")?.as_str()?;
            let url = page.pointer("/imageinfo/0/url")?.as_str()?;
            (url.len() <= MAX_URL).then(|| (title.to_owned(), url.to_owned()))
        })
        .take(MAX_LIST_ENTRIES)
        .collect()
}

/// The URLs of the named files, in the order of the names.
fn commons_named(pages: Vec<(String, String)>, names: &[String]) -> Vec<String> {
    let mut named: Vec<_> = pages
        .into_iter()
        .filter_map(|(title, url)| Some((names.iter().position(|name| *name == title)?, url)))
        .collect();
    named.sort_by_key(|(position, _)| *position);
    named.into_iter().map(|(_, url)| url).collect()
}

/// The URLs of the recordings of exactly this word; a longer name ending in it comes last.
fn commons_recordings(pages: Vec<(String, String)>, term: &str) -> Vec<String> {
    let ending = format!("-{}.wav", term.to_lowercase());
    let mut recordings: Vec<_> = pages
        .into_iter()
        .filter(|(title, _)| title.to_lowercase().ends_with(&ending))
        .collect();
    recordings.sort_by_key(|(title, _)| {
        title
            .split_once(")-")
            .map_or(0, |(_, name)| name.matches('-').count())
    });
    recordings.into_iter().map(|(_, url)| url).collect()
}

async fn from_commons(fetch: &Fetch, api: &str, term: &str, language: Language) -> Option<Audio> {
    let names = commons_names(term, language);
    if !names.is_empty() {
        let titles = names.join("|");
        let parameters = [("titles", titles.as_str())];
        for url in commons_named(commons_query(fetch, api, &parameters).await, &names) {
            if let Some(audio) = audio_from(fetch, &url, api).await {
                return Some(audio);
            }
        }
    }
    let search = commons_search(term, language)?;
    let parameters = [
        ("generator", "search"),
        ("gsrnamespace", "6"),
        ("gsrlimit", "20"),
        ("gsrsearch", search.as_str()),
    ];
    for url in commons_recordings(commons_query(fetch, api, &parameters).await, term) {
        if let Some(audio) = audio_from(fetch, &url, api).await {
            return Some(audio);
        }
    }
    None
}

async fn commons_query(
    fetch: &Fetch,
    api: &str,
    parameters: &[(&str, &str)],
) -> Vec<(String, String)> {
    let common = [
        ("action", "query"),
        ("format", "json"),
        ("prop", "imageinfo"),
        ("iiprop", "url"),
    ];
    let Ok(url) = Url::parse_with_params(api, common.iter().chain(parameters)) else {
        return Vec::new();
    };
    match body(fetch, url.as_str(), MAX_LIST).await {
        Some(list) => commons_pages(&list),
        None => Vec::new(),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Audio {
    pub mime: &'static str,
    pub extension: &'static str,
    pub bytes: Vec<u8>,
}

impl Audio {
    /// A media file name that is the same for the same recording.
    pub(crate) fn file_name(&self) -> String {
        format!(
            "komori_audio_{:x}.{}",
            Sha256::digest(&self.bytes),
            self.extension
        )
    }
}

/// The audio type, by content rather than by what the server claims.
fn audio_type(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    let starts = |prefix: &[u8]| bytes.starts_with(prefix);
    if starts(b"ID3") || (bytes.len() > 1 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0) {
        // MPEG audio; AAC in ADTS also starts 0xFFF and plays as audio/aac.
        if bytes.len() > 1 && bytes[0] == 0xff && bytes[1] & 0xf6 == 0xf0 {
            return Some(("audio/aac", "aac"));
        }
        return Some(("audio/mpeg", "mp3"));
    }
    if starts(b"OggS") {
        return Some(("audio/ogg", "ogg"));
    }
    if starts(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        return Some(("audio/wav", "wav"));
    }
    if starts(b"fLaC") {
        return Some(("audio/flac", "flac"));
    }
    if bytes.get(4..8) == Some(b"ftyp") {
        return Some(("audio/mp4", "m4a"));
    }
    if starts(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Some(("audio/webm", "webm"));
    }
    None
}

/// A host on this computer or its network: loopback, private, link-local and the like, by IP
/// literal or as `localhost`.
fn local_host(url: &Url) -> bool {
    fn local_v4(ip: Ipv4Addr) -> bool {
        let [a, b, ..] = ip.octets();
        ip.is_loopback()
            || ip.is_private()
            || ip.is_link_local()
            || ip.is_unspecified()
            || ip.is_broadcast()
            // Carrier-grade NAT, 100.64.0.0/10.
            || (a == 100 && (64..128).contains(&b))
    }
    fn local_v6(ip: Ipv6Addr) -> bool {
        let first = ip.segments()[0];
        ip.is_loopback()
            || ip.is_unspecified()
            || (first & 0xfe00) == 0xfc00
            || (first & 0xffc0) == 0xfe80
            || ip.to_ipv4_mapped().is_some_and(local_v4)
    }
    let Some(host) = url.host_str() else {
        return true;
    };
    match host.trim_start_matches('[').trim_end_matches(']').parse() {
        Ok(IpAddr::V4(ip)) => local_v4(ip),
        Ok(IpAddr::V6(ip)) => local_v6(ip),
        Err(_) => {
            let name = host.trim_end_matches('.').to_ascii_lowercase();
            name == "localhost" || name.ends_with(".localhost")
        }
    }
}

/// Whether a URL that came from the network (an audio list's entry, Commons' file URL, a
/// redirect) may be requested after `origin`, the URL the reader's source named: never from
/// https down to http, and to a local host only when `origin` is on that same host (a reader's
/// own audio server lists its own files).
fn follows(target: &Url, origin: &Url) -> bool {
    if !matches!(target.scheme(), "http" | "https")
        || (origin.scheme() == "https" && target.scheme() == "http")
    {
        return false;
    }
    !local_host(target) || same_host(target, origin)
}

/// Whether two URLs name the same host, `localhost`, 127.0.0.1 and ::1 being one: a reader who
/// names their audio server as `localhost` gets entries naming it as 127.0.0.1.
fn same_host(a: &Url, b: &Url) -> bool {
    // `host_str` is normalized: names in lower case, IP addresses in their shortest form.
    fn host(url: &Url) -> Option<&str> {
        let host = url.host_str()?;
        Some(match host.trim_end_matches('.') {
            "localhost" | "127.0.0.1" | "[::1]" => "localhost",
            _ => host,
        })
    }
    host(a).is_some_and(|host_a| host(b) == Some(host_a))
}

fn client() -> Option<Client> {
    crate::http::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(Policy::custom(|attempt| {
            let allowed = attempt.previous().len() <= MAX_REDIRECTS
                && attempt
                    .previous()
                    .iter()
                    .all(|earlier| follows(attempt.url(), earlier));
            if allowed {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .ok()
}

/// One lookup's requests: one client, and one deadline for all of them.
struct Fetch {
    client: Client,
    deadline: Instant,
}

impl Fetch {
    fn new(time: Duration) -> Option<Self> {
        Some(Self {
            client: client()?,
            deadline: Instant::now() + time,
        })
    }
}

/// The body of a successful response, refused past `limit` bytes or the lookup's deadline.
async fn body(fetch: &Fetch, url: &str, limit: usize) -> Option<Vec<u8>> {
    let url = Url::parse(url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))?;
    let left = fetch.deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return None;
    }
    let mut response = fetch.client.get(url).timeout(left).send().await.ok()?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|length| length > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

async fn audio_at(fetch: &Fetch, url: &str) -> Option<Audio> {
    let bytes = body(fetch, url, MAX_AUDIO).await?;
    let (mime, extension) = audio_type(&bytes)?;
    Some(Audio {
        mime,
        extension,
        bytes,
    })
}

/// The audio at a URL the network named, when it may follow `origin`.
async fn audio_from(fetch: &Fetch, url: &str, origin: &str) -> Option<Audio> {
    let target = Url::parse(url).ok()?;
    let origin = Url::parse(origin).ok()?;
    if !follows(&target, &origin) {
        return None;
    }
    audio_at(fetch, url).await
}

/// The http(s) URLs of an audio list response, in order.
fn list_urls(bytes: &[u8]) -> Vec<String> {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return Vec::new();
    };
    value
        .get("audioSources")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.get("url").and_then(Value::as_str))
        .filter(|url| url.len() <= MAX_URL)
        .take(MAX_LIST_ENTRIES)
        .map(str::to_owned)
        .collect()
}

async fn from_source(
    fetch: &Fetch,
    source: &AudioSource,
    term: &str,
    reading: &str,
    language: Language,
) -> Option<Audio> {
    match source {
        // JapanesePod101 has only Japanese words.
        AudioSource::JapanesePod101 if !language.is_japanese() => None,
        AudioSource::JapanesePod101 => {
            let audio = audio_at(fetch, jpod101_url(term, reading).as_str()).await?;
            (format!("{:x}", Sha256::digest(&audio.bytes)) != JPOD101_MISSING).then_some(audio)
        }
        AudioSource::Commons => from_commons(fetch, COMMONS, term, language).await,
        AudioSource::Url { url } => audio_at(fetch, &expand(url, term, reading, language)).await,
        AudioSource::List { url } => {
            let list_url = expand(url, term, reading, language);
            let list = body(fetch, &list_url, MAX_LIST).await?;
            for url in list_urls(&list) {
                if let Some(audio) = audio_from(fetch, &url, &list_url).await {
                    return Some(audio);
                }
            }
            None
        }
    }
}

type Key = (Vec<AudioSource>, String, String, Language);
static CACHE: Mutex<VecDeque<(Key, Arc<Audio>)>> = Mutex::new(VecDeque::new());
/// The lookups running now, one per word and sources: pressing Play again while one runs waits
/// for it (and its cached recording) instead of starting the same requests again.
type Running = Arc<tauri::async_runtime::Mutex<()>>;
static RUNNING: LazyLock<Mutex<HashMap<String, Running>>> = LazyLock::new(Default::default);

fn cached(key: &Key) -> Option<Arc<Audio>> {
    CACHE
        .lock()
        .ok()
        .and_then(|cache| cache.iter().find(|(k, _)| k == key).map(|(_, a)| a.clone()))
}

fn valid_term(text: &str) -> bool {
    text.chars().count() <= MAX_TERM && !text.chars().any(char::is_control)
}

/// The first recording of `term` in the lookup language the sources have, or none. Recent
/// recordings are kept in memory so playing a word and then adding its card fetches it once.
pub(crate) async fn find(
    sources: &[AudioSource],
    term: &str,
    reading: &str,
    language: Language,
) -> Option<Arc<Audio>> {
    find_within(sources, term, reading, language, LOOKUP_TIME).await
}

async fn find_within(
    sources: &[AudioSource],
    term: &str,
    reading: &str,
    language: Language,
    time: Duration,
) -> Option<Arc<Audio>> {
    let term = term.trim();
    let reading = reading.trim();
    if term.is_empty() || !valid_term(term) || !valid_term(reading) || !valid_sources(sources) {
        return None;
    }
    let key = (
        sources.to_vec(),
        term.to_owned(),
        reading.to_owned(),
        language,
    );
    if let Some(audio) = cached(&key) {
        return Some(audio);
    }
    let running = {
        let mut running = RUNNING.lock().ok()?;
        Arc::clone(running.entry(format!("{key:?}")).or_default())
    };
    let found = {
        let _running = running.lock().await;
        match cached(&key) {
            Some(audio) => Some(audio),
            None => search(sources, term, reading, language, time, key).await,
        }
    };
    drop(running);
    if let Ok(mut running) = RUNNING.lock() {
        running.retain(|_, lookup| Arc::strong_count(lookup) > 1);
    }
    found
}

async fn search(
    sources: &[AudioSource],
    term: &str,
    reading: &str,
    language: Language,
    time: Duration,
    key: Key,
) -> Option<Arc<Audio>> {
    let fetch = Fetch::new(time)?;
    for source in sources {
        if let Some(audio) = from_source(&fetch, source, term, reading, language).await {
            let audio = Arc::new(audio);
            if let Ok(mut cache) = CACHE.lock() {
                if cache.len() >= CACHED {
                    cache.pop_front();
                }
                cache.push_back((key, audio.clone()));
            }
            return Some(audio);
        }
    }
    None
}

/// The reader's saved sources, or the default ones.
pub(crate) fn saved_sources(database: &Path) -> Vec<AudioSource> {
    crate::appearance_preferences::word_audio_sources(database).unwrap_or_else(default_sources)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordAudio {
    mime: &'static str,
    /// Base64 audio.
    data: String,
}

#[tauri::command]
pub async fn get_word_audio(
    catalog: State<'_, CatalogState>,
    term: String,
    reading: String,
) -> Result<Option<WordAudio>, String> {
    let database = catalog.database.clone();
    let (sources, language) = tauri::async_runtime::spawn_blocking(move || {
        (
            saved_sources(&database),
            crate::appearance_preferences::lookup_language(&database),
        )
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(find(&sources, &term, &reading, language)
        .await
        .map(|audio| WordAudio {
            mime: audio.mime,
            data: STANDARD.encode(&audio.bytes),
        }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    /// A local server answering each request with the response for its path.
    fn serve(responses: Vec<(&'static str, Vec<u8>, &'static str)>) -> String {
        serve_on("127.0.0.1:0", responses)
    }

    fn serve_on(address: &str, responses: Vec<(&'static str, Vec<u8>, &'static str)>) -> String {
        let listener = TcpListener::bind(address).unwrap();
        let address = listener.local_addr().unwrap();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut request = [0; 4096];
                let read = stream.read(&mut request).unwrap_or(0);
                let request = String::from_utf8_lossy(&request[..read]);
                let path = request.split_whitespace().nth(1).unwrap_or("").to_owned();
                let found = responses
                    .iter()
                    .find(|(prefix, _, _)| path.starts_with(prefix));
                let (status, body) = match found {
                    Some((_, body, status)) => (*status, body.clone()),
                    None => ("404 Not Found", Vec::new()),
                };
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        body.len()
                    )
                    .as_bytes(),
                );
                let _ = stream.write_all(&body);
            }
        });
        format!("http://{address}")
    }

    fn mp3(tag: u8) -> Vec<u8> {
        let mut bytes = b"ID3\x04\x00".to_vec();
        bytes.extend([tag; 64]);
        bytes
    }

    fn run<T>(future: impl std::future::Future<Output = T>) -> T {
        tauri::async_runtime::block_on(future)
    }

    #[test]
    fn commons_names_a_word_for_its_language() {
        assert_eq!(
            commons_names("maison", Language::French),
            [
                "File:Fr-maison.ogg",
                "File:Fr-fr-maison.ogg",
                "File:Fr-ca-maison.ogg"
            ]
        );
        assert_eq!(commons_names("дом", Language::Russian), ["File:Ru-дом.ogg"]);
        assert_eq!(
            commons_names("house", Language::English)[0],
            "File:En-us-house.ogg"
        );
        assert!(commons_names("a|b", Language::French).is_empty());
        assert_eq!(
            commons_search("学校", Language::Chinese).unwrap(),
            r#"intitle:"LL-Q9192" intitle:"学校.wav""#
        );
        assert_eq!(commons_search("a\"b", Language::French), None);
    }

    #[test]
    fn commons_tries_wiktionary_names_then_recordings_of_the_exact_word() {
        let ogg = {
            let mut bytes = b"OggS".to_vec();
            bytes.extend([1; 64]);
            bytes
        };
        let page = |id: u32, index: u32, title: &str, url: &str| {
            format!(
                r#""{id}":{{"index":{index},"title":"{title}","imageinfo":[{{"url":"{url}"}}]}}"#
            )
        };
        let address = serve(vec![
            ("/first", ogg.clone(), "200 OK"),
            ("/second", mp3(2), "200 OK"),
        ]);

        // Wiktionary's names go in the order asked for, whatever the response's order.
        let names = commons_names("maison", Language::French);
        let pages = vec![
            ("File:Fr-ca-maison.ogg".to_owned(), "/ca".to_owned()),
            ("File:Other.ogg".to_owned(), "/other".to_owned()),
            ("File:Fr-maison.ogg".to_owned(), "/plain".to_owned()),
        ];
        assert_eq!(commons_named(pages, &names), ["/plain", "/ca"]);

        // The local server cannot tell its two queries apart, so the list is used for both.
        let named = format!(
            r#"{{"query":{{"pages":{{{}}}}}}}"#,
            page(1, 1, "File:Fr-maison.ogg", &format!("{address}/first"))
        );
        let api = serve(vec![("/", named.into_bytes(), "200 OK")]);
        let audio = run(from_commons(
            &Fetch::new(LOOKUP_TIME).unwrap(),
            &api,
            "maison",
            Language::French,
        ))
        .unwrap();
        assert_eq!(audio.bytes, ogg);
        assert_eq!(audio.mime, "audio/ogg");

        // A recording of a longer phrase is not this word, and a hyphenated name ending in it is last.
        let listed = format!(
            r#"{{"query":{{"pages":{{{},{},{},{}}}}}}}"#,
            page(
                1,
                1,
                "File:LL-Q150 (fra)-A-Maison Blanche.wav",
                &format!("{address}/none")
            ),
            page(
                2,
                2,
                "File:LL-Q150 (fra)-B-Puy-de-Maison.wav",
                &format!("{address}/first")
            ),
            page(
                3,
                3,
                "File:LL-Q150 (fra)-C-maison.wav",
                &format!("{address}/second")
            ),
            r#""4":{"index":4,"title":"File:No file.wav"}"#,
        );
        assert_eq!(
            commons_recordings(commons_pages(listed.as_bytes()), "maison"),
            [format!("{address}/second"), format!("{address}/first")]
        );
        let api = serve(vec![("/", listed.into_bytes(), "200 OK")]);
        let audio = run(from_commons(
            &Fetch::new(LOOKUP_TIME).unwrap(),
            &api,
            "maison",
            Language::French,
        ))
        .unwrap();
        assert_eq!(audio.bytes, mp3(2));

        let empty = serve(vec![("/", br#"{"batchcomplete":""}"#.to_vec(), "200 OK")]);
        assert_eq!(
            run(from_commons(
                &Fetch::new(LOOKUP_TIME).unwrap(),
                &empty,
                "maison",
                Language::French
            )),
            None
        );
    }

    #[test]
    fn urls_from_the_network_never_reach_this_computer_or_drop_to_http() {
        let follows = |target: &str, origin: &str| {
            follows(&Url::parse(target).unwrap(), &Url::parse(origin).unwrap())
        };
        for local in [
            "http://127.0.0.1/a",
            "http://localhost:5050/a",
            "http://audio.localhost/a",
            "http://192.168.1.1/a",
            "http://10.0.0.8/a",
            "http://172.16.0.1/a",
            "http://169.254.169.254/latest",
            "http://100.64.0.1/a",
            "http://0.0.0.0/a",
            "http://[::1]/a",
            "http://[fe80::1]/a",
            "http://[fd00::1]/a",
            "http://[::ffff:192.168.0.1]/a",
        ] {
            assert!(!follows(local, "http://audio.example/list"), "{local}");
        }
        assert!(follows(
            "https://cdn.example/a.mp3",
            "https://list.example/"
        ));
        assert!(follows("http://cdn.example/a.mp3", "http://list.example/"));
        assert!(!follows(
            "http://cdn.example/a.mp3",
            "https://list.example/"
        ));
        assert!(!follows("file:///C:/a.mp3", "https://list.example/"));
        // A reader's own audio server lists files on itself.
        assert!(follows(
            "http://127.0.0.1:5050/a.mp3",
            "http://127.0.0.1:5050/list"
        ));
        assert!(!follows(
            "http://192.168.1.1/a.mp3",
            "http://127.0.0.1:5050/list"
        ));
        // `localhost`, 127.0.0.1 and ::1 are one host, however the reader or the server names it.
        for (target, origin) in [
            ("http://127.0.0.1:5050/a.mp3", "http://localhost:5050/list"),
            ("http://localhost:5050/a.mp3", "http://127.0.0.1:5050/list"),
            ("http://[::1]:5050/a.mp3", "http://LOCALHOST.:5050/list"),
            ("http://127.1:5050/a.mp3", "http://[0:0:0:0:0:0:0:1]/list"),
        ] {
            assert!(follows(target, origin), "{target} after {origin}");
        }
        for (target, origin) in [
            ("http://127.0.0.2:5050/a.mp3", "http://localhost:5050/list"),
            ("http://audio.localhost/a.mp3", "http://localhost:5050/list"),
            ("http://localhost:5050/a.mp3", "http://audio.localhost/list"),
        ] {
            assert!(!follows(target, origin), "{target} after {origin}");
        }
    }

    #[test]
    fn list_answers_and_redirects_are_followed_only_where_they_may_go() {
        let server = serve(vec![("/word", mp3(5), "200 OK")]);
        let port = server.rsplit(':').next().unwrap().to_owned();
        // The same server named as `localhost`, and another host on this computer.
        let named = format!("http://localhost:{port}/word");
        let elsewhere = format!(
            "{}/word",
            serve_on("127.0.0.2:0", vec![("/word", mp3(6), "200 OK")])
        );
        let redirect: &'static str = Box::leak(
            format!(
                "302 Found
location: {elsewhere}"
            )
            .into_boxed_str(),
        );
        let same: &'static str = Box::leak(
            format!(
                "302 Found
location: {named}"
            )
            .into_boxed_str(),
        );
        let lists = serve(vec![
            (
                "/other-host",
                format!(r#"{{"audioSources":[{{"url":"{elsewhere}"}}]}}"#).into_bytes(),
                "200 OK",
            ),
            (
                "/same-host",
                format!(r#"{{"audioSources":[{{"url":"{server}/word"}}]}}"#).into_bytes(),
                "200 OK",
            ),
            (
                "/named-host",
                format!(r#"{{"audioSources":[{{"url":"{named}"}}]}}"#).into_bytes(),
                "200 OK",
            ),
            ("/redirect-away", Vec::new(), redirect),
            ("/redirect-same", Vec::new(), same),
        ]);
        let fetch = Fetch::new(LOOKUP_TIME).unwrap();
        let list = |path: &str| AudioSource::List {
            url: format!("{lists}{path}"),
        };
        let url = |path: &str| AudioSource::Url {
            url: format!("{lists}{path}"),
        };
        let found = |source| run(from_source(&fetch, &source, "w", "", Language::English));
        // The other host answers a reader who names it, so its refusals below are refusals.
        let named_by_reader = AudioSource::Url {
            url: elsewhere.clone(),
        };
        assert_eq!(found(named_by_reader).unwrap().bytes, mp3(6));
        assert_eq!(found(list("/other-host")), None);
        assert_eq!(found(list("/same-host")).unwrap().bytes, mp3(5));
        assert_eq!(found(list("/named-host")).unwrap().bytes, mp3(5));
        assert_eq!(found(url("/redirect-away")), None);
        assert_eq!(found(url("/redirect-same")).unwrap().bytes, mp3(5));
    }

    /// Audio streamed with no length announced is still refused past the cap; a chain of more
    /// redirects than allowed is not followed, and the cache keeps the latest recordings.
    #[test]
    fn unannounced_sizes_long_redirect_chains_and_the_cache_are_bounded() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let unannounced = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut request = [0; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK
connection: close

ID3 ",
                );
                let _ = stream.write_all(&vec![1; MAX_AUDIO]);
            }
        });
        let fetch = Fetch::new(LOOKUP_TIME).unwrap();
        assert_eq!(run(audio_at(&fetch, &format!("{unannounced}/big"))), None);

        let server = serve(vec![("/word", mp3(6), "200 OK")]);
        let hops = |count: usize| {
            let mut responses = Vec::new();
            for hop in 0..count {
                let next = if hop + 1 == count {
                    format!("{server}/word")
                } else {
                    format!("/{count}-{}", hop + 1)
                };
                let path: &'static str = Box::leak(format!("/{count}-{hop}").into_boxed_str());
                let status: &'static str = Box::leak(
                    format!(
                        "302 Found
location: {next}"
                    )
                    .into_boxed_str(),
                );
                responses.push((path, Vec::new(), status));
            }
            responses
        };
        let chains = serve([hops(MAX_REDIRECTS), hops(MAX_REDIRECTS + 1)].concat());
        let first = |count: usize| format!("{chains}/{count}-0");
        assert_eq!(
            run(audio_at(&fetch, &first(MAX_REDIRECTS))).unwrap().bytes,
            mp3(6)
        );
        assert_eq!(run(audio_at(&fetch, &first(MAX_REDIRECTS + 1))), None);

        let sources = [AudioSource::Url {
            url: format!("{server}/word?{{term}}"),
        }];
        let words = (0..=CACHED)
            .map(|index| format!("cache-bound-{index}"))
            .collect::<Vec<_>>();
        for word in &words {
            run(find(&sources, word, "", Language::English)).unwrap();
        }
        let in_cache = |word: &str| {
            cached(&(
                sources.to_vec(),
                word.to_owned(),
                String::new(),
                Language::English,
            ))
            .is_some()
        };
        assert!(!in_cache(&words[0]));
        assert!(in_cache(&words[CACHED]));
        assert!(CACHE.lock().unwrap().len() <= CACHED);
    }

    /// A server that accepts every connection and never answers.
    fn stall() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        thread::spawn(move || {
            let mut held = Vec::new();
            for stream in listener.incoming() {
                held.push(stream);
            }
        });
        format!("http://{address}")
    }

    #[test]
    fn one_lookup_ends_by_its_deadline_whatever_its_sources_do() {
        let stalled = stall();
        let entries = (0..MAX_LIST_ENTRIES)
            .map(|index| format!(r#"{{"url":"{stalled}/{index}.mp3"}}"#))
            .collect::<Vec<_>>()
            .join(",");
        let list = serve(vec![(
            "/list",
            format!(r#"{{"audioSources":[{entries}]}}"#).into_bytes(),
            "200 OK",
        )]);
        let sources = [
            AudioSource::List {
                url: format!("{list}/list?term={{term}}"),
            },
            AudioSource::Url {
                url: format!("{stalled}/direct?term={{term}}"),
            },
        ];
        let started = Instant::now();
        let found = run(find_within(
            &sources,
            "stalled",
            "",
            Language::English,
            Duration::from_secs(1),
        ));
        assert_eq!(found, None);
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn sources_validate_urls_placeholders_duplicates_and_count() {
        let url = |url: &str| AudioSource::Url { url: url.into() };
        assert!(valid_sources(&default_sources()));
        assert!(valid_sources(&[
            url("http://localhost:5050/?term={term}&reading={reading}"),
            AudioSource::List {
                url: "https://example.com/{language}/{term}.json".into()
            },
        ]));
        for bad in [
            "file:///C:/audio/{term}.mp3",
            "ftp://example.com/{term}",
            "{term}",
            "https://",
        ] {
            assert!(!valid_sources(&[url(bad)]), "{bad}");
        }
        assert!(!valid_sources(&[url(&format!(
            "https://example.com/{}",
            "a".repeat(MAX_URL)
        ))]));
        assert!(!valid_sources(&[url("https://example.com/\n{term}")]));
        assert!(!valid_sources(&[
            AudioSource::JapanesePod101,
            AudioSource::JapanesePod101
        ]));
        assert!(!valid_sources(
            &(0..=MAX_SOURCES)
                .map(|n| url(&format!("https://example.com/{n}/{{term}}")))
                .collect::<Vec<_>>()
        ));
        assert_eq!(
            serde_json::to_value(default_sources()).unwrap(),
            serde_json::json!([{"kind": "jpod101"}, {"kind": "commons"}])
        );
        assert!(serde_json::from_value::<AudioSource>(serde_json::json!({"kind": "url"})).is_err());
    }

    #[test]
    fn urls_encode_the_word_as_audio_servers_expect() {
        assert_eq!(
            expand(
                "http://h/?t={term}&r={reading}&l={language}",
                "読む",
                "よむ",
                Language::Japanese
            ),
            "http://h/?t=%E8%AA%AD%E3%82%80&r=%E3%82%88%E3%82%80&l=ja"
        );
        assert_eq!(
            expand("http://h/{term}", "a&b c/d", "", Language::Japanese),
            "http://h/a%26b%20c%2Fd"
        );
        assert_eq!(
            expand(
                "http://h/?t={term}&l={language}",
                "look up",
                "look up",
                Language::English
            ),
            "http://h/?t=look%20up&l=en"
        );
        assert_eq!(
            jpod101_url("読む", "よむ").as_str(),
            "https://assets.languagepod101.com/dictionary/japanese/audiomp3.php?kanji=%E8%AA%AD%E3%82%80&kana=%E3%82%88%E3%82%80"
        );
        // A kana word is asked for by its kana alone.
        assert_eq!(
            jpod101_url("ねこ", "ねこ").query(),
            Some("kana=%E3%81%AD%E3%81%93")
        );
        assert_eq!(
            jpod101_url("ネコ", "ネコ").query(),
            Some("kana=%E3%83%8D%E3%82%B3")
        );
    }

    #[test]
    fn audio_is_recognized_by_content() {
        assert_eq!(audio_type(&mp3(0)), Some(("audio/mpeg", "mp3")));
        assert_eq!(
            audio_type(&[0xff, 0xfb, 0x90, 0xc4]),
            Some(("audio/mpeg", "mp3"))
        );
        assert_eq!(
            audio_type(&[0xff, 0xf1, 0x50, 0x80]),
            Some(("audio/aac", "aac"))
        );
        assert_eq!(audio_type(b"OggS\0\x02"), Some(("audio/ogg", "ogg")));
        assert_eq!(
            audio_type(b"RIFF\0\0\0\0WAVEfmt "),
            Some(("audio/wav", "wav"))
        );
        assert_eq!(audio_type(b"fLaC\0"), Some(("audio/flac", "flac")));
        assert_eq!(
            audio_type(b"\0\0\0\x20ftypM4A "),
            Some(("audio/mp4", "m4a"))
        );
        assert_eq!(
            audio_type(&[0x1a, 0x45, 0xdf, 0xa3, 0]),
            Some(("audio/webm", "webm"))
        );
        for other in [
            &b"<html>"[..],
            b"{\"audioSources\":[]}",
            b"",
            b"RIFF\0\0\0\0AVI ",
        ] {
            assert_eq!(audio_type(other), None);
        }
        let audio = Audio {
            mime: "audio/mpeg",
            extension: "mp3",
            bytes: mp3(1),
        };
        assert!(
            audio.file_name().starts_with("komori_audio_") && audio.file_name().ends_with(".mp3")
        );
        assert_eq!(audio.file_name().len(), "komori_audio_".len() + 64 + 4);
    }

    #[test]
    fn sources_are_tried_in_order_and_only_bounded_audio_is_returned() {
        let server = serve(vec![
            ("/page", b"<html>not audio</html>".to_vec(), "200 OK"),
            ("/missing", mp3(9), "404 Not Found"),
            ("/large", vec![0xff; MAX_AUDIO + 1], "200 OK"),
            ("/word-a", mp3(1), "200 OK"),
            ("/word-b", mp3(2), "200 OK"),
        ]);
        // The list names the server; rewrite its placeholder now the address is known.
        let list_server = serve(vec![(
            "/list",
            format!(
                "{{\"type\":\"audioSourceList\",\"audioSources\":[{{\"name\":\"a\",\"url\":\"file:///C:/x.mp3\"}},{{\"url\":\"{server}/page\"}},{{\"url\":\"{server}/word-b\"}}]}}"
            )
            .into_bytes(),
            "200 OK",
        )]);
        let url = |path: &str| AudioSource::Url {
            url: format!("{server}{path}"),
        };
        let found = |sources: Vec<AudioSource>, term: &str| {
            run(find(&sources, term, "よむ", Language::Japanese))
        };

        assert_eq!(
            found(vec![url("/word-a?t={term}")], "読む-1")
                .unwrap()
                .bytes,
            mp3(1)
        );
        assert_eq!(
            found(
                vec![url("/page"), url("/missing"), url("/large"), url("/word-b")],
                "読む-2"
            )
            .unwrap()
            .bytes,
            mp3(2)
        );
        assert_eq!(
            found(
                vec![AudioSource::List {
                    url: format!("{list_server}/list?t={{term}}")
                }],
                "読む-3"
            )
            .unwrap()
            .bytes,
            mp3(2)
        );
        assert!(found(vec![url("/page"), url("/missing"), url("/large")], "読む-4").is_none());
        assert!(found(vec![url("/word-a")], "").is_none());
        assert!(found(vec![url("/word-a")], "読\u{7}む").is_none());
        assert!(found(
            vec![AudioSource::Url {
                url: "file:///C:/a.mp3".into()
            }],
            "読む-5"
        )
        .is_none());
        assert!(found(Vec::new(), "読む-6").is_none());
    }

    #[test]
    fn a_found_recording_is_reused_for_the_same_word_and_sources() {
        let server = serve(vec![("/word", mp3(3), "200 OK")]);
        let sources = vec![AudioSource::Url {
            url: format!("{server}/word?t={{term}}"),
        }];
        let first = run(find(
            &sources,
            "キャッシュ",
            "きゃっしゅ",
            Language::Japanese,
        ))
        .unwrap();
        let again = run(find(
            &sources,
            "キャッシュ",
            "きゃっしゅ",
            Language::Japanese,
        ))
        .unwrap();
        assert!(Arc::ptr_eq(&first, &again));
        let other = run(find(&sources, "キャッシュ", "", Language::Japanese)).unwrap();
        assert!(!Arc::ptr_eq(&first, &other));
    }

    #[test]
    fn other_languages_skip_japanesepod101_and_name_their_language() {
        let server = serve(vec![("/en/", mp3(4), "200 OK"), ("/ja/", mp3(5), "200 OK")]);
        let sources = vec![
            AudioSource::JapanesePod101,
            AudioSource::Url {
                url: format!("{server}/{{language}}/{{term}}"),
            },
        ];
        let english = run(find(&sources, "walk-en", "walk-en", Language::English)).unwrap();
        assert_eq!(english.bytes, mp3(4));
        // The same word in another language is another recording.
        let url_only = &sources[1..];
        let japanese = run(find(url_only, "walk-en", "walk-en", Language::Japanese)).unwrap();
        assert_eq!(japanese.bytes, mp3(5));
        let english_again = run(find(url_only, "walk-en", "walk-en", Language::English)).unwrap();
        assert_eq!(english_again.bytes, mp3(4));
        // JapanesePod101 alone has nothing for English, without asking it.
        assert!(run(find(
            &[AudioSource::JapanesePod101],
            "walk-en",
            "walk-en",
            Language::English
        ))
        .is_none());
    }

    /// Run with `--ignored`: asks the real JapanesePod101 for a word it has and one it does not.
    #[test]
    #[ignore]
    fn real_jpod101_has_common_words_and_its_missing_clip_is_refused() {
        let sources = default_sources();
        let audio =
            run(find(&sources, "読む", "よむ", Language::Japanese)).expect("a recording of 読む");
        assert_eq!(audio.mime, "audio/mpeg");
        assert!(run(find(&sources, "ほげほげ無", "ほげ", Language::Japanese)).is_none());
    }

    #[test]
    fn audio_lists_keep_only_bounded_urls() {
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL));
        let list = serde_json::json!({"audioSources": [
            {"url": "https://a.example/1.mp3"}, {"name": "no url"}, {"url": long}, {"url": 3},
        ]});
        assert_eq!(
            list_urls(list.to_string().as_bytes()),
            vec!["https://a.example/1.mp3"]
        );
        assert!(list_urls(b"not json").is_empty());
        let many = serde_json::json!({"audioSources": (0..20).map(|n| serde_json::json!({"url": format!("https://a.example/{n}")})).collect::<Vec<_>>()});
        assert_eq!(
            list_urls(many.to_string().as_bytes()).len(),
            MAX_LIST_ENTRIES
        );
    }
}
