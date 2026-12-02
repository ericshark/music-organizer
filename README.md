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

- **Review** shows only playlists you own. Click anywhere on a playlist card to open its track table. For one-click playback and volume, enable **Web Playback SDK** for your Spotify app in the Developer Dashboard and click **Enable browser playback** in Music Organizer to approve the new permissions. Use Spotify Premium and a browser that supports Spotify audio. Then click a track’s play button. The bottom player shows elapsed and total time with a seek bar, and has previous and next buttons that move through the list as it is currently searched, filtered, and sorted, a separate replay button, volume, and a check button that selects the playing track. The player also links to Spotify desktop and the web player. You can select individual rows or all search results and use **Remove selected** or **Move to playlist**. Confirm from the preview. Both actions back up the source, and a move verifies all additions before removing any tracks. Mixed selections of repeated tracks stay in the source, as do tracks already in the destination. **Track-by-track review** still supports **K**, **R**, **S**, **U**, and the arrow keys.
- **Organize** copies selected Liked Songs into an existing or new private playlist and skips duplicates. After the copy, an optional second authorization and confirmation can unlike only the tracks this operation added and verified in the destination.
- **Transfer** accepts the playlist or music library CSV from an unzipped Google Takeout export, or a UTF-8 CSV with `title,artist,album,duration_ms` columns. Only title and artist are required for the template. For rows with just a video ID, the app looks up public YouTube metadata. Private, deleted, or restricted videos may need a manual Spotify search. Select all or individual rows, match them, review uncertain results, and add the approved tracks to Spotify. **Export unmatched** saves unresolved rows, including their video IDs where available.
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
