# Privacy

Komori is a local application. It has no account, no telemetry, no analytics, no crash reporting. Your books, reading history, notes and dictionaries stay on your computer.

## What is stored, and where

Komori keeps its data in `%APPDATA%\app.komori.reader`:

| Location               | Contents                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `library.sqlite3`      | The Library catalog (references to your EPUB files, metadata, covers and thumbnails), preferences, reading positions, reading sessions and statistics, bookmarks, notes and highlights, and the Reader background image. |
| `dictionaries.sqlite3` | Imported dictionary entries. The ZIP archives you import are not kept or changed.                                                                                                                                        |
| `backups\`             | Automatic and manual snapshots (`.komoribackup`) of Komori's own data, if backups are on.                                                                                                                                |
| `reader-fonts\`        | Downloaded and imported Reader fonts, with their licenses.                                                                                                                                                               |
| `starter-dictionaries` | A small journal and temporary staging files for starter dictionary downloads.                                                                                                                                            |
| `app-icons\`           | The app icon chosen in Settings, as an icon file that Komori's shortcuts show.                                                                                                                                           |

The embedded browser engine (WebView2) keeps its own cache in `%LOCALAPPDATA%\app.komori.reader\EBWebView`.

On Android the same files are in Komori's private app storage, which other apps cannot read. Books stay where they are on the phone: Komori keeps Android's read permission for each EPUB you pick, and gives it back when the book leaves the Library. A dictionary ZIP you pick is read once to import it; Komori keeps no permission for it.

When **Launch at startup** is on, Komori adds a `Komori` value under `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run` (a test copy of Komori with its own app identifier names its value `Komori (<identifier>)`); turning it off, or uninstalling Komori, removes it. The installer also registers, for the current user, Komori in Explorer's Open with for EPUBs (`Software\Classes\Komori.EPUB` and its value under `.epub\OpenWithProgids`) and Explorer's EPUB thumbnail handler (a class under `Software\Classes\CLSID` and `.epub\ShellEx`), which reads each EPUB's cover inside Explorer to show it; uninstalling removes them, while Windows's own thumbnail cache may keep covers it has shown.

When you choose an app icon other than the default, Komori points its own shortcuts (the Start menu entry, Desktop shortcuts and taskbar pins that start this copy of Komori) at that icon, since the Windows taskbar shows a shortcut's icon; choosing the default points them back at Komori itself. Shortcuts you gave another icon are left as they are.

Komori never moves, copies or rewrites your EPUB files or dictionary archives: it reads them read-only. Exported backups are written only to the file you choose. Komori writes no log files.

## Network use

Komori contacts the network only for these features:

- **Starter dictionaries.** Settings > Dictionary can download a few curated open dictionaries over HTTPS from GitHub release assets, from Hugging Face (Wiktionary dictionaries, for every lookup language) and from the frequency list publisher's download endpoint. Downloads from GitHub are checked against pinned SHA-256 digests.
- **Reader fonts.** The font manager downloads curated Google Fonts families over HTTPS from Google's font repository on GitHub, pinned to a fixed commit and checked against pinned hashes. Zen Old Mincho, Klee One and Noto Sans JP, SC and KR come with the installer, so the default fonts need no download; when the computer has no Yu Mincho and it is the chosen Japanese font, the Reader shows the included Zen Old Mincho instead. Nothing is downloaded without your action.
- **Updates.** When **Check for updates automatically** is on (Settings > General), Komori asks the project's GitHub releases for the latest version a few seconds after it starts; the button beside it checks on demand. An update is downloaded only when you choose **Install and restart**, and its signature is verified before the installer runs.
- **Word audio.** When you press Voice, or add a card whose fields use Word audio, Komori asks the word audio sources in Settings > Dictionary for a recording of the word, in order: JapanesePod101 and Wikimedia Commons by default, and any URL you add. The request carries the word and its reading; Wikimedia Commons receives only the word and the lookup language. Recordings are kept in memory only while Komori runs.
- **Anki.** When you use Anki features, Komori talks to AnkiConnect on your own computer (`127.0.0.1`) only.
- **Discord status.** Off by default. When you turn it on in Settings > Discord, Komori tells the Discord app on your computer, through its local pipe, the open book's title, book and chapter progress and reading speed (each can be hidden), while a book is open in the shown window. In the tray, anywhere else in Komori, or after 60 minutes without reading, Komori clears the status and Discord shows nothing of it. Discord then shows this on your profile to the people who can see your activity. Komori itself sends nothing over the network for it: Discord loads the Komori icon shown with the status from GitHub, and the icon links to Komori's website.
- **Wikipedia.** Only when you choose Wikipedia in the Reader's text menu, Komori asks Wikipedia over HTTPS for the page the selected text names: it sends that text (up to 120 characters) to the Wikipedia of the book's language, or of the interface language when the book has none. The answer is shown and not kept.
- **Phones.** Off by default. When **Allow phones to connect** is on (Settings > Devices on the PC), the PC accepts phones paired with its pairing code on the local network, on the port shown there, over HTTPS with the PC's own certificate. A paired phone can fetch the Library list, book files and covers, copies of the dictionaries, and its positions, bookmarks, notes, statistics and settings, and sends its own back; nothing goes beyond the local network. Turning it off, or removing a phone, stops that.
- **Links.** Dictionary links and source or license links open in your default web browser; Komori does not fetch them itself.

On Android, starter dictionaries, word audio and update checks (Settings > About; an update APK is downloaded only when you choose Install, and its signature is verified) make the same requests, and a paired phone talks to its PC as above. Reader font downloads, Wikipedia and Discord status are not on the phone, and Anki cards go to AnkiDroid on the phone through Android, not over the network.

Those requests carry no identifier and no information about your library or reading, apart from the text you send to Wikipedia yourself. EPUB content is rendered offline, with scripts disabled and no access to remote resources.

## Removing your data

The uninstaller offers to delete the application data. Leave it unticked to keep your library for a reinstall; tick it to remove `%APPDATA%\app.komori.reader` and `%LOCALAPPDATA%\app.komori.reader`. Your EPUB files and dictionary archives are not affected.
