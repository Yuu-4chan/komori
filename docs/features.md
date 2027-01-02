# Features

What each screen offers, in brief. `architecture.md` holds the complete behavior and
`design.md` the visual rules. Komori has its own design identity: the Library,
Dictionary and Statistics pages are the reference for new screens, in a clean,
native-feeling desktop style in the manner of macOS.

## Shell

A floating top bar (also the window's title bar, with the brand, the Library's search,
Settings and Add books, the same on every page; searching or adding books elsewhere opens the
Library to show it, except on Settings, where the field searches the settings) and a floating bottom dock (Dictionary, Library, Statistics) around one
scrolling page. Application pages switch with Ctrl+D/S/G from Library,
Dictionary, Settings and Statistics; Ctrl+B returns to the Library from the latter
three, while the Reader keeps it for bookmarks.

## Setup

A new installation opens in a short setup, on Windows and Android: the application language
(the system's own to begin with) and theme, whether words are looked up while reading, in which
language and with which starter dictionaries, and the book folders. Every choice is saved as it
is made and stays in Settings; Skip setup leaves at once. The first book then opened shows a
small hint once: how to look a word up and how to open the menu. It goes when closed or with
the first lookup.

## Android

Komori on an Android phone (Android 10 and later) has its own frame: page headers with the
brand and the gear to Settings, a floating dock (Dictionary, Library, Statistics) above the
gesture bar, and Back closing an open sheet before it leaves the page. Pages open at their top,
Back, the dock and the Reader's Back return to where a page was left, tapping the open page's dock item scrolls it to the top,
and the page keeps still under an open sheet, which a swipe down closes. The Library shows the
count of books, search, Add books (the system document picker, several EPUBs at once), the
books to continue and the books as a grid of covers or a list with progress and the
characters or words read, with Show (All, On this phone or On PC, each with its count, once paired with a PC), the PC's status filter, grouping (series, language, author, each
group a row that scrolls sideways under a heading with its count of books, opening the group's page, which gives what was read of its characters or words beside its books: `23 books · 29.7K / 1.8M Ch.`), sort and direction
in its view sheet; books stay where they are, and a moved or deleted one offers Relink and Remove.
A long press selects a book or a group's books, then taps select more, with Done and Select all
staying at the top as the page scrolls, and a bar of icons (each named for screen readers) offers Information for one book (its details, the series opening its page), Series…
(which also renames or removes a series), Edit…, Mark as completed, Mark as unread and
Remove, with Keep on this phone for the PC's books; Remove asks first, and takes a PC book's copy off
the phone unless Also remove from the Library is on (with no copy here, it removes the book from the PC's Library).
Double-tapping a series or author group page's title renames the group, the PC's books on the PC. The Reader is read by touch: in paginated and VN
views tap the sides to turn a page (in the book's page progression; Tap to turn pages turns this off, not swipes), tap the paragraph in VN
view to read on, swipe in paginated and VN views,
scroll in continuous views, where a tap anywhere shows the controls, optionally turn pages with
the volume keys, start or pause counting the reading session from the play button between the
clock and the session time in the top pill, and tap the middle, the clock or the footer for the controls: two rows of a pill between round
buttons, Back, the title and Search at the top, Appearance (the Reader themes with custom themes and New, the PC's Appearance rows but the
background image, Pages, Maximum text width, Reader max height and Wheel step, and a Touch card:
Tap a word to look it up, Tap to turn pages and Volume keys turn pages), the chapter and a bookmark toggle at the bottom. Either
pill opens Contents: Images, Bookmarks, Notes, the chapters and a position slider. These sheets and
the Reader's confirmations take the Reader theme's colors, as the PC's sidebar does. A footer
too wide for one line takes two. The status and navigation bars hide
while reading. With Tap a word to look it up on, a tap on a word looks it up in the PC's popup, below a word high on the
screen and above one low on it, tap a word in it for the next lookup, and Back closes the
deepest one. A long press selects text for Komori's toolbar (note, highlight, copy, look up,
search); on a highlight or note it offers Delete instead of Highlight. Reopening Komori after
Android ends it opens the last book where it was. Dictionary searches from the keyboard, its
sources a row of chips. Statistics is the PC page in two columns. Settings has General
(language, application theme, Restore last book), Library (book folders on the phone and Automatic series), Reader popup (appearance and scanning),
Dictionary (ZIPs imported from the phone, starter downloads, order, removal and word audio),
Anki, Statistics (recording, session start Auto, First character read or Manual, jump and
idle limits), Sync (pairing with a PC, its books, Keep on this phone, copying its dictionaries and Reader fonts, and what syncs) and About (version and Check for updates).

## Library

A Calibre-like Library of real covers and progress: Continue reading (books read past their start) as the first group under the toolbar, a row with See all and a page of its own like any group, its heading giving how much of its books is read, narrowed by search and filters;
grid/list, search (title, author, series and file name; a Latin or Greek letter typed without its accent also finds it accented, so Zoe finds Zoë, while Zoë finds only Zoë; other scripts are found as typed, so か does not find が and 우 does not find 운), status filters, Cards details, sort (Recently opened, Date added, Title, Author by name then title, Progress, Characters or Words) and direction, which order groups too; grouping by series,
language or first author (`A & B`, `A／B` and `A、B` group under A) as carousels whose headings give the group's books and its characters or words (`120K / 1.6M characters` once any of them is read, `1.6M characters` before; the Library spells the unit out, the phone's group pages keep `Ch.`), with See all pages, which keep a saved sort of their own (their carousels' books follow it too) and which a card's series or language chip opens too;
double-clicking a series or author group's name (on its heading or its page) renames it in place, Enter or leaving the field saving and Escape keeping the name, each book keeping its volume, a name another group has joining the two; Automatic series in Settings > General, on
by default, makes series in this order: what you set by hand, then numbered file names
(`Harry Potter 1.epub`, `Harry Potter 2.epub`, `09 Title.epub`, `【小説9巻】Title～…～第三部….epub` and `【2】Title - Author.epub`, ignoring a copy's `(1)`, notes such as `(2020)`, a checksum or the sites it was downloaded from, and the store tags titles drop, such as `【電子版限定特典付き】`, spelled as the books' titles spell the same words, taking the number after `Vol`, `Volume` or `第` before a later year, as in `Baccano! - Vol 13 - 2002`, and leaving to the titles file names that only spell a Japanese title's katakana reading or that a few files name apart from the series their titles name, such as `SUN_6.epub`),
then a book's own series, then numbered volumes sharing a title (`Title 01`, `Title 02`), full-width
or not, with Roman numerals and numeral signs anywhere beside Japanese text (`キノの旅XIV the Beautiful World`, `Title（Ⅳ）Subtitle`; after Latin words only closing the title or before `:`, `,` or `-`), circled numbers (`Title①`), kanji volumes (`四巻`, `一〇巻`), （上）/〔下〕/` 中` parts and volumes whose title adds a subtitle
(`Title～Subtitle～01`), or a spin-off named by the subtitle after its number (`Title２　Subtitle`, though not an edition note such as `11 特装版【…】`), keeping a title's own ＜＞ and ！？ in the series name; a lone numbered volume pairs with the book whose whole title is its name (`Title` and `Title２`), a book titled the series' name is its volume 1 when the series has none, and other books whose titles start with a series' name and a space, subtitle mark or bracket (after Latin letters, `:`, `,`, `-` or ` (`) join it as side stories without a volume (`Title　Side Story`, `Title: Short Stories`) unless a number follows, as numbered spin-offs keep their own series; books ending in the same `「Name」シリーズ` share it; and off leaves only series set by hand; Stop on the adding notice ends an import between two books, keeping those already added; Mark as completed from a card's menu or the selection, asking the day they were finished (today by default; the book stays completed while read on, until Mark as unread); per-card selection boxes
(Continue reading stays while selecting) with bulk removal,
relink and import with native progress. Drop EPUB files from Windows Explorer anywhere
on the Library to add them; a drag overlay shows the accepted file type or a busy
operation, and imports report progress and per-file outcomes. Links or text dropped anywhere but a text field do nothing. A book shows the author it labels as one, not an illustrator it lists first. Authors show in full, wrapping long names.
Titles drop store, edition and bonus tags in brackets, such as 【電子版】, (Kindle版), (HJ文庫), (学研ムック), [雑誌], 【単行本版特典ペーパー付き】 or
(Light Novel), in full- or half-width brackets (even mixed, as in （電子版)), keeping a title's own
bracketed words such as （上）. Edit… in a card's menu or the selection opens a wide dialog, fitting long titles, that shows books under a title and author of your own, kept
through title cleaning, relink, backups and restores and used by search, sort, groups, series, the
Reader, statistics, Anki and Discord; Use the original returns to the book's own, and the EPUB is
never changed. With several books, typing the first title retitles the rest the same way, each with
its own volume number (its series number, else the number its title or file name ends in, else its
place), written as the first title writes it (`Vol. 01`, `０３`); a title changed by hand stops
following, and one Author field sets every book's author.
Words take the place of characters for western books everywhere (sort, summary, cards,
Statistics). Book folders and the card size are in Settings > General; removing a folder
forgets the books it met that are no longer in the Library, so adding it again brings them
back. The search stays in the top bar even in an empty Library.

## Reader

- **Open with.** On Windows, an EPUB opened with Komori from a folder (Open with, or a
  double-click when Komori is the chosen app) opens in the Reader at its start, in the running
  window if there is one. It is not added to the Library and nothing about it is kept: no
  place, bookmarks, notes, reading time or last book.
- **Explorer thumbnails.** On Windows, folders show each EPUB's cover as its thumbnail, the
  cover the Library shows, whichever app opens EPUBs; another app's thumbnails come back
  when Komori is uninstalled.
- **Near the end.** Within a book's last page or so (500 characters or 250 words left), a notice
  asks whether it is finished. Mark as completed marks it; closing the notice keeps the answer
  with the book until it is marked unread. Nothing is asked about a book already marked
  completed or one opened from a folder.
- **Sidebar.** Round Back, Appearance and Pin buttons; the book's card (cover, title,
  author, series when it has one), whose title can be selected and copied; floating tiles for Images, Bookmarks, Notes and Search
  under it; the chapters under a `Chapters` label as a scrolling timeline (read, current, unread) with each entry's
  start; at the bottom, the current chapter with its read percentage and the book's
  `Ch.` (or `Wo.`) position with a progress bar. Pinned or floating, it is the same
  vertically centered card no taller than 960px. Appearance, Images, Bookmarks, Notes
  and Search take the whole card under its round buttons, without the book's card, the
  tiles or the bottom progress, until Back returns to the chapters. Pinning keeps it visible and reserves
  reading space on roomy windows. Floating, it is hidden when a book opens until the
  window's left edge, focus or S brings it. The chapters open at the current one. A, G, Ctrl+B and N (with no selection) open
  Appearance, Images, Bookmarks and Notes and, pressed again, return to the chapters; S shows
  the chapters from any panel and, on them, hides or shows the sidebar. Ctrl+F opens Search and R
  goes to the last bookmark; a double Escape shows a floating return warning. After a jump to a
  far place from Images, Chapters or R, a floating capsule above the footer
  offers to return to the previous place or be dismissed. The sidebar, its menus, lists and
  tooltips, the Reader's confirmations, dialogs, right-click toolbar, the text menus of its
  cards and notices take the Reader theme's colors alone, its text as their accent; their
  filled buttons are toned with the text rather than filled with it.
- **Appearance.** Rows without explanatory text: Theme (15 presets and up to 32 named
  custom themes), Background image (Choose/Replace, Remove, saved blur 0–40 px),
  Typography (editable Western and Asian font dropdowns holding only usable fonts of
  their own collection: installed presets, included and downloaded Google families,
  added fonts and installed families; defaults Georgia and the included Noto Sans JP (Times New Roman draws the Vietnamese, Greek and Cyrillic letters the Western font lacks), and a Chinese, Japanese or Korean book's own characters
  decide if the chosen Asian font fits it: one that doesn't is replaced for that book by the included
  Noto Sans JP, SC or KR (Traditional Chinese: Microsoft JhengHei), shown in the panel and announced
  briefly, while other books keep it; a font picked in such a book is saved for that language;
  Zen Old Mincho, Klee One and Noto Sans JP, SC and KR come with the installer; the
  adjacent + opens a floating manager on Asian, Western or Added fonts tabs for
  TTF/OTF imports up to 100 MB and 93 Google families with separate weights or variable ranges;
  each font has its own Weight dropdown, limited to its available managed weights;
  Book's formatting, which leaves the fonts, line height, weight, indentation, paragraph
  spacing, letter and word spacing and alignment to each book, hiding those rows; size,
  line height, indentation, letter and word spacing), Page flow (Continuous,
  Semi-continuous, Paginated or VN; writing mode, pages, orientation, margins, maximum
  width and height, wheel step, VN paragraphs and reveal speed, chapter wheel
  threshold), Reader footer items, Text behavior (justification, pretty
  wrap, hide furigana with Hide, Partial, Toggle or Full styles and per-word
  hover/click/keyboard reveals) and Images (blur all or after the contents page, revealed by
  click, Enter or Space).
- **Scrollbar.** A continuous book's scrollbar runs along the window's right edge, or
  its bottom edge for vertical text, however narrow the text column.
- **VN.** Centered groups of the chosen number of paragraphs; images alone and at once.
  A click in the book or Space finishes the reveal, then reads on.
- **Footer.** Book and chapter position and percentage in a lower pill with reading speed;
  clock and session reading time in an upper pill, with the session's play/stop button
  between them while statistics are recorded (alone with Manual start); with statistics off
  the pill shows only the clock, or nothing; resting on either pill
  shows this session's time, amount and speed, the book's progress, time, sessions,
  days, amount and speed, and what is left with the time it takes at each speed; both center
  over the available reading area, including while the sidebar is pinned. Empty pills disappear.
- **Images.** The book's illustrations as cards (or, with All images above them, small and repeated ones too; the choice is saved) and a modal viewer with zoom, rotation,
  reset, panning, pinch to zoom on a touch screen and Go to location, fitting the picture to the window but enlarging a small one no more than three times; clicking an unblurred book image opens it, unless the image is a link.
- **Find in book.** Whole book or this chapter, up to 100 results with excerpts.
- **Bookmarks and Notes.** Optional labels, B quick bookmarks, N notes from selected
  text, editing, removal after a confirmation, note search and order; saved passages use the theme's
  Highlight color with a little room around the letters, show the hand on hover, and
  clicking one offers Open in notes or Delete. The Reader's right-click menus are rows of
  icons, named by their tooltips, just above the pointer (above the selection from the Menu
  key or Shift+F10). Right-clicking selected text
  offers Look up (the popup for the whole selection, whatever the lookup triggers, while the
  popup is on), Find in book (the Search panel finding the selection in the book, as the phone's
  toolbar's Search does), Copy (which says it copied), Add note, Highlight (a saved passage with no note) and Wikipedia (a
  card with the page's title, description and introduction, and a button that opens it in the
  browser, from the Wikipedia of the book's language, whose text can be selected and copied (a
  right-click's Copy, or Ctrl+C) and
  is looked up as the book's is, in a lookup popup over the card). A right-click chooses no
  button until an arrow key does; right-clicking a
  book image, or the image viewer, offers Copy image and Save image. Bookmarks and notes
  show their chapter and how far into the book they lie (until the book is counted, their
  section and its text fraction); search results and images show their chapter, never
  invented pages.
- **Book content.** Character images follow the text size; standalone images and
  covers center within their page, and wide spreads show whole within the margins;
  chapter titles and the section breaks between a chapter's parts (a lone number or
  row of symbols such as ◇) center and enlarge slightly; damaged EPUBs show the Reader error surface
  recommending another copy or an EPUB editor and relinking.

## Lookup popup

A lookup trigger (by default Shift scan, the Shift+Enter shortcut and a middle click on a
word; mouse selection and hover can be turned on in Settings > Reader popup) opens a borderless floating sheet beside the text with the
Dictionary's result entries, compact: headword (kept close to its definitions' size), reading
(beside, or above as furigana spread over each kanji run) with the pitch accent drawn on
it, ★ beside it for a common word, every frequency in small boxes, a Pitch row with each pattern drawn on the reading, then each dictionary's name (which
folds its definitions) with its tags in small italics and its numbered definitions.
Headword kanji and dictionary links open child popups up to the saved level. Each entry
has Voice (a recorded pronunciation from the word audio sources) and, left to right, Open in Dictionary, Edit in Anki Browser (when a card
exists), and the one-click Anki + action on its headword row, as identical plain icons; a
single kanji is an ordinary entry with its On/Kun readings, frequencies, meanings and stats,
and no Anki action.
With click lookup on, the mouse trigger can also be a middle click, which scans text and
leaves blank space to autoscroll.
Alt+wheel reveals the beginning of a tall selected entry.
The text a scan, click or hover lookup matched is marked in the book as selected text is,
in the theme's Selection color, until the popup closes.

