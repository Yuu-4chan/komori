#[cfg(windows)]
mod alt_menu;
#[cfg(mobile)]
mod android;
mod anki;
mod app_icon;
mod appearance_preferences;
mod backup;
mod book_details;
mod book_image_export;
mod book_source;
mod bookmarks;
mod bulk_progress;
mod clipboard;
mod covers;
mod devices;
mod dictionary;
mod discord_presence;
mod epub;
#[cfg(windows)]
mod event_target;
mod external_link;
mod failure;
mod file_dialog;
mod http;
mod interface_text;
mod library;
mod library_drop;
mod library_folders;
#[cfg(desktop)]
mod opened_files;
#[cfg(any(mobile, test))]
mod pc_link;
#[cfg(any(mobile, test))]
mod pc_listing;
#[cfg(any(mobile, test))]
mod phone_update;
mod protocol_security;
mod reader_background;
mod reader_content;
mod reader_fonts;
mod reader_monitor;
mod reader_notes;
mod reading_position;
mod reading_sessions;
#[cfg(windows)]
mod renderer_recovery;
#[cfg(windows)]
mod session_end;
mod startup;
mod sync;
mod title_cleaning;
mod title_series;
mod updates;
mod wikipedia;
mod window_lifecycle;
#[cfg(desktop)]
mod window_size;
mod word_audio;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // One Komori at a time: opening it again, even from a shortcut while it waits in the tray,
    // shows the running window instead of a second copy writing the same catalog. Android runs
    // one Komori by itself and updates through the release, not in the app. A second launch
    // naming a book, as Windows' "Open with" does, opens it in the running window.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            opened_files::second_launch(app, args, cwd)
        }))
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(mobile)]
    let builder = builder.plugin(android::init());
    builder
        .manage(updates::UpdateState::default())
        .manage(reader_content::ReaderArchives::default())
        .register_asynchronous_uri_scheme_protocol("komori-book", reader_content::serve_book)
        .register_asynchronous_uri_scheme_protocol("komori-cover", covers::serve_cover)
        .register_asynchronous_uri_scheme_protocol("komori-font", reader_fonts::serve_font)
        .register_asynchronous_uri_scheme_protocol(
            "komori-background",
            reader_background::serve_background,
        )
        .setup(|app| {
            if let Err(error) = set_up(app) {
                report_setup_failure(&error.to_string());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::check_for_update,
            updates::install_update,
            word_audio::get_word_audio,
            wikipedia::wikipedia_summary,
            reader_monitor::get_reader_monitor_size,
            reader_background::get_reader_background,
            reader_background::choose_reader_background,
            reader_background::remove_reader_background,
            reader_fonts::check_system_font,
            reader_fonts::font_supports_book,
            bulk_progress::stop_bulk_operation,
            reader_fonts::list_system_fonts,
            reader_fonts::list_reader_fonts,
            reader_fonts::imports::import_reader_fonts,
            reader_fonts::download_reader_font,
            reader_fonts::remove_reader_font,
            anki::get_anki_preferences,
            anki::save_anki_preferences,
            anki::discover_anki,
            anki::create_anki_lapis,
            anki::create_anki_deck,
            anki::create_anki_note,
            anki::check_anki_note,
            anki::forget_anki_request,
            anki::get_anki_pending_requests,
            anki::browse_anki_note,
            anki::get_anki_note_statuses,
            external_link::open_external_link,
            clipboard::read_clipboard_text,
            book_image_export::save_book_image,
            library::list_library,
            library::get_library_book,
            library::import_books,
            library_drop::import_dropped_books,
            library::relink_book,
            library::remove_book,
            library::remove_books,
            library::get_library_store_size,
            library_folders::list_library_folders,
            library_folders::add_library_folder,
            library_folders::remove_library_folder,
            library_folders::scan_library_folders,
            book_details::set_book_series,
            book_details::reset_book_series,
            book_details::set_book_lookup_language,
            book_details::edit_books,
            book_details::rename_book_group,
            reader_content::prepare_book_content,
            reader_content::measure_book_sections,
            reader_content::find_book_sections,
            reading_position::get_reading_position,
            reading_position::save_reading_position,
            reading_position::save_book_progress,
            reading_position::mark_books_completed,
            reading_position::get_completion_offer,
            reading_position::decline_book_completion,
            reading_position::set_book_completed_date,
            reading_sessions::save_reading_session,
            reading_sessions::list_reading_sessions,
            reading_sessions::list_book_reading_sessions,
            reading_sessions::set_book_finished_date,
            reading_sessions::list_reading_devices,
            reading_sessions::edit_daily_activity,
            reading_sessions::list_library_kanji,
            #[cfg(mobile)]
            pc_link::list_pc_library_kanji,
            reading_sessions::get_statistics_counts,
            reading_sessions::delete_reading_sessions,
            reading_sessions::mark_book_unread,
            bookmarks::list_bookmarks,
            bookmarks::create_bookmark,
            bookmarks::rename_bookmark,
            bookmarks::remove_bookmark,
            reader_notes::list_reader_notes,
            reader_notes::create_reader_note,
            reader_notes::edit_reader_note,
            reader_notes::remove_reader_note,
            appearance_preferences::get_appearance_preferences,
            appearance_preferences::save_appearance_preferences,
            startup::get_startup_preferences,
            startup::save_startup_preferences,
            startup::get_setup_pending,
            startup::finish_setup,
            startup::get_reader_hint_pending,
            startup::end_reader_hint,
            startup::get_startup_book,
            startup::remember_last_book,
            #[cfg(desktop)]
            discord_presence::get_discord_preferences,
            #[cfg(desktop)]
            discord_presence::save_discord_preferences,
            #[cfg(desktop)]
            discord_presence::set_discord_activity,
            #[cfg(desktop)]
            opened_files::take_opened_file,
            #[cfg(desktop)]
            opened_files::get_opened_file,
            #[cfg(desktop)]
            devices::get_devices,
            #[cfg(desktop)]
            devices::set_devices_allowed,
            #[cfg(desktop)]
            devices::set_devices_port,
            #[cfg(desktop)]
            devices::new_pairing_code,
            #[cfg(desktop)]
            devices::remove_device,
            window_lifecycle::finish_window_close,
            #[cfg(mobile)]
            pc_link::get_pc_link,
            #[cfg(mobile)]
            pc_link::set_pc_sync,
            #[cfg(mobile)]
            pc_link::pair_pc,
            #[cfg(mobile)]
            pc_link::set_pc_address,
            #[cfg(mobile)]
            pc_link::unpair_pc,
            #[cfg(mobile)]
            pc_link::check_pc,
            #[cfg(mobile)]
            pc_link::sync_pc,
            #[cfg(mobile)]
            pc_link::get_pc_conflict,
            #[cfg(mobile)]
            pc_link::resolve_pc_conflict,
            #[cfg(mobile)]
            pc_link::list_pc_library,
            #[cfg(mobile)]
            pc_link::cached_pc_library,
            #[cfg(mobile)]
            pc_link::pc_storage,
            #[cfg(mobile)]
            pc_link::clear_pc_covers,
            #[cfg(mobile)]
            pc_link::open_pc_book,
            #[cfg(mobile)]
            pc_link::keep_pc_book,
            #[cfg(mobile)]
            pc_link::remove_pc_book,
            #[cfg(mobile)]
            pc_link::change_pc_books,
            #[cfg(mobile)]
            pc_link::rename_pc_group,
            #[cfg(mobile)]
            pc_link::list_pc_dictionaries,
            #[cfg(mobile)]
            pc_link::copy_pc_dictionary,
            #[cfg(mobile)]
            pc_link::list_pc_fonts,
            #[cfg(mobile)]
            pc_link::copy_pc_font,
            #[cfg(mobile)]
            android::leave_app,
            #[cfg(mobile)]
            android::window_insets,
            #[cfg(mobile)]
            android::show_system_bars,
            #[cfg(mobile)]
            android::system_bar_icons,
            #[cfg(mobile)]
            android::book_selection,
            #[cfg(mobile)]
            android::move_press,
            #[cfg(mobile)]
            android::copy_text,
            #[cfg(mobile)]
            android::allow_ankidroid,
            #[cfg(mobile)]
            android::open_ankidroid_store,
            backup::get_backup_settings,
            backup::save_backup_settings,
            backup::export_backup,
            backup::open_backup_file,
            backup::open_snapshot,
            backup::restore_backup,
            backup::list_snapshots,
            backup::create_snapshot,
            backup::delete_snapshot,
            backup::copies::get_backup_status,
            backup::copies::choose_backup_folder,
            backup::copies::remove_backup_folder,
            dictionary::store::list_dictionaries,
            dictionary::starter::get_starter_dictionaries,
            dictionary::starter::download_starter_dictionary,
            dictionary::starter::dismiss_starter_dictionaries,
            dictionary::starter::open_starter_information,
            dictionary::store::import_dictionaries,
            dictionary::store::lookup_terms,
            dictionary::store::lookup_kanji,
            dictionary::store::remove_dictionary,
            dictionary::store::remove_dictionaries,
            dictionary::store::move_dictionary,
            dictionary::store::set_dictionary_language,
            dictionary::store::get_dictionary_store_size
        ])
        .run(tauri::generate_context!())
        .expect("error while running Komori");
}

