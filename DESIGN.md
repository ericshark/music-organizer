# Design

Mode: Operate. A quiet, monochrome utility in the spirit of record liner notes: type and hairlines carry the structure, album artwork carries the color.

## Principles

- Neutral surfaces and one ink accent. Red appears only on destructive actions.
- Hairline rules separate content. No boxed cards, no nested panels.
- Follows the system light/dark setting through CSS custom properties.

## Tokens (`src/web/style.css`)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#fafaf9` | `#0e0e0d` | Page |
| `--surface` | `#ffffff` | `#161615` | Inputs, dialog, player |
| `--ink` | `#141413` | `#ecebe7` | Text, primary buttons, focus, selection |
| `--muted` | `#6b6a65` | `#9a9993` | Secondary text, labels |
| `--line` / `--line-strong` | `#e8e7e3` / `#d3d2cc` | `#252523` / `#363633` | Rules, borders |
| `--hover` / `--select` | `#f1f1ee` / `#ebebe7` | `#1c1c1a` / `#262624` | Row states |
| `--danger` | `#b42318` | `#f0786b` | Destructive actions |

## Type

Hanken Grotesk Variable, self-hosted via `@fontsource-variable/hanken-grotesk`. Base 15px. Headings weight 600 with tight tracking; tables use tabular numerals.

## Components

- **Top bar:** sticky, wordmark, text navigation, account pill.
- **Buttons:** `primary` (ink fill), `secondary` (hairline outline), `danger` (red fill), `icon` (bare, 36px).
- **Tables:** sticky muted headers, hairline rows, hover and selected tints.
- **Player:** floating bottom bar with track and select toggle, previous / play / next / replay, a seek bar with elapsed and total time, and volume.
- **Dialog:** surface card with a soft shadow and a short rise-in animation (disabled under reduced motion).
