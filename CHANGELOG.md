# Changelog

All notable changes to Komori are listed here. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

- Animations for turning pages, opening and closing books, switching screens, scrolling, the lookup popup, the Library, Statistics and themes, on the PC. Settings > General > Animations switches each on or off and sets how long they take. They start on or off as Windows' own animation effects are.
- Pages can be dragged with the mouse, from beside the text or from a picture, while animations are on.
- Statistics opens at once with what it showed last, in place of loading on every visit.

## 2.10.2

- Books that list their illustrator before their author show the author. Books already in your library are corrected the next time Komori starts, as are authors you changed in the files themselves.

## 2.10.1

- The Reader's Images list leaves out small and repeated images. Choose All images above the list to see them; your choice is saved.
- Books that opened with blank pages show their text, and Next page no longer stops at some chapters.
- A damaged chapter shows the text that can still be read.
- Title pictures with a background of their own are no longer cut off.
- A book added while it is still downloading gets its cover once the file is complete. Komori also looks once more for the covers of books without one.
- Comics and picture books that use images as their pages open.
- When a book offers a replacement for a file Komori cannot show, Komori shows the replacement.
- Pages with a fixed size no longer show what lies outside them.
- When a book repeats a chapter, links lead to its first copy, and your place stays in the copy you are reading.

## 2.10.0

- Komori now reads and draws books with its own engine, on the PC and on the phone, in place of EPUB.js. Your places, bookmarks and notes stay where they were.
- Books open faster in every view, and Continuous uses less memory.
- With two pages side by side, some books no longer skip the last page of a chapter.
- Covers that some books stretched sideways keep their proportions.
- The Reader's Images list draws a book's own drawings as the book does. Shapes without a fill are no longer black.
- On the phone, a long press selects the word under your finger, also when you press the far half of its last character.
- On the phone, swipes turn the page in VN view too.

## 2.9.2

- The Discord status shows Komori's new logo.

## 2.9.1

- A large first letter that opens a chapter, as in Pride and Prejudice, stands level with its lines at any line height, and no longer pushes the next paragraph aside.

## 2.9.0

- Komori has a new logo, a pixel-art spellbook, and sixteen new app icons. An icon you chose stays chosen, in its new drawing.
- A new installation starts with a short setup: the language and theme, dictionary lookup with starter dictionaries, and your book folders. Every step can be skipped. The first book then shows once how to look a word up.
- Each book can have its own lookup language, in the Reader's Appearance settings under This Book.
- Near the end of a book, Komori asks whether you finished it. If you say no, it does not ask again until you mark the book unread.
- Statistics has a Reading Over Time chart of time, characters, words or speed. Today is compared with yesterday by the same time, and this month with the same days of the last one.
- On the PC, the top bar searches the settings while you are in Settings.
- Settings shows the last automatic backup and any problem with it. On Windows, each snapshot can also be copied to a second folder.
- Time away from the Reader only pauses the reading session. It no longer ends or resets it, so the counts are still there when you come back. A session ends at midnight.
- In vertical Japanese text, dashes, ellipses and side-by-side marks stay on the line's centre whatever font is chosen.
- On the phone, the Reader's progress slider takes the Reader theme's colours.
- A long chapter title no longer cuts off the Reader's search results.

## 2.8.2

- On the phone, the Reader's Contents, Appearance, Images, Search, Bookmarks and Notes sheets and its confirmations take the Reader theme's colours, as the PC's sidebar does.

## 2.8.1

- The Reader's sidebar, confirmations such as removals, right-click menus, the colour picker, the Fonts dialog, tooltips and dropdowns all take the Reader theme's colours, with no part of the app theme left. Filled buttons there, such as Save current place, are a soft tint instead of a bright fill.
- Text in the Wikipedia card can be selected and copied, and its words can be looked up like the book's, in a lookup popup over the card.
- Right-clicking selected text no longer highlights the first button of the row.
- The inflection notes, such as -te · progressive, and a common word's stars sit centred beside the headword whatever the popup font.
- On the phone, the Fonts dialog's tabs fit the screen.

