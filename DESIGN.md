# Design

Mode: Operate. A light gray music-library workspace: white panels with tinted header strips, clear columns, and one blue accent.

## Principles

- The song list is the center of attention. The playlist sits fixed on the left, the selection on the right, and only the middle scrolls with the page.
- Light theme only. Structure comes from headed panels, column headers, row dividers, and a facts table, not from color.
- Blue marks primary actions, the current tab, selected rows, and the playing song. Red appears only on destructive actions.

## Tokens (`src/web/style.css`)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#eceef2` | Page ground |
| `--panel` / `--head` | `#ffffff` / `#f7f8fa` | Panels / panel header strips and column headers |
| `--raised` | `#f3f5f8` | Row hover |
| `--ink` / `--muted` / `--faint` | `#171a21` / `#677084` / `#8b93a5` | Text levels |
| `--line` / `--line-strong` | `#e3e6ec` / `#d3d8e1` | Dividers / field borders |
| `--accent` / `--accent-soft` | `#2f5bea` / `#eaf0fe` | Actions, selection |
| `--danger` | `#c52a2a` | Remove and unlike |

Radius 16px for panels, 10px for controls. Top bar height `--top` (60px). Selects use a custom chevron (`--chevron`).

## Type

Hanken Grotesk Variable, self-hosted via `@fontsource-variable/hanken-grotesk`. Base 15px, headings weight 650, uppercase 12px column headers, tabular numerals for numbers, dates, and times.

## Components

- **Top bar:** white bar, accent logo tile, underlined tabs (Library, Transfer, History), account pill.
- **Library:** title with counts, a toolbar card (search, sort field, direction), and white cover cards; Liked Songs always first.
- **Workspace:** left panel with cover, name, a facts table (songs, length, last added), and a live progress card below while a Spotify change runs; center panel with a sticky search/sort bar, a **List / One song** view switch, and sortable column headers (#, Title, Album, Date added, Length); right panel with the selection count, the selected songs, and Move and Remove or Unlike. Under 980px it stacks, and the selection becomes a sticky action bar above the player.
- **Song row:** checkbox, position, separate round play button, artwork, title and artist, album, date added, length. Clicking the row selects it; selected rows get an accent tint and a left bar.
- **One song view:** focused card with large artwork, facts, play button, Select, Select and next, Skip, Move this song, and Remove or Unlike this song, while the Selected panel remains on the right.
- **Player:** floating bottom bar with the song and a select toggle, previous / play / next / replay, a seek bar with times, and volume.
- **Dialog & History:** header strip, confirmation count with an expandable song list, and confirm button for every Spotify change. Confirming closes the dialog immediately and tracks progress in the progress card. History lists only Spotify operations with green/red status dots and a **View results** dialog.
