use std::{
    collections::{HashMap, HashSet},
    io::{Read, Seek},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use roxmltree::{Document, Node, ParsingOptions};
use zip::ZipArchive;

use super::package::{read_bounded, Budget, Entries, ReadFailure};

pub(super) const MAX_COVER_BYTES: usize = 4 * 1024 * 1024;
/// The largest cover image read; one past `MAX_COVER_BYTES` is cached re-encoded within it.
pub(super) const MAX_COVER_SOURCE_BYTES: usize = 32 * 1024 * 1024;
const MAX_COVER_DOCUMENT_BYTES: usize = 2 * 1024 * 1024;
/// The most one cover search decompresses: room for the largest cover image, its page and a few
/// that fail.
pub(crate) const MAX_COVER_SEARCH_BYTES: usize = 64 * 1024 * 1024;
/// Candidates tried for each kind of evidence, and images tried on one cover page.
const MAX_CANDIDATES_PER_EVIDENCE: usize = 8;
const MAX_PAGE_IMAGES: usize = 16;

#[derive(Debug)]
pub(crate) struct ResolvedCover {
    pub(crate) mime: String,
    pub(crate) bytes: Vec<u8>,
    pub(crate) discovery: &'static str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CoverDiagnostic {
    Resolved(&'static str),
    NoCredibleEvidence,
    UnsupportedRepresentation,
    InvalidTarget,
    RejectedSafety,
}

impl CoverDiagnostic {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Resolved(method) => method,
            Self::NoCredibleEvidence => "no-credible-cover-evidence",
            Self::UnsupportedRepresentation => "unsupported-cover-representation",
            Self::InvalidTarget => "invalid-or-unreadable-cover-target",
            Self::RejectedSafety => "cover-rejected-by-safety-rules",
        }
    }
}

pub(crate) struct CoverResolution {
    pub(crate) cover: Option<ResolvedCover>,
    pub(crate) diagnostic: CoverDiagnostic,
}

#[derive(Clone, Copy)]
enum Evidence {
    Epub3,
    Epub2,
    Guide,
    ManifestName,
}

struct Candidate<'a> {
    href: &'a str,
    media_type: Option<&'a str>,
    evidence: Evidence,
}