## 2.8.0

- On the phone, Settings > Sync lists the Reader fonts the PC reads with, and Copy brings one to the phone and uses it where the PC does. This needs the PC on 2.8.0 too.
- Tapping the PC's status in the phone's Library opens Settings > Sync, and the Address and Port fields there are the same width.
- The Reader's sidebar and its notices, such as a font changed for a book's language or Press Escape again, take the Reader theme's colours, and the way back to where you were reading is a floating bar above the page.
- Child popups can open up to 20 levels deep.
- The app icon you choose now shows on the Windows 11 taskbar, through Komori's Start menu, Desktop and pinned shortcuts.
- If the page inside Komori's window crashes, Komori reloads it instead of showing an error page.
- Looking up a single kana such as き is about three times faster with many dictionaries installed.
- Every interface language reads more naturally: headings are in title case in languages with capital letters, and reading times use each language's own units.

## 2.7.1

- Changing the Reader's font or its weight while a book is open no longer makes Komori use gigabytes of memory until the book is closed: each font file is loaded once and every section of the book shares it, on the PC and on the phone.

## 2.7.0

- Open an EPUB from File Explorer with Open with > Komori. It opens in the Reader without being added to the Library. Explorer also shows EPUB covers as thumbnails.
- Book's formatting, in the Reader's Typography settings, leaves fonts, spacing, indentation and alignment to each book.
- Right-clicking in the Reader shows a row of icons just above the pointer: on selected text Look up, Find in book, Copy, Add note, Highlight and Wikipedia; on a saved passage Open in notes and Delete; on an image Copy and Save.
- Wikipedia shows the page a selection names, with its introduction, in the lookup popup's colours.
- Every colour follows the theme: progress bars, finished books, the character explorer, warnings, Remove and Delete use the theme's accent instead of fixed green, gold, violet and red, and Statistics' chart colours are made from the accent.
- In a custom theme, Background colours the page and Surface colours cards and panels; light or dark follows Background. Custom themes made in earlier versions keep their colours.
- With the Lapis note type, every field starts at Lapis's default, and a changed field has a button that puts its default back. Settings > Anki saves each change by itself, and an interrupted request can be forgotten.
- Many more word forms are found in French, Spanish, Portuguese, Italian, Dutch, Russian, Greek, Arabic, Turkish, Hindi and Korean, and a hyphenated word is looked up whole from any of its parts.
- Pressing Shift again over the word the popup already shows no longer looks it up again.
- The character explorer counts each paragraph's kanji in its own language, so a Chinese afterword in a Japanese book counts as Chinese, and Chinese characters are drawn in a serif.
- A reading session ends when the window is hidden, minimized or sent to the tray, and a new one starts when it comes back. Statistics moves on to the new day at midnight and keeps its range and script choices.
- Long books open and jump faster: in a 600-section book, a Contents jump right after opening takes about a second instead of eight to ten.
- Deleting a note, highlight, bookmark or Reader theme asks first.
- On the phone, unpairing and pairing again keeps notes, bookmarks and places, sheets rise above the keyboard, and Back closes the last dialog or sheet opened. With the PC on 2.7.0 too, sync merges a note or bookmark changed on both sides and sends only the reading sessions that changed.
- Backups keep each note's and bookmark's identity, and the Library shows a restored catalog at once.
- Discord's activity clears after 60 minutes without reading instead of 20.
- Many smaller fixes from a full review of the app, including safer handling of damaged books and dictionaries, saving at logoff and shutdown, and stricter limits on what the window can load.

## 2.6.0

- Statistics can show one month or a custom range of days. Choose Month to pick any month since you started reading, or Custom range to choose the first and last days. Each is compared with the month or the days just before it.
- The Daily activity calendar follows the range's month, so the page has one date to set.
- A day in the Daily activity calendar is chosen with a click or the arrow keys; resting the pointer on one no longer changes it.
- On the phone, Continue reading is a row of covers you scroll sideways, like the Library's other groups.

