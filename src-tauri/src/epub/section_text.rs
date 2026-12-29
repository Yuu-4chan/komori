//! What the Reader counts in a chapter, read from its archive entry instead of a parsed page.
//!
//! The Reader's own reading (`readingMeasure.ts`, `showsOneImage` and `anchorPosition` in
//! `epubRenderer.ts`) is the rule, and this gives the same numbers or none: a chapter whose
//! markup the web view could read any differently is left to the Reader. That covers damaged
//! markup, CDATA, unknown entities, SVG pages, and HTML that its parser would rearrange.

use std::{borrow::Cow, collections::HashMap};

use icu_properties::{props::Script, CodePointMapData};
use regex::{Regex, RegexBuilder};
use roxmltree::{Document, Node, ParsingOptions};
use serde::Serialize;

use super::{
    references::code_point,
    words::{classify, is_spaceless, spaceless_words, WORD_BREAKING_ELEMENTS},
    xml,
};

const XHTML: &str = "http://www.w3.org/1999/xhtml";
/// The Reader's limit for one chapter's text.
pub(crate) const MAX_SECTION_BYTES: usize = 2 * 1024 * 1024;
/// Elements whose text is not read, as `hiddenText.ts` lists them, besides `rt`.
const HIDDEN_ELEMENTS: [&str; 10] = [
    "head", "script", "style", "template", "rp", "video", "audio", "title", "desc", "metadata",
];

/// The longest query the Reader searches for, in characters (`SEARCH_QUERY_LIMIT`).
const MAX_QUERY: usize = 256;
/// Elements whose text a search keeps apart from what surrounds it, as `TEXT_BLOCKS` in
/// `bookSearch.ts` lists them.
const TEXT_BLOCKS: &[&str] = &[
    "p",
    "div",
    "section",
    "article",
    "aside",
    "nav",
    "header",
    "footer",
    "main",
    "address",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "dl",
    "dt",
    "dd",
    "blockquote",
    "pre",
    "details",
    "summary",
    "table",
    "caption",
    "tr",
    "td",
    "th",
    "figure",
    "figcaption",
];

/// How the web view parses a chapter, which its file name decides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Markup {
    Xhtml,
    Html,
}

impl Markup {
    /// None for names the Reader reads another way, such as an SVG page.
    pub(crate) fn of(name: &str) -> Option<Self> {
        match name.rsplit('.').next()?.to_ascii_lowercase().as_str() {
            "xhtml" => Some(Self::Xhtml),
            "html" | "htm" => Some(Self::Html),
            _ => None,
        }
    }
}

/// Counted text, and UTF-16 units of all text, before an element.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AnchorPlace {
    pub(crate) characters: i64,
    pub(crate) words: i64,
    pub(crate) raw: i64,
    /// False for an element outside the body, which has no text before it to count.
    pub(crate) inside: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SectionMeasure {
    pub(crate) characters: i64,
    pub(crate) words: i64,
    pub(crate) letters: i64,
    pub(crate) cjk: i64,
    /// One image and no text a reader sees.
    pub(crate) image: bool,
    /// Text to read, on a page that is not an image page.
    pub(crate) text: bool,
    /// Where each ID asked for is, in the order asked; none for an ID the chapter lacks.
    pub(crate) anchors: Vec<Option<AnchorPlace>>,
}

/// Measures one chapter, or gives nothing when the web view might read it differently.
pub(crate) fn measure(bytes: &[u8], markup: Markup, ids: &[String]) -> Option<SectionMeasure> {
    let text = prepare(bytes, markup)?;
    let document = parse(&text, markup)?;
    let body = page_body(&document, markup)?;
    Some(measure_body(&document, body, ids))
}

/// What finds a query as the Reader does: literally, whatever its case. None for a query the
/// Reader would not search for, or with space at its ends, which could meet the space around a
/// chapter's body that the two parsers place differently.
pub(crate) fn finder(query: &str) -> Option<Regex> {
    if query.is_empty() || !is_trimmed(query) || query.chars().count() > MAX_QUERY {
        return None;
    }
    RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .ok()
}

