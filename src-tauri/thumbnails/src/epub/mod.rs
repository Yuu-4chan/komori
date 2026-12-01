//! The Library's EPUB package and cover code, shared as source.

use std::{
    io::{Read, Seek},
    time::{Duration, Instant},
};

use zip::ZipArchive;

#[allow(dead_code)]
#[path = "../../../src/epub/cover.rs"]
pub(crate) mod cover;
#[allow(dead_code)]
#[path = "../../../src/epub/package.rs"]
pub(crate) mod package;
#[allow(dead_code)]
#[path = "../../../src/epub/xml.rs"]
pub(crate) mod xml;

/// Explorer waits on the thumbnail, so a search that takes longer than this gives up.
const SEARCH_TIME: Duration = Duration::from_secs(3);

/// The bytes of the cover image the Library would show for the EPUB `source`.
pub(crate) fn cover_image<R: Read + Seek>(source: R) -> Option<Vec<u8>> {
    let started = Instant::now();
    let mut archive = ZipArchive::new(source).ok()?;
    let entries = package::Entries::new(&mut archive);
    let (package_path, package) = package::read_package(&mut archive, &entries).ok()?;
    let document = package::parse_package(&package).ok()?;
    let mut budget =
        package::Budget::new(cover::MAX_COVER_SEARCH_BYTES).until(started + SEARCH_TIME);
    cover::discover(
        &mut archive,
        &entries,
        &package_path,
        &document,
        &mut budget,
    )
    .cover
    .map(|cover| cover.bytes)
}
