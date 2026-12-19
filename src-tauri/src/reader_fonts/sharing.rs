//! The PC's Reader fonts, copied to a paired phone. Only fonts Komori owns travel: the curated
//! Google downloads (verified on the phone against the same pinned catalog) and imported files
//! (named by their own SHA-256). Presets and the computer's own fonts stay on the PC.
use super::*;

/// Where Reader fonts are kept, for the PC's server and the phone's copy.
#[derive(Clone, Debug)]
pub(crate) struct FontFolders {
    pub(super) root: PathBuf,
    pub(super) bundled: Vec<PathBuf>,
}

impl FontFolders {
    #[cfg(test)]
    pub(crate) fn at(root: PathBuf) -> Self {
        Self {
            root,
            bundled: vec![],
        }
    }
}

impl FontState {
    pub(crate) fn folders(&self) -> FontFolders {
        FontFolders {
            root: self.root.clone(),
            bundled: self.bundled.clone(),
        }
    }
}

/// One file of a shared font: a Google weight's catalog ID, or an imported file's hash.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SharedFontFile {
    pub(crate) id: String,
    pub(crate) size: u64,
}

/// A font the PC reads with, where it uses it, and the files a phone needs for it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SharedFont {
    /// `asian`, `ja`, `ko`, `zh-Hans`, `zh-Hant`, `western` or `popup`.
    pub(crate) roles: Vec<String>,
    pub(crate) choice: FontChoice,
    pub(crate) family: String,
    pub(crate) files: Vec<SharedFontFile>,
}

/// The roles a phone accepts, so a later PC's other roles are left out rather than misread.
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) const FONT_ROLES: [&str; 7] = [
    "asian", "ja", "ko", "zh-Hans", "zh-Hant", "western", "popup",
];

/// The family and the files this side has for a Google or imported font; none for a preset, a
/// system font, or a font whose files are missing here.
pub(crate) fn shareable(
    folders: &FontFolders,
    choice: &FontChoice,
) -> Option<(String, Vec<SharedFontFile>)> {
    match choice {
        FontChoice::Google { id } => {
            let files: Vec<SharedFontFile> = FONTS
                .iter()
                .filter(|f| &f.family_id == id)
                .filter(|f| {
                    bundled_bytes(&folders.bundled, f).is_some()
                        || installed_bytes(&folders.root, f).is_ok()
                })
                .map(|f| SharedFontFile {
                    id: f.id.clone(),
                    size: f.size as u64,
                })
                .collect();
            let family = FONTS.iter().find(|f| &f.family_id == id)?.family.clone();
            (!files.is_empty()).then_some((family, files))
        }
        FontChoice::Uploaded { id } => {
            let data = imports::bytes(&folders.root, id).ok()?;
            let font = imports::metadata(id.clone(), &data).ok()?;
            Some((
                font.family,
                vec![SharedFontFile {
                    id: id.clone(),
                    size: data.len() as u64,
                }],
            ))
        }
        FontChoice::Preset { .. } | FontChoice::System { .. } => None,
    }
}

/// The PC's fonts in use, one entry per font with every role it has.
pub(crate) fn shared_fonts(
    folders: &FontFolders,
    in_use: Vec<(&'static str, FontChoice)>,
) -> Vec<SharedFont> {
    let mut fonts: Vec<SharedFont> = Vec::new();
    for (role, choice) in in_use {
        if let Some(font) = fonts.iter_mut().find(|font| font.choice == choice) {
            font.roles.push(role.into());
            continue;
        }
        if let Some((family, files)) = shareable(folders, &choice) {
            fonts.push(SharedFont {
                roles: vec![role.into()],
                choice,
                family,
                files,
            });
        }
    }
    fonts
}

/// A file of a bundled font: an asset on Android, laid out as downloads are elsewhere.
fn bundled_file(root: &Path, f: &Font, name: &str, limit: usize) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "android")]
    return crate::android::read_asset(&root.join(&f.id).join(name), limit)
        .map_err(|_| "Font file is unavailable.".to_owned());
    #[cfg(not(target_os = "android"))]
    owned_file(root, f, name, limit)
}

/// A file of a downloaded font, in an owned folder.
fn owned_file(root: &Path, f: &Font, name: &str, limit: usize) -> Result<Vec<u8>, String> {
    safe_directory(root)?;
    let dir = root.join(&f.id);
    safe_directory(&dir)?;
    read_bounded(&dir.join(name), limit)
}

