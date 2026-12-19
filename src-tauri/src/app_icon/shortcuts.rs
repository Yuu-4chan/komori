//! The Windows 11 taskbar draws a running Komori with the icon of the shortcut that stands for
//! it (its taskbar pin, or the Start menu entry the installer made), not the window's own icon.
//! So the chosen icon is written as an `.ico` into Komori's data folder (`app-icons\<id>.ico`) and
//! Komori's own shortcuts (Start menu, Desktop and taskbar pins whose target is this executable)
//! are pointed at it; the default icon points them back at the executable. A shortcut whose icon
//! someone set to another file is left alone. After a change in Settings, the taskbar is made to
//! read the shortcuts again: a pin after a rename notice and, two seconds later, a change notice;
//! a window with no pin leaves its taskbar group for five seconds and comes back.
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};

use tauri::{AppHandle, Manager};
use windows::{
    core::{Interface, HSTRING, PCWSTR},
    Win32::{
        Foundation::HWND,
        Storage::EnhancedStorage::PKEY_AppUserModel_ID,
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
            StructuredStorage::{InitPropVariantFromGUIDAsString, PropVariantClear, PROPVARIANT},
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STGM_READ,
        },
        UI::Shell::{
            FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_RoamingAppData, IShellLinkW,
            PropertiesSystem::IPropertyStore, PropertiesSystem::SHGetPropertyStoreForWindow,
            SHChangeNotify, SHGetKnownFolderPath, ShellLink, KNOWN_FOLDER_FLAG, SHCNE_RENAMEITEM,
            SHCNE_UPDATEITEM, SHCNF_PATHW,
        },
    },
};

/// The folder in Komori's data folder that holds the chosen icons.
const ICON_FOLDER: &str = "app-icons";
/// The taskbar pins, under the roaming application data folder.
const PINS: &str = r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar";
/// A window with no pin takes this identity for five seconds, so the taskbar files it apart and
/// reads its shortcut's icon again when it comes back.
const PASSING_IDENTITY: windows::core::GUID =
    windows::core::GUID::from_u128(0x6d3c5b1e_9a52_4f0e_8f61_2b7c4e0a9d17);

/// The latest choice: a worker for an older one gives way.
static LATEST: AtomicU64 = AtomicU64::new(0);
/// One worker writes the shortcuts at a time.
static WRITING: Mutex<()> = Mutex::new(());

/// Points Komori's shortcuts at `id` (or the default) on a worker thread. With `refresh`, the
/// taskbar is made to draw the new icon at once; otherwise it shows from the next start.
pub(super) fn apply(app: &AppHandle, id: Option<&str>, refresh: bool) {
    let Ok(folder) = app.path().app_data_dir() else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let id = super::chosen(id);
    let turn = LATEST.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        let _writing = WRITING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if LATEST.load(Ordering::SeqCst) != turn {
            return;
        }
        let icon = match id {
            super::DEFAULT_APP_ICON => None,
            id => match write_icon(&folder.join(ICON_FOLDER), id) {
                Ok(path) => Some(path),
                Err(error) => {
                    eprintln!("Komori app icon could not be written: {error}");
                    return;
                }
            },
        };
        // SAFETY: COM is set up for this thread and torn down when its work is done.
        let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        let changed = point_shortcuts(
            &shortcut_folders(),
            &exe,
            icon.as_deref(),
            &folder.join(ICON_FOLDER),
        );
        remove_other_icons(&folder.join(ICON_FOLDER), icon.as_deref());
        if initialized {
            // SAFETY: paired with the successful CoInitializeEx above, on the same thread.
            unsafe { CoUninitialize() };
        }
        if refresh && LATEST.load(Ordering::SeqCst) == turn {
            refresh_taskbar(&app, &changed);
        }
    });
}