## 2.5.0

- Thirteen more interface languages: Dutch, Polish, Swedish, Norwegian, Danish, Finnish, Greek, Turkish, Arabic, Hindi, Thai, Vietnamese and Indonesian. In Arabic the whole layout reads right to left.
- Look words up in the same thirteen languages, with free Wiktionary dictionaries to download for each. Inflected words are found under their dictionary form: Turkish and Finnish suffixes, Arabic prefixes and suffixes, Greek past tenses, Polish, Dutch, Hindi, Indonesian and Nordic word forms. Arabic words are found as books write them, without short vowels, and Greek and Vietnamese words in either accent or tone-mark placement (hòa, hoà), and older Turkish spellings with a circumflex (daimî, kâğıt) are found as books write them.
- Statistics lists the books you finished in the range as covers. Choosing one shows its time, sessions, amount read, speed, days read and the day you finished it, which you can change from a calendar.
- Mark as completed asks the day you finished, today by default, and a book marked completed stays completed when you read it again.
- Resting the pointer on the Reader's upper or lower pill shows this session's and this book's statistics and how long the rest of the book will take. On the PC, the upper pill also has the play/stop button, as on the phone.
- When you stop reading for longer than Stop counting after, the pill now shows that counting stopped, and reading on or the play button starts it again. The idle time is left out.
- Thai words are looked up from their first letter when you point at or tap a vowel sign above it, and a Korean noun with a particle shows the noun first.
- The Edit dialog is wider, fitting long titles.

## 2.4.0

- Double-click a series or author group's name, in the Library or on the group's own page, to rename it. Each book keeps its volume number, and a name that is already in use joins that group.
- On the phone, double-tap the title of a group's page to rename it. Renaming books that are on the PC needs the PC on 2.4.0 too.
- The phone has one Remove button. By default it removes the books from the phone and they stay on the PC; a switch in its confirmation also removes them from the Library.
- The Discord activity's image opens the Komori website.

## 2.3.2

- Automatic series group many more books from their titles and file names. Komori now reads more ways of numbering a volume:
  - Roman numerals inside Japanese titles (`キノの旅XIV`), numeral signs (`Ⅳ`), circled numbers (`①`) and kanji volumes (`四巻`);
  - `〔上〕` and ` 下` halves;
  - a spin-off's own subtitle after its number;
  - file names starting with `【小説9巻】`, `【2】` or `09`.
- A first volume without a number joins its series, also when only one other volume exists (`Title` and `Title２`).
- Side stories and extras whose titles start with a series' name join that series without a volume number. A spin-off with its own numbered volumes keeps its own group.
- Books that were wrongly grouped under `小説`, `The` or a file name's abbreviation now group under their real series.

## 2.3.1

- The phone records reading statistics again. Since 2.3.0 it counted no reading time.
- Sync between the phone and the PC no longer loses things: the phone's place in a book always reaches the PC, bookmarks and notes the other side could not keep are no longer deleted on the next sync, a note edited on both sides is kept once as two notes instead of being copied again, and a bookmark or note changed during a sync waits for the next one. Update Komori on the PC and the phone together.
- Continue reading is the Library's first group, with See all and a page of its own like any group.
- Group headings in the Library show how much of their characters or words has been read.
- The image viewer enlarges a small picture no more than three times.
- Each preset theme draws the logo in its own accent color.

## 2.3.0

- Start in tray (Settings > General) opens Komori in the tray, its window shown from the tray icon.
- The Discord status shows only while you read a book, and clears after 20 minutes without reading, so a break does not clear it, or while Komori is in the tray. It no longer shows the Library, Dictionary, Statistics or Settings.
- On the phone, books from the PC can be marked as completed or unread and removed from the PC's Library, as the phone's own books can. Removing never deletes the EPUB on the PC. The PC needs Komori 2.3.0 for these. Mark as unread is available for the phone's own books too.
- Scrolling down the phone's Library hides the navigation bar, and scrolling up brings it back. The search stays at the top while you scroll.
- The phone's Sync settings show empty Address and Pairing code boxes as empty, and a long label no longer squeezes the pairing code to one character.

