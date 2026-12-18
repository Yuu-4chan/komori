//! The app icon chosen in Settings, shown on the window (taskbar, Alt+Tab), the tray and, on
//! Windows, Komori's own shortcuts (see `shortcuts`), which the Windows 11 taskbar draws. The
//! executable keeps the built-in default, `beige`. `scripts/app-icons.mjs` renders these from
//! `src/brand/appIcons.ts`.
//! Android's launcher icon comes from the package, so only the list of choices applies there.
#![cfg_attr(mobile, allow(dead_code))]
use std::path::Path;

#[cfg(desktop)]
use tauri::Manager;
use tauri::{image::Image, AppHandle};

macro_rules! icons {
    ($($id:literal),* $(,)?) => {
        pub(crate) const APP_ICONS: [&str; [$($id),*].len()] = [$($id),*];
        const IMAGES: [&[u8]; APP_ICONS.len()] =
            [$(include_bytes!(concat!("../icons/app/", $id, ".png"))),*];
    };
}
icons!(
    "navy", "plum", "charcoal", "teal", "forest", "twilight", "ocean", "midnight", "beige",
    "white", "butter", "sky", "lavender", "mint", "peach", "sunrise",
);
pub(crate) const DEFAULT_APP_ICON: &str = "beige";

#[cfg(windows)]
mod shortcuts;

/// `id` when it names an icon, or the default.
pub(crate) fn chosen(id: Option<&str>) -> &'static str {
    APP_ICONS
        .iter()
        .find(|candidate| Some(**candidate) == id)
        .copied()
        .unwrap_or(DEFAULT_APP_ICON)
}

fn png(id: &str) -> Option<&'static [u8]> {
    APP_ICONS
        .iter()
        .position(|candidate| *candidate == id)
        .map(|index| IMAGES[index])
}

/// The sizes an icon file carries, so Windows scales it as little as it can at any display scale.
const ICO_SIZES: [u32; 10] = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

/// The icon `id` as a Windows `.ico`: a 32-bit bitmap for each of `ICO_SIZES` below 256 px and
/// a PNG at 256 px (from the 128 px source), the layout every part of Windows reads.
pub(crate) fn ico(id: &str) -> Option<Vec<u8>> {
    let decoded = image::load_from_memory_with_format(png(id)?, image::ImageFormat::Png)
        .ok()?
        .into_rgba8();
    let images = ICO_SIZES.map(|size| {
        let resized = if size == decoded.width() {
            decoded.clone()
        } else {
            image::imageops::resize(&decoded, size, size, image::imageops::FilterType::Lanczos3)
        };
        let bytes = if size >= 256 {
            let mut png = std::io::Cursor::new(Vec::new());
            resized.write_to(&mut png, image::ImageFormat::Png).ok()?;
            png.into_inner()
        } else {
            icon_bitmap(&resized)
        };
        Some((size, bytes))
    });
    let images = images.into_iter().collect::<Option<Vec<_>>>()?;
    let count = images.len() as u16;
    let mut file = Vec::new();
    file.extend_from_slice(&0u16.to_le_bytes());
    file.extend_from_slice(&1u16.to_le_bytes());
    file.extend_from_slice(&count.to_le_bytes());
    let mut offset = 6 + 16 * u32::from(count);
    for (size, bytes) in &images {
        // A side of 256 is written as 0.
        let side = if *size >= 256 { 0 } else { *size as u8 };
        file.extend_from_slice(&[side, side, 0, 0]);
        file.extend_from_slice(&1u16.to_le_bytes());
        file.extend_from_slice(&32u16.to_le_bytes());
        file.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        file.extend_from_slice(&offset.to_le_bytes());
        offset += bytes.len() as u32;
    }
    for (_, bytes) in images {
        file.extend_from_slice(&bytes);
    }
    Some(file)
}

/// One icon image as an `.ico` stores it: a `BITMAPINFOHEADER` of twice the height, the BGRA
/// rows bottom-up, then the 1-bit mask (set where the image is clear), each row padded to 4 bytes.
fn icon_bitmap(image: &image::RgbaImage) -> Vec<u8> {
    let (width, height) = image.dimensions();
    let mask_row = width.div_ceil(32) * 4;
    let size = 4 * width * height + mask_row * height;
    let mut bytes = Vec::with_capacity(40 + size as usize);
    bytes.extend_from_slice(&40u32.to_le_bytes());
    bytes.extend_from_slice(&(width as i32).to_le_bytes());
    bytes.extend_from_slice(&(2 * height as i32).to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&32u16.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&size.to_le_bytes());
    bytes.extend_from_slice(&[0; 16]);
    for y in (0..height).rev() {
        for x in 0..width {
            let [red, green, blue, alpha] = image.get_pixel(x, y).0;
            bytes.extend_from_slice(&[blue, green, red, alpha]);
        }
    }
    for y in (0..height).rev() {
        let mut row = vec![0u8; mask_row as usize];
        for x in 0..width {
            if image.get_pixel(x, y).0[3] == 0 {
                row[(x / 8) as usize] |= 0x80 >> (x % 8);
            }
        }
        bytes.extend_from_slice(&row);
    }
    bytes
}

/// The icon named `id`, or the default for any other name.
pub(crate) fn image(id: Option<&str>) -> Option<Image<'static>> {
    let decoded = image::load_from_memory_with_format(png(chosen(id))?, image::ImageFormat::Png)
        .ok()?
        .into_rgba8();
    let (width, height) = decoded.dimensions();
    Some(Image::new_owned(decoded.into_raw(), width, height))
}

/// The saved choice in the catalog's appearance record, if any.
pub(crate) fn saved(database: &Path) -> Option<String> {
    crate::appearance_preferences::app_icon(database)
}