/// Whether a search of one chapter finds anything, or nothing when the web view might read the
/// chapter differently.
pub(crate) fn holds(bytes: &[u8], markup: Markup, finder: &Regex) -> Option<bool> {
    let text = prepare(bytes, markup)?;
    let document = parse(&text, markup)?;
    let body = page_body(&document, markup)?;
    Some(finder.is_match(&search_text(body)))
}

/// The chapter's text as `searchText` in `bookSearch.ts` joins it.
fn search_text<'a, 'input: 'a>(body: Node<'a, 'input>) -> String {
    let mut text = String::new();
    let mut unread = None;
    let mut blocks = vec![body.id()];
    let mut previous = None;
    for edge in edges(body) {
        match edge {
            Edge::Start(node) if node.is_text() && unread.is_none() => {
                let block = blocks.last().copied();
                if previous.is_some() && previous != block {
                    text.push('\n');
                }
                previous = block;
                text.push_str(node.text().unwrap_or(""));
            }
            Edge::Start(node) if node.is_element() => {
                if unread.is_none() && is_unread(node) {
                    unread = Some(node.id());
                }
                let name = node.tag_name().name();
                if unread.is_none() && name == "br" {
                    text.push('\n');
                }
                if TEXT_BLOCKS.contains(&name) {
                    blocks.push(node.id());
                }
            }
            Edge::End(node) if node.is_element() => {
                if unread == Some(node.id()) {
                    unread = None;
                }
                if TEXT_BLOCKS.contains(&node.tag_name().name()) {
                    blocks.pop();
                }
            }
            _ => {}
        }
    }
    text
}

/// Whether the element itself, not an ancestor, holds text that is not read.
fn is_unread(node: Node<'_, '_>) -> bool {
    let name = node.tag_name().name();
    name == "rt"
        || HIDDEN_ELEMENTS.contains(&name)
        || node.attribute("hidden").is_some()
        || node
            .attribute("style")
            .is_some_and(|style| hidden_by_style(style, true))
}

/// The chapter's text as an XML parser can take it, with its named references resolved.
fn prepare(bytes: &[u8], markup: Markup) -> Option<Cow<'_, str>> {
    let text = String::from_utf8_lossy(bytes);
    if text.len() > MAX_SECTION_BYTES || text.contains("<![CDATA[") {
        return None;
    }
    let text = match (text.starts_with('\u{feff}'), markup) {
        (false, _) => text,
        (true, Markup::Xhtml) => Cow::Owned(text['\u{feff}'.len_utf8()..].to_owned()),
        // An HTML parser takes the mark for text, which starts the body early.
        (true, Markup::Html) => return None,
    };
    let doctype = doctype(&text)?;
    // The web view knows XHTML's named references only under one of its public identifiers.
    let named = markup == Markup::Html
        || [
            "\"-//W3C//DTD XHTML 1.0 Transitional//EN\"",
            "\"-//W3C//DTD XHTML 1.0 Strict//EN\"",
            "\"-//W3C//DTD XHTML 1.1//EN\"",
        ]
        .iter()
        .any(|known| doctype.contains(known));
    resolve_references(text, markup, named)
}

/// The document type declaration, empty without one; none for one with declarations of its own.
fn doctype(text: &str) -> Option<&str> {
    let Some(start) = text.find("<!DOCTYPE") else {
        return Some("");
    };
    let end = start + text[start..].find('>')?;
    let declaration = &text[start..end];
    (!declaration.contains('[')).then_some(declaration)
}