## 2.2.1

- With Tap to turn pages off, swiping still turns pages and chapters on the phone. The setting, formerly Tap or swipe to turn pages, is now about taps only.
- The phone's Images sheet shows its pictures in a fraction of a second instead of many seconds, and at once when scrolled back to or opened again.
- E-readers' page buttons and page turners turn pages on the phone as soon as the book opens, without touching the screen first.
- On tablets and e-readers, the Library shows more covers to a row as the screen allows, and sheets keep a readable width in the middle of the screen.

## 2.2.0

- The phone updates itself: Settings > About checks for a new release and installs it, and can check automatically. The phone's About page also shows the version, its release date and a link to the project on GitHub.
- The phone can keep book folders as the PC does: add one in Settings > Library, and new EPUBs in it (subfolders too) join the Library each time you open it. Android lets apps take folders inside Download or the phone's storage, not Download or the storage itself. Automatic series is now in Settings > Library on the phone.
- Long pressing a saved note or highlight on the phone offers Edit note, which opens that note instead of adding another.
- Links in a book's own contents page go to their chapter in the chapter-at-a-time and VN views.
- Chapter swipe threshold sets how many swipes at a chapter's edge turn the chapter on the phone, as Chapter wheel threshold does for the wheel on the PC.
- Pressing a setting's name no longer opens its dropdown, and the phone no longer flashes a blue box over tapped controls.
- Swiping along Continue reading no longer starts a sync.
- The phone's Library opens at once: it lists your books when the app starts and after a sync or an import, and on returning from a book reads only that book again.
- The Reader's Images sheet on the phone loads its pictures as soon as it opens.
- A blurred background image keeps its size and framing instead of growing.
- The installer and Windows name Komori as the publisher.

## 2.1.0

- Komori now runs on Android phones (Android 10 and later, 64-bit): install `Komori_2.1.0_android-arm64.apk` from the release. The phone has the Library, Reader, lookup popup, Dictionary, Statistics and Settings, made for touch: tap a word to look it up, long press to select text or books, tap or swipe to turn pages, and add looked-up words to AnkiDroid.
- Connect the phone to Komori on your PC: turn on Allow phones to connect in Settings > Integrations > Devices and enter the PC's code in the phone's Settings > Sync. The phone then lists the PC's books with its own, opens them without copying files by hand, can copy the PC's dictionaries, and keeps reading positions, bookmarks, notes and reading statistics in step both ways. Phones connect only over your own network, and the code cannot be guessed from it.
- Lookup entries are more compact: the pitch accent is drawn on the reading, every frequency and dictionary tag is shown, and the stars sit by the headword.
- A lookup says when no dictionary for the book's language is imported.
- Web links in books and dictionaries open in the browser.
- One broken chapter no longer makes a whole book unopenable, and one unreadable dictionary entry no longer fails the whole lookup.
- Backups no longer include the AnkiConnect key, and a dictionary's title can no longer put script into Anki cards.
- The installer shows Komori's icon instead of a generic one.

## 2.0.0

- Dictionary lookup now works in English, Spanish, French, Portuguese, Italian, German, Russian, Korean and Chinese, besides Japanese. Each language has its own dictionaries, inflection rules, word audio and Anki deck. Choose the lookup language in Settings > Dictionary.
- Lookups show IPA pronunciations and read real dictionaries' word classes and form entries. Korean nouns are found under their particles, and Portuguese contractions are split.
- Edit… in a book's menu or for the selected books changes titles and authors in Komori only; the EPUB is never changed. With several books, typing the first title retitles the others the same way, each with its own volume number, so only what is wrong needs fixing. Use the original switches back.
- The Library sorts by author and groups by author.
- Messy book folders import cleanly: long paths, release-style file names, volume words before a year, store and label tags, and katakana-reading file names. File names lead automatic series, and turning automatic series off leaves only the series set by hand.
- A book with only a picture on its first page gets that picture as its cover, and large covers are shrunk instead of dropped. Japanese books declared as Chinese read as Japanese.
- An import can be stopped between books, and its notices closed.
- Each script in a book reads in one font, and a font that a Chinese, Japanese or Korean book can't show is replaced.
- The Library's search and Add books are on every page's top bar; using them elsewhere opens the Library.
- A dialog no longer closes when a text selection started inside it ends outside.
- Settings save even when no starter dictionaries are chosen.