The Dictionary style (Settings > Reader popup > Popup style) turns the popup
into a compact dictionary for reading with fast lookups: each headword with its furigana
right on its kanji over a thin rule, then each dictionary's definitions right under its name as a small
tinted label, numbered ①, ② when it has more than one. It leaves out voice, tags, notes, pitch, frequency, Anki and Open in
Dictionary; triggers, child popups, size, colors, corners, text size and line height
are the popup's own settings. The popup's headwords, readings and definitions, in either
style, use the chosen popup font, by default the included Zen Old Mincho, or Microsoft YaHei,
Microsoft JhengHei or Malgun Gothic when looking up Chinese or Korean.

## Dictionary

A search bar and a source rail listing only dictionaries with matches, in the Settings
order. Lookup is exact, or the longest matching start (with deinflection chains named in
the header and on each entry), followed by shorter matching starts. Single kanji show a
kanji entry first. Pitch positions merge across agreeing sources, each drawn on the reading in the
Pitch row with nasal and devoiced marks, then its position and tags, its sources on hover. Until an installed dictionary can supply definitions, this page and the Reader's
lookup popup (and its Settings preview) offer Get dictionaries, linking to Settings; the
Dictionary page says it has no dictionaries only in that offer.

The lookup language, Japanese by default, English, French, Portuguese, Italian, Spanish, Korean, Chinese, German, Russian,
Dutch, Polish, Swedish, Norwegian, Danish, Finnish, Greek, Turkish, Arabic, Hindi, Thai, Vietnamese or Indonesian
(Settings > Dictionary), decides
how the popup and the Dictionary read words. English lookups start at the word under the pointer
and read on across spaces, so phrasal verbs match (looked it up → look up); capitalized words and
’ apostrophes match their entries; inflections are named (past, plural, -ing); only English's dictionaries are
used; and entries show no reading, furigana or pitch. French, Portuguese, Italian, Spanish, German and Russian lookups work
the same way with their own verb tenses, plurals or cases and feminines; Russian ignores stress marks and ё/е; French and Italian also find the word after
an elided l', d' or dell'. Korean lookups find the dictionary form of a word's verb and adjective
endings (먹었어요 → 먹다). Chinese lookups read on from the character under the pointer like Japanese,
in traditional or simplified characters as the dictionary lists them, and its readings (pinyin) show
beside the headword.
Dutch, Polish, Swedish, Norwegian, Danish, Finnish, Greek, Turkish, Arabic, Hindi, Vietnamese and
Indonesian lookups start at the word under the pointer like English and find dictionary forms and the
inflected forms their dictionaries list, and Settings > Dictionary offers their Wiktionary downloads.
A book keeps its own lookup language once one is chosen for it (Reader appearance > This Book);
until then it follows the language it is written in when a dictionary for that is installed, else
the one in Settings.
Komori's own rules also find words under Turkish suffixes (evlerimizden → ev, gideceğim → gitmek), Finnish
clitics and possessives (talossanikin → talo), Swedish, Norwegian and Danish genitives (husets → hus), Polish
past, conditional and adjective endings (zrobiłbym → zrobić), Greek endings, ξανα- and regular past tenses (έγραψα → γράφω), Indonesian affixes
(bukunya → buku, kebersihan → bersih), Dutch plurals, adjective endings and regular verb forms (huizen → huis,
gewerkt → werken) and Hindi noun, adjective and verb endings (लड़कों → लड़का, पढ़ूँगा → पढ़ना);
Arabic ignores short vowels and tatweel and finds a noun after its article and particles and a verb or noun under its
prefixes and suffixes (والكتاب → كتاب, يكتبون → كتب, مدرستي → مدرسة), Turkish matches I/ı
and İ/i, Greek ignores the second accent before an enclitic, Vietnamese matches hòa and hoà, and
the popup's sentence ends at ؟, । or the Greek ; as well. Thai lookups read on from the
letter under the pointer like Chinese, and a Thai sentence ends at a space.
Entries show the word's pronunciation when a dictionary with IPA data is on, and Anki can use it as a field.
Only look up Japanese/CJK text is for Japanese, Chinese and Korean; the kanji entry and JapanesePod101 are for Japanese.

