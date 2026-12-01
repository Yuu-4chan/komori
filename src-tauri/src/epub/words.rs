//! The word and character rule shared with the Reader (`src/features/reader/readingMeasure.ts`),
//! so a book's Library total and its Reader total agree.
//!
//! A character is a letter or number. A word is a run of letters, numbers and marks, joined into
//! one across an apostrophe or hyphen between two of them; a tag that starts or ends a block or a
//! line break ends a word. Thai, Lao, Khmer and Myanmar are written without spaces between words:
//! their runs are split into the words a dictionary finds, with the same ICU dictionaries the
//! Reader's `Intl.Segmenter` uses.

use std::sync::OnceLock;

use icu_properties::{props::GeneralCategory, CodePointMapData};
use icu_provider::prelude::*;
use icu_segmenter::{options::WordBreakOptions, provider::*, WordSegmenter};

/// Elements whose start or end ends a word; other tags (a drop capital's `span`) leave it whole.
pub(super) const WORD_BREAKING_ELEMENTS: &[&str] = &[
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "br",
    "caption",
    "dd",
    "details",
    "dialog",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hgroup",
    "hr",
    "html",
    "legend",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
];

/// What a character is to the counts.
#[derive(Clone, Copy)]
pub(super) struct Class {
    pub(super) letter: bool,
    pub(super) number: bool,
    /// A mark, such as a virama or tone mark, which belongs to its word.
    pub(super) mark: bool,
}

impl Class {
    /// Letters, numbers and marks make words.
    pub(super) fn in_word(self) -> bool {
        self.letter || self.number || self.mark
    }
}

/// By Unicode general category, as the Reader's `\p{L}`, `\p{N}` and `\p{M}`.
pub(super) fn classify(character: char) -> Class {
    if character.is_ascii() {
        return Class {
            letter: character.is_ascii_alphabetic(),
            number: character.is_ascii_digit(),
            mark: false,
        };
    }
    use GeneralCategory as G;
    let category = CodePointMapData::<GeneralCategory>::new().get(character);
    Class {
        letter: matches!(
            category,
            G::UppercaseLetter
                | G::LowercaseLetter
                | G::TitlecaseLetter
                | G::ModifierLetter
                | G::OtherLetter
        ),
        number: matches!(
            category,
            G::DecimalNumber | G::LetterNumber | G::OtherNumber
        ),
        mark: matches!(
            category,
            G::NonspacingMark | G::SpacingMark | G::EnclosingMark
        ),
    }
}

/// Thai, Lao, Myanmar and Khmer, written without spaces between words.
pub(super) fn is_spaceless(character: char) -> bool {
    matches!(
        u32::from(character),
        0x0E00..=0x0EFF | 0x1000..=0x109F | 0x1780..=0x17FF | 0x19E0..=0x19FF | 0xA9E0..=0xA9FF
            | 0xAA60..=0xAA7F
    )
}

/// The words a dictionary finds in a run of spaceless text.
pub(super) fn spaceless_words(run: &str) -> i64 {
    static SEGMENTER: OnceLock<Option<WordSegmenter>> = OnceLock::new();
    let Some(segmenter) = SEGMENTER
        .get_or_init(|| {
            WordSegmenter::try_new_dictionary_unstable(&SpacelessData, WordBreakOptions::default())
                .ok()
        })
        .as_ref()
    else {
        return 0;
    };
    segmenter
        .as_borrowed()
        .segment_str(run)
        .iter_with_word_type()
        .filter(|(_, kind)| kind.is_word_like())
        .count() as i64
}

/// ICU4X's built-in data, without the Chinese and Japanese dictionary: about 2 MB the counts
/// never use (those books count characters), which the linker then leaves out of Komori.
struct SpacelessData;

macro_rules! built_in {
    ($($marker:ty),*) => {
        $(impl DataProvider<$marker> for SpacelessData {
            fn load(&self, request: DataRequest) -> Result<DataResponse<$marker>, DataError> {
                Baked.load(request)
            }
        })*
    };
}

built_in!(
    SegmenterBreakWordV1,
    SegmenterBreakWordOverrideV1,
    SegmenterDictionaryExtendedV2,
    SegmenterBreakGraphemeClusterV1
);

impl DataProvider<SegmenterDictionaryAutoV2> for SpacelessData {
    fn load(
        &self,
        request: DataRequest,
    ) -> Result<DataResponse<SegmenterDictionaryAutoV2>, DataError> {
        Err(DataErrorKind::IdentifierNotFound.with_req(SegmenterDictionaryAutoV2::INFO, request))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_marks_inside_words() {
        // Devanagari virama, Tamil pulli and a Thai tone mark.
        for mark in ['\u{094D}', '\u{0BCD}', '\u{0E48}'] {
            assert!(classify(mark).in_word());
            assert!(!classify(mark).letter);
        }
        assert!(!classify('-').in_word());
        assert!(classify('Ⅻ').number && classify('é').letter && !classify('Ⓐ').letter);
    }

    #[test]
    fn finds_thai_khmer_and_lao_words() {
        assert_eq!(spaceless_words("ภาษาไทยเป็นภาษาที่ไม่มีช่องว่างระหว่างคำ"), 10);
        assert_eq!(spaceless_words("ភាសាខ្មែរគឺជាភាសាផ្លូវការនៃប្រទេសកម្ពុជា"), 6);
        assert_eq!(spaceless_words("ພາສາລາວແມ່ນພາສາຂອງປະເທດລາວ"), 7);
    }
}