## 1.7.2

- Series from titles keeps a title's own brackets and marks in the series name, such as IS＜インフィニット・ストラトス＞, 運命に愛されてごめんなさい。<…> and ギブあっぷ！, instead of cutting the closing ＞ or the ！.
- Series from titles now groups （上） and （下） volumes, such as 優等生がアダルトグッズを買いに来た（上）/（下）, and a volume whose title only adds a subtitle, such as たかがアイドル！～されど、やっぱり顔はいい～01 with たかがアイドル！02. A spin-off that repeats a volume number the series already has stays on its own.
- In Settings, row buttons now match the height of the fields above them and line up in one column, so Delete and Delete all are the same size.
- Settings steppers no longer cut their number or wrap their unit in any language. Jump limit's hint now says it counts characters or words, and Stop counting after reads "5 min".

## 1.7.1

- Dictionary lookups show the word's dictionary form first when the other match is an entry no frequency list knows, such as a conjugated form listed on its own, a Pixiv tag or an album title. 書いた now leads with 書く, 寝ろ with 寝る and 見て with 見る; the other entry follows right after. Entries with a frequency rank of their own, such as 高さ, stay first.

## 1.7.0

- The interface is now also in French, Italian, Spanish, German, Russian and Traditional Chinese. Choose one in Settings > General > Application language; the tray menu, file dialogs, the backup file name and the Discord status follow it.
- Series from titles is on by default. A choice already saved in Settings > General stays as it is.
- Settings shows Discord's own logo in the Discord section.

## 1.6.0

- A group's own page keeps a sort of its own, saved apart from the Library's, so each can have its preferred order. Grouped, the Library's sort orders the groups and each carousel shows its books in the group page's order.
- Books in a group follow the chosen sort and its direction, even when their series numbers were set by hand in separate batches.
- A custom Reader theme is deleted by right-clicking its swatch, or with Shift+F10 or the menu key on it, and choosing Delete theme.
- The custom theme editor's name row lines up with its color rows.
- Covers drawn as SVG images show at their own size in the Images panel and the image viewer instead of stretched, and tiny spacer images no longer show as blank tiles.

## 1.5.0

- Series from titles in Settings > General, off by default, puts numbered volumes that share a title, such as `Title 01` and `Title 02`, in one series when the books name none. Series read from a book or set by hand come first.
- Groups follow the chosen sort and its direction: by name, by the latest book opened or added, by progress, or by the characters or words they hold. A series keeps its volumes in order, and books without a series or language stay last.
- Mark as completed, in a book's menu or for the selected books, moves their progress to the end.
- Continue reading stays while selecting books, so a book chosen there or below keeps its place.
- A book's series or language on its card opens every book of that series or language.
- Titles drop store, edition and bonus tags in brackets, such as 【電子版】, (Kindle版), 【BOOK☆WALKER限定 特典付き】, (角川文庫) or (Light Novel), in full- or half-width brackets, even mixed as in （電子版). A title's own bracketed words, such as （上）, stay. Titles already in the Library are cleaned once when Komori starts.

## 1.4.0