/// Opens the stores, the window and the background services. A failure here is reported by
/// `report_setup_failure` rather than returned to Tauri, whose setup panic a release build
/// (no console) shows nowhere.
fn set_up(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let catalog = library::initialize_catalog(app.handle())?;
    #[cfg(desktop)]
    startup::use_identifier(&app.config().identifier);
    // A book opened from a folder starts Komori in the Reader, shown even when it would
    // start in the tray.
    #[cfg(desktop)]
    let opened_book = {
        app.manage(opened_files::OpenedFiles::default());
        let args: Vec<_> = std::env::args_os().collect();
        let cwd = std::env::current_dir().unwrap_or_default();
        opened_files::register_launch(app.handle(), &args, &cwd)
    };
    #[cfg_attr(not(windows), allow(unused_variables))]
    #[cfg(desktop)]
    let window = window_size::create_main_window(app.handle(), &catalog.database, opened_book)?;
    // The phone has one full-screen window; the system decides its size.
    #[cfg(mobile)]
    let window = tauri::WebviewWindowBuilder::from_config(
        app.handle(),
        app.config()
            .app
            .windows
            .first()
            .ok_or("Komori has no main window configuration")?,
    )
    .and_then(|builder| {
        let dev_url = protocol_security::dev_url(app.handle());
        builder
            .on_navigation(move |url| protocol_security::allows_navigation(url, dev_url.as_ref()))
            .build()
    })
    .map_err(|error| format!("Komori window could not be created: {error}"))?;
    // A dictionary copy cut short when Android ended Komori leaves its pack behind.
    #[cfg(mobile)]
    if let Ok(cache) = app.path().app_cache_dir() {
        pc_listing::remove_dictionary_packs(&cache);
        // An update's APK is spent once Komori starts again, updated or not.
        updates::remove_downloads(&cache);
    }
    // So does a PC book's download, in the cache or in the kept books.
    #[cfg(mobile)]
    for root in [app.path().app_cache_dir(), app.path().app_data_dir()]
        .into_iter()
        .flatten()
    {
        pc_listing::remove_partial_books(&root.join(pc_link::PC_BOOKS));
    }
    app.manage(library_drop::LibraryDropState::default());
    library_drop::install(&window);
    // A renderer that ends shows Komori again, not WebView2's error page.
    #[cfg(windows)]
    renderer_recovery::install(&window);
    window_lifecycle::install(app.handle(), &catalog.database);
    app_icon::apply(
        app.handle(),
        app_icon::saved(&catalog.database).as_deref(),
        false,
    );
    #[cfg(windows)]
    event_target::forward_close_to(&window);
    // Logoff and shutdown save like a close.
    #[cfg(windows)]
    {
        let handle = app.handle().clone();
        session_end::watch(&window, move |ending| {
            window_lifecycle::session_ending(&handle, ending)
        });
    }
    #[cfg(windows)]
    alt_menu::guard(&window);
    // Books from before the current cover resolver get their covers in the background,
    // the Library refreshing as they arrive; then libraries from before thumbnails get
    // theirs, and a card that needs a cover sooner builds its own on request.
    let database = catalog.database.clone();
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        if let Err(error) = library::backfill_covers_at(&database, Some(&handle)) {
            eprintln!("Komori covers could not be backfilled: {error}");
        }
        if let Err(error) = covers::build_missing_thumbnails(&database) {
            eprintln!("Komori cover thumbnails could not be built: {error}");
        }
    });
    // Books from before Komori read languages, series, and text counts get them once,
    // and the Library refreshes as they arrive.
    let database = catalog.database.clone();
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        if let Err(error) = book_details::build_missing(&database, Some(&handle)) {
            eprintln!("Komori book details could not be read: {error}");
        }
    });
    // Automatic snapshots, when they are on, from shortly after startup.
    backup::start_automatic(catalog.database.clone());
    // Discord runs on the PC only; the phone has no Discord app to tell.
    #[cfg(desktop)]
    app.manage(discord_presence::start(catalog.database.clone()));
    #[cfg(desktop)]
    let catalog_database = catalog.database.clone();
    app.manage(catalog);
    app.manage(backup::BackupState::default());
    let fonts = reader_fonts::initialize(app.handle())?;
    #[cfg(desktop)]
    let font_folders = fonts.folders();
    app.manage(fonts);
    let dictionaries = dictionary::store::initialize_store(app.handle())?;
    // Paired phones reach the Library, dictionaries and Reader fonts through the PC's own server.
    #[cfg(desktop)]
    app.manage(devices::start(
        catalog_database,
        dictionaries.database().to_owned(),
        font_folders,
        app.handle().clone(),
    ));
    app.manage(dictionaries);
    app.manage(dictionary::starter::initialize(app.handle())?);
    Ok(())
}