/// Shows `id` (or the default) on the main window, the tray, when there is one, and Komori's
/// shortcuts. With `refresh` (a choice made now, not the one Komori starts with), the taskbar
/// is made to draw it at once.
#[cfg(desktop)]
pub(crate) fn apply(app: &AppHandle, id: Option<&str>, refresh: bool) {
    #[cfg(windows)]
    shortcuts::apply(app, id, refresh);
    #[cfg(not(windows))]
    let _ = refresh;
    let Some(icon) = image(id) else {
        return;
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_icon(icon.clone());
        #[cfg(windows)]
        set_taskbar_icon(&window, &icon);
    }
    if let Some(tray) = app.tray_by_id("komori") {
        let _ = tray.set_icon(Some(icon));
    }
}

#[cfg(mobile)]
pub(crate) fn apply(_app: &AppHandle, _id: Option<&str>, _refresh: bool) {}

/// Tauri sets only the window's small icon; the taskbar and Alt+Tab show the big one, which
/// would otherwise stay the executable's.
#[cfg(windows)]
fn set_taskbar_icon(window: &tauri::WebviewWindow, icon: &Image<'_>) {
    use std::sync::atomic::{AtomicPtr, Ordering};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIcon, DestroyIcon, SendMessageW, ICON_BIG, WM_SETICON,
    };
    /// The big icon Komori made last, destroyed once the window shows the next.
    static SHOWN: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let (width, height) = (icon.width(), icon.height());
    let mut bgra = icon.rgba().to_vec();
    for pixel in bgra.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
    // Alpha decides transparency; the monochrome mask's word-aligned rows stay empty.
    let mask = vec![0u8; (width.div_ceil(16) * 2 * height) as usize];
    // SAFETY: both buffers outlive the call and match the size and depth given.
    let created = unsafe {
        CreateIcon(
            std::ptr::null_mut(),
            width as i32,
            height as i32,
            1,
            32,
            mask.as_ptr(),
            bgra.as_ptr(),
        )
    };
    if created.is_null() {
        return;
    }
    // SAFETY: the window handle is live while Tauri owns the window; the icon is Komori's own.
    unsafe {
        SendMessageW(hwnd.0, WM_SETICON, ICON_BIG as usize, created as isize);
        let previous = SHOWN.swap(created, Ordering::SeqCst);
        if !previous.is_null() {
            DestroyIcon(previous);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_choice_decodes_and_unknown_names_fall_back_to_the_default() {
        for id in APP_ICONS {
            let icon = image(Some(id)).unwrap();
            assert_eq!((icon.width(), icon.height()), (128, 128), "{id}");
        }
        let default = image(Some(DEFAULT_APP_ICON)).unwrap();
        for other in [None, Some("pink"), Some("")] {
            assert_eq!(image(other).unwrap().rgba(), default.rgba());
        }
        assert!(APP_ICONS.contains(&DEFAULT_APP_ICON));
    }

    #[test]
    fn an_ico_holds_bitmaps_and_a_256_pixel_png() {
        let file = ico("navy").unwrap();
        assert_eq!(&file[..4], &[0, 0, 1, 0]);
        let count = u16::from_le_bytes([file[4], file[5]]) as usize;
        assert_eq!(count, ICO_SIZES.len());
        let source = image(Some("navy")).unwrap();
        for (index, size) in ICO_SIZES.into_iter().enumerate() {
            let entry = &file[6 + 16 * index..6 + 16 * (index + 1)];
            let side = if size == 256 { 0 } else { size };
            assert_eq!((u32::from(entry[0]), u32::from(entry[1])), (side, side));
            let length = u32::from_le_bytes(entry[8..12].try_into().unwrap()) as usize;
            let offset = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as usize;
            let bitmap = &file[offset..offset + length];
            if size == 256 {
                let png =
                    image::load_from_memory_with_format(bitmap, image::ImageFormat::Png).unwrap();
                assert_eq!((png.width(), png.height()), (256, 256));
                continue;
            }
            assert_eq!(u32::from_le_bytes(bitmap[0..4].try_into().unwrap()), 40);
            assert_eq!(
                i32::from_le_bytes(bitmap[4..8].try_into().unwrap()),
                size as i32
            );
            assert_eq!(
                i32::from_le_bytes(bitmap[8..12].try_into().unwrap()),
                2 * size as i32
            );
            assert_eq!(u16::from_le_bytes([bitmap[14], bitmap[15]]), 32);
            let mask_row = size.div_ceil(32) * 4;
            assert_eq!(length as u32, 40 + 4 * size * size + mask_row * size);
            if size == 128 {
                // The full-size image is the source's own pixels, bottom-up and in BGRA.
                let top_left = 40 + (4 * size * (size - 1)) as usize;
                let [red, green, blue, alpha] = source.rgba()[..4] else {
                    unreachable!()
                };
                assert_eq!(&bitmap[top_left..top_left + 4], &[blue, green, red, alpha]);
            }
        }
        assert!(ico("pink").is_none());
        assert_eq!(chosen(Some("pink")), DEFAULT_APP_ICON);
        assert_eq!(chosen(Some("navy")), "navy");
    }

    #[test]
    fn the_frontend_offers_exactly_the_native_choices() {
        let source = include_str!("../../src/brand/appIcons.ts");
        let offered: Vec<&str> = source
            .lines()
            .filter_map(|line| line.trim().strip_prefix("{ id: \""))
            .filter_map(|rest| rest.split('"').next())
            .collect();
        assert_eq!(offered, APP_ICONS);
        assert!(source.contains(&format!(
            "defaultAppIcon: AppIconId = \"{DEFAULT_APP_ICON}\""
        )));
    }
}
