//! A book's language, series, and, for Chinese, Japanese, and Korean books, how much text it has.
//!
//! The language and series come from the package metadata. The text counts read the spine
//! documents the Reader shows, and their text the way the Reader counts it: letters and numbers
//! outside ruby annotations and hidden text for Chinese, Japanese, and Korean books, words for
//! the rest. A book the Reader would refuse as too large has no count.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io::{Read, Seek},
};

use roxmltree::{Document, Node};
use zip::ZipArchive;

use super::{
    cover::archive_path_candidates,
    package::{read_index, Budget, Entries, ReadFailure, MAX_XML_BYTES},
    words::{classify, is_spaceless, spaceless_words, WORD_BREAKING_ELEMENTS},
};

// The Reader refuses a book with a linear document over 2 MiB (`MAX_XML_BYTES`), with more than
// 10,000 linear sections, or with more than 64 MiB of them, as `epubTolerance.ts` does.
const MAX_SECTIONS: usize = 10_000;
const MAX_SPINE_BYTES: u64 = 64 * 1024 * 1024;
// The most content text one book may decompress for counting, so an archive can't stall it.
// Every byte decompressed counts, whether or not its document could then be read.
const MAX_BOOK_TEXT_BYTES: usize = 512 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct PackageDetails {
    /// The `dc:creator` the book labels as its author, else the first one it labels as nothing
    /// else, else the first one.
    pub(crate) author: Option<String>,
    /// The first `dc:language`, normalized (`ja`, `zh-TW`, `en`), when it names a language.
    pub(crate) language: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) series_index: Option<f64>,
}

/// The text of a mostly Chinese, Japanese, or Korean book.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TextStatistics {
    /// `ja`, `zh`, or `ko`, from the scripts the text uses.
    pub(crate) language: &'static str,
    /// Letters and numbers, as the Reader counts characters.
    pub(crate) characters: i64,
    /// Every distinct Han ideograph of the text in the book's language, in code point order.
    pub(crate) kanji: String,
    /// The same for paragraphs in another of the three languages, by language (`zh` for the
    /// Chinese translation of a Japanese book's afterword); a character in both is in both.
    pub(crate) other_kanji: BTreeMap<&'static str, String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct BookDetails {
    pub(crate) package: PackageDetails,
    /// Counts for a CJK book; none for other books or when no text could be read.
    pub(crate) text: Option<TextStatistics>,
    /// The words of any other book with text, as the Reader counts them.
    pub(crate) words: Option<i64>,
}

impl BookDetails {
    /// The language to show: the declared one, unless the text is clearly Chinese, Japanese, or
    /// Korean and the declaration is another language (exported metadata often keeps a default
    /// `en`, and some Japanese books declare `zh`).
    pub(crate) fn language(&self) -> Option<String> {
        let shown = match (&self.package.language, &self.text) {
            (Some(declared), Some(text)) if text_language(declared) != Some(text.language) => {
                Some(text.language.to_string())
            }
            (Some(declared), _) => Some(shown_language(declared)),
            (None, Some(text)) => Some(text.language.to_string()),
            (None, None) => None,
        }?;
        Some(match &self.text {
            Some(text) if shown == "zh" => chinese_script(&text.kanji).unwrap_or("zh").to_string(),
            _ => shown,
        })
    }
}

/// Characters written differently in the two scripts, paired by position.
const ONLY_SIMPLIFIED: &str =
    "这们说对时过还进发经问见从现开关门国会学书东车马鸟鱼语话让给动实点头气军体爱";
const ONLY_TRADITIONAL: &str =
    "這們說對時過還進發經問見從現開關門國會學書東車馬鳥魚語話讓給動實點頭氣軍體愛";

/// `zh-Hans` or `zh-Hant`, from a Chinese book's distinct characters, when they clearly use one.
pub(crate) fn chinese_script(han: &str) -> Option<&'static str> {
    let used = |set: &str| set.chars().filter(|c| han.contains(*c)).count();
    let (simplified, traditional) = (used(ONLY_SIMPLIFIED), used(ONLY_TRADITIONAL));
    if simplified > traditional * 2 {
        Some("zh-Hans")
    } else if traditional > simplified * 2 {
        Some("zh-Hant")
    } else {
        None
    }
}

/// A normalized tag as the Library shows and groups it: the language alone (`ja-JP` is `ja`),
/// except Chinese, which keeps its script, `zh-Hans` or `zh-Hant`, from the tag's script or
/// else its region (CN, SG and MY write Simplified; TW, HK and MO Traditional).
pub(crate) fn shown_language(tag: &str) -> String {
    let mut parts = tag.split('-');
    let primary = parts.next().unwrap_or_default();
    if primary != "zh" {
        return primary.to_string();
    }
    let mut script = None;
    for part in parts {
        script = script.or(match part.to_ascii_uppercase().as_str() {
            "HANS" | "CN" | "SG" | "MY" => Some("zh-Hans"),
            "HANT" | "TW" | "HK" | "MO" => Some("zh-Hant"),
            _ => None,
        });
        if part.len() == 4 {
            break;
        }
    }
    script.unwrap_or("zh").to_string()
}

pub(super) fn package_details(document: &Document<'_>) -> PackageDetails {
    let Some(metadata) = document
        .descendants()
        .find(|node| node.tag_name().name() == "metadata")
    else {
        return PackageDetails::default();
    };
    let language = metadata
        .children()
        .filter(|node| node.tag_name().name() == "language")
        .find_map(|node| node.text().and_then(normalize_language));
    let (series, series_index) = calibre_series(metadata)
        .or_else(|| collection_series(metadata))
        .map_or((None, None), |(series, index)| (Some(series), index));
    PackageDetails {
        author: author(metadata),
        language,
        series,
        series_index,
    }
}