/// Writes named references as numeric ones; none for a reference the two parsers may differ on.
fn resolve_references(text: Cow<'_, str>, markup: Markup, named: bool) -> Option<Cow<'_, str>> {
    let mut resolved = String::new();
    let mut kept = 0;
    let mut at = 0;
    while let Some(offset) = text[at..].find('&') {
        let start = at + offset;
        let end = start + text[start..].find(';')?;
        let name = &text[start + 1..end];
        at = end + 1;
        if let Some(number) = name.strip_prefix('#') {
            let value = match number.strip_prefix('x') {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => number.parse().ok()?,
            };
            // HTML reads these numbers as Windows-1252 characters.
            if markup == Markup::Html && (value == 0x0D || (0x80..=0x9F).contains(&value)) {
                return None;
            }
        } else if !matches!(name, "amp" | "lt" | "gt" | "quot" | "apos") {
            let value = code_point(name).filter(|_| named)?;
            resolved.push_str(&text[kept..start]);
            resolved.push_str(&format!("&#{value};"));
            kept = at;
        }
    }
    if kept == 0 {
        return Some(text);
    }
    resolved.push_str(&text[kept..]);
    Some(Cow::Owned(resolved))
}

fn parse(text: &str, markup: Markup) -> Option<Document<'_>> {
    let options = ParsingOptions {
        allow_dtd: true,
        ..ParsingOptions::default()
    };
    let document = xml::parse(text, options).ok()?;
    (markup == Markup::Xhtml || html_reads_alike(&document)).then_some(document)
}

fn page_body<'a, 'input>(
    document: &'a Document<'input>,
    markup: Markup,
) -> Option<Node<'a, 'input>> {
    let is = |node: &Node<'_, '_>, name: &str| {
        node.tag_name().name() == name
            && (markup == Markup::Html || node.tag_name().namespace() == Some(XHTML))
    };
    let root = document.root_element();
    // Text hidden from the root down is a page the Reader reads itself.
    let hidden = root.attribute("hidden").is_some() || root.attribute("style").is_some();
    if !is(&root, "html") || hidden {
        return None;
    }
    root.children()
        .find(|node| is(node, "body") || is(node, "frameset"))
        .filter(|node| is(node, "body"))
}

/// Elements an HTML parser never moves when they nest as `html_reads_alike` checks.
const HTML_ELEMENTS: &[&str] = &[
    "a",
    "abbr",
    "address",
    "article",
    "aside",
    "b",
    "bdi",
    "bdo",
    "big",
    "blockquote",
    "br",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "dd",
    "del",
    "dfn",
    "div",
    "dl",
    "dt",
    "em",
    "figcaption",
    "figure",
    "font",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "i",
    "image",
    "img",
    "ins",
    "kbd",
    "li",
    "main",
    "mark",
    "nav",
    "ol",
    "p",
    "pre",
    "q",
    "rb",
    "rp",
    "rt",
    "ruby",
    "s",
    "samp",
    "section",
    "small",
    "span",
    "strike",
    "strong",
    "sub",
    "sup",
    "svg",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "time",
    "tr",
    "tt",
    "u",
    "ul",
    "var",
    "wbr",
];
const HTML_VOID: [&str; 5] = ["br", "col", "hr", "img", "wbr"];
/// Elements whose start ends an open paragraph.
const ENDS_PARAGRAPH: &[&str] = &[
    "address",
    "article",
    "aside",
    "blockquote",
    "center",
    "dd",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "ul",
];
const HEADINGS: [&str; 6] = ["h1", "h2", "h3", "h4", "h5", "h6"];

/// Whether an HTML parser builds the same page from this markup as an XML parser did. It knows
/// the plain, properly nested markup books are converted to, and refuses the rest.
fn html_reads_alike(document: &Document<'_>) -> bool {
    let root = document.root_element();
    if root.tag_name().name() != "html" || !plain_tag(root) {
        return false;
    }
    let mut parts = root.children().filter(Node::is_element);
    let mut part = parts.next();
    if let Some(head) = part.filter(|node| node.tag_name().name() == "head") {
        if !plain_tag(head) || !head_reads_alike(head) {
            return false;
        }
        part = parts.next();
    }
    let Some(body) = part.filter(|node| node.tag_name().name() == "body") else {
        return false;
    };
    parts.next().is_none()
        && plain_tag(body)
        && document
            .root()
            .children()
            .chain(root.children())
            .all(ends_alike)
        && root
            .children()
            .filter(Node::is_text)
            .all(|node| is_space(node.text().unwrap_or("")))
        && body
            .descendants()
            .skip(1)
            .all(|node| html_node_reads_alike(node, body))
}