/// Reads one named file of a font, up to a size.
type FileReader<'a> = dyn Fn(&str, usize) -> Result<Vec<u8>, String> + 'a;

/// What a phone asks for: a Google weight's `font.ttf` or `OFL.txt`, or an imported `font.ttf`.
/// A Google file is sent only while the weight and its license pass the catalog's check.
pub(crate) fn shared_file(
    folders: &FontFolders,
    source: &str,
    id: &str,
    name: &str,
) -> Option<Vec<u8>> {
    match (source, name) {
        ("google", "font.ttf" | "OFL.txt") => {
            let f = font(id)?;
            let send = |read: &FileReader| {
                let bytes = checked(f, read).ok()?;
                if name == "font.ttf" {
                    Some(bytes)
                } else {
                    read("OFL.txt", 16384).ok()
                }
            };
            folders
                .bundled
                .iter()
                .filter(|_| f.bundled)
                .find_map(|root| send(&|file, limit| bundled_file(root, f, file, limit)))
                .or_else(|| send(&|file, limit| owned_file(&folders.root, f, file, limit)))
        }
        ("uploaded", "font.ttf") => imports::bytes(&folders.root, id).ok(),
        _ => None,
    }
}

/// A font as another side described it, kept only with a valid choice, family, known roles and
/// files that belong to the choice: a Google font's catalog weights, or an imported font's own
/// hash. The files' sizes are checked again when they arrive.
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) fn sanitized(mut font: SharedFont) -> Option<SharedFont> {
    font.roles
        .retain(|role| FONT_ROLES.contains(&role.as_str()));
    font.roles.dedup();
    let files_belong = match &font.choice {
        FontChoice::Google { id } => font.files.iter().all(|file| {
            self::font(&file.id).is_some_and(|f| &f.family_id == id && f.size as u64 == file.size)
        }),
        FontChoice::Uploaded { id } => {
            font.files.len() == 1
                && &font.files[0].id == id
                && font.files[0].size <= imports::MAX_IMPORTED_BYTES as u64
        }
        _ => false,
    };
    (font.choice.valid()
        && valid_family(&font.family)
        && !font.roles.is_empty()
        && !font.files.is_empty()
        && files_belong)
        .then_some(font)
}

/// The largest file of a font copied from the PC, by its source.
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) fn file_limit(choice: &FontChoice, name: &str) -> usize {
    match (choice, name) {
        (FontChoice::Google { .. }, "OFL.txt") => 16384,
        (FontChoice::Google { .. }, _) => MAX_BYTES,
        _ => imports::MAX_IMPORTED_BYTES,
    }
}

/// Whether this side has every file of a font another side shares.
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) fn has_files(
    folders: &FontFolders,
    choice: &FontChoice,
    files: &[SharedFontFile],
) -> bool {
    let here = shareable(folders, choice)
        .map(|(_, files)| files)
        .unwrap_or_default();
    files.iter().all(|file| here.contains(file))
}

/// A file copied from the PC, verified before it is kept.
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) enum CopiedFont {
    Google {
        id: String,
        font: Vec<u8>,
        license: Vec<u8>,
    },
    Uploaded {
        id: String,
        data: Vec<u8>,
    },
}

#[cfg_attr(not(mobile), allow(dead_code))]
impl FontState {
    /// Keeps a font copied from the PC, as if downloaded or imported here; one the catalog or
    /// its hash does not vouch for is refused.
    pub(crate) fn keep_copied(&self, copied: CopiedFont) -> Result<(), String> {
        let _lock = self.write.lock().map_err(|_| "Font storage is busy.")?;
        keep_copied(&self.folders(), copied)
    }
}