/// Books can list their illustrator before their author, so the MARC relator label decides:
/// EPUB 2's `opf:role` on the creator, or EPUB 3's `role` refining it.
fn author(metadata: Node<'_, '_>) -> Option<String> {
    let creators: Vec<(&str, Vec<&str>)> = metadata
        .children()
        .filter(|node| node.tag_name().name() == "creator")
        .filter_map(|node| {
            let name = node.text().map(str::trim).filter(|name| !name.is_empty())?;
            let own = node
                .attributes()
                .filter(|attribute| attribute.name() == "role")
                .map(|attribute| attribute.value());
            let id = node.attribute("id").filter(|id| !id.is_empty());
            let refined = metadata
                .children()
                .filter(|meta| {
                    meta.tag_name().name() == "meta"
                        && meta.attribute("property") == Some("role")
                        && id.is_some()
                        && meta
                            .attribute("refines")
                            .map(|refines| refines.trim_start_matches('#'))
                            == id
                })
                .filter_map(|meta| meta.text());
            let roles = own
                .chain(refined)
                .map(str::trim)
                .filter(|role| !role.is_empty())
                .collect();
            Some((name, roles))
        })
        .collect();
    creators
        .iter()
        .find(|(_, roles)| roles.iter().any(|role| role.eq_ignore_ascii_case("aut")))
        .or_else(|| creators.iter().find(|(_, roles)| roles.is_empty()))
        .or_else(|| creators.first())
        .map(|(name, _)| (*name).to_owned())
}

fn calibre_series(metadata: Node<'_, '_>) -> Option<(String, Option<f64>)> {
    let named = |name: &str| {
        metadata
            .children()
            .find(|node| node.tag_name().name() == "meta" && node.attribute("name") == Some(name))
            .and_then(|node| node.attribute("content"))
    };
    let series = clean_text(named("calibre:series")?)?;
    Some((
        series,
        named("calibre:series_index").and_then(series_number),
    ))
}

/// EPUB 3's `belongs-to-collection` of type series (or of no stated type).
fn collection_series(metadata: Node<'_, '_>) -> Option<(String, Option<f64>)> {
    let metas: Vec<Node<'_, '_>> = metadata
        .children()
        .filter(|node| node.tag_name().name() == "meta")
        .collect();
    let refinement = |id: &str, property: &str| {
        metas
            .iter()
            .find(|node| {
                node.attribute("refines")
                    .is_some_and(|refines| refines.trim_start_matches('#') == id)
                    && node.attribute("property") == Some(property)
            })
            .and_then(|node| node.text())
            .map(str::trim)
    };
    metas.iter().find_map(|node| {
        if node.attribute("property") != Some("belongs-to-collection") {
            return None;
        }
        let name = clean_text(node.text()?)?;
        let id = node.attribute("id").unwrap_or_default();
        if !id.is_empty() && refinement(id, "collection-type").is_some_and(|kind| kind != "series")
        {
            return None;
        }
        let index = if id.is_empty() {
            None
        } else {
            refinement(id, "group-position").and_then(series_number)
        };
        Some((name, index))
    })
}

fn clean_text(value: &str) -> Option<String> {
    let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
    (!value.is_empty() && value.chars().count() <= 200).then_some(value)
}

fn series_number(value: &str) -> Option<f64> {
    value
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|number| number.is_finite() && (0.0..=100_000.0).contains(number))
}

/// A BCP 47 tag with its language subtag in ISO 639-1 where one exists, so `jpn` and `ja-JP`
/// group as `ja`; `und` and malformed values name no language.
pub(crate) fn normalize_language(value: &str) -> Option<String> {
    let value = value.trim().replace('_', "-");
    let mut parts = value.split('-');
    let primary = parts.next()?.to_ascii_lowercase();
    if !(2..=3).contains(&primary.len()) || !primary.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let primary = match primary.as_str() {
        "und" | "mul" | "zxx" => return None,
        "jpn" => "ja",
        "zho" | "chi" => "zh",
        "kor" => "ko",
        "eng" => "en",
        "fra" | "fre" => "fr",
        "deu" | "ger" => "de",
        "spa" => "es",
        "por" => "pt",
        "ita" => "it",
        "rus" => "ru",
        "nld" | "dut" => "nl",
        "pol" => "pl",
        "swe" => "sv",
        "nob" => "nb",
        "nor" => "no",
        "dan" => "da",
        "fin" => "fi",
        "ell" | "gre" => "el",
        "tur" => "tr",
        "ara" | "arb" => "ar",
        "hin" => "hi",
        "tha" => "th",
        "vie" => "vi",
        "ind" => "id",
        other => other,
    }
    .to_string();
    // Keep a script or region (zh-TW, zh-Hant) but not private or extension parts.
    let rest: Vec<String> = parts
        .take_while(|part| part.len() > 1 && part.chars().all(|c| c.is_ascii_alphanumeric()))
        .take(2)
        .map(|part| match part.len() {
            2 => part.to_ascii_uppercase(),
            4 => {
                let mut chars = part.chars();
                let first = chars.next().unwrap_or_default().to_ascii_uppercase();
                std::iter::once(first)
                    .chain(chars.map(|c| c.to_ascii_lowercase()))
                    .collect()
            }
            _ => part.to_ascii_lowercase(),
        })
        .collect();
    Some(
        std::iter::once(primary)
            .chain(rest)
            .collect::<Vec<_>>()
            .join("-"),
    )
}

/// The language text in a tag's script counts as: `zh` for every Chinese, `ja` and `ko` as
/// they are, `None` for any other.
fn text_language(language: &str) -> Option<&'static str> {
    match language.split('-').next()? {
        "ja" => Some("ja"),
        "ko" => Some("ko"),
        "zh" | "yue" | "cmn" | "wuu" | "lzh" => Some("zh"),
        _ => None,
    }
}

/// Counts the text of every linear spine document: statistics for a book whose text is mostly
/// Chinese, Japanese, or Korean, otherwise its words; neither without readable text.
pub(super) fn text_statistics<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entries: &Entries,
    package_path: &str,
    document: &Document<'_>,
) -> (Option<TextStatistics>, Option<i64>) {
    let mut budget = Budget::new(MAX_BOOK_TEXT_BYTES);
    let Some(mut counter) = count_spine(archive, entries, package_path, document, &mut budget)
    else {
        return (None, None);
    };
    counter.declared_cjk = package_details(document)
        .language
        .is_some_and(|language| text_language(&language).is_some());
    let words = counter.words();
    (counter.statistics(), words)
}