fn head_reads_alike(head: Node<'_, '_>) -> bool {
    head.children().all(|node| {
        if node.is_text() {
            return is_space(node.text().unwrap_or(""));
        }
        if !node.is_element() {
            return node.is_comment() && ends_alike(node);
        }
        match node.tag_name().name() {
            "meta" | "link" | "base" => plain_name(node) && self_closed(node),
            "title" | "style" | "script" => {
                plain_tag(node) && node.children().all(|child| child.is_text())
            }
            _ => false,
        }
    })
}

fn html_node_reads_alike(node: Node<'_, '_>, body: Node<'_, '_>) -> bool {
    let parent = node.parent().map_or("", |parent| parent.tag_name().name());
    if node.is_text() {
        let text = node.text().unwrap_or("");
        return match parent {
            // Text loose in a table moves out of it.
            "table" | "thead" | "tbody" | "tfoot" | "tr" | "colgroup" => is_space(text),
            // A line break that starts preformatted text is dropped.
            "pre" => node.prev_sibling().is_some() || !text.starts_with('\n'),
            _ => true,
        };
    }
    if !node.is_element() {
        return node.is_comment() && ends_alike(node);
    }
    let name = node.tag_name().name();
    if !HTML_ELEMENTS.contains(&name) || !plain_name(node) {
        return false;
    }
    let drawing = matches!(name, "svg" | "image");
    // Attribute names lose their case in HTML; the counts read none of a drawing's that have any.
    let mixed_case = |name: &str| name.bytes().any(|byte| byte.is_ascii_uppercase());
    if !drawing
        && node
            .attributes()
            .any(|attribute| mixed_case(attribute.name()))
    {
        return false;
    }
    if HTML_VOID.contains(&name) != self_closed(node) && !drawing {
        return false;
    }
    let ancestors = || {
        node.ancestors()
            .skip(1)
            .take_while(|ancestor| *ancestor != body)
            .map(|ancestor| ancestor.tag_name().name())
    };
    // Whether an element of `names` is open around this one, inside the nearest of `within`.
    let open = |names: &[&str], within: &[&str]| {
        ancestors()
            .take_while(|ancestor| !within.contains(ancestor))
            .any(|ancestor| names.contains(&ancestor))
    };
    if parent == "svg" || parent == "image" {
        return name == "image" && parent == "svg";
    }
    let placed = match name {
        "image" => false,
        "li" => !open(&["li"], &["ul", "ol"]),
        "dd" | "dt" => !open(&["dd", "dt"], &["dl"]),
        "a" => !open(&["a"], &[]),
        "rt" | "rp" | "rb" => !matches!(parent, "p" | "li" | "dd" | "dt" | "rt" | "rp" | "rb"),
        "caption" | "colgroup" | "thead" | "tbody" | "tfoot" => parent == "table",
        "col" => parent == "colgroup",
        "tr" => matches!(parent, "table" | "thead" | "tbody" | "tfoot"),
        "td" | "th" => parent == "tr",
        _ => true,
    };
    let in_table_part = matches!(
        parent,
        "table" | "thead" | "tbody" | "tfoot" | "tr" | "colgroup"
    );
    let table_part = matches!(
        name,
        "caption" | "colgroup" | "col" | "thead" | "tbody" | "tfoot" | "tr" | "td" | "th"
    );
    placed
        && in_table_part == table_part
        && !(HEADINGS.contains(&name) && open(&HEADINGS, &[]))
        && !(ENDS_PARAGRAPH.contains(&name) && open(&["p"], &[]))
}