struct CandidateResult {
    mime: &'static str,
    bytes: Vec<u8>,
    document: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CandidateFailure {
    InvalidTarget,
    UnsupportedRepresentation,
    RejectedSafety,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum EntryReadError {
    Unreadable,
    TooLarge,
    /// Not an image, where only an image was asked for.
    NotImage,
    /// The search's budget ran out.
    Spent,
}

pub(super) fn discover<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entries: &Entries,
    package_path: &str,
    package: &Document<'_>,
    budget: &mut Budget,
) -> CoverResolution {
    let package_directory = package_path
        .rsplit_once('/')
        .map_or("", |(directory, _)| directory);
    let manifest_items: Vec<_> = package
        .descendants()
        .filter(|node| node.tag_name().name() == "item")
        .collect();
    let manifest_ids: HashMap<&str, Node<'_, '_>> = manifest_items
        .iter()
        .filter_map(|item| Some((item.attribute("id")?, *item)))
        .rev()
        .collect();
    let mut candidates = Vec::new();

    for item in &manifest_items {
        if has_property(*item, "cover-image") {
            if let Some(href) = item.attribute("href") {
                candidates.push(Candidate {
                    href,
                    media_type: item.attribute("media-type"),
                    evidence: Evidence::Epub3,
                });
            }
        }
    }

    for cover_id in package.descendants().filter_map(|node| {
        (node.tag_name().name() == "meta"
            && node
                .attribute("name")
                .is_some_and(|name| name.eq_ignore_ascii_case("cover")))
        .then(|| node.attribute("content"))
        .flatten()
    }) {
        let cover_id = cover_id.trim_start_matches('#');
        if let Some(item) = manifest_ids.get(cover_id) {
            if let Some(href) = item.attribute("href") {
                candidates.push(Candidate {
                    href,
                    media_type: item.attribute("media-type"),
                    evidence: Evidence::Epub2,
                });
            }
        }
    }

    for reference in package.descendants().filter(|node| {
        node.tag_name().name() == "reference"
            && node.attribute("type").is_some_and(|value| {
                value
                    .split_whitespace()
                    .any(|part| part.eq_ignore_ascii_case("cover"))
            })
    }) {
        if let Some(href) = reference.attribute("href") {
            candidates.push(Candidate {
                href,
                media_type: manifest_items
                    .iter()
                    .find(|item| item.attribute("href") == Some(href))
                    .and_then(|item| item.attribute("media-type")),
                evidence: Evidence::Guide,
            });
        }
    }

    for item in &manifest_items {
        if strong_cover_name(*item) {
            if let Some(href) = item.attribute("href") {
                candidates.push(Candidate {
                    href,
                    media_type: item.attribute("media-type"),
                    evidence: Evidence::ManifestName,
                });
            }
        }
    }

    // A book may name its cover many times over; each target is tried once, and only the first
    // few of each kind of evidence, so a hostile package cannot make the search read for ever.
    let mut seen = HashSet::new();
    let mut per_evidence = [0usize; 4];
    candidates.retain(|candidate| {
        let tried = &mut per_evidence[candidate.evidence as usize];
        let keep = *tried < MAX_CANDIDATES_PER_EVIDENCE && seen.insert(candidate.href);
        *tried += usize::from(keep);
        keep
    });

    let mut search = Search {
        archive,
        entries,
        budget,
        failed_candidates: HashMap::new(),
        failed_images: HashMap::new(),
    };

    // A book naming no cover shows the image its first page opens with, as Kindle Create books.
    if candidates.is_empty() {
        let first_page = package
            .descendants()
            .find(|node| node.tag_name().name() == "itemref")
            .and_then(|itemref| itemref.attribute("idref"))
            .and_then(|id| manifest_ids.get(id))
            .and_then(|item| Some((item.attribute("href")?, item.attribute("media-type"))));
        let cover = first_page
            .filter(|(href, _)| search.picture_page(package_directory, href))
            .and_then(|(href, media_type)| {
                search
                    .resolve_candidate(package_directory, href, media_type)
                    .ok()
            });
        return match cover {
            Some(resolved) => CoverResolution {
                cover: Some(ResolvedCover {
                    mime: resolved.mime.to_string(),
                    bytes: resolved.bytes,
                    discovery: "first-page-image",
                }),
                diagnostic: CoverDiagnostic::Resolved("first-page-image"),
            },
            None => CoverResolution {
                cover: None,
                diagnostic: CoverDiagnostic::NoCredibleEvidence,
            },
        };
    }

    let mut strongest_failure = CandidateFailure::InvalidTarget;
    for candidate in candidates {
        match search.resolve_candidate(package_directory, candidate.href, candidate.media_type) {
            Ok(resolved) => {
                let discovery = discovery_name(candidate.evidence, resolved.document);
                return CoverResolution {
                    cover: Some(ResolvedCover {
                        mime: resolved.mime.to_string(),
                        bytes: resolved.bytes,
                        discovery,
                    }),
                    diagnostic: CoverDiagnostic::Resolved(discovery),
                };
            }
            Err(failure) => strongest_failure = merge_failure(strongest_failure, failure),
        }
        if search.budget.left().is_none() {
            break;
        }
    }

    CoverResolution {
        cover: None,
        diagnostic: match strongest_failure {
            CandidateFailure::InvalidTarget => CoverDiagnostic::InvalidTarget,
            CandidateFailure::UnsupportedRepresentation => {
                CoverDiagnostic::UnsupportedRepresentation
            }
            CandidateFailure::RejectedSafety => CoverDiagnostic::RejectedSafety,
        },
    }
}

/// One cover search: what it may still read, and the entries that already failed it, which are
/// not read again.
struct Search<'a, R> {
    archive: &'a mut ZipArchive<R>,
    entries: &'a Entries,
    budget: &'a mut Budget,
    /// Entry and whether it was read as a page.
    failed_candidates: HashMap<(usize, bool), CandidateFailure>,
    failed_images: HashMap<usize, CandidateFailure>,
}

