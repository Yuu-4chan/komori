# Komori design guide

## Overview

Komori uses a compact Inter interface, Phosphor icons, real book covers, and rounded controls. It has its own identity: a clean, native-feeling desktop design in the manner of macOS. The Library, Dictionary and Statistics pages are the reference for new screens; extend what they establish rather than inventing a screen-local style. Feature-level behavior of each screen is summarized in [features](features.md).

The application fills its window. The Library gives covers and reading progress prominence; the Reader gives book content the full window and keeps its tools in a separate sidebar and floating lookup sheet. Application colors and book colors are independent.

**Key Characteristics:**

- Compact, labelled tools with visible selected, hover, focus, and disabled states.
- Tonal surfaces, restrained internal borders, and soft offset shadows.
- Real covers and progress; explicit unavailable or untracked data.
- Japanese serif lookup headwords with source-numbered definitions.

Runtime themes remain defined in [application themes](../src/features/appearance/appThemes.ts), [Reader themes](../src/features/reader/readerThemes.ts), and [CSS tokens](../src/styles/tokens.css); extend those sources rather than adding screen-local palettes.

## Colors

### Primary

The accent supplies selected navigation, action buttons, tags, and small emphasis areas. Use accent ink for text, accent action for filled actions, and soft or faint accent for tinted surfaces. The decorative base color is independently editable; readable ink and action tones derive from it. Each application preset brings its own accent; only the custom theme edits one.

### Neutral

Background colors the page behind everything (Main); Surface colors what sits on it: cards, panels, sheets, menus, popovers, dialogs and the Reader's side panel (Card). Subtle (fields and chips) and Raised distinguish controls. Primary, Secondary, and Muted text preserve hierarchy. Borders define internal controls and groups without enclosing the application in an inset frame.

Application presets are Light, Dark, Sakura, Matcha, Hojicha, Midnight, Ember, and Forest. Each preset has its own accent. A custom application theme chooses Background, Surface, Text, Accent and Logo; light or dark follows the Background's lightness, with no separate base. Subtle and raised surfaces, text hierarchy, accent text and action, and borders derive centrally (`appThemeTokens`). Cards take the Surface as picked, on light and dark alike; fields and chips are mixed from it (4% text on a light page, 60% Surface over a dark page), and raised controls lift from the page (toward white on a light page, toward the text on a dark one). The presets, and a custom theme saved before Surface colored the cards, keep their own field tone (`fields`) until Background or Surface changes, so they look as they did. Secondary text uses a 74% text share and muted text a 68% share toward the page. Every text color, accent text and the action's label is then moved toward black or white only as far as WCAG AA (4.5:1) needs on each surface it sits on, as the popup's custom palettes are; other surfaces come toward the main surface only as far as that needs. So any custom colors and accent stay readable, and presets keep their colors where they already read.

### Status and dictionary categories