## Statistics

Range menu (Today, a month back to the first session's or a custom range of days, and All time; today is compared
with yesterday up to the same time, the month under way with the same days of the month before,
and any other period with the whole one before it; the choice is kept, as is the character explorer's script); reading activity metrics (characters or words read, time, speed per hour,
books finished); Reading Over Time, a bar for each day, or each month of a long range, of time, characters,
words or speed (the choice is kept), with its value on pointing at or moving to a bar; the daily activity calendar with day details and editable daily
books (right-click or pencil; a book read in two units has a row per unit); Books read: the books finished in the range as covers (read to
the end, or shown completed in the Library: marked completed or moved to the end), the last
finished first, each opening a popup with its time, sessions, characters or words read, speed,
days read, last read (— for a book never read in Komori) and the day it was finished, chosen in a calendar (it then counts as
finished on that day) or reset (a book completed without a session keeps its day in the Library, with no reset);
Library overview (books, words counted, CJK characters, completed books and Current streak with the month's best), language breakdown, completion
and the character explorer whose tiles open their Dictionary search (each paragraph counts in its own language, so a Chinese afterword in a Japanese book counts as Chinese; Chinese tiles in a Song serif beside the Japanese Mincho).
Completion shows 300 books until Show all.
Reader statistics pause while Komori's window is unfocused, hidden or minimized
and resume on returning; P pauses and resumes a session in every start mode, and a
paused session stays paused. After the minutes set in Settings > Statistics (default 5,
0 never) without reading forward, counting stops and that stretch is dropped, so time
away never lowers the speed; the play button then shows, and reading forward or the button
counts again, in the same session. Time away from the Reader is ignored however long it lasts,
and returning goes on with the same session. A session ends, and the next one begins, only at
local midnight, so each day's reading counts on that day.

## Settings

The top bar's search field finds settings here by their names in the interface language; choosing
one (Enter takes the first) opens its category, scrolls to it and marks it for a moment. The
phone's Settings has no search.

Nine categories in three groups (Application: General, Storage, Shortcuts; Reading: Reader popup, Dictionary, Statistics; Integrations: Anki, Discord, Devices), each a stack of cards whose settings are rows of one grouped list:

- **General.** Appearance (Application language, App icon (sixteen tinted icons for
  the taskbar, Alt+Tab, tray and Komori's own shortcuts; twilight by default), then application themes and the
  custom theme, initially Hojicha), Library (card size and book folders) and Startup and behavior (launch
  at startup, start in tray, restore last book, remember window size and position, minimize to tray, middle-click
  autoscroll, check for updates automatically) with an Updates row (version, Check for
  updates) and Animations (one switch for all, initially as Windows' animation effects are; then page turns as
  slide or fade, books opening as their page, cover or a fade, and a switch each for dragging pages, smooth
  scrolling, switching screens, the reader popup, sorting and filtering, loading covers, Statistics and themes,
  with one duration). A found update opens a dialog with its changes, Later and Install and restart. The interface reads in English, Japanese, Simplified or Traditional
  Chinese, Korean, German, Spanish, French, Italian, Brazilian Portuguese, Russian, Dutch, Polish,
  Swedish, Norwegian, Danish, Finnish, Greek, Turkish, Arabic (the interface mirrors, right to
  left), Hindi, Thai, Vietnamese or Indonesian; books, dictionaries and Anki data keep their own
  language and direction.
- **Storage.** Disk space of the Library and dictionaries (given back automatically on
  removal), Backup (automatic snapshots, frequency, keep, when the last one was made or that it failed, a
  second folder each new snapshot is copied to, on Windows only, export, import, create) and
  Snapshots (restore with a preview, delete).
- **Shortcuts.** Every binding by context, on one set of aligned columns.
- **Reader popup.** In order: Reader lookup popup (enable, popup style, dictionary names,
  Anki and voice actions, pitch and frequency; the Dictionary style disables the last
  four), Lookup appearance (Reader theme, the default, Application, Classic, Paper, Night and Custom palettes,
  width, height, font size, font, line height, corners, reading position), the real
  preview of the lookup language's word for "read" (読む in Japanese), Dictionary cards (Term, Frequency, Pitch, Pronunciation sources), Lookup triggers (keyboard shortcut,
  mouse selection, click, hover and Shift lookup, Shortcut preset, Scan delay, Mouse trigger
  and Popup close behavior) and Scanning and results (Only look up Japanese/CJK text for
  Japanese, Chinese and Korean, Scan length, Maximum results and Child popup levels).
- **Dictionary.** One lookup language's dictionaries at a time (a Lookup language row picks
  which; each dictionary belongs to one language, the one it was added to unless it declares
  another, and existing ones are Japanese). Add dictionaries (and, when empty, starter downloads: Wiktionary dictionaries and IPA pronunciations for every lookup language, with definitions in up to 20 languages, with Definitions in choosing their language, saved, following the interface language until chosen; for Japanese also five curated open dictionaries: two Japanese–English dictionaries, a word frequency list, a kanji dictionary and a proper-name dictionary, credited in `ACKNOWLEDGEMENTS.md`), the sources in
  lookup order with a selection box, ≡ handle and Remove on each row; choosing rows shows
  Select all, Move to… (another language), Remove and ✕ to clear it. Word audio lists the recording sources in order
  (JapanesePod101, for Japanese only, and Wikimedia Commons, for every language, by default; audio URLs and audio list URLs with `{term}`,
  `{reading}` and `{language}`) with Move up/down and Remove, and adds new ones.