impl<R: Read + Seek> Search<'_, R> {
    fn resolve_candidate(
        &mut self,
        base: &str,
        href: &str,
        media_type: Option<&str>,
    ) -> Result<CandidateResult, CandidateFailure> {
        if href.trim_start().to_ascii_lowercase().starts_with("data:") {
            return decode_data_image(href).map(|(mime, bytes)| CandidateResult {
                mime,
                bytes,
                document: true,
            });
        }

        let paths = archive_path_candidates(base, href);
        if paths.is_empty() {
            return Err(CandidateFailure::InvalidTarget);
        }
        let mut strongest_failure = CandidateFailure::InvalidTarget;
        for path in paths {
            let Some(index) = self.entries.find(&path) else {
                continue;
            };
            let is_document = document_hint(&path, media_type);
            if let Some(failure) = self.failed_candidates.get(&(index, is_document)) {
                strongest_failure = merge_failure(strongest_failure, *failure);
                continue;
            }
            match self.try_candidate(index, &path, is_document) {
                Ok(result) => return Ok(result),
                Err(Some(failure)) => {
                    self.failed_candidates.insert((index, is_document), failure);
                    strongest_failure = merge_failure(strongest_failure, failure);
                }
                Err(None) => {
                    self.failed_candidates
                        .insert((index, is_document), CandidateFailure::InvalidTarget);
                }
            }
        }
        Err(strongest_failure)
    }

    /// The cover entry `index` holds, as an image or as a page showing one. `Err(None)` when it
    /// gives no reason past an invalid target.
    fn try_candidate(
        &mut self,
        index: usize,
        path: &str,
        is_document: bool,
    ) -> Result<CandidateResult, Option<CandidateFailure>> {
        let image_limit = if is_document {
            MAX_COVER_DOCUMENT_BYTES
        } else {
            MAX_COVER_SOURCE_BYTES
        };
        let bytes = match self.read(index, image_limit, Some(MAX_COVER_DOCUMENT_BYTES)) {
            Ok(bytes) => bytes,
            Err(EntryReadError::TooLarge | EntryReadError::Spent) => {
                return Err(Some(CandidateFailure::RejectedSafety))
            }
            Err(EntryReadError::Unreadable | EntryReadError::NotImage) => return Err(None),
        };
        if let Some(mime) = image_mime(&bytes) {
            return cached_raster(mime, bytes)
                .map(|(mime, bytes)| CandidateResult {
                    mime,
                    bytes,
                    document: false,
                })
                .map_err(Some);
        }
        if bytes.is_empty() {
            return Err(None);
        }
        let document_bytes = trim_after_document_root(&bytes);
        if declares_entity(document_bytes) {
            return Err(Some(CandidateFailure::RejectedSafety));
        }
        let text = String::from_utf8_lossy(document_bytes);
        let Ok(document) = super::xml::parse(
            &text,
            ParsingOptions {
                allow_dtd: true,
                ..ParsingOptions::default()
            },
        ) else {
            return Err((!is_document).then_some(CandidateFailure::UnsupportedRepresentation));
        };
        let document_directory = path.rsplit_once('/').map_or("", |(directory, _)| directory);
        let mut strongest_failure = None;
        let mut seen = HashSet::new();
        for image_href in document
            .descendants()
            .filter_map(image_reference)
            .filter(|href| seen.insert(*href))
            .take(MAX_PAGE_IMAGES)
        {
            match self.resolve_image_reference(document_directory, image_href) {
                Ok((mime, bytes)) => {
                    return Ok(CandidateResult {
                        mime,
                        bytes,
                        document: true,
                    });
                }
                Err(failure) => {
                    strongest_failure = Some(merge_failure(
                        strongest_failure.unwrap_or(CandidateFailure::InvalidTarget),
                        failure,
                    ));
                }
            }
            if self.budget.left().is_none() {
                break;
            }
        }
        Err(Some(
            strongest_failure.unwrap_or(CandidateFailure::UnsupportedRepresentation),
        ))
    }

    /// Whether a page is a picture alone: an image and at most a caption's worth of text.
    fn picture_page(&mut self, base: &str, href: &str) -> bool {
        const CAPTION_CHARACTERS: usize = 80;
        archive_path_candidates(base, href).iter().any(|path| {
            let Some(index) = self.entries.find(path) else {
                return false;
            };
            let Ok(bytes) = self.read(
                index,
                MAX_COVER_DOCUMENT_BYTES,
                Some(MAX_COVER_DOCUMENT_BYTES),
            ) else {
                return false;
            };
            let bytes = trim_after_document_root(&bytes);
            if declares_entity(bytes) {
                return false;
            }
            let text = String::from_utf8_lossy(bytes);
            let Ok(document) = super::xml::parse(
                &text,
                ParsingOptions {
                    allow_dtd: true,
                    ..ParsingOptions::default()
                },
            ) else {
                return false;
            };
            let body = document
                .descendants()
                .find(|node| node.tag_name().name().eq_ignore_ascii_case("body"))
                .unwrap_or(document.root());
            let characters = body
                .descendants()
                .filter(|node| node.is_text())
                .filter_map(|node| node.text())
                .flat_map(str::chars)
                .filter(|character| !character.is_whitespace())
                .count();
            characters <= CAPTION_CHARACTERS
                && body
                    .descendants()
                    .any(|node| image_reference(node).is_some())
        })
    }

    fn resolve_image_reference(
        &mut self,
        base: &str,
        href: &str,
    ) -> Result<(&'static str, Vec<u8>), CandidateFailure> {
        if href.trim_start().to_ascii_lowercase().starts_with("data:") {
            return decode_data_image(href);
        }
        let paths = archive_path_candidates(base, href);
        if paths.is_empty() {
            return Err(CandidateFailure::InvalidTarget);
        }
        let mut strongest_failure = CandidateFailure::InvalidTarget;
        for path in paths {
            let Some(index) = self.entries.find(&path) else {
                continue;
            };
            if let Some(failure) = self.failed_images.get(&index) {
                strongest_failure = merge_failure(strongest_failure, *failure);
                continue;
            }
            let failure = match self.read(index, MAX_COVER_SOURCE_BYTES, None) {
                Ok(bytes) => match image_mime(&bytes) {
                    Some(mime) => match cached_raster(mime, bytes) {
                        Ok(image) => return Ok(image),
                        Err(failure) => failure,
                    },
                    None => CandidateFailure::UnsupportedRepresentation,
                },
                Err(EntryReadError::NotImage) => CandidateFailure::UnsupportedRepresentation,
                Err(EntryReadError::TooLarge | EntryReadError::Spent) => {
                    CandidateFailure::RejectedSafety
                }
                Err(EntryReadError::Unreadable) => CandidateFailure::InvalidTarget,
            };
            self.failed_images.insert(index, failure);
            strongest_failure = merge_failure(strongest_failure, failure);
        }
        Err(strongest_failure)
    }

    /// Reads entry `index` whole: within `image_limit` when it starts as an image, else within
    /// `other_limit`, or not past its first bytes when that is `None`. What the entry is shows in
    /// its first bytes, so an entry that is neither is never decompressed whole.
    fn read(
        &mut self,
        index: usize,
        image_limit: usize,
        other_limit: Option<usize>,
    ) -> Result<Vec<u8>, EntryReadError> {
        const HEAD_BYTES: usize = 16;
        let budget = &mut *self.budget;
        let left = budget.left().ok_or(EntryReadError::Spent)?;
        let mut entry = self
            .archive
            .by_index(index)
            .map_err(|_| EntryReadError::Unreadable)?;
        let declared = entry.size();
        if declared > image_limit.max(other_limit.unwrap_or(0)) as u64 {
            return Err(EntryReadError::TooLarge);
        }
        let mut bytes = Vec::new();
        let head = (&mut entry)
            .take(HEAD_BYTES.min(left) as u64)
            .read_to_end(&mut bytes);
        budget.charge(bytes.len());
        head.map_err(|_| EntryReadError::Unreadable)?;
        let limit = if image_mime(&bytes).is_some() {
            image_limit
        } else {
            other_limit.ok_or(EntryReadError::NotImage)?
        };
        if declared > limit as u64 {
            return Err(EntryReadError::TooLarge);
        }
        read_bounded(&mut entry, &mut bytes, limit, budget).map_err(|failure| match failure {
            ReadFailure::Missing | ReadFailure::Unreadable => EntryReadError::Unreadable,
            ReadFailure::TooLarge => EntryReadError::TooLarge,
            ReadFailure::Spent => EntryReadError::Spent,
        })?;
        Ok(bytes)
    }
}

