//! Finding and reading an EPUB's package document. Kept apart from the rest of the EPUB reader so
//! the Explorer thumbnail handler finds a book's cover exactly as the Library does.

use std::{
    collections::HashMap,
    io::{Read, Seek},
    time::Instant,
};

use zip::ZipArchive;

pub(crate) const MAX_XML_BYTES: usize = 2 * 1024 * 1024;

/// The archive's entries by name, as EPUB.js's JSZip names them as well as the zip crate does:
/// many tools write UTF-8 names without the UTF-8 flag, which the zip crate reads as code page
/// 437 and JSZip as UTF-8. A later duplicate name replaces an earlier one, as in JSZip.
pub(crate) struct Entries {
    exact: HashMap<String, usize>,
    folded: HashMap<String, usize>,
}

impl Entries {
    pub(crate) fn new<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Self {
        let mut entries = Self {
            exact: HashMap::with_capacity(archive.len()),
            folded: HashMap::with_capacity(archive.len()),
        };
        for index in 0..archive.len() {
            let Some(name) = archive.name_for_index(index).map(str::to_owned) else {
                continue;
            };
            // Only a name with a byte past ASCII can read differently as UTF-8.
            if !name.is_ascii() {
                if let Ok(file) = archive.by_index_raw(index) {
                    if let Ok(raw) = std::str::from_utf8(file.name_raw()) {
                        if raw != name {
                            entries.insert(raw.to_owned(), index);
                        }
                    }
                }
            }
            entries.insert(name, index);
        }
        entries
    }

    fn insert(&mut self, name: String, index: usize) {
        self.folded.insert(name.to_ascii_lowercase(), index);
        self.exact.insert(name, index);
    }

    /// The entry named `requested`, else one named so ignoring ASCII case.
    pub(crate) fn find(&self, requested: &str) -> Option<usize> {
        self.exact
            .get(requested)
            .or_else(|| self.folded.get(&requested.to_ascii_lowercase()))
            .copied()
    }

    pub(crate) fn contains(&self, requested: &str) -> bool {
        self.find(requested).is_some()
    }
}

/// How much one look through a book may decompress, and until when: every byte read is charged,
/// whether the read then succeeds or fails, so a damaged or hostile archive cannot make the same
/// work happen again and again.
pub(crate) struct Budget {
    bytes: usize,
    deadline: Option<Instant>,
}

impl Budget {
    pub(crate) fn new(bytes: usize) -> Self {
        Self {
            bytes,
            deadline: None,
        }
    }

    /// Stops all reading at `deadline`.
    // The Explorer thumbnail handler's; the Library reads without one.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn until(self, deadline: Instant) -> Self {
        Self {
            deadline: Some(deadline),
            ..self
        }
    }

    /// What the budget still allows; `None` once it is spent or past its deadline.
    pub(crate) fn left(&self) -> Option<usize> {
        (self.bytes > 0
            && self
                .deadline
                .is_none_or(|deadline| Instant::now() < deadline))
        .then_some(self.bytes)
    }

    pub(crate) fn charge(&mut self, bytes: usize) {
        self.bytes = self.bytes.saturating_sub(bytes);
    }

    #[cfg(test)]
    pub(crate) fn spent_from(&self, start: usize) -> usize {
        start - self.bytes
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ReadFailure {
    Missing,
    Unreadable,
    /// Over the limit asked for, declared or read.
    TooLarge,
    /// The budget ran out.
    Spent,
}

/// Reads the rest of `entry` onto `bytes`, at most `limit` bytes in all, charging `budget` for
/// every byte read.
pub(crate) fn read_bounded(
    entry: &mut impl Read,
    bytes: &mut Vec<u8>,
    limit: usize,
    budget: &mut Budget,
) -> Result<(), ReadFailure> {
    let left = budget.left().ok_or(ReadFailure::Spent)?;
    let allowed = limit.saturating_sub(bytes.len()).min(left);
    let start = bytes.len();
    let result = entry.take(allowed as u64 + 1).read_to_end(bytes);
    budget.charge(bytes.len() - start);
    result.map_err(|_| ReadFailure::Unreadable)?;
    if bytes.len() - start > allowed {
        return Err(if allowed < limit.saturating_sub(start) {
            ReadFailure::Spent
        } else {
            ReadFailure::TooLarge
        });
    }
    Ok(())
}

/// Reads entry `index` whole, within `limit` and `budget`.
pub(crate) fn read_index<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    index: usize,
    limit: usize,
    budget: &mut Budget,
) -> Result<Vec<u8>, ReadFailure> {
    let mut entry = archive
        .by_index(index)
        .map_err(|_| ReadFailure::Unreadable)?;
    if entry.size() > limit as u64 {
        return Err(ReadFailure::TooLarge);
    }
    let mut bytes = Vec::new();
    read_bounded(&mut entry, &mut bytes, limit, budget)?;
    Ok(bytes)
}

/// Reads the entry named `requested` (see [`Entries::find`]) whole, within `limit` and `budget`.
pub(crate) fn read_entry_flexible<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entries: &Entries,
    requested: &str,
    limit: usize,
    budget: &mut Budget,
) -> Result<Vec<u8>, ReadFailure> {
    let index = entries.find(requested).ok_or(ReadFailure::Missing)?;
    read_index(archive, index, limit, budget)
}