/// Writes `<id>-<hash>.ico` in `folder` unless it is already there; its path. The name changes
/// with the content, so Windows' icon cache never keeps an older picture for it. Other icon files
/// there are deleted when they can be (a shortcut no longer names them).
fn write_icon(folder: &Path, id: &str) -> std::io::Result<PathBuf> {
    use sha2::{Digest, Sha256};
    let bytes = super::ico(id).ok_or_else(|| std::io::Error::other("unknown icon"))?;
    let hash = Sha256::digest(&bytes);
    let name = format!(
        "{id}-{:02x}{:02x}{:02x}{:02x}.ico",
        hash[0], hash[1], hash[2], hash[3]
    );
    let path = folder.join(&name);
    if !std::fs::read(&path).is_ok_and(|current| current == bytes) {
        std::fs::create_dir_all(folder)?;
        let part = folder.join(format!("{name}.part"));
        std::fs::write(&part, &bytes)?;
        std::fs::rename(&part, &path)?;
    }
    Ok(path)
}

/// Deletes the icon files in `folder` other than `kept`.
fn remove_other_icons(folder: &Path, kept: Option<&Path>) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let icon = path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("ico"));
        if icon && Some(path.as_path()) != kept {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// The folders that may hold Komori's shortcuts, each with how many folder levels to search.
fn shortcut_folders() -> Vec<(PathBuf, usize)> {
    let known = |id| {
        // SAFETY: the GUID is a known folder ID; the returned string is freed after copying.
        unsafe {
            let path = SHGetKnownFolderPath(id, KNOWN_FOLDER_FLAG(0), None).ok()?;
            let text = path.to_string().ok();
            CoTaskMemFree(Some(path.0 as *const _));
            text.map(PathBuf::from)
        }
    };
    let mut folders = Vec::new();
    if let Some(programs) = known(&FOLDERID_Programs) {
        folders.push((programs, 2));
    }
    if let Some(desktop) = known(&FOLDERID_Desktop) {
        folders.push((desktop, 1));
    }
    if let Some(roaming) = known(&FOLDERID_RoamingAppData) {
        folders.push((roaming.join(PINS), 1));
    }
    folders
}

/// A shortcut that was pointed at a new icon, and whether it is a taskbar pin.
pub(super) struct Changed {
    path: PathBuf,
    pinned: bool,
}

/// Points every shortcut in `folders` whose target is `exe` at `icon` (`None`: the executable's
/// own icon), unless its icon is another file than the executable or one in `ours`. COM must be
/// set up on the calling thread.
pub(super) fn point_shortcuts(
    folders: &[(PathBuf, usize)],
    exe: &Path,
    icon: Option<&Path>,
    ours: &Path,
) -> Vec<Changed> {
    let mut changed = Vec::new();
    for (folder, depth) in folders {
        let pinned = folder.ends_with(PINS);
        for path in shortcuts_in(folder, *depth) {
            match point_shortcut(&path, exe, icon, ours) {
                Ok(true) => changed.push(Changed { path, pinned }),
                Ok(false) => {}
                Err(error) => eprintln!("Komori shortcut icon could not be set: {error}"),
            }
        }
    }
    changed
}

fn shortcuts_in(folder: &Path, depth: usize) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(folder) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() && depth > 1 {
            found.extend(shortcuts_in(&path, depth - 1));
        } else if kind.is_file()
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
        {
            found.push(path);
        }
    }
    found
}

/// Whether two paths name the same existing file.
fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a.as_os_str().eq_ignore_ascii_case(b.as_os_str()),
        _ => false,
    }
}

/// Points one shortcut at `icon`; whether it changed.
fn point_shortcut(
    path: &Path,
    exe: &Path,
    icon: Option<&Path>,
    ours: &Path,
) -> windows::core::Result<bool> {
    // SAFETY: COM is set up on this thread; the buffers outlive each call.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
        file.Load(&HSTRING::from(path.as_os_str()), STGM_READ)?;
        let mut buffer = vec![0u16; 32_768];
        link.GetPath(&mut buffer, std::ptr::null_mut(), 0)?;
        if !same_file(&PathBuf::from(from_wide(&buffer)), exe) {
            return Ok(false);
        }
        let mut index = 0;
        buffer.fill(0);
        link.GetIconLocation(&mut buffer, &mut index)?;
        let current = PathBuf::from(from_wide(&buffer));
        let unset = current.as_os_str().is_empty();
        let in_ours = !unset
            && current
                .parent()
                .is_some_and(|parent| parent.as_os_str().eq_ignore_ascii_case(ours.as_os_str()));
        if !unset && !in_ours && !same_file(&current, exe) {
            return Ok(false);
        }
        let wanted = match icon {
            Some(icon) => icon.to_path_buf(),
            // An unset icon is already the executable's.
            None if unset => return Ok(false),
            None => exe.to_path_buf(),
        };
        if current.as_os_str().eq_ignore_ascii_case(wanted.as_os_str()) && index == 0 {
            return Ok(false);
        }
        link.SetIconLocation(&HSTRING::from(wanted.as_os_str()), 0)?;
        file.Save(PCWSTR::null(), true)?;
        Ok(true)
    }
}