fn count_spine<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entries: &Entries,
    package_path: &str,
    document: &Document<'_>,
    budget: &mut Budget,
) -> Option<TextCounter> {
    let base = package_path.rsplit_once('/').map_or("", |(base, _)| base);
    let manifest: HashMap<&str, &str> = document
        .descendants()
        .filter(|node| node.tag_name().name() == "item")
        .filter_map(|node| Some((node.attribute("id")?, node.attribute("href")?)))
        .collect();
    // As the Reader reads the spine for its progress: only `linear="yes"` (or no value)
    // is linear.
    let sections: Vec<&str> = document
        .descendants()
        .filter(|node| node.tag_name().name() == "itemref")
        .filter(|node| {
            node.attribute("linear")
                .is_none_or(|linear| linear.is_empty() || linear == "yes")
        })
        .filter_map(|itemref| manifest.get(itemref.attribute("idref")?).copied())
        .collect();
    if sections.len() > MAX_SECTIONS {
        return None;
    }
    let found: Vec<Option<usize>> = sections
        .iter()
        .map(|href| {
            archive_path_candidates(base, href)
                .iter()
                .find_map(|path| entries.find(path))
        })
        .collect();
    let mut declared = 0u64;
    for index in found.iter().flatten() {
        declared += archive.by_index(*index).map_or(0, |entry| entry.size());
        if declared > MAX_SPINE_BYTES {
            return None;
        }
    }
    let mut counter = TextCounter::default();
    // A document listed in the spine more than once is counted once, as the Reader shows it.
    let mut counted = HashSet::new();
    for (href, index) in sections.iter().zip(found) {
        let Some(index) = index else {
            continue;
        };
        // The Reader reads a section by its file name, whatever its declared media type.
        if !shown_by_name(href) {
            continue;
        }
        if !counted.insert(index) {
            continue;
        }
        match read_index(archive, index, MAX_XML_BYTES, budget) {
            Ok(bytes) => counter.count_markup(&String::from_utf8_lossy(&bytes)),
            Err(ReadFailure::TooLarge) => return None,
            Err(ReadFailure::Spent) => break,
            Err(_) => {}
        }
    }
    Some(counter)
}

/// Whether the Reader reads a spine item as a document by its file name: XHTML, HTML, XML or an
/// SVG page (whose `title`, `desc` and `metadata` are hidden text).
fn shown_by_name(href: &str) -> bool {
    let path = href.split(['#', '?']).next().unwrap_or(href);
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        ["xhtml", "html", "htm", "xml", "svg"]
            .iter()
            .any(|known| extension.eq_ignore_ascii_case(known))
    })
}

/// Elements whose text is not read: ruby annotations (`rt`), and the elements whose text a reader
/// cannot see, as `src/features/reader/hiddenText.ts` lists them.
const UNREAD_ELEMENTS: [&str; 11] = [
    "rt", "head", "script", "style", "template", "rp", "video", "audio", "title", "desc",
    "metadata",
];
/// HTML elements that never have content, whether or not their tag closes itself.
const VOID_ELEMENTS: [&str; 13] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track",
    "wbr",
];

/// Whether a start tag hides its element: a `hidden` attribute or an inline `display: none`.
fn hides(tag: &str) -> bool {
    let inner = tag.trim_start_matches('<').trim_end_matches('>');
    let mut rest = inner.trim_start_matches(|c: char| !c.is_whitespace() && c != '/');
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
        if rest.is_empty() {
            return false;
        }
        let name_end = rest
            .find(|c: char| c.is_whitespace() || c == '=' || c == '/')
            .unwrap_or(rest.len());
        let name = rest[..name_end].to_ascii_lowercase();
        rest = rest[name_end..].trim_start();
        let mut value = "";
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start();
            let (found, remaining) = match after.chars().next() {
                Some(quote @ ('"' | '\'')) => {
                    let body = &after[1..];
                    let end = body.find(quote).unwrap_or(body.len());
                    (&body[..end], body.get(end + 1..).unwrap_or(""))
                }
                _ => {
                    let end = after.find(char::is_whitespace).unwrap_or(after.len());
                    (&after[..end], &after[end..])
                }
            };
            value = found;
            rest = remaining;
        }
        let local = name.rsplit(':').next().unwrap_or(&name);
        if local == "hidden" || (local == "style" && display_none(value)) {
            return true;
        }
    }
}

/// Whether an inline style declares `display: none`, with or without `!important`.
fn display_none(style: &str) -> bool {
    style.split(';').any(|declaration| {
        let Some((property, value)) = declaration.split_once(':') else {
            return false;
        };
        let value = value.trim().to_ascii_lowercase();
        let value = match value.strip_suffix("important") {
            Some(rest) => match rest.trim_end().strip_suffix('!') {
                Some(rest) => rest.trim_end().to_string(),
                None => value.clone(),
            },
            None => value.clone(),
        };
        property.trim().eq_ignore_ascii_case("display") && value == "none"
    })
}

#[derive(Default)]
struct TextCounter {
    characters: i64,
    letters: i64,
    scripts: Scripts,
    /// The paragraph being read, up to the next block element or line break.
    paragraph: Paragraph,
    /// The ideographs of the document being read.
    document: DocumentKanji,
    /// The book's ideographs by the language of their paragraphs, and those of documents where
    /// no paragraph's language could be told.
    kanji: BTreeMap<&'static str, BTreeSet<char>>,
    untold: BTreeSet<char>,
    words: i64,
    word: WordState,
    /// Thai, Lao, Khmer or Myanmar text not yet split into words.
    spaceless: String,
    /// Whether the book declares Chinese, Japanese, or Korean.
    declared_cjk: bool,
}

/// Chinese, Japanese, and Korean letters, and those of them kana or Hangul.
#[derive(Default, Clone, Copy)]
struct Scripts {
    cjk: i64,
    kana: i64,
    hangul: i64,
}

impl Scripts {
    fn add(&mut self, script: &Script) {
        self.cjk += 1;
        match script {
            Script::Han => {}
            Script::Kana => self.kana += 1,
            Script::Hangul => self.hangul += 1,
        }
    }

    /// Japanese when kana are at least 5% of the letters, else Korean when Hangul is half, else
    /// Chinese.
    fn language(&self) -> &'static str {
        if self.kana * 20 >= self.cjk {
            "ja"
        } else if self.hangul * 2 >= self.cjk {
            "ko"
        } else {
            "zh"
        }
    }
}