pub(crate) fn read_package<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    entries: &Entries,
) -> Result<(String, String), String> {
    // The container and the package are each within `MAX_XML_BYTES`, so they need no budget of
    // the book's own.
    let mut budget = Budget::new(2 * MAX_XML_BYTES);
    let container = entries
        .exact
        .get("META-INF/container.xml")
        .ok_or(ReadFailure::Missing)
        .and_then(|&index| read_index(archive, index, MAX_XML_BYTES, &mut budget))
        .map_err(|_| crate::failure::EPUB_NO_CONTAINER.to_string())?;
    let container = std::str::from_utf8(&container)
        .map_err(|_| crate::failure::EPUB_BAD_CONTAINER.to_string())?;
    let document = super::xml::parse(container, roxmltree::ParsingOptions::default())
        .map_err(|_| crate::failure::EPUB_BAD_CONTAINER.to_string())?;
    let package_href = document
        .descendants()
        .find(|node| node.tag_name().name() == "rootfile")
        .and_then(|node| node.attribute("full-path"))
        .ok_or_else(|| crate::failure::EPUB_NO_PACKAGE.to_string())?;
    let package_path = super::cover::archive_path_candidates("", package_href)
        .into_iter()
        .find(|path| entries.contains(path))
        .ok_or_else(|| crate::failure::EPUB_NO_PACKAGE.to_string())?;

    let package = read_entry_flexible(archive, entries, &package_path, MAX_XML_BYTES, &mut budget)
        .map_err(|_| crate::failure::EPUB_UNREADABLE_PACKAGE.to_string())?;
    let package =
        String::from_utf8(package).map_err(|_| crate::failure::EPUB_INVALID_PACKAGE.to_string())?;
    Ok((package_path, recover_package(package)?))
}

// Some converted books declare dc on individual fields but omit it on a later field.
// Retry only that known namespace, on the package root, then require strict XML again.
pub(crate) fn recover_package(package: String) -> Result<String, String> {
    match super::xml::parse(&package, roxmltree::ParsingOptions::default()) {
        Ok(_) => Ok(package),
        Err(super::xml::XmlError::Parse(roxmltree::Error::UnknownNamespace(prefix, _)))
            if prefix == "dc" =>
        {
            let mut repaired = package;
            if let Some(at) = repaired.find("<package").map(|at| at + "<package".len()) {
                if repaired
                    .as_bytes()
                    .get(at)
                    .is_some_and(|byte| byte.is_ascii_whitespace() || *byte == b'>')
                {
                    repaired.insert_str(at, " xmlns:dc=\"http://purl.org/dc/elements/1.1/\"");
                }
            }
            let document = parse_package(&repaired)?;
            if document.root_element().tag_name().name() != "package" {
                return Err(crate::failure::EPUB_INVALID_PACKAGE.into());
            }
            Ok(repaired)
        }
        Err(_) => Err(crate::failure::EPUB_BROKEN_PACKAGE.into()),
    }
}

pub(crate) fn parse_package(package: &str) -> Result<roxmltree::Document<'_>, String> {
    super::xml::parse(package, roxmltree::ParsingOptions::default())
        .map_err(|_| crate::failure::EPUB_INVALID_PACKAGE.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    #[test]
    fn a_budget_ends_at_its_bytes_or_its_deadline() {
        let mut budget = Budget::new(10);
        assert_eq!(budget.left(), Some(10));
        budget.charge(4);
        assert_eq!(budget.left(), Some(6));
        budget.charge(40);
        assert_eq!(budget.left(), None);
        assert_eq!(Budget::new(10).until(Instant::now()).left(), None);
    }

    #[test]
    fn a_failed_read_is_charged_too() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("a.xhtml", stored).unwrap();
        zip.write_all(&[b'a'; 4096]).unwrap();
        zip.write_all(b"MARK").unwrap();
        let mut bytes = zip.finish().unwrap().into_inner();
        let mark = bytes
            .windows(4)
            .position(|window| window == b"MARK")
            .unwrap();
        bytes[mark] = b'N';
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let entries = Entries::new(&mut archive);

        let mut budget = Budget::new(1 << 20);
        assert_eq!(
            read_entry_flexible(&mut archive, &entries, "A.XHTML", 1 << 20, &mut budget),
            Err(ReadFailure::Unreadable)
        );
        assert_eq!(budget.spent_from(1 << 20), 4100);

        let mut budget = Budget::new(100);
        assert_eq!(
            read_entry_flexible(&mut archive, &entries, "a.xhtml", 1 << 20, &mut budget),
            Err(ReadFailure::Spent)
        );
        assert_eq!(budget.left(), None);
        assert_eq!(
            read_entry_flexible(
                &mut archive,
                &entries,
                "a.xhtml",
                100,
                &mut Budget::new(1 << 20)
            ),
            Err(ReadFailure::TooLarge)
        );
        assert_eq!(
            read_entry_flexible(
                &mut archive,
                &entries,
                "b.xhtml",
                100,
                &mut Budget::new(100)
            ),
            Err(ReadFailure::Missing)
        );
    }
}