Every single-meaning colour follows the theme's accent; there is no fixed green, gold, violet or red. Progress bars, completed books and the kanji seen in a completed book, warnings, Remove and Delete, and error text use the accent: `--accent-action` with `--text-on-accent` for fills, `--accent-ink` for text and icons, `--accent-soft` and `--accent-faint` for tints. A destructive confirmation's filled button is the accent action; the confirmation itself is the guard. Kept as they are: shadows and the black or white overlays on covers, the window's close button (Windows red on hover), the Reader and popup presets' own colours, and theme previews. Imported dictionary tag categories retain their centralized category colors, mixed into theme-aware ink and tint; undefined categories use the accent treatment. Their full category vocabulary is in the CSS tokens. Statistics' series (the language donut, then other languages) keep several colours to tell languages apart, all derived from the accent: the accent, then 72° hue steps from it at the accent's own lightness and saturation (at least 45%, so a grey accent's steps still differ), each at least `seriesHueGap` (25°) from the others (`statisticsSeries`), and each moved toward black or white only as far as 3:1 on the card. A book being read is an accent ring on the soft accent, a completed one a filled accent-ink dot. Statistics' metric icons are accent ink on the faint accent. The reading calendar's four heat levels for read days (`heatLevels`) run from the accent ink's tint that just reaches 3:1 on the card up to the accent ink, in even steps of contrast; five levels cannot each be 3:1 from the next, so read days stand apart from unread ones (a faint tint of the text) and the day panel gives the exact time.

**The Separate Surfaces Rule.** Application chrome and lookup follow application colors. Reader page, text, selection, and footer follow the chosen Reader theme; never derive one theme from the other.

Reader presets are Paper, Sepia, Night, Sakura, Matcha, Hojicha, Solarized, Nord, Gruvbox, Rosé Pine, Tokyo Night, Latte, Frappé, Macchiato, and Mocha. Custom Reader themes keep the same five book-color roles: background, text, selection, highlight and footer text.

## Typography

Interface typography uses the self-hosted Inter variable font with Windows and Japanese sans-serif fallbacks. Phosphor icons accompany labels and actions. Japanese lookup expression and reading use Noto Serif JP with Yu Mincho and other Japanese serif fallbacks; this is distinct from configurable book typography. The exact stacks and sizes are defined in the application styles.

Use the headline role for page titles, title for section headings, body for general interface copy, label for controls, and caption for metadata. Library book titles use the label size with a two-line limit; authors and optional details use the caption scale. Counts, percentages, and frequency values use tabular numerals.

At wide desktop density (1800px and above), captions grow to 0.75rem, labels to 0.875rem, body to 1rem, and section titles to 1.25rem. The lookup expression, reading, and definition sizes remain dedicated popup roles. Source labels are smaller than the expression, with enough room for dictionary names.

## Layout

The shell is one scrolling main surface between a floating top bar (4.5rem, which is also the window's title bar; brand at the left (the Komori logo, `src/brand/komori.svg`, drawn in the application accent with no chip around it; a pixel-art spellbook on a 32-pixel grid, so it is drawn at 32 px and never at a size between whole pixels; the application icon is the same drawing in its own colors on a rounded pixel tile of four color bands (`src/brand/icons/`; Settings > General's App icon row offers each one as the icon itself, two rows of eight, chosen with the theme options' accent ring)), then a centered pill search of clamp(18rem, 36vw, 38rem) beside circular Settings and Add books buttons of 2.75rem with the search's raised surface and border (the same on every page; Settings accent-tinted like the dock's current item while it is open), and the Windows minimize, maximize, and close buttons flush in the top right, 46x32 px with a red close hover) and a floating bottom dock, in the manner of macOS. The bar's controls are flat raised surfaces at the top and turn to frosted glass with a float shadow (`--shadow-float`) once the page scrolls under them; the window controls sit in a corner strip (hairline left/bottom edge, rounded lower-left corner) that frosts with them, and the bar itself becomes a frosted strip with a hairline lower edge, so scrolled content passes under a surface rather than under loose controls. The main scroller keeps a stable scrollbar gutter, so pages are the same width with or without a scrollbar, and its scrollbar runs below the bar. The dock is a frosted rounded panel of icon-and-label items; the current one is accent-tinted with a larger icon (1.85rem instead of 1.45rem). Page content is centered with a maximum width (112rem) and responsive horizontal and vertical padding. At 1800px, controls grow to 2.875rem high. At 2300px, page padding grows to 4.5rem horizontally and 3.75rem vertically.

The Library page is the Library's headline-size title with a one-line summary below it and the toolbar beside it, then Continue reading as the first group (title-size name, muted count and amount read, See all, one row that scrolls sideways), then an All books group heading when ungrouped. The Library's toolbar sits beside its title, aligned to its bottom and wrapping under it when narrow: Filters, Group, Cards, and Sort menu buttons, a sort-direction icon button, then the grid/list choice as the shared segmented control at the toolbar's height, with icons (a raised tab on a sunken track; Statistics' script choice is the same control). Each card's selection box (rounded square, filled accent action when checked; unchecked, a solid backing with a dark ring so it shows on any cover) sits in its top-left corner, mirroring the round actions button top right. While selecting, a frosted pill (1.1rem radius, float shadow) floats centered just above the dock with the count, a muted Shift+click hint (from a 1,300 px window), quiet text actions, a danger Remove, and a round Done; when a translation's actions are longer than the window allows, the pill wraps them onto a second line rather than running past the window's edge. Grouped Libraries head each group with a title-size name, a muted book and character count, and a hairline under it, with an accent See all text link at its right; the group's cards scroll sideways beneath, with no visible scrollbar, and 2.5rem round frosted previous/next arrows (float shadow) sit over the row's left and right edges, centered on the covers, only while the row can move that way. A group's page puts a muted back link above its title. Toolbar controls share one 2.25rem height, 0.7rem radius, quiet raised surface, and hairline border; an active menu button takes the accent tint, and Cards is active only while a card detail differs from its default. Import results and failures are neutral notices (no warning colour) ending in a quiet close button. Menus are frosted panels (0.85rem radius, float shadow) whose chosen option leads with a check mark and whose hovered option takes the accent's soft tint. Grid columns auto-fill from the saved card size (180 px by default, Settings > General); cover aspect ratio is 2:2.85.

At 820px and below the top bar's brand hides and its search takes the free width, the dock's items shrink, and list-row progress moves below identity. These are adaptations of the same controls.

Reader lookup stays within the reading area beside the selected or scanned text. Its saved width and height fit within the reading area; its body scrolls independently. The query remains in the accessible dialog name without a visible results summary or close button. Keep the Dictionary handoff visible.

## Elevation & Depth

Most hierarchy comes from surface color, spacing, and internal dividers. Reusable low and medium shadows support cards, menus, and dialogs. Covers have their own offset shadows and a small hover lift. Lookup is a borderless floating sheet: soft offset shadows separate it from the book, including in dark themes; it has no perimeter ring.

Fast control transitions use the shared fast duration and easing; cover transitions use the normal duration. Reduced-motion styles disable transitions and reduce animations to a single short iteration, unless the reader switches Komori's own animations on (Settings > General > Animations). Those share one saved duration, `--motion-duration` (220 ms by default), which each scales. Shadow and motion values remain defined in the application styles.

## Shapes

Use the shared rounded scale: small controls, medium book covers and shelf cards, large containers, extra-large summary, and pill badges. The lookup sheet matches the large radius. Keep borders on fields, menus, chips, and internal groups where they convey structure. Preserve standard native title-bar and window controls above the full-window application.

**The Outer Frame Rule.** Keep the application flush with its window and lookup borderless; do not add an enclosing inset frame or a popup perimeter ring.

## Components

### Buttons and fields

Primary buttons use the action accent and its label color (`--text-on-accent`): white, on an action darkened a little if need be, or black on an accent too bright for white; secondary buttons use Raised with a medium border; quiet buttons use faint accent and accent ink. Every button has a hover state: primary deepens, secondary tints its surface and takes the accent border, quiet takes the soft accent. Inline text links keep a faint underline that turns solid on hover. Destructive buttons use the accent action, like primary ones. Shared buttons use the control height, horizontal padding, small radius, and label typography. Active press scales slightly; disabled controls lower opacity. Keyboard focus is explicit: every control uses one solid 2px accent-ink ring (`--focus-ring`), each keeping its own offset; search fields keep their accent border and soft halo. Containers focused only by code (the Reader's reading area) show no frame; the image viewer's pan area takes the same ring. Every scrolling surface, including Reader panels and continuous books (thumb in the Reader ink), uses the application's rounded thumb rather than the system's arrowed scrollbar. Selects are pop-up buttons: the raised card surface, a medium border, a small shadow and up/down chevrons, ending a long choice in an ellipsis. Their options open in the Library's frosted menu panel; a single choice is marked only by a leading check mark (an empty column of the same width keeps the other labels aligned), never by checkboxes. Checkbox boxes are only for choosing several things at once, and radios show a round dot. A field added to a dialog sits a space-4 gap below its description.

Search fields use the raised surface and an internal border, with a search icon, clear control when applicable, and accent focus treatment. Typed text is primary text; only the icon and placeholder are muted. Retain accessible labels independently of placeholder text. Search fields and code-like fields (ports, keys, tags) have no spelling check; prose such as a note keeps it. A hint is one clause, and only where the label does not already say it (no hint under Launch at startup, a font that is installed, or a series from the book's metadata). Every disclosure is marked by Komori's chevron, pointing along the reading direction when closed (right, left in Arabic) and down when open, never the browser's triangle.

### Navigation and menus

Navigation combines icon and label with a selected accent tint, stronger weight, and a larger icon. The dock holds Dictionary, Library, and Statistics; every page's top bar holds the Library's search, Settings and Add books; the theme is chosen in Settings; books open through the Library.

Settings reads like a system settings window. Its sticky category sidebar is one continuous list with no gaps between groups; each item is a white icon on an accent tile beside its name and description, and the chosen item is filled with the accent action color (its label color, its tile a faint white tint rather than white). Compact layouts stack the categories above the section. Each card has a 2.5rem tinted icon, a title-size heading and a short description. Every setting is a row of one subtle rounded grouped list divided by hairlines, whatever its control: the label (label size, 650 weight) over its muted hint on the left, the control on the right (switches at their natural size; selects, steppers, text fields and font pickers up to 14rem wide and 2.25rem high, centered vertically, a font picker's + a bordered button of the field's height). Actions are rows too: what they do on the left, a secondary button on the right. Remove and Delete in a row are one secondary button with a bin icon in the accent ink, and each asks first in a confirmation that holds the filled destructive button. A size or other read-only value is a row with the value on the right in tabular numerals. A card that cannot read its settings shows one row in its list: the failure on the left, a secondary Try again on the right; a failed save keeps its theme-coloured notice. Switches are announced as switches; one the current choice makes meaningless stays focusable and dimmed, and its tooltip says why. Disabled controls are dimmed by the one `--opacity-disabled` token and light no hover. Extra detail sits in a disclosure in the same box and type. Small grids of choices (themes, app icons, dictionary roles) use the same subtle box, radius and type; a grid of choices is a radio group, one Tab stop whose arrow keys move the choice. Never leave one setting alone in its own card: fold it into the closest related card. Library floating menus use rounded raised surfaces, concise section labels, and check-marked or checkbox options. Selection is visible and keyboard reachable; Escape dismisses and returns focus.

### Reader sidebar

The sidebar is always a rounded card centered vertically, shorter than the window (86% of it, at least 600px, at most 960px, fitting within 14px window insets). Pinning keeps the same card visible and reserves its width plus the insets beside the book; at 1080px and below it floats and hides as unpinned, with no Pin button. Information pills center over the available reading area. It has 40px round Back, Appearance (a sun) and Pin buttons at the top, with no title between them. Below, the open book: a large rounded cover beside its title, author, and its series name when it has one. Under the cover, four equal floating tiles (icon over name, each its own small card) open Images, Bookmarks, Notes and Search. An open panel, or Appearance, takes the whole card under the top buttons: the book, the tiles and the bottom card step aside until Back returns to the contents. The contents fill the remaining height under a small `Chapters` label, between a hairline below the label and one at the list's foot, and scroll by themselves as a timeline: a dot per entry on one vertical line, filled in the accent with an accent line for entries already read, an accent ring on a tinted rounded row for the current one, and hollow muted dots with secondary text for the rest; each row has the title on the left and where it starts on the right. Along the bottom, a card names the current chapter with its read percentage in an accent pill, over the book's `current / total Ch. · N%` beside a progress bar. Positions read `Ch.` for books counted in characters and `Wo.` for books counted in words, the short units every count of characters or words outside the Library uses (Statistics, Reader, the phone's tiles and headings; the Library has the room and spells `characters` and `words` out), each language its own after the number: `Ca.`/`Pa.` in Portuguese, 字/語 in Japanese with no space (`src/i18n/amounts.ts`); in the bottom card the chapter's name leads and the book's position is smaller and muted. The panels (Images, Bookmarks, Notes, Search) have a title and no description, hints or instructions for obvious actions; labels are short (`Bookmark title`) and empty states one short line. The series line shows the series (a group) by name only, never a number. A choice of what a panel lists (Search's Whole book or This chapter, Images' Illustrations or All images) is one full-width two-part control under the title, with the count below it, never a boxed switch. Search fields are one rounded field (icon, input, no inner outline) that shows focus itself, with Find beside it on the same row. Search excerpts of a Chinese, Japanese or Korean book use that language's lookup serif (`--font-lookup` by `lang`); other books' use the interface font, as note passages do. Bookmark and note cards keep their actions centered on the right of the icon and text, and a note shows at most four lines there. Appearance follows the same pattern: each section is a small muted label over a rounded box of inspector rows, the name on the left and the control on the right, with no explanatory text.

The Reader theme and optional backdrop continue behind the sidebar card, including
while pinned; the reserved space has no separate application-colored strip.

Semi-continuous chapters begin with two base-font em of clearance along the
reading axis. Clip boundaries include heading furigana, so annotations remain
whole; the clearance follows the font size and writing direction.

### Cards, covers, and progress

Reader font fields combine a typed family name and a dropdown arrow, with a compact,
quiet + icon button beside each field (the shared 2rem control token, no resting
box). Each font's Weight row immediately follows it. The + opens a floating font
manager using the shared dialog, grouped rows, typography and tokens. Font
downloads and imports belong in that manager; font dropdowns contain choices
already available to Komori.

Grid books place real covers above identity and progress without a surrounding card box; a row's cards share its height and keep their progress at the bottom, so bars and counts line up. List rows use bordered raised cards. A cover fallback is an explicit title/icon treatment when a real image is unavailable. Covers show as soon as they decode, with no fade or shimmer; the cover's plain color stands in. That behavior belongs to the shared BookCover primitive.

Progress is a narrow rounded accent-action bar beside percentage, with read/total counts below. Missing counts use an explicit pending message. Keep selection, import, removal, missing-source warnings, relink, and Reader entry available with the visual card treatments.

### Chips and lookup sheet

Library metadata chips are compact bordered pills. A lookup entry is compact: the headword row with its reading, a common word's gold stars without a box and its notes centered on the headword's line, and its actions as identical plain icons; every frequency in small close boxes pairing a source with its values; a Pitch row with each pattern drawn on the reading with its [position] and tags, separated by commas, its sources on hover; then the definitions with every tag beside each dictionary's name.

Each dictionary's definitions sit under its name, a small tinted label that folds them, with its tags after it in small muted italics; they are numbered when there are several. One rule separates headwords. Keep imported safe content and interactive dictionary term links shared with the Dictionary page. A kanji result is an ordinary entry. The sheet retains loading, no-match, failure, audio availability and Open in Dictionary states, with Escape/outside-click dismissal.

## Do's and Don'ts

### Do:

- **Do** reuse semantic tokens and shared UI primitives across screens.
- **Do** keep every configuration consistent with the others: the same row, type, border and spacing rules, with no screen-local fonts or borders.
- **Do** keep independent application and Reader theme roles.
- **Do** show untracked time/streak and unavailable metadata honestly.
- **Do** preserve visible focus, native window controls, source labels, and collapsible definitions. Keyboard focus is always the focus ring, never hidden or a tint alone; it stays on a Library card when its row scrolls away or a relayout redraws it, and moves to the other carousel arrow when the focused one goes.
- **Do** open the right-click menu toward the reading direction's end and below the pointer, flipping to the other side where there is no room; the Reader's book is the exception, where right-click shows a row of icons just above the pointer, centred on it, and below it without room; menus, tooltips and select lists open inside the dialog of the control they belong to.
- **Do** write sides as logical properties (inline start/end) so the Arabic interface mirrors; only device safe areas, centring and the Reader's own scrollbar stay physical.
- **Do** keep interface text (labels, headings, rows, cards) out of drag selection, as a native app does; text fields, dictionary entries and the popup, notes, the Reader sidebar's book title, author and series, book folder paths and error messages stay selectable for copying. Selected text takes the translucent accent (`--text-selection`), strong enough to show on any surface. In the sidebar's book block a drag from the gap beside the cover still selects, a press inside a selection starts a new one instead of dragging the text away, and a right-click keeps a selection made there wherever it lands or, with none, selects the line under it, so the text menu offers Copy.

### Don't:

- **Don't** add an inset outer application frame or lookup perimeter ring.
- **Don't** substitute placeholder covers, statistics, or dictionary entries for real data.
- **Don't** mark a single choice with checkboxes, or explain a setting's obvious behavior in prose.
- **Don't** name Yomitan in interface text; only a dictionary's licence credit may name its packager.
- **Don't** use the decorative accent directly where readable action or ink tokens exist.
- **Don't** write out a size, radius, shadow or colour a token already holds, or add a new literal one: add a token instead (`src/styles/consistency.test.ts` refuses both, counting the literals left per sheet).
- **Don't** hide existing Library controls to simplify a layout.
- **Don't** turn imported dictionary styling into application design tokens.