#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) fn keep_copied(folders: &FontFolders, copied: CopiedFont) -> Result<(), String> {
    match copied {
        CopiedFont::Google {
            id,
            font: bytes,
            license,
        } => {
            let f = font(&id).ok_or("Unknown font.")?;
            if bundled_bytes(&folders.bundled, f).is_some() {
                return Ok(());
            }
            let (bytes, license) = (Some(bytes), Some(license));
            download(
                &folders.root,
                f,
                |_| {},
                |path, _, _| {
                    let wanted = if path.ends_with("/OFL.txt") {
                        &license
                    } else {
                        &bytes
                    };
                    wanted.clone().ok_or_else(|| "Font download failed.".into())
                },
            )
        }
        CopiedFont::Uploaded { id, data } => {
            if !imports::valid_id(&id) || !verified(&data, &id) {
                return Err("Invalid font file.".into());
            }
            imports::import(&folders.root, &data)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders() -> (tempfile::TempDir, FontFolders) {
        let dir = tempfile::tempdir().unwrap();
        let folders = FontFolders::at(dir.path().to_owned());
        (dir, folders)
    }

    #[test]
    fn only_owned_fonts_with_their_files_are_shared() {
        let (_dir, folders) = folders();
        let in_use = vec![
            (
                "asian",
                FontChoice::Preset {
                    id: "yu-mincho".into(),
                },
            ),
            (
                "western",
                FontChoice::System {
                    family: "Georgia".into(),
                },
            ),
            // Not downloaded here.
            ("popup", FontChoice::Google { id: "inter".into() }),
        ];
        assert!(shared_fonts(&folders, in_use).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn an_imported_font_is_shared_once_with_every_role_and_copied_verified() {
        let (_pc_dir, pc) = folders();
        let data = std::fs::read("C:/Windows/Fonts/arial.ttf").unwrap();
        imports::import(&pc.root, &data).unwrap();
        let id = format!("{:x}", Sha256::digest(&data));
        let choice = FontChoice::Uploaded { id: id.clone() };
        let shared = shared_fonts(&pc, vec![("ja", choice.clone()), ("popup", choice.clone())]);
        assert_eq!(shared.len(), 1);
        assert_eq!(shared[0].family, "Arial");
        assert_eq!(shared[0].roles, ["ja", "popup"]);
        let files = [SharedFontFile {
            id: id.clone(),
            size: data.len() as u64,
        }];
        assert_eq!(shared[0].files, files);
        assert_eq!(
            shared_file(&pc, "uploaded", &id, "font.ttf").as_deref(),
            Some(&data[..])
        );
        assert!(shared_file(&pc, "uploaded", &id, "OFL.txt").is_none());
        assert!(shared_file(&pc, "uploaded", "../x", "font.ttf").is_none());

        let (_phone_dir, phone) = folders();
        assert!(!has_files(&phone, &choice, &files));
        let mut tampered = data.clone();
        tampered[100] ^= 1;
        let refused = CopiedFont::Uploaded {
            id: id.clone(),
            data: tampered,
        };
        assert!(keep_copied(&phone, refused).is_err());
        assert!(!has_files(&phone, &choice, &files));
        keep_copied(&phone, CopiedFont::Uploaded { id, data }).unwrap();
        assert!(has_files(&phone, &choice, &files));
    }

    #[test]
    fn a_bundled_google_font_travels_verified_with_its_license() {
        let pc_dir = tempfile::tempdir().unwrap();
        let pc = FontFolders {
            root: pc_dir.path().to_owned(),
            bundled: vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("fonts")],
        };
        let f = FONTS.iter().find(|f| f.bundled).unwrap();
        let choice = FontChoice::Google {
            id: f.family_id.clone(),
        };
        let Some((family, files)) = shareable(&pc, &choice) else {
            // The development build fetches the bundled fonts; without them there is none to send.
            return;
        };
        assert_eq!(family, f.family);
        let font = shared_file(&pc, "google", &f.id, "font.ttf").unwrap();
        let license = shared_file(&pc, "google", &f.id, "OFL.txt").unwrap();
        assert!(shared_file(&pc, "google", &f.id, "other.txt").is_none());
        let (_dir, phone) = folders();
        assert!(!has_files(&phone, &choice, &files));
        keep_copied(
            &phone,
            CopiedFont::Google {
                id: f.id.clone(),
                font,
                license,
            },
        )
        .unwrap();
        assert!(installed_bytes(&phone.root, f).is_ok());
        assert!(has_files(&phone, &choice, &files));
    }

    #[test]
    fn a_google_font_is_refused_unless_the_catalog_vouches_for_it() {
        let (_dir, phone) = folders();
        let f = FONTS.iter().find(|f| !f.bundled).unwrap();
        let copied = CopiedFont::Google {
            id: f.id.clone(),
            font: b"not a font".to_vec(),
            license: b"not a license".to_vec(),
        };
        assert!(keep_copied(&phone, copied).is_err());
        assert!(installed_bytes(&phone.root, f).is_err());
        // No staging folder is left behind.
        assert_eq!(std::fs::read_dir(&phone.root).unwrap().count(), 0);
        let unknown = CopiedFont::Google {
            id: "../evil".into(),
            font: vec![],
            license: vec![],
        };
        assert!(keep_copied(&phone, unknown).is_err());
    }
}
