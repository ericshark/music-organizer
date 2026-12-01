# Music Organizer

Music Organizer is a local browser app for cleaning up Spotify playlists, copying Liked Songs, and transferring a YouTube Music track list to Spotify.

## Run locally

1. Install Node.js 24.15 or newer in the Node.js 24 series.
2. In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), create a Development Mode app with Web API access. The developer account needs active Spotify Premium. If you sign in with a different Spotify account, add that account to the app's allowlist.
3. Register the redirect URI `http://127.0.0.1:8787/auth/spotify/callback` exactly as written.
4. Copy `.env.example` to `.env` and set `SPOTIFY_CLIENT_ID` from the Developer Dashboard. A client secret is unnecessary.
5. Run the following commands and open [Music Organizer](http://127.0.0.1:8787).

```bash
npm ci
npm run build
npm start
```

Press Ctrl+C in the terminal to stop the server.

## Workflows

- **Review** opens a playlist one track at a time. Use **K** to keep, **R** to remove, **S** to skip, **U** to undo, and the arrow keys to navigate. Use the track table for search, filtering, and bulk decisions. Preview before confirming. Cleanup saves a verified private backup first. If some occurrences of the same Spotify track have different decisions, all occurrences stay in the playlist. Cleanup pauses if the source changes or an item prevents a complete backup.
- **Organize** copies selected Liked Songs into an existing or new private playlist and skips duplicates. After the copy, an optional second authorization and confirmation can unlike only the tracks this operation added and verified in the destination.
- **Transfer** imports a UTF-8 CSV with `title,artist,album,duration_ms` columns. Only title and artist are required. Download the template from the import page and fill it from a metadata export or a track list you have prepared. Select rows, match them, review any uncertain results, then confirm the transfer. Export unmatched rows from the import page.
- **History** opens saved reviews, resumes imports, and shows operation results and links to verified backups and destination playlists. Retry paused work here. When a playlist changes or Spotify cannot verify an interrupted operation, inspect the playlist before creating a new preview. Open the backup in Spotify to recover removed tracks.

## Local data

Spotify tokens and working data stay in the current user's data directory at `${XDG_DATA_HOME:-~/.local/share}/music-organizer`. Network access is used for Spotify sign-in, API calls, and artwork. The connection menu clears local account data on disconnect. To also remove the app's authorization, open Spotify's account settings and remove Music Organizer under Apps.

## Verify changes

```bash
npm test
npm run build
npx playwright install chromium
PW_HEADLESS=true npm run test:browser
```

The checks use a fake Spotify service. To verify live access, connect a configured Spotify account and use disposable playlists for cleanup and copy. Use test Liked Songs when checking the optional unlike flow.