#[derive(Default)]
struct Paragraph {
    scripts: Scripts,
    /// Whether it has a character only Chinese writes.
    chinese: bool,
    ideographs: Vec<char>,
}

impl Paragraph {
    /// Japanese or Korean by its kana or Hangul, as a book is; Chinese only with a character
    /// Japanese never writes, since Japanese headings, names and addresses have no kana either.
    fn language(&self) -> Option<&'static str> {
        if self.scripts.cjk == 0 {
            return None;
        }
        match self.scripts.language() {
            "zh" if !self.chinese => None,
            language => Some(language),
        }
    }
}

#[derive(Default)]
struct DocumentKanji {
    /// Per language its paragraphs' ideographs, and how many they are with repeats.
    told: BTreeMap<&'static str, (usize, BTreeSet<char>)>,
    untold: (usize, BTreeSet<char>),
}

/// Where the text is relative to a word: a run of letters, numbers, and marks, joined into one
/// word across an apostrophe or hyphen between two of them, as the Reader's word pattern.
#[derive(Default, Clone, Copy, PartialEq)]
enum WordState {
    #[default]
    Outside,
    Inside,
    /// Just after an apostrophe or hyphen following a word.
    Joining,
}

impl TextCounter {
    /// Counts the text of one HTML, XHTML or SVG document: everything outside tags except ruby
    /// annotations and hidden text ([`UNREAD_ELEMENTS`], [`hides`]), with numeric character
    /// references decoded and named ones (`&amp;`, `&nbsp;`) between words. Markup need not be
    /// well-formed.
    fn count_markup(&mut self, markup: &str) {
        // The unread element being skipped, and how deep elements of its name nest in it.
        let mut skipped: Option<(String, usize)> = None;
        let mut rest = markup;
        while let Some(start) = rest.find(['<', '&']) {
            if skipped.is_none() {
                self.count_text(&rest[..start]);
            }
            rest = &rest[start..];
            if rest.starts_with('&') {
                let end = rest[1..]
                    .find(|c: char| c == ';' || c == '<' || c == '&' || c.is_whitespace())
                    .map_or(rest.len(), |end| end + 1);
                if skipped.is_none() && rest[end..].starts_with(';') {
                    match numeric_reference(&rest[1..end]) {
                        Some(character) => self.count_char(character),
                        None => self.end_word(),
                    }
                }
                rest = &rest[end..];
                rest = rest.strip_prefix(';').unwrap_or(rest);
                continue;
            }
            if let Some(after) = rest.strip_prefix("<!--") {
                rest = after.find("-->").map_or("", |end| &after[end + 3..]);
                continue;
            }
            let (tag, after) = split_tag(rest);
            rest = after;
            let Some((name, closing, self_closing)) = tag_name(tag) else {
                continue;
            };
            // As on the page, a block or line break ends a word and a paragraph; an inline tag
            // does not.
            if WORD_BREAKING_ELEMENTS.contains(&name.as_str()) {
                self.end_word();
                self.end_paragraph();
            }
            if self_closing || VOID_ELEMENTS.contains(&name.as_str()) {
                continue;
            }
            match &mut skipped {
                Some((open, depth)) if *open == name => {
                    if !closing {
                        *depth += 1;
                    } else if *depth > 1 {
                        *depth -= 1;
                    } else {
                        skipped = None;
                    }
                }
                Some(_) => {}
                None if !closing && (UNREAD_ELEMENTS.contains(&name.as_str()) || hides(tag)) => {
                    skipped = Some((name, 1));
                }
                None => {}
            }
        }
        if skipped.is_none() {
            self.count_text(rest);
        }
        self.end_word();
        self.end_document();
    }

    /// Puts the paragraph's ideographs with its language's, or with the document's untold ones.
    fn end_paragraph(&mut self) {
        let language = self.paragraph.language();
        let ideographs = self.paragraph.ideographs.drain(..);
        match language {
            Some(language) => {
                let (count, kanji) = self.document.told.entry(language).or_default();
                *count += ideographs.len();
                kanji.extend(ideographs);
            }
            None => {
                let (count, kanji) = &mut self.document.untold;
                *count += ideographs.len();
                kanji.extend(ideographs);
            }
        }
        self.paragraph.scripts = Scripts::default();
        self.paragraph.chinese = false;
    }

    /// Puts the document's untold ideographs, such as its headings', with the language most of
    /// its told ones are in when that language has more of its ideographs than they are, or else
    /// with the book's untold ones: a bibliography's one Chinese title leaves its Japanese
    /// entries, which have no kana either, Japanese.
    fn end_document(&mut self) {
        self.end_paragraph();
        let document = std::mem::take(&mut self.document);
        let (untold_count, untold) = document.untold;
        let main = document
            .told
            .iter()
            .filter(|(_, (count, _))| *count > 0 && *count >= untold_count)
            .max_by_key(|(_, (count, _))| *count)
            .map(|(language, _)| *language);
        match main {
            Some(language) => self.kanji.entry(language).or_default().extend(untold),
            None => self.untold.extend(untold),
        }
        for (language, (_, kanji)) in document.told {
            self.kanji.entry(language).or_default().extend(kanji);
        }
    }

    /// Ends the word in progress, splitting any spaceless text into its words.
    fn end_word(&mut self) {
        self.word = WordState::Outside;
        if !self.spaceless.is_empty() {
            self.words += spaceless_words(&self.spaceless);
            self.spaceless.clear();
        }
    }

    fn count_text(&mut self, text: &str) {
        for character in text.chars() {
            self.count_char(character);
        }
    }

    fn count_char(&mut self, character: char) {
        let class = classify(character);
        let letter = class.letter;
        if letter || class.number {
            self.characters += 1;
        }
        // Spaceless text gathers until it ends, then splits into the words a dictionary finds.
        if is_spaceless(character) {
            if self.spaceless.is_empty() {
                self.end_word();
            }
            self.spaceless.push(character);
        } else if !self.spaceless.is_empty() {
            self.end_word();
        }
        self.word = if !self.spaceless.is_empty() {
            WordState::Outside
        } else if class.in_word() {
            if self.word == WordState::Outside {
                self.words += 1;
            }
            WordState::Inside
        } else if self.word == WordState::Inside && matches!(character, '\'' | '’' | '-' | '‐')
        {
            WordState::Joining
        } else {
            WordState::Outside
        };
        if letter {
            self.letters += 1;
        }
        let Some(found) = script(character) else {
            return;
        };
        self.scripts.add(&found);
        self.paragraph.scripts.add(&found);
        if matches!(found, Script::Han) && is_ideograph(character) {
            self.paragraph.ideographs.push(character);
            self.paragraph.chinese |= ONLY_CHINESE.binary_search(&character).is_ok();
        }
    }