/// The text a start-up failure is shown with: the known refusals in words, anything else as it
/// came.
fn setup_failure_text(error: &str) -> String {
    match error {
        failure::LIBRARY_NEWER => "Your library was saved by a newer version of Komori. Install that version to open it."
            .into(),
        failure::DICTIONARY_NEWER => "Your dictionaries were saved by a newer version of Komori. Install that version to open them."
            .into(),
        other => format!("Komori could not start: {other}"),
    }
}

/// Shows why Komori cannot start in a native message box, then exits.
fn report_setup_failure(error: &str) -> ! {
    let text = setup_failure_text(error);
    eprintln!("{text}");
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (text, caption) = (wide(&text), wide("Komori"));
        // SAFETY: both strings are NUL-terminated UTF-16 that outlive the call; no owner window.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                caption.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    std::process::exit(1);
}

#[cfg(test)]
mod setup_failure_tests {
    #[test]
    fn a_start_up_failure_names_the_problem() {
        assert!(super::setup_failure_text(crate::failure::LIBRARY_NEWER)
            .starts_with("Your library was saved by a newer version of Komori."));
        assert!(super::setup_failure_text(crate::failure::DICTIONARY_NEWER)
            .starts_with("Your dictionaries were saved by a newer version of Komori."));
        assert_eq!(
            super::setup_failure_text("Could not read download status."),
            "Komori could not start: Could not read download status."
        );
    }
}