/// Whether an HTML parser ends a comment or processing instruction where an XML parser does.
fn ends_alike(node: Node<'_, '_>) -> bool {
    if let Some(instruction) = node.pi() {
        return !instruction.value.is_some_and(|value| value.contains('>'));
    }
    !node.is_comment()
        || !node
            .text()
            .is_some_and(|text| text.starts_with('>') || text.starts_with("->"))
}

fn plain_tag(node: Node<'_, '_>) -> bool {
    plain_name(node) && !self_closed(node)
}

/// Whether the tag is written without a prefix, which HTML takes as part of the name.
fn plain_name(node: Node<'_, '_>) -> bool {
    let source = &node.document().input_text()[node.range()];
    source[1..].starts_with(node.tag_name().name())
}

fn self_closed(node: Node<'_, '_>) -> bool {
    !node.has_children() && node.document().input_text()[node.range()].ends_with("/>")
}

fn is_space(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_whitespace())
}

/// Whether text is empty once the Reader trims it.
fn blank(text: &str) -> bool {
    text.chars()
        .all(|character| script_space(character) || character == '\u{feff}')
}

/// Whether text neither starts nor ends with space.
fn is_trimmed(text: &str) -> bool {
    let space = |character: Option<char>| {
        character.is_some_and(|character| script_space(character) || character == '\u{feff}')
    };
    !space(text.chars().next()) && !space(text.chars().next_back())
}

/// The web view's `\s`, apart from the byte order mark.
fn script_space(character: char) -> bool {
    character.is_whitespace() && character != '\u{85}'
}

/// Whether an inline style hides its element. Counting reads the whole declaration
/// (`INLINE_NONE` in `hiddenText.ts`); page kinds take any that starts with `none`
/// (`hiddenByMarkup` in `bookImageLayout.ts`).
fn hidden_by_style(style: &str, whole: bool) -> bool {
    let trim = |text: &str| -> String {
        text.trim_matches(|c| script_space(c) || c == '\u{feff}')
            .to_ascii_lowercase()
    };
    style.split(';').any(|declaration| {
        let Some((property, value)) = declaration.split_once(':') else {
            return false;
        };
        if trim(property) != "display" {
            return false;
        }
        let value = trim(value);
        let Some(rest) = value.strip_prefix("none") else {
            return false;
        };
        if whole {
            let rest = trim(rest);
            rest.is_empty()
                || rest
                    .strip_prefix('!')
                    .is_some_and(|rest| trim(rest) == "important")
        } else {
            !rest
                .bytes()
                .next()
                .is_some_and(|next| next == b'_' || next.is_ascii_alphanumeric())
        }
    })
}

/// Counts text as it comes, with the Reader's rule for characters and words.
#[derive(Default)]
struct Units {
    characters: i64,
    words: i64,
    letters: i64,
    cjk: i64,
    word: Word,
    /// Text of a script without spaces, whose words are found once it ends.
    spaceless: String,
}

#[derive(Default, Clone, Copy, PartialEq)]
enum Word {
    #[default]
    Outside,
    Inside,
    /// Just after an apostrophe or hyphen following a word.
    Joining,
}

impl Units {
    fn end_word(&mut self) {
        self.word = Word::Outside;
        if !self.spaceless.is_empty() {
            self.words += spaceless_words(&self.spaceless);
            self.spaceless.clear();
        }
    }

    /// The words so far, with those of a spaceless text still open.
    fn words_here(&self) -> i64 {
        if self.spaceless.is_empty() {
            self.words
        } else {
            self.words + spaceless_words(&self.spaceless)
        }
    }

    fn push(&mut self, character: char) {
        let class = classify(character);
        self.characters += i64::from(class.letter || class.number);
        self.letters += i64::from(class.letter);
        if !character.is_ascii() {
            self.cjk += i64::from(matches!(
                CodePointMapData::<Script>::new().get(character),
                Script::Han | Script::Hiragana | Script::Katakana | Script::Hangul
            ));
        }
        if is_spaceless(character) {
            if self.spaceless.is_empty() {
                self.end_word();
            }
            self.spaceless.push(character);
            return;
        }
        if !self.spaceless.is_empty() {
            self.end_word();
        }
        self.word = if class.in_word() {
            if self.word == Word::Outside {
                self.words += 1;
            }
            Word::Inside
        } else if self.word == Word::Inside && matches!(character, '\'' | '’' | '-' | '‐') {
            Word::Joining
        } else {
            Word::Outside
        };
    }
}