    /// Whether the Reader counts this text in characters: at least half its letters CJK, or a
    /// book that declares Chinese, Japanese, or Korean and has any of their text (as
    /// `progressUnit` in `readingMeasure.ts`).
    fn in_characters(&self) -> bool {
        self.letters > 0
            && (self.scripts.cjk * 2 >= self.letters || (self.declared_cjk && self.scripts.cjk > 0))
    }

    /// The words of text the Reader counts in words.
    fn words(&self) -> Option<i64> {
        (self.letters > 0 && !self.in_characters()).then_some(self.words)
    }

    /// Statistics for text the Reader counts in characters. The book's kanji are those of its
    /// language's paragraphs and of every paragraph whose language could not be told.
    fn statistics(self) -> Option<TextStatistics> {
        if !self.in_characters() {
            return None;
        }
        let language = self.scripts.language();
        let mut kanji = self.untold;
        let mut other_kanji = BTreeMap::new();
        for (found, characters) in self.kanji {
            if found == language {
                kanji.extend(characters);
            } else if !characters.is_empty() {
                other_kanji.insert(found, characters.into_iter().collect());
            }
        }
        Some(TextStatistics {
            language,
            characters: self.characters,
            kanji: kanji.into_iter().collect(),
            other_kanji,
        })
    }
}

/// The tag starting `markup` and what follows it; quoted attribute values may hold `>`.
fn split_tag(markup: &str) -> (&str, &str) {
    let mut quote = None;
    for (index, character) in markup.char_indices().skip(1) {
        match (quote, character) {
            (None, '"' | '\'') => quote = Some(character),
            (Some(open), _) if open == character => quote = None,
            (None, '>') => return (&markup[..=index], &markup[index + 1..]),
            _ => {}
        }
    }
    (markup, "")
}

/// A tag's lowercase local name, whether it closes, and whether it closes itself.
fn tag_name(tag: &str) -> Option<(String, bool, bool)> {
    let inner = tag.strip_prefix('<')?.strip_suffix('>').unwrap_or(tag);
    let (closing, inner) = match inner.strip_prefix('/') {
        Some(inner) => (true, inner),
        None => (false, inner),
    };
    let name: String = inner
        .chars()
        .take_while(|c| !c.is_whitespace() && *c != '/' && *c != '>')
        .collect();
    if name.is_empty() || name.starts_with(['!', '?']) {
        return None;
    }
    let local = name
        .rsplit(':')
        .next()
        .unwrap_or(&name)
        .to_ascii_lowercase();
    Some((local, closing, inner.trim_end().ends_with('/')))
}

fn numeric_reference(reference: &str) -> Option<char> {
    let number = reference.strip_prefix('#')?;
    let value = match number.strip_prefix(['x', 'X']) {
        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
        None => number.parse().ok()?,
    };
    char::from_u32(value)
}

enum Script {
    Han,
    Kana,
    Hangul,
}

/// The Unicode script of Chinese, Japanese, and Korean letters, as the Reader's `\p{sc=…}` sees
/// them (the prolonged sound mark and middle dot are Common in both).
fn script(character: char) -> Option<Script> {
    match u32::from(character) {
        0x2E80..=0x2FDF
        | 0x3005
        | 0x3007
        | 0x3021..=0x3029
        | 0x3038..=0x303B
        | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xF900..=0xFAFF
        | 0x20000..=0x3FFFF => Some(Script::Han),
        0x3041..=0x3096
        | 0x309D..=0x309F
        | 0x30A1..=0x30FA
        | 0x30FD..=0x30FF
        | 0x31F0..=0x31FF
        | 0x32D0..=0x32FE
        | 0x3300..=0x3357
        | 0xFF66..=0xFF6F
        | 0xFF71..=0xFF9D
        | 0x1B000..=0x1B16F => Some(Script::Kana),
        0x1100..=0x11FF | 0x3131..=0x318E | 0xA960..=0xA97F | 0xAC00..=0xD7FF | 0xFFA0..=0xFFDC => {
            Some(Script::Hangul)
        }
        _ => None,
    }
}

/// Characters frequent in Chinese that Japanese never writes, in code point order: simplified
/// forms Japanese writes otherwise, and pronouns and particles of either script.
const ONLY_CHINESE: &[char] = &[
    '东', '个', '为', '么', '书', '们', '們', '关', '动', '发', '吗', '吧', '呢', '啊', '嗎', '她',
    '妳', '它', '实', '对', '开', '您', '时', '现', '经', '给', '见', '让', '话', '语', '说', '车',
    '过', '还', '这', '這', '长', '门', '问', '马', '麼',
];

