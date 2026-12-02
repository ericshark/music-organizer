# Design

Mode: Operate. A calm music-library workspace: soft rounded panels, artwork-forward, one accent per theme.

## Principles

- The song list is the center of attention. The playlist sits fixed on the left, the selection on the right, and only the middle scrolls with the page.
- Light theme: soft gray ground, white panels, blue accent. Dark theme: near-black ground, charcoal panels, green accent. The system setting chooses.
- Red appears only on destructive actions. Liked Songs uses the accent as its cover.

## Tokens (`src/web/style.css`)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#eef0f3` | `#09090b` | Page ground |
| `--panel` | `#ffffff` | `#141417` | Panels, player, dialog |
| `--raised` / `--field` | `#f5f6f8` / `#f1f2f5` | `#1c1c21` / `#1f1f24` | Hover rows, inputs |
| `--ink` / `--muted` | `#16181d` / `#687080` | `#f3f3f5` / `#9b9ba6` | Text |
| `--line` | `#e4e6eb` | `#26262c` | Dividers |
| `--accent` / `--accent-soft` | `#2f5bea` / `#e8eefd` | `#3ddc84` / 13% green | Primary actions, selected rows, playing song |
| `--danger` | `#c52a2a` | `#ff6b6b` | Remove and unlike |

Radius 18px for panels, 12px for controls and rows. Top bar height `--top` (60px).

## Type

Hanken Grotesk Variable, self-hosted via `@fontsource-variable/hanken-grotesk`. Base 15px, headings weight 650, tabular numerals for times.

## Components

- **Top bar:** wordmark, pill navigation (Library, Transfer, History), account pill.
- **Library:** sortable, searchable cover grid; Liked Songs always first.
- **Workspace:** left source panel (sticky), center song list with a sticky search/sort/select-all bar, right selection panel (sticky) with Move and Remove or Unlike. Under 980px it stacks, and the selection becomes a sticky action bar above the player.
- **Song row:** checkbox, artwork that turns into a play button on hover, title and artist, album, length. Clicking the row selects it.
- **Player:** floating bottom bar with the song and a select toggle, previous / play / next / replay, a seek bar with times, and volume.
- **Dialog:** previews and confirms every Spotify change.