/// A cover image as cached: as it is within `MAX_COVER_BYTES`, else re-encoded within it.
fn cached_raster(
    mime: &'static str,
    bytes: Vec<u8>,
) -> Result<(&'static str, Vec<u8>), CandidateFailure> {
    if bytes.len() <= MAX_COVER_BYTES {
        return Ok((mime, bytes));
    }
    crate::covers::fit_large_cover(&bytes, MAX_COVER_BYTES)
        .map(|cover| ("image/jpeg", cover))
        .ok_or(CandidateFailure::RejectedSafety)
}

fn merge_failure(current: CandidateFailure, next: CandidateFailure) -> CandidateFailure {
    match (current, next) {
        (CandidateFailure::RejectedSafety, _) | (_, CandidateFailure::RejectedSafety) => {
            CandidateFailure::RejectedSafety
        }
        (CandidateFailure::UnsupportedRepresentation, _)
        | (_, CandidateFailure::UnsupportedRepresentation) => {
            CandidateFailure::UnsupportedRepresentation
        }
        _ => CandidateFailure::InvalidTarget,
    }
}

// The parser expands internal entities without an aggregate budget, so a small
// wrapper could expand to gigabytes. Cover wrappers have no use for entities.
fn declares_entity(bytes: &[u8]) -> bool {
    const DECLARATION: &[u8] = b"<!ENTITY";
    bytes
        .windows(DECLARATION.len())
        .any(|window| window.eq_ignore_ascii_case(DECLARATION))
}