/// CJK unified and compatibility ideographs: kanji, hanzi, and hanja, not radicals or marks.
fn is_ideograph(character: char) -> bool {
    matches!(
        u32::from(character),
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x3FFFF
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Counts the spine of a book whose `count` chapters each hold `size` letters but fail their
    /// checksum, listed `repeats` times each, with `budget` bytes; gives the count (none when the
    /// Reader would refuse the book) and the bytes read.
    fn damaged_spine(
        count: usize,
        size: usize,
        repeats: usize,
        budget: usize,
    ) -> (Option<i64>, usize) {
        use std::io::{Cursor, Write};
        use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for index in 0..count {
            zip.start_file(format!("OPS/c{index}.xhtml"), stored)
                .unwrap();
            zip.write_all(&vec![b'a'; size]).unwrap();
            zip.write_all(b"MARK").unwrap();
        }
        let mut bytes = zip.finish().unwrap().into_inner();
        while let Some(mark) = bytes.windows(4).position(|window| window == b"MARK") {
            bytes[mark] = b'N';
        }
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let entries = Entries::new(&mut archive);
        let manifest: String = (0..count)
            .map(|index| {
                format!(r#"<item id="c{index}" href="c{index}.xhtml" media-type="application/xhtml+xml"/>"#)
            })
            .collect();
        let spine: String = (0..repeats)
            .flat_map(|_| 0..count)
            .map(|index| format!(r#"<itemref idref="c{index}"/>"#))
            .collect();
        let package =
            format!("<package><manifest>{manifest}</manifest><spine>{spine}</spine></package>");
        let document = Document::parse(&package).unwrap();
        let mut spine_budget = Budget::new(budget);
        let counter = count_spine(
            &mut archive,
            &entries,
            "OPS/package.opf",
            &document,
            &mut spine_budget,
        );
        (
            counter.map(|counter| counter.characters),
            spine_budget.spent_from(budget),
        )
    }

    #[test]
    fn a_chapter_listed_many_times_is_read_once() {
        let (characters, spent) = damaged_spine(1, 1 << 20, 60, MAX_BOOK_TEXT_BYTES);
        assert_eq!(characters, Some(0));
        assert_eq!(spent, (1 << 20) + 4);
    }

    #[test]
    fn chapters_that_fail_to_read_spend_the_budget() {
        let (characters, spent) = damaged_spine(10, 1 << 20, 1, 5 << 19);
        assert_eq!(characters, Some(0));
        assert!(((2 << 20)..=(5 << 19) + 1).contains(&spent), "{spent}");
    }

    /// The spine of `files` (name, media type, content), each listed once in order.
    fn spine_of(files: &[(&str, &str, String)]) -> Option<TextCounter> {
        use std::io::{Cursor, Write};
        use zip::{write::SimpleFileOptions, ZipWriter};

        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, _, content) in files {
            zip.start_file(format!("OPS/{name}"), SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        let mut archive = ZipArchive::new(zip.finish().unwrap()).unwrap();
        let entries = Entries::new(&mut archive);
        let (manifest, spine): (String, String) = files
            .iter()
            .enumerate()
            .map(|(index, (name, media_type, _))| {
                (
                    format!(r#"<item id="i{index}" href="{name}" media-type="{media_type}"/>"#),
                    format!(r#"<itemref idref="i{index}"/>"#),
                )
            })
            .unzip();
        let package =
            format!("<package><manifest>{manifest}</manifest><spine>{spine}</spine></package>");
        let document = Document::parse(&package).unwrap();
        count_spine(
            &mut archive,
            &entries,
            "OPS/package.opf",
            &document,
            &mut Budget::new(MAX_BOOK_TEXT_BYTES),
        )
    }

    #[test]
    fn counts_the_documents_the_reader_shows_by_their_file_names() {
        let counter = spine_of(&[
            ("a.xhtml", "application/xhtml+xml", "<html><body><p>本文</p></body></html>".into()),
            (
                "page.svg",
                "image/svg+xml",
                r#"<svg xmlns="http://www.w3.org/2000/svg"><title>T</title><desc>説明</desc><text>漢字かな</text></svg>"#.into(),
            ),
            ("old.html", "text/x-oeb1-document", "<html><body><p>古い</p></body></html>".into()),
            ("art.png", "image/png", "<p>画像</p>".into()),
        ])
        .unwrap();
        assert_eq!(counter.characters, 8);
    }

    #[test]
    fn a_book_the_reader_refuses_as_too_large_has_no_count() {
        let chapter = |size: usize| format!("<p>{}</p>", "a".repeat(size - 7));
        let within = spine_of(&[("a.xhtml", "", chapter(MAX_XML_BYTES))]);
        assert_eq!(within.unwrap().characters, (MAX_XML_BYTES - 7) as i64);
        assert!(spine_of(&[
            ("a.xhtml", "", "<p>a</p>".into()),
            ("b.xhtml", "", chapter(MAX_XML_BYTES + 1)),
        ])
        .is_none());
        // 64 MiB of linear sections at most, as the Reader declares them, repeats included.
        assert_eq!(
            damaged_spine(1, (1 << 20) - 4, 64, MAX_BOOK_TEXT_BYTES).0,
            Some(0)
        );
        assert_eq!(
            damaged_spine(1, (1 << 20) - 4, 65, MAX_BOOK_TEXT_BYTES).0,
            None
        );
        // And 10,000 of them.
        assert_eq!(damaged_spine(2, 1, 5000, MAX_BOOK_TEXT_BYTES).0, Some(0));
        assert_eq!(damaged_spine(1, 1, 10_001, MAX_BOOK_TEXT_BYTES).0, None);
    }

    #[test]
    fn hidden_markup_ends_where_its_element_closes() {
        let counter = counted(
            r#"<body><div hidden=""><div><p>不</p></div><p>見</p></div><p>見え<br hidden>る</p>
            <section style='color:red; display : none !important'>隠</section><img hidden src="a.png">
            <span data-hidden="x">字</span><span style="display:none;">影</span>終</body>"#,
        );
        assert_eq!(counter.characters, 5);
    }

    fn counted(markup: &str) -> TextCounter {
        let mut counter = TextCounter::default();
        counter.count_markup(markup);
        counter
    }

    /// The Reader counts the same cases in `src/features/reader/wordCount.test.ts`.
    #[test]
    fn counts_words_and_characters_as_the_reader_does() {
        #[derive(serde::Deserialize)]
        struct Case {
            body: String,
            words: i64,
            characters: i64,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!(
            "../../../src/features/reader/wordCountCases.json"
        ))
        .unwrap();
        for case in cases {
            let counter = counted(&format!(
                "<html><head><title>Ignored title</title></head><body>{}</body></html>",
                case.body
            ));
            assert_eq!(
                (counter.words, counter.characters),
                (case.words, case.characters),
                "{}",
                case.body
            );
        }
    }

    #[test]
    fn plain_chinese_takes_its_script_from_its_characters() {
        assert_eq!(chinese_script("这们说的书"), Some("zh-Hans"));
        assert_eq!(chinese_script("這們說的書"), Some("zh-Hant"));
        assert_eq!(chinese_script("山水"), None);
        assert_eq!(chinese_script("这這"), None);
    }

    #[test]
    fn counts_body_text_without_ruby_head_or_scripts() {
        let counter = counted(
            r#"<?xml version="1.0"?><html><head><title>題名タイトル</title><style>p{}</style></head>
            <body><p>　<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>を読む。「ＡＢ１」</p>
            <p title="a>b">&#x4E00;&#19968;&amp;二</p><script>var x = 1;</script><br/></body></html>"#,
        );
        // 漢字を読む + ＡＢ１ + 一一二; punctuation, spaces, and entities like &amp; are not counted.
        assert_eq!(counter.characters, 11);
        assert_eq!(counter.scripts.kana, 2);
        assert_eq!(
            counter.statistics().unwrap().kanji,
            "一二字漢読"
                .chars()
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect::<String>()
        );
    }

    #[test]
    fn a_declared_cjk_language_counts_characters_however_much_english_surrounds_them() {
        let licence = "<p>This eBook is for the use of anyone anywhere at no cost.</p>".repeat(20);
        let story = format!("<p>ある日の暮方の事である。</p>{licence}");
        let english = counted(&story);
        assert!(english.statistics().is_none());
        let mut english = counted(&story);
        assert!(english.words().is_some());
        english.declared_cjk = true;
        assert_eq!(english.words(), None);
        let japanese = english.statistics().unwrap();
        assert_eq!(japanese.language, "ja");
        // A declared language with no such text keeps words.
        let mut plain = counted(&licence);
        plain.declared_cjk = true;
        assert!(plain.words().is_some());
        assert!(plain.statistics().is_none());
    }

    #[test]
    fn language_comes_from_the_scripts_used() {
        let japanese = counted("<p>今日は雨が降っている。</p>")
            .statistics()
            .unwrap();
        assert_eq!(japanese.language, "ja");
        let chinese = counted("<p>今天下雨，我们在家看书。</p>")
            .statistics()
            .unwrap();
        assert_eq!(chinese.language, "zh");
        let korean = counted("<p>오늘은 비가 온다. 漢字</p>")
            .statistics()
            .unwrap();
        assert_eq!(korean.language, "ko");
        // Hangul is never kanji.
        assert_eq!(korean.kanji, "字漢");
        assert!(counted("<p>Plain English text with 漢字.</p>")
            .statistics()
            .is_none());
        assert!(counted("<p>…</p>").statistics().is_none());
    }

    fn sorted(text: &str) -> String {
        text.chars().collect::<BTreeSet<_>>().into_iter().collect()
    }

    #[test]
    fn kanji_go_with_the_language_of_their_paragraph() {
        let mut counter = TextCounter::default();
        // A Japanese chapter quoting a line of Chinese, its heading and an address without kana.
        counter.count_markup(
            "<body><h1>第一章</h1><p>今日は朝から雨が降っていて、学校へ行く道も暗かった。</p>\
             <p>他说：“我们走吧。”</p><p>東京都千代田区</p></body>",
        );
        // An afterword in Chinese: its heading and last line have nothing only Chinese writes.
        counter.count_markup("<body><h1>后记</h1><p>这是我们的故事。</p><br/>谢谢</body>");
        // A colophon of kanji alone.
        counter.count_markup("<body><p>発行所　株式会社</p></body>");
        // A bibliography whose one Chinese title leaves its Japanese entries, also without kana,
        // Japanese.
        counter.count_markup(
            "<body><p>『殷墟妇好墓考古发掘』科学出版社</p><p>落合淳思『殷』中公新書</p>             <p>白川静『字統』平凡社</p></body>",
        );
        // A Korean line, whose hanja are not Japanese either.
        counter.count_markup("<body><p>한국어로 漢字를 읽는다</p></body>");
        let statistics = counter.statistics().unwrap();
        assert_eq!(statistics.language, "ja");
        assert_eq!(
            statistics.kanji,
            sorted("第一章今日朝雨降学校行道暗東京都千代田区発行所株式会社落合淳思殷中公新書白川静字統平凡社")
        );
        assert_eq!(
            statistics.other_kanji,
            BTreeMap::from([
                ("ko", sorted("漢字")),
                (
                    "zh",
                    sorted("他说我们走吧后记这是的故事谢殷墟妇好墓考古发掘科学出版社")
                ),
            ])
        );

        // A Chinese book quoting a Japanese title.
        let chinese = counted(&format!(
            "{}<p>雨の日に読む本</p>",
            "<p>今天下雨，我们在家看书。</p>".repeat(6)
        ))
        .statistics()
        .unwrap();
        assert_eq!(chinese.language, "zh");
        assert_eq!(chinese.kanji, sorted("今天下雨我们在家看书"));
        assert_eq!(
            chinese.other_kanji,
            BTreeMap::from([("ja", sorted("雨日読本"))])
        );
    }

    #[test]
    fn only_chinese_is_in_code_point_order() {
        assert!(ONLY_CHINESE.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(ONLY_CHINESE
            .iter()
            .all(|&character| is_ideograph(character)));
    }

    #[test]
    fn counts_words_of_western_text_as_the_reader_does() {
        // don't, well-known and dogs' are one word each; -- and a lone ’ separate words;
        // the entity joins its word, and the italic tag leaves "wo|rd" one word, as on the page.
        let counter = counted(
            "<html><head><title>Not counted</title></head><body>\
             <p>I don't know—a well-known dogs’ tale, 42 times. A--B ’ x</p>\
             <p>caf\u{e9} cafe\u{301} don&#8217;t <i>wo</i>rd</p></body></html>",
        );
        assert_eq!(counter.words(), Some(16));
        assert!(counter.statistics().is_none());
        assert_eq!(counted("<p>今日は雨です。</p>").words(), None);
        assert_eq!(counted("<p>…</p>").words(), None);
    }

    #[test]
    fn declared_language_is_kept_unless_cjk_text_contradicts_it() {
        let details = |declared: Option<&str>, text: Option<&'static str>| BookDetails {
            package: PackageDetails {
                language: declared.map(str::to_string),
                ..PackageDetails::default()
            },
            text: text.map(|language| TextStatistics {
                language,
                other_kanji: BTreeMap::new(),
                characters: 1,
                kanji: String::new(),
            }),
            words: None,
        };
        assert_eq!(
            details(Some("en"), Some("ja")).language().as_deref(),
            Some("ja")
        );
        assert_eq!(
            details(Some("zh-TW"), Some("zh")).language().as_deref(),
            Some("zh-Hant")
        );
        assert_eq!(
            details(Some("zh-Hans"), Some("ja")).language().as_deref(),
            Some("ja")
        );
        assert_eq!(
            details(Some("ja"), Some("zh")).language().as_deref(),
            Some("zh")
        );
        assert_eq!(
            details(Some("yue"), Some("zh")).language().as_deref(),
            Some("yue")
        );
        assert_eq!(details(Some("en"), None).language().as_deref(), Some("en"));
        assert_eq!(details(None, Some("ko")).language().as_deref(), Some("ko"));
        assert_eq!(details(None, None).language(), None);
    }

    #[test]
    fn languages_normalize() {
        assert_eq!(normalize_language(" JPN ").as_deref(), Some("ja"));
        assert_eq!(normalize_language("ja-jp").as_deref(), Some("ja-JP"));
        assert_eq!(
            normalize_language("zh_hant_tw").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(normalize_language("dut-BE").as_deref(), Some("nl-BE"));
        assert_eq!(normalize_language("nob").as_deref(), Some("nb"));
        assert_eq!(normalize_language("nor").as_deref(), Some("no"));
        assert_eq!(normalize_language("arb").as_deref(), Some("ar"));
        assert_eq!(normalize_language("und"), None);
        for (tag, shown) in [
            ("ja-JP", "ja"),
            ("en-US", "en"),
            ("pt-BR", "pt"),
            ("zh", "zh"),
            ("zh-CN", "zh-Hans"),
            ("zh-SG", "zh-Hans"),
            ("zh-Hans", "zh-Hans"),
            ("zh-TW", "zh-Hant"),
            ("zh-HK", "zh-Hant"),
            ("zh-Hant-CN", "zh-Hant"),
            ("zh-Hans-TW", "zh-Hans"),
            ("zh-yue", "zh"),
        ] {
            assert_eq!(shown_language(tag), shown, "{tag}");
        }
        assert_eq!(normalize_language("Japanese"), None);
        assert_eq!(normalize_language(""), None);
    }

    #[test]
    fn the_author_is_the_creator_labelled_as_one() {
        let author = |metadata: &str| {
            let package = format!(
                r#"<package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><metadata>{metadata}</metadata></package>"#
            );
            package_details(&Document::parse(&package).unwrap()).author
        };
        for (metadata, expected) in [
            // EPUB 3 labels, wherever they stand, and EPUB 2's.
            (
                r##"<meta refines="#w" property="role">aut</meta><dc:creator id="i">Artist</dc:creator><dc:creator id="w">Writer</dc:creator><meta refines="#i" property="role" scheme="marc:relators">ill</meta>"##,
                Some("Writer"),
            ),
            (
                r#"<dc:creator opf:role="ill">Artist</dc:creator><dc:creator opf:role="aut"> Writer </dc:creator>"#,
                Some("Writer"),
            ),
            // One person can be both.
            (
                r##"<dc:creator id="b">Both</dc:creator><meta refines="#b" property="role">ill</meta><meta refines="#b" property="role">aut</meta><dc:creator opf:role="aut">Second</dc:creator>"##,
                Some("Both"),
            ),
            // Without an author's label, a creator labelled as nothing else, then the first.
            (
                r#"<dc:creator opf:role="ill">Artist</dc:creator><dc:creator>Writer</dc:creator>"#,
                Some("Writer"),
            ),
            (
                r#"<dc:creator opf:role="ill">Artist</dc:creator><dc:creator opf:role="edt">Editor</dc:creator>"#,
                Some("Artist"),
            ),
            (
                "<dc:creator>First</dc:creator><dc:creator>Second</dc:creator>",
                Some("First"),
            ),
            // A label that names no creator labels none, and an empty creator is no one.
            (
                r##"<dc:creator>First</dc:creator><dc:creator id="s">Second</dc:creator><meta refines="#" property="role">ill</meta><meta property="role">ill</meta>"##,
                Some("First"),
            ),
            (
                r#"<dc:creator opf:role="aut"> </dc:creator><dc:creator>Second</dc:creator>"#,
                Some("Second"),
            ),
            ("", None),
        ] {
            assert_eq!(author(metadata).as_deref(), expected, "{metadata}");
        }
    }

    #[test]
    fn series_comes_from_calibre_or_epub3_collections() {
        let parse = |metadata: &str| {
            let package = format!(
                r#"<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata>{metadata}</metadata></package>"#
            );
            package_details(&Document::parse(&package).unwrap())
        };
        let calibre = parse(
            r#"<dc:language>jpn</dc:language><meta name="calibre:series" content=" 物語  シリーズ "/><meta name="calibre:series_index" content="4.0"/>"#,
        );
        assert_eq!(calibre.language.as_deref(), Some("ja"));
        assert_eq!(calibre.series.as_deref(), Some("物語 シリーズ"));
        assert_eq!(calibre.series_index, Some(4.0));

        let collection = parse(
            r##"<meta property="belongs-to-collection" id="c1">Fate/Zero</meta><meta refines="#c1" property="collection-type">series</meta><meta refines="#c1" property="group-position">2</meta>"##,
        );
        assert_eq!(collection.series.as_deref(), Some("Fate/Zero"));
        assert_eq!(collection.series_index, Some(2.0));

        let set = parse(
            r##"<meta property="belongs-to-collection" id="c1">Box</meta><meta refines="#c1" property="collection-type">set</meta>"##,
        );
        assert_eq!(set.series, None);
        assert_eq!(parse("").series, None);

        // Calibre writes EPUB 3 collections with an `opf:` prefix.
        let prefixed = package_details(
            &Document::parse(
                r##"<package xmlns:opf="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><opf:metadata><dc:language>ja</dc:language><opf:meta property="belongs-to-collection" id="id-2">白い港の物語</opf:meta><opf:meta refines="#id-2" property="collection-type">series</opf:meta><opf:meta refines="#id-2" property="group-position">5</opf:meta></opf:metadata></package>"##,
            )
            .unwrap(),
        );
        assert_eq!(prefixed.series.as_deref(), Some("白い港の物語"));
        assert_eq!(prefixed.series_index, Some(5.0));
    }
}