/// The start or end of a node, as a walk of the page meets them.
enum Edge<'a, 'input> {
    Start(Node<'a, 'input>),
    End(Node<'a, 'input>),
}

fn edges<'a, 'input: 'a>(root: Node<'a, 'input>) -> impl Iterator<Item = Edge<'a, 'input>> {
    let mut next = Some(Edge::Start(root));
    std::iter::from_fn(move || {
        let edge = next.take()?;
        next = match edge {
            Edge::Start(node) => Some(node.first_child().map_or(Edge::End(node), Edge::Start)),
            Edge::End(node) if node == root => None,
            Edge::End(node) => node
                .next_sibling()
                .map(Edge::Start)
                .or_else(|| node.parent().map(Edge::End)),
        };
        Some(edge)
    })
}

fn measure_body<'a, 'input: 'a>(
    document: &'a Document<'input>,
    body: Node<'a, 'input>,
    ids: &[String],
) -> SectionMeasure {
    // The first element with each ID wins, wherever it is.
    let mut places: HashMap<&str, Option<AnchorPlace>> =
        ids.iter().map(|id| (id.as_str(), None)).collect();
    if !places.is_empty() {
        for node in document.descendants().take_while(|node| *node != body) {
            if let Some(place) = node.attribute("id").and_then(|id| places.get_mut(id)) {
                place.get_or_insert_default();
            }
        }
    }
    let mut units = Units::default();
    // The outermost open element whose text is not read, and the one that markup hides.
    let (mut unread, mut hidden) = (None, None);
    let (mut raw, mut images) = (0i64, 0);
    let (mut shown, mut read) = (false, false);
    for edge in edges(body) {
        match edge {
            Edge::Start(node) if node.is_text() => {
                let text = node.text().unwrap_or("");
                raw += text.encode_utf16().count() as i64;
                shown = shown || (hidden.is_none() && !blank(text));
                if unread.is_none() {
                    read = read || !blank(text);
                    text.chars().for_each(|character| units.push(character));
                }
            }
            Edge::Start(node) if node.is_element() => {
                let name = node.tag_name().name();
                images += i32::from(matches!(name, "img" | "image"));
                if WORD_BREAKING_ELEMENTS.contains(&name) {
                    units.end_word();
                }
                if let Some(place) = node.attribute("id").and_then(|id| places.get_mut(id)) {
                    place.get_or_insert_with(|| AnchorPlace {
                        characters: units.characters,
                        words: units.words_here(),
                        raw,
                        inside: true,
                    });
                }
                let style = node.attribute("style");
                let marked = node.attribute("hidden").is_some();
                if unread.is_none() && is_unread(node) {
                    unread = Some(node.id());
                }
                if hidden.is_none()
                    && node != body
                    && (marked || style.is_some_and(|style| hidden_by_style(style, false)))
                {
                    hidden = Some(node.id());
                }
            }
            Edge::End(node) if node.is_element() => {
                if WORD_BREAKING_ELEMENTS.contains(&node.tag_name().name()) {
                    units.end_word();
                }
                if unread == Some(node.id()) {
                    unread = None;
                }
                if hidden == Some(node.id()) {
                    hidden = None;
                }
            }
            _ => {}
        }
    }
    units.end_word();
    if places.values().any(Option::is_none) {
        // Anything the body lacks can still follow it.
        for node in document.descendants() {
            if let Some(place) = node.attribute("id").and_then(|id| places.get_mut(id)) {
                place.get_or_insert_default();
            }
        }
    }
    let image = !shown && images == 1;
    SectionMeasure {
        characters: units.characters,
        words: units.words,
        letters: units.letters,
        cjk: units.cjk,
        image,
        text: read && !image,
        anchors: ids
            .iter()
            .map(|id| places.get(id.as_str()).cloned().flatten())
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn xhtml(body: &str) -> String {
        format!(r#"<html xmlns="{XHTML}"><head><title>T</title></head><body>{body}</body></html>"#)
    }

    fn html(body: &str) -> String {
        format!("<!DOCTYPE html><html><head><title>T</title></head><body>{body}</body></html>")
    }

    fn read(body: &str) -> SectionMeasure {
        measure(xhtml(body).as_bytes(), Markup::Xhtml, &[]).expect("a readable chapter")
    }

    #[test]
    fn finds_what_the_reader_finds() {
        let page = xhtml(
            "<p>One <b>tw</b>o<br/>three</p>loose<div>block<p>inner</p>after</div>\
             <p><ruby>\u{6f22}<rt>\u{304b}\u{3093}</rt></ruby>\u{5b57} K\u{c9}Y a.c</p>\
             <p>a<span hidden=\"hidden\">bc</span>d</p>",
        );
        let find =
            |query: &str| holds(page.as_bytes(), Markup::Xhtml, &finder(query).unwrap()).unwrap();
        for query in [
            "one TWO",
            "\u{6f22}\u{5b57}",
            "k\u{e9}y",
            "\u{212a}\u{e9}",
            "a.c",
            "ad",
        ] {
            assert!(find(query), "{query}");
        }
        // Blocks and line breaks part words, and neither furigana nor hidden text is searched.
        for query in [
            "twothree",
            "threeloose",
            "looseblock",
            "blockinner",
            "innerafter",
            "\u{304b}",
            "bc",
            "abc",
            "o.e",
            "missing",
        ] {
            assert!(!find(query), "{query}");
        }
        let long = "a".repeat(MAX_QUERY + 1);
        for query in ["", " one", "one\u{3000}", &long] {
            assert!(finder(query).is_none(), "{query}");
        }
        let one = finder("one").unwrap();
        assert_eq!(holds(b"<html><p>one", Markup::Xhtml, &one), None);
    }

    #[test]
    fn counts_as_the_reader_counts() {
        for (body, characters, words) in [
            ("<p>One, two-three don\u{2019}t.</p>", 15, 3),
            // Blocks and line breaks end words; other tags leave a word whole.
            ("<p>on<b>e</b></p><p>two<br/>three</p>", 11, 3),
            ("<p>well-</p><p>known</p>", 9, 2),
            // Furigana, its fallback marks and hidden text are not read.
            (
                "<p><ruby>\u{6f22}<rp>(</rp><rt>\u{304b}\u{3093}</rt></ruby>\u{5b57}</p>",
                2,
                1,
            ),
            (
                r#"<p>a<span style="color:red; display : none ! important">bc</span>d</p>"#,
                2,
                1,
            ),
            (r#"<p>a<span hidden="hidden">bc</span></p>"#, 1, 1),
            // A block between two words parts them even where its own text is hidden.
            (r#"a<div hidden="hidden">b</div>c"#, 2, 2),
            // Thai, whose words a dictionary finds.
            (
                "<p>\u{e2a}\u{e27}\u{e31}\u{e2a}\u{e14}\u{e35}\u{e04}\u{e23}\u{e31}\u{e1a}</p>",
                7,
                2,
            ),
        ] {
            let found = read(body);
            assert_eq!(
                (found.characters, found.words),
                (characters, words),
                "{body}"
            );
        }
    }

    #[test]
    fn counts_every_cjk_script_character() {
        // Parenthesized and circled Hangul letters have a script but are no letters.
        let found = read("<p>\u{3200}\u{3260}\u{6f22}a</p>");
        assert_eq!((found.cjk, found.letters), (3, 2));
    }

    #[test]
    fn tells_image_pages_from_text_pages() {
        let kind = |body: &str| {
            let found = read(body);
            (found.image, found.text)
        };
        assert_eq!(kind(r#"<p>&#160;</p><img src="a.jpg"/>"#), (true, false));
        assert_eq!(
            kind(r#"<p style="display:none">Cover</p><img src="a.jpg"/>"#),
            (true, false)
        );
        assert_eq!(
            kind(r#"<img src="a.jpg"/><img src="b.jpg"/>"#),
            (false, false)
        );
        assert_eq!(kind(r#"<img src="a.jpg"/><p>Text</p>"#), (false, true));
        assert_eq!(kind("<p>***</p>"), (false, true));
        assert_eq!(kind(""), (false, false));
    }

    #[test]
    fn finds_the_text_before_each_anchor() {
        let page = format!(
            r#"<html xmlns="{XHTML}"><head id="top"/><body id="all"> <p>😀ab <a id="x"/>cd</p><p id="y">ef</p><p id="x">g</p></body></html>"#
        );
        let ids = ["x", "y", "all", "top", "none"].map(str::to_owned);
        let found = measure(page.as_bytes(), Markup::Xhtml, &ids)
            .unwrap()
            .anchors;
        let place = |characters, words, raw| {
            Some(AnchorPlace {
                characters,
                words,
                raw,
                inside: true,
            })
        };
        assert_eq!(found[0], place(2, 1, 6));
        assert_eq!(found[1], place(4, 2, 8));
        assert_eq!(found[2], place(0, 0, 0));
        assert_eq!(found[3], Some(AnchorPlace::default()));
        assert_eq!(found[4], None);
    }

    #[test]
    fn leaves_xhtml_the_web_view_may_read_differently() {
        for page in [
            xhtml("<p>open"),
            xhtml("<p><![CDATA[text]]></p>"),
            // Without XHTML's identifier the web view knows no named reference but XML's own.
            xhtml("<p>a&nbsp;b</p>"),
            "<html><body><p>No namespace</p></body></html>".to_owned(),
            format!(
                r#"<!DOCTYPE html [<!ENTITY e "x">]>{}"#,
                xhtml("<p>&e;</p>")
            ),
        ] {
            assert_eq!(measure(page.as_bytes(), Markup::Xhtml, &[]), None, "{page}");
        }
        let known = format!(
            r#"<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">{}"#,
            xhtml("<p>a&nbsp;b &eacute;</p>")
        );
        let found = measure(known.as_bytes(), Markup::Xhtml, &[]).unwrap();
        assert_eq!((found.characters, found.words), (3, 3));
    }

    #[test]
    fn leaves_html_its_parser_would_rearrange() {
        for body in [
            r#"<a id="x"/><p>Text</p>"#,
            "<p>a<div>b</div></p>",
            "<table>loose<tr><td>a</td></tr></table>",
            "<h1>a<h2>b</h2></h1>",
            "<ul><li>a<li>b</li></li></ul>",
            "<p>a<br></br>b</p>",
            "<pre>\na</pre>",
            "<p>&#150;</p>",
            "<P>a</P>",
            "<p><!-->a--></p>",
            "<svg><title>a</title></svg>",
            "<video>a</video>",
        ] {
            assert_eq!(
                measure(html(body).as_bytes(), Markup::Html, &[]),
                None,
                "{body}"
            );
        }
        let plain = html(
            r#"<h1 id="a">One</h1><p>two&nbsp;<i>three</i><br/></p><ul><li>four<ul><li>five</li></ul></li></ul><table><tr><td><p>six</p></td></tr></table>"#,
        );
        let found = measure(plain.as_bytes(), Markup::Html, &["a".to_owned()]).unwrap();
        assert_eq!((found.characters, found.words), (22, 6));
        assert!(found.anchors[0].is_some());
    }

    #[test]
    fn every_reference_is_found() {
        for (name, value) in [
            ("Aacute", 0xC1),
            ("lang", 0x27E8),
            ("nbsp", 0xA0),
            ("zwnj", 0x200C),
        ] {
            assert_eq!(code_point(name), Some(value));
        }
        assert_eq!(code_point("nothing"), None);
    }
}