fn trim_after_document_root(bytes: &[u8]) -> &[u8] {
    for closing in [b"</html>".as_slice(), b"</svg>".as_slice()] {
        if let Some(start) = bytes
            .windows(closing.len())
            .rposition(|window| window.eq_ignore_ascii_case(closing))
        {
            return &bytes[..start + closing.len()];
        }
    }
    bytes
}

fn has_property(node: Node<'_, '_>, expected: &str) -> bool {
    node.attribute("properties").is_some_and(|properties| {
        properties
            .split_whitespace()
            .any(|property| property.eq_ignore_ascii_case(expected))
    })
}

fn strong_cover_name(node: Node<'_, '_>) -> bool {
    node.attribute("id").is_some_and(is_cover_name)
        || node
            .attribute("href")
            .and_then(|href| {
                href.split(['?', '#'])
                    .next()
                    .and_then(|path| path.rsplit('/').next())
                    .and_then(|file| {
                        file.rsplit_once('.')
                            .map_or(Some(file), |(stem, _)| Some(stem))
                    })
            })
            .is_some_and(is_cover_name)
}

fn is_cover_name(value: &str) -> bool {
    let normalized: String = value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    matches!(
        normalized.as_str(),
        "cover" | "coverimage" | "coverpage" | "frontcover"
    )
}

fn image_reference<'input>(node: Node<'input, 'input>) -> Option<&'input str> {
    match node.tag_name().name().to_ascii_lowercase().as_str() {
        "img" => node.attribute("src"),
        "image" => node
            .attributes()
            .find(|attribute| matches!(attribute.name(), "href" | "src"))
            .map(|attribute| attribute.value()),
        _ => None,
    }
}

fn document_hint(path: &str, media_type: Option<&str>) -> bool {
    let extension = path
        .rsplit_once('.')
        .map(|(_, extension)| extension)
        .unwrap_or_default();
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "xhtml" | "html" | "htm" | "svg" | "xml"
    ) || media_type.is_some_and(|media_type| {
        matches!(
            media_type.to_ascii_lowercase().as_str(),
            "application/xhtml+xml" | "text/html" | "image/svg+xml" | "application/xml"
        )
    })
}