- **Statistics.** Recording, session start, jump limit, Stop counting after and confirmed deletions.
- **Anki.** New deck creates a deck in Anki named as you choose (the lookup language at first), with the Lapis note type, and selects it. Connection (port, key, Test connection, interrupted requests as rows each with Check and Forget, the bundled Lapis license) and card
  configuration (deck, note type, field contents table, tags, duplicates). Duplicate scope initially covers the entire collection.
- **Discord.** Discord status (off by default): shows the open book in Discord with its
  title, book progress as a percentage, chapter progress and reading speed, each of
  which can be hidden, while a book is open in the shown window. In the tray, elsewhere in
  Komori, or after 60 minutes without reading, the status is cleared. Its image opens
  Komori's website.
- **Devices.** Allow phones to connect (off by default) lets phones on the same network pair
  with this PC and read its Library: Address, Port and a Pairing code with New code, then
  Paired phones, each with when it last connected and Remove. A paired phone lists the PC's
  books, opens or keeps them, can copy its dictionaries and the Reader fonts it reads with, and syncs places, bookmarks, notes,
  reading statistics and settings both ways.

The application and Reader themes default to Hojicha. The Library initially sorts
by Title and shows Series, Language, Last read and Unique kanji, with automatic series. Reader popup mouse
selection defaults off, with 0 ms scan delay, 5 results and 5 child popup levels.
The Reader shows its clock and book position/percentage, with chapter
position/percentage off.

