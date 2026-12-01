import { homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { Store } from './store.ts';

process.umask(0o077);
const port = 8787;
const host = '127.0.0.1';
const data = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'music-organizer', 'library.sqlite');
const app = createApp({
  store: new Store(data), clientId: process.env.SPOTIFY_CLIENT_ID ?? '', origin: `http://${host}:${port}`, assets: 'dist',
});

try {
  console.log(`Music Organizer running at ${await app.listen({ host, port })}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Unable to start Music Organizer.');
  await app.close();
  process.exitCode = 1;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