fn discovery_name(evidence: Evidence, document: bool) -> &'static str {
    match (evidence, document) {
        (Evidence::Epub3, false) => "epub3-cover-image",
        (Evidence::Epub3, true) => "epub3-cover-document",
        (Evidence::Epub2, false) => "epub2-meta-cover",
        (Evidence::Epub2, true) => "epub2-meta-cover-document",
        (Evidence::Guide, false) => "package-guide-cover",
        (Evidence::Guide, true) => "package-guide-cover-document",
        (Evidence::ManifestName, false) => "manifest-named-cover",
        (Evidence::ManifestName, true) => "manifest-named-cover-document",
    }
}

pub(super) fn archive_path_candidates(base: &str, href: &str) -> Vec<String> {
    let raw = href
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .replace('\\', "/");
    let mut candidates = Vec::new();
    if let Some(decoded) = percent_decode(&raw) {
        if let Some(path) = normalize_archive_path(base, &decoded) {
            candidates.push(path);
        }
    }
    if let Some(path) = normalize_archive_path(base, &raw) {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    }
    candidates
}

fn normalize_archive_path(base: &str, href: &str) -> Option<String> {
    let mut parts: Vec<&str> = if href.starts_with('/') {
        Vec::new()
    } else {
        base.split('/').filter(|part| !part.is_empty()).collect()
    };
    for part in href.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part if part.contains(':') || part.contains('\0') => return None,
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = hex(bytes[index + 1])?;
            let low = hex(bytes[index + 2])?;
            decoded.push((high << 4) | low);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}