- An image opened from the Reader sidebar's Images panel shows behind the sidebar, which stays open over it, so another image can be chosen without closing the viewer. Images opened from the book still fill the window.
- A, G, Ctrl+B and N open Appearance, Images, Bookmarks and Notes and, pressed again, return to the contents. S shows the contents from any panel and, on the contents, hides or shows the sidebar.
- Page Down and Space turn a whole page forward, and Page Up and Shift+Space back, in every view. The Up and Down arrows read back and on, and Home and End go to the start of the chapter and to the next chapter.
- A search result marks its match for a few seconds and offers a way back to where you were. A floating sidebar moves aside when the match is under it.
- Bookmarks, notes, search results and images show their chapter instead of a section number.
- Page margin in the Reader's Appearance sets the space at the outer edges of the text, 40 px by default.
- VN view centers each group of lines in the reading area, and a click reads on.
- Appearance hides settings that would change nothing in the current view, such as Text orientation for horizontal text and Wheel step for turning pages.
- The book title, author and series on the Reader sidebar can be selected by dragging from anywhere around them. A right-click offers Copy, and selects the line under the pointer when nothing is selected.
- Selected text is marked strongly enough in the accent color to see on any background.
- Escape closes an open menu without also hiding the sidebar behind it.
- Right-clicking selected book text offers Look up.
- The lookup popup has a Reader theme that follows the page's colors, used by new installs. A short entry makes the popup shorter instead of leaving empty space.
- Holding Shift over punctuation no longer opens the popup.
- A lookup in kana lists the most frequent word first, so よむ shows 読む first.
- Popup entries show four tags and frequencies, then a count of the rest. Settings > Reader popup describes the chosen Popup style.
- Settings is on the top bar of every page.
- Adding a bookmark shows one notice instead of two.
- The Library summary counts the books shown, such as `3 of 9 books` while searching or filtering. Selection boxes show on any cover.
- Series… suggests the series the chosen books share, or the name their titles begin with.
- Statistics shows `<1m` for reading under a minute, and word counts only when the Library has books counted in words.

## 1.3.0

- Discord status can show the Komori page you are using outside the Reader: Browsing the library, Using the dictionary, Viewing statistics or Changing settings. It shows Idle after 5 minutes without using the page. Turn it off with Komori pages in Settings > Discord.
- The numbers and symbol rows that separate the parts of a chapter, such as a lone 7, ００１, －Ⅱ－ or ◇◆◇, are centered and slightly enlarged like chapter titles. A number in the text, such as a countdown or a reply number, keeps its place.
- Chapter titles are centered and enlarged in more books, including those whose contents point to an empty line before the title and those that start a chapter with its title as plain text.
- A title that a book indents with wide spaces is centered on its own text instead of sitting off center.
- The book title on the Reader sidebar can be selected and copied.
- While the rest of a long book is still loading, the Reader saves the place you are reading instead of one section earlier.

## 1.2.1

- In Continuous, Semi-continuous and VN view a book shows where you were reading in about a third of a second, and the rest of the book loads behind it. A book with 2,000 sections that took 40 seconds to open shows in under 2 seconds. Until the rest has loaded, jumps and layout changes wait for it, and Continuous view shows no scrollbar.
- Books open faster in every view, large illustrated books most of all: a 151 MB book shows its first page in a tenth of a second instead of more than a second. A downloaded Reader font no longer slows opening.
- The first book opened after Komori starts shows in its chosen font weight at once, instead of changing weight a moment later.
- Long books in Continuous view open and resize faster.
- Right-to-left books turn through every page, and a book that forces vertical text follows the chosen horizontal writing mode.
- Books whose contents page is empty or a placeholder list their chapters from the book's other table of contents.
- Images and styles that a book names with slightly wrong paths load.
- Fixed-layout books pair their pages into two-page spreads as the book places them, in either reading direction.
- Books with more than 1,000 sections open instead of hanging, and books with SVG pages open and show their drawings.
- In VN view, a chapter chosen from the contents opens at its start instead of at the end of the chapter before it.

## 1.2.0