Dropdowns are pop-up buttons whose menus mark the single choice with a check mark.
Pressing the open button again closes the menu without changing its choice.

## Anki

Settings → Anki tests the connection on entry. Field rows map imported dictionaries,
standard content or custom templates; with Lapis, a field without a saved choice takes its
default, and a changed field offers a reset to it. Lapis defaults use ExpressionFurigana, formatted
MainDefinition, all definitions in Glossary, the book cover in Picture, the word's recording in ExpressionAudio and the text
selected in the popup when + is pressed in SelectionText, with Lapis's
own glossary markup. Card tags include text tags and dictionary tags (frequency tiers or
dictionary names), lowercase. The popup's + creates the card at once from the saved
settings; progress, success, duplicate (Prevent, Overwrite, Allow) and problems show on
the action itself, and Edit in Anki Browser hands off manual editing.

## Themes

Application themes: Light, Dark, Sakura, Matcha, Hojicha, Midnight, Ember, Forest and one
custom theme (Background for the page, Surface for cards and panels, Text, Accent, Logo; light or
dark follows Background). Progress, completion, warnings, Remove and Delete follow the theme's
accent, never a fixed green, gold or red. Each preset draws the
logo in its accent; the custom theme's logo color is chosen. Reader themes are
separate: Paper, Sepia, Night, Sakura, Matcha, Hojicha, Solarized, Nord, Gruvbox, Rosé
Pine, Tokyo Night and Catppuccin Latte, Frappé, Macchiato and Mocha, plus named custom
themes, each deleted from its swatch's context menu after a confirmation. Custom Reader themes are structured values, never arbitrary CSS.

## Responsive targets

Verify around 1280, 1440, 1920 and 2560 px, plus compact windows. Prefer flexible
grids, `minmax()`, `clamp()` and sensible maximum content widths.

## Branding

The spellbook logo and the sixteen app icons sit behind an asset abstraction, so
branding can change without changing page layouts.