fn hex(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn decode_data_image(value: &str) -> Result<(&'static str, Vec<u8>), CandidateFailure> {
    let (header, payload) = value
        .split_once(',')
        .ok_or(CandidateFailure::UnsupportedRepresentation)?;
    if !header.to_ascii_lowercase().starts_with("data:image/")
        || !header.to_ascii_lowercase().ends_with(";base64")
    {
        return Err(CandidateFailure::UnsupportedRepresentation);
    }
    let bytes = STANDARD
        .decode(payload.trim())
        .map_err(|_| CandidateFailure::InvalidTarget)?;
    if bytes.len() > MAX_COVER_BYTES {
        return Err(CandidateFailure::RejectedSafety);
    }
    image_mime(&bytes)
        .map(|mime| (mime, bytes))
        .ok_or(CandidateFailure::UnsupportedRepresentation)
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        Some("image/tiff")
    } else if bytes.get(4..12) == Some(b"ftypavif") || bytes.get(4..12) == Some(b"ftypavis") {
        Some("image/avif")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};

    const MIB: usize = 1024 * 1024;
    const PNG_FIXTURE: &[u8] = b"\x89PNG\r\n\x1a\nfixture";

    /// Searches a book whose OPF lists `manifest` for its cover, with `budget` bytes, and gives
    /// what it found and how much it decompressed.
    fn search(
        manifest: &str,
        files: &[(String, Vec<u8>)],
        budget: usize,
    ) -> (CoverResolution, usize) {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in files {
            zip.start_file(format!("OPS/{name}"), SimpleFileOptions::default())
                .unwrap();
            zip.write_all(bytes).unwrap();
        }
        let mut archive = ZipArchive::new(Cursor::new(zip.finish().unwrap().into_inner())).unwrap();
        let entries = Entries::new(&mut archive);
        let package = format!(
            r#"<package><manifest><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>{manifest}</manifest><spine><itemref idref="text"/></spine></package>"#
        );
        let document = Document::parse(&package).unwrap();
        let mut search_budget = Budget::new(budget);
        let found = discover(
            &mut archive,
            &entries,
            "OPS/package.opf",
            &document,
            &mut search_budget,
        );
        (found, search_budget.spent_from(budget))
    }

    fn cover_items(hrefs: impl Iterator<Item = String>) -> String {
        hrefs
            .enumerate()
            .map(|(index, href)| {
                format!(r#"<item id="c{index}" href="{href}" media-type="image/png" properties="cover-image"/>"#)
            })
            .collect()
    }

    /// `count` different entries of `size` zeros: neither an image nor a page.
    fn zeros(count: usize, size: usize) -> Vec<(String, Vec<u8>)> {
        (0..count)
            .map(|index| (format!("z{index}.bin"), vec![0; size]))
            .collect()
    }

    #[test]
    fn an_entry_that_is_no_image_is_not_decompressed_past_its_first_bytes() {
        let (found, spent) = search(
            &cover_items(std::iter::once("z0.bin".into())),
            &zeros(1, 32 * MIB),
            MAX_COVER_SEARCH_BYTES,
        );
        assert!(found.cover.is_none());
        assert!(spent <= 16, "{spent}");
    }

    #[test]
    fn one_target_named_many_ways_is_read_once() {
        let names = [
            "z0.bin",
            "./z0.bin",
            "Z0.BIN",
            "x/../z0.bin",
            "z0.bin#a",
            "%7A0.bin",
        ];
        let (found, spent) = search(
            &cover_items(names.iter().map(|name| name.to_string())),
            &zeros(1, MIB),
            MAX_COVER_SEARCH_BYTES,
        );
        assert!(found.cover.is_none());
        assert_eq!(spent, MIB);
    }

    #[test]
    fn only_the_first_candidates_of_each_kind_are_tried() {
        let (found, spent) = search(
            &cover_items((0..40).map(|index| format!("z{index}.bin"))),
            &zeros(40, MIB),
            MAX_COVER_SEARCH_BYTES,
        );
        assert!(found.cover.is_none());
        assert_eq!(spent, MAX_CANDIDATES_PER_EVIDENCE * MIB);
    }

    #[test]
    fn a_search_stops_when_its_budget_is_spent() {
        let (found, spent) = search(
            &cover_items((0..8).map(|index| format!("z{index}.bin"))),
            &zeros(8, MIB),
            5 * MIB / 2,
        );
        assert!(found.cover.is_none());
        assert_eq!(found.diagnostic, CoverDiagnostic::RejectedSafety);
        assert!(spent <= 5 * MIB / 2 + 1, "{spent}");
    }

    #[test]
    fn only_the_first_images_of_a_cover_page_are_tried() {
        let images: String = (0..40)
            .map(|index| format!(r#"<img src="z{index}.bin"/>"#))
            .collect();
        let page =
            format!(r#"<html xmlns="http://www.w3.org/1999/xhtml"><body>{images}</body></html>"#);
        let mut files = zeros(40, 1024);
        files.push(("cover.xhtml".into(), page.clone().into_bytes()));
        let (found, spent) = search(
            r#"<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml" properties="cover-image"/>"#,
            &files,
            MAX_COVER_SEARCH_BYTES,
        );
        assert!(found.cover.is_none());
        assert_eq!(spent, page.len() + MAX_PAGE_IMAGES * 16);
    }

    #[test]
    fn a_cover_still_resolves_after_failed_candidates() {
        let mut files = zeros(3, MIB);
        files.push(("cover.png".into(), PNG_FIXTURE.to_vec()));
        let hrefs = ["z0.bin", "z1.bin", "z2.bin", "cover.png"];
        let (found, _) = search(
            &cover_items(hrefs.iter().map(|href| href.to_string())),
            &files,
            MAX_COVER_SEARCH_BYTES,
        );
        assert_eq!(found.cover.unwrap().mime, "image/png");
    }

    #[test]
    fn path_resolution_decodes_and_stays_inside_archive() {
        assert_eq!(
            archive_path_candidates("OPS/Text", "../Images/Cover%20Art.bin"),
            ["OPS/Images/Cover Art.bin", "OPS/Images/Cover%20Art.bin"]
        );
        assert!(archive_path_candidates("OPS", "../../private.jpg").is_empty());
        assert!(archive_path_candidates("", "C:/private.jpg").is_empty());
    }

    #[test]
    fn fallback_names_require_specific_cover_evidence() {
        assert!(is_cover_name("cover-image"));
        assert!(is_cover_name("Front_Cover"));
        assert!(!is_cover_name("illustration01"));
        assert!(!is_cover_name("discover"));
    }
}