- The lookup popup has a Popup style in Settings > Reader popup: Standard, or Dictionary, which shows only each headword with furigana right on its kanji and each dictionary's definitions under a small label with its name, numbered ①②③ when there is more than one.
- Settings > Reader popup > Lookup appearance has a Font for the popup's headwords, readings and definitions, Zen Old Mincho by default, chosen from the same fonts as the Reader.
- The Standard popup's headword, dictionary names, tags, frequencies, pitch lines and voice button are smaller, so the definitions lead. A wrapped pitch line no longer starts with a comma.
- A lookup marks its matched text the way a selection is marked, in the Selection color. Highlight colors saved passages only.
- Appearance, Images, Bookmarks, Notes and Search take the whole Reader sidebar, without the book card, tool tiles or progress card, until Back.
- Wide two-page spread images show whole in every Reader view instead of losing their edge or being pushed off their page.
- Settings rows use smaller controls, and a font picker is laid out like the other rows. In narrow windows a menu's arrow stays inside its field.

## 1.1.0

- Discord status: Settings > Discord can show the book you are reading in Discord, with its title, book progress, chapter progress and reading speed, each of which can be hidden. After 5 minutes without reading it shows Idle. The Komori icon in the status opens Komori's GitHub page. It is off by default.
- Reading speeds read as `Ch./h` and `Wo./h` (`Ca./h` and `Pa./h` in Portuguese).
- Statistics no longer shows the reading volume cards, which repeated the reading activity.

## 1.0.2

- Komori now includes Noto Sans JP, Noto Sans SC, Noto Sans KR, Zen Old Mincho and Klee One, ready without a download.
- New installs read Asian text in Noto Sans JP and Western text in Georgia. A saved Yu Mincho shows in the included Zen Old Mincho when Windows has no Yu Mincho.
- The Western and Asian font menus offer only fonts that can be used on this computer.
- The Fonts window shows Asian and Western fonts on separate tabs, with about twice as many Google Fonts to download.
- New installs look words up with a mouse click instead of mouse selection. A click in a visual-novel book reads on unless it looks a word up.
- Double pages no longer show a blank page beside a text page, or an image page beside a blank page instead of the text that follows it, a new chapter's included.
- Double pages show the cover and other single image pages in the middle of the spread, and image pages that a book places in a full-page frame are centered on their page.
- Turning between two pages from different parts of a book no longer briefly shows one page over the other.

## 1.0.1

- Double pages show consecutive image pages two to a spread, one image a page, instead of each beside a blank page. The cover stays alone.
- An image page no longer turns onto a blank page in single-page layout.
- The lookup popup's font size and line height can be set in Settings > Reader popup.
- New installs turn mouse-selection lookup on, with the middle button as the click trigger, and start the Reader's maximum width and height at the monitor's size.
- When Windows has no Yu Mincho, Komori downloads Noto Serif JP once and uses it for Japanese text.
- Reading speed is recorded for vertical books scrolled with a sideways or Shift wheel.
- The image viewer moves to the next or previous image with the mouse wheel.

## 1.0.0

First public release.

- Library of EPUBs read in place, with covers, progress, Continue reading, search, filters, sorting, series and language groups, book folders, Explorer drag and drop, and relinking of moved files.
- Reader with continuous, semi-continuous, paginated and visual-novel views, horizontal and vertical writing, detailed typography with curated and imported fonts, Reader themes and custom themes, background images, furigana hiding, image blur, bookmarks, notes, highlights, find in book, an image gallery and a configurable footer.
- Lookup popup with configurable triggers, deinflection, furigana readings, pitch accent, frequency, tags, kanji cards, nested lookups, and Voice with recorded word audio from JapanesePod101 or your own sources.
- Dictionary page, import of dictionary ZIP archives, ordering and removal, and starter downloads of curated open dictionaries.
- Reading statistics with automatic pause, an activity calendar with editable days, library overview and a character explorer.
- One-click Anki cards through AnkiConnect, with the bundled Lapis note type, configurable fields, tags, word audio and duplicate handling.
- Signed automatic updates that ask before installing and show what changed, and an uninstaller that offers to delete Komori's data.
- Automatic snapshots, backup export and import, application themes, sixteen app icons, launch at startup and minimize to tray.
- Interface in English, Japanese, Simplified Chinese, Korean and Brazilian Portuguese.
