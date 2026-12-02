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

- **Library** is the home screen. It shows **Liked Songs** first, then the playlists you own. Search playlists or sort them by name, song count, or Spotify order, ascending or descending. Click one to open it right away with a loading state; songs load in parallel and unchanged playlists reopen from the saved copy. The playlist stays on the left, its songs scroll in the middle, and the songs you select collect on the right. Click a row or its checkbox to select a song, or use the checkbox at the top to select all search results. Switch between **List** and **One song** view next to the sort controls: **One song** view focuses on one track at a time with play, select, **Select and next**, **Skip**, **Move this song**, **Remove this song** (or **Unlike this song**), and keyboard shortcuts (`←`, `→`, `S`, `Space`), while the **Selected** panel stays on the right. Search and sort sit above the songs: sort by date added, playlist order, title, artist, album, or length, and switch between ascending and descending with the arrow button or by clicking a column header. The app remembers your choice.
- **Playback:** click the round play button next to a song's artwork to play it. For one-click playback, enable **Web Playback SDK** for your Spotify app in the Developer Dashboard and click **Enable browser playback** in Music Organizer to approve the new permissions. Use Spotify Premium and a browser that supports Spotify audio. The bottom player shows elapsed and total time with a seek bar, and has previous and next buttons that follow the list as it is currently searched and sorted, a separate replay button, volume, and a check button that selects the playing song. When a song ends, the next song in the list plays. The player also links to Spotify desktop and the web player.
- **Playlist actions:** **Remove selected** and **Move to playlist** open a confirmation popup showing the count and an expandable list of the songs. Confirming closes the popup immediately and shows a live progress card below the playlist card until the change finishes; the open playlist updates in place without reloading from Spotify. A move verifies all additions before removing anything. Mixed selections of repeated songs stay in the playlist, as do songs already in the destination. Items without a Spotify ID, such as local files, are left in place.
- **Liked Songs actions:** **Move to playlist** copies the selected songs into an existing or new private playlist, skipping duplicates, then unlikes the verified additions when unlike permission is granted (or offers to grant it). **Unlike selected** confirms and unlikes the chosen songs directly. Unliking needs one extra Spotify permission, which the app asks for the first time.
- **Transfer** accepts the playlist or music library CSV from an unzipped Google Takeout export, or a UTF-8 CSV with `title,artist,album,duration_ms` columns, and lists recent imports on the same page. Only title and artist are required for the template. For rows with just a video ID, the app looks up public YouTube metadata. Private, deleted, or restricted videos may need a manual Spotify search. Select all or individual rows, match them, review uncertain results, and add the approved tracks to Spotify. **Export unmatched** saves unresolved rows, including their video IDs where available.
- **History** lists Spotify operations newest first, with a status indicator, playlist, operation type, song count, and **View results** to inspect every song change. Retry stopped or conflicted operations from **View results**. Spotify can take a few seconds to show a change, so the app checks again for up to about 10 seconds before it stops; **Retry** continues from the last confirmed step. When a playlist changes or Spotify cannot verify an interrupted operation, inspect the playlist before creating a new preview.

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
