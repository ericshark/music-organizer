# Product

## Platform

Web app, desktop-first, usable on phones. Runs locally at `http://127.0.0.1:8787`.

## Stack

React 19 + Vite front end, Fastify server, plain CSS in `src/web/style.css`, Lucide icons.

## Users

One person cleaning up their own Spotify library on their own computer.

## Product Purpose

Review and prune owned Spotify playlists, copy Liked Songs into playlists, and transfer YouTube Music track lists to Spotify, with backups and verification before anything is removed.

## Positioning

A careful, local utility. It is not a music player and not a Spotify clone; playback exists only to help decide what to keep.

## Operating Context

Long sessions scanning track tables, often with music playing. Light or dark depends on the user's system.

## Capabilities and Constraints

- Destructive actions always go through a preview dialog, then a confirmation.
- Track tables can hold hundreds of rows.
- Keyboard review: K, R, S, U, and arrow keys.

## Brand Commitments

Clean, simple, minimal. Monochrome ink accent. Follows the system light/dark setting.

## Product Principles

- Content (artwork, titles) carries the color; the interface stays neutral.
- Show what will happen before it happens.

## Accessibility & Inclusion

WCAG AA contrast in both themes, visible focus, full keyboard use, respects reduced motion.