fn from_wide(buffer: &[u16]) -> String {
    let end = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

/// Makes the taskbar draw the shortcuts' new icon: a pin reads it again after a rename notice
/// and, two seconds later, a change notice; a window with no pin leaves its group for five
/// seconds. Waits on this worker thread; window changes run on the main thread.
fn refresh_taskbar(app: &AppHandle, changed: &[Changed]) {
    let notify = |event, path: &Path| {
        let wide = HSTRING::from(path.as_os_str());
        let item = Some(wide.as_ptr().cast());
        // SAFETY: the path strings live through the call.
        unsafe {
            if event == SHCNE_RENAMEITEM {
                SHChangeNotify(event, SHCNF_PATHW, item, item);
            } else {
                SHChangeNotify(event, SHCNF_PATHW, item, None);
            }
        }
    };
    for shortcut in changed {
        notify(SHCNE_RENAMEITEM, &shortcut.path);
    }
    if !changed.is_empty() {
        std::thread::sleep(Duration::from_secs(2));
        for shortcut in changed {
            notify(SHCNE_UPDATEITEM, &shortcut.path);
        }
    }
    if changed.iter().any(|shortcut| shortcut.pinned) {
        return;
    }
    set_window_identity(app, true);
    std::thread::sleep(Duration::from_secs(5));
    set_window_identity(app, false);
}

/// Gives the main window the passing identity, or takes it away again, on the main thread.
fn set_window_identity(app: &AppHandle, passing: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize;
    let _ = app.run_on_main_thread(move || {
        // SAFETY: the window belongs to this thread; the value is cleared after it is set.
        unsafe {
            let Ok(store) = SHGetPropertyStoreForWindow::<IPropertyStore>(HWND(hwnd as _)) else {
                return;
            };
            let mut value = if passing {
                match InitPropVariantFromGUIDAsString(&PASSING_IDENTITY) {
                    Ok(value) => value,
                    Err(_) => return,
                }
            } else {
                PROPVARIANT::default()
            };
            let _ = store.SetValue(&PKEY_AppUserModel_ID, &value);
            let _ = store.Commit();
            let _ = PropVariantClear(&mut value);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    struct Com;
    impl Com {
        fn new() -> Self {
            // SAFETY: torn down in Drop on the same test thread.
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap() };
            Com
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: paired with the CoInitializeEx in `new`.
            unsafe { CoUninitialize() };
        }
    }

    fn make_shortcut(path: &Path, target: &Path, icon: Option<&Path>) {
        // SAFETY: COM is set up by the test.
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            link.SetPath(&HSTRING::from(target.as_os_str())).unwrap();
            if let Some(icon) = icon {
                link.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)
                    .unwrap();
            }
            let file: IPersistFile = link.cast().unwrap();
            file.Save(&HSTRING::from(path.as_os_str()), true).unwrap();
        }
    }

    fn icon_of(path: &Path) -> String {
        // SAFETY: COM is set up by the test.
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let file: IPersistFile = link.cast().unwrap();
            file.Load(&HSTRING::from(path.as_os_str()), STGM_READ)
                .unwrap();
            let mut buffer = vec![0u16; 32_768];
            let mut index = 0;
            link.GetIconLocation(&mut buffer, &mut index).unwrap();
            from_wide(&buffer)
        }
    }

    #[test]
    fn only_komoris_own_shortcuts_take_the_chosen_icon_and_give_it_back() {
        let _com = Com::new();
        let root = tempdir().unwrap();
        let exe = root.path().join("komori.exe");
        let other = root.path().join("other.exe");
        let custom = root.path().join("custom.ico");
        for file in [&exe, &other, &custom] {
            std::fs::write(file, b"x").unwrap();
        }
        let ours = root.path().join("app-icons");
        std::fs::create_dir_all(&ours).unwrap();
        let navy = ours.join("navy.ico");
        std::fs::write(&navy, b"ico").unwrap();
        let start = root.path().join("Programs");
        let nested = start.join("Komori folder");
        let deeper = nested.join("deeper");
        std::fs::create_dir_all(&deeper).unwrap();
        let plain = start.join("Komori.lnk");
        let inside = nested.join("Komori.lnk");
        let too_deep = deeper.join("Komori.lnk");
        let customized = start.join("Komori custom.lnk");
        let unrelated = start.join("Other.lnk");
        make_shortcut(&plain, &exe, None);
        make_shortcut(&inside, &exe, Some(&exe));
        make_shortcut(&too_deep, &exe, None);
        make_shortcut(&customized, &exe, Some(&custom));
        make_shortcut(&unrelated, &other, None);
        let folders = [(start.clone(), 2)];

        let changed = point_shortcuts(&folders, &exe, Some(&navy), &ours);
        let mut paths: Vec<_> = changed.iter().map(|c| c.path.clone()).collect();
        paths.sort();
        let mut expected = vec![plain.clone(), inside.clone()];
        expected.sort();
        assert_eq!(paths, expected);
        assert!(changed.iter().all(|c| !c.pinned));
        assert_eq!(icon_of(&plain), navy.to_string_lossy());
        assert_eq!(icon_of(&inside), navy.to_string_lossy());
        assert_eq!(icon_of(&too_deep), "");
        assert_eq!(icon_of(&customized), custom.to_string_lossy());
        assert_eq!(icon_of(&unrelated), "");
        // The same choice again changes nothing.
        assert!(point_shortcuts(&folders, &exe, Some(&navy), &ours).is_empty());

        // The default points them back at the executable.
        assert_eq!(point_shortcuts(&folders, &exe, None, &ours).len(), 2);
        assert_eq!(icon_of(&plain), exe.to_string_lossy());
        assert_eq!(icon_of(&customized), custom.to_string_lossy());
        assert!(point_shortcuts(&folders, &exe, None, &ours).is_empty());
    }

    #[test]
    fn a_pin_is_known_as_one() {
        let _com = Com::new();
        let root = tempdir().unwrap();
        let exe = root.path().join("komori.exe");
        std::fs::write(&exe, b"x").unwrap();
        let ours = root.path().join("app-icons");
        let pins = root.path().join(PINS);
        std::fs::create_dir_all(&pins).unwrap();
        make_shortcut(&pins.join("Komori.lnk"), &exe, None);
        let changed = point_shortcuts(&[(pins, 1)], &exe, Some(&ours.join("navy.ico")), &ours);
        assert_eq!(changed.len(), 1);
        assert!(changed[0].pinned);
    }

    #[test]
    fn an_icon_file_is_named_for_its_content_and_written_once() {
        let root = tempdir().unwrap();
        let path = write_icon(root.path(), "navy").unwrap();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        assert!(
            name.starts_with("navy-") && name.ends_with(".ico"),
            "{name}"
        );
        assert_eq!(
            std::fs::read(&path).unwrap(),
            crate::app_icon::ico("navy").unwrap()
        );
        let written = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(write_icon(root.path(), "navy").unwrap(), path);
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            written
        );
        assert!(write_icon(root.path(), "pink").is_err());

        let old = root.path().join("navy.ico");
        std::fs::write(&old, b"old").unwrap();
        let sunrise = write_icon(root.path(), "sunrise").unwrap();
        remove_other_icons(root.path(), Some(&sunrise));
        assert!(sunrise.exists() && !path.exists() && !old.exists());
        remove_other_icons(root.path(), None);
        assert!(!sunrise.exists());
    }
}
