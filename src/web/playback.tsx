import { useEffect, useRef, useState } from 'react';
import { Headphones, Pause, Play, Volume2, VolumeX, X } from 'lucide-react';
import type { Track } from '../model.ts';
import { api, Artwork, SpotifyLink } from './ui.tsx';

type PlayerState = { paused: boolean; track_window: { current_track: { uri: string } } };
type PlayerEvents = {
  ready: { device_id: string };
  not_ready: { device_id: string };
  player_state_changed: PlayerState | null;
  autoplay_failed: undefined;
  initialization_error: { message: string };
  authentication_error: { message: string };
  account_error: { message: string };
  playback_error: { message: string };
};
type Player = {
  connect(): Promise<boolean>;
  disconnect(): void;
  activateElement(): Promise<void>;
  addListener<T extends keyof PlayerEvents>(event: T, callback: (value: PlayerEvents[T]) => void): void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  setVolume(value: number): Promise<void>;
};
type Sdk = { Player: new (options: { name: string; getOAuthToken: (receive: (token: string) => void) => void; volume: number }) => Player };

declare global {
  interface Window {
    Spotify?: Sdk;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

let pendingSdk: Promise<Sdk> | undefined;
function loadSdk() {
  if (window.Spotify) return Promise.resolve(window.Spotify);
  pendingSdk ??= new Promise<Sdk>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.scdn.co/spotify-player.js';
    script.async = true;
    const failed = () => {
      clearTimeout(timeout);
      script.remove();
      delete window.onSpotifyWebPlaybackSDKReady;
      reject(new Error('Spotify’s browser player could not load.'));
    };
    const timeout = window.setTimeout(failed, 12_000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      if (!window.Spotify) return failed();
      clearTimeout(timeout);
      delete window.onSpotifyWebPlaybackSDKReady;
      resolve(window.Spotify);
    };
    script.onerror = failed;
    document.head.append(script);
  }).catch(error => {
    pendingSdk = undefined;
    throw error;
  });
  return pendingSdk;
}

export function usePlaylistPlayback(enabled: boolean) {
  const sdkPlayer = useRef<Player | undefined>(undefined);
  const device = useRef<string | undefined>(undefined);
  const activeUri = useRef<string | undefined>(undefined);
  const playbackQueue = useRef(Promise.resolve());
  const command = useRef(0);
  const volumeRef = useRef(0.65);
  const lastVolume = useRef(0.65);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(true);
  const [starting, setStarting] = useState(false);
  const [volume, setVolume] = useState(0.65);
  const [problem, setProblem] = useState('');
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const unavailable = (message: string) => {
      if (stopped) return;
      setProblem(message);
      setFallback(true);
      setReady(false);
      setStarting(false);
      device.current = undefined;
    };
    const timeout = window.setTimeout(() => {
      unavailable('Spotify’s browser player did not connect. You can still open the track in Spotify.');
    }, 20_000);
    void loadSdk().then(async sdk => {
      if (stopped) return;
      const player = new sdk.Player({
        name: 'Music Organizer',
        volume: volumeRef.current,
        getOAuthToken: receive => {
          void api<{ token: string }>('/playback/token', 'POST')
            .then(result => { if (!stopped) receive(result.token); })
            .catch(() => unavailable('Could not authorize Spotify playback. Try enabling browser playback again.'));
        },
      });
      sdkPlayer.current = player;
      player.addListener('ready', ({ device_id }) => {
        if (stopped || sdkPlayer.current !== player) return;
        clearTimeout(timeout);
        device.current = device_id;
        setReady(true);
        setFallback(false);
        setProblem('');
      });
      player.addListener('not_ready', () => {
        unavailable('Spotify’s browser player is offline. Open the track in Spotify or reload this page.');
      });
      player.addListener('initialization_error', () => unavailable('This browser could not initialize Spotify audio.'));
      player.addListener('authentication_error', () => unavailable('Spotify could not authorize browser playback.'));
      player.addListener('account_error', () => unavailable('Browser playback needs Spotify Premium and Web Playback SDK access.'));
      player.addListener('playback_error', () => {
        if (!stopped && activeUri.current) {
          setProblem('Spotify could not play this track. Try again or open it in Spotify.');
          setStarting(false);
        }
      });
      player.addListener('autoplay_failed', () => {
        if (!stopped && activeUri.current) {
          setProblem('Your browser blocked playback. Press play in the bottom player to allow audio.');
          setPaused(true);
          setStarting(false);
        }
      });
      player.addListener('player_state_changed', state => {
        if (!stopped && state && state.track_window.current_track.uri === activeUri.current) {
          setPaused(state.paused);
          setStarting(false);
        }
      });
      if (!await player.connect()) unavailable('Spotify’s browser player could not connect.');
    }).catch(error => unavailable(error.message));
    return () => {
      stopped = true;
      clearTimeout(timeout);
      command.current++;
      sdkPlayer.current?.disconnect();
      sdkPlayer.current = undefined;
      activeUri.current = undefined;
      device.current = undefined;
      setReady(false);
      setStarting(false);
    };
  }, [enabled]);

  useEffect(() => {
    if (!starting) return;
    const timeout = window.setTimeout(() => {
      setStarting(false);
      setPaused(true);
      setProblem('Spotify did not confirm playback. Try the track again or open it in Spotify.');
    }, 10_000);
    return () => clearTimeout(timeout);
  }, [starting]);

  function play(uri: string) {
    const player = sdkPlayer.current;
    const currentDevice = device.current;
    if (!player || !currentDevice) return;
    const activate = player.activateElement().catch(() => {});
    const number = ++command.current;
    activeUri.current = uri;
    setPaused(true);
    setStarting(true);
    setProblem('');
    playbackQueue.current = playbackQueue.current.then(async () => {
      await activate;
      if (number !== command.current) return;
      try {
        await api('/playback/start', 'POST', { uri, device: currentDevice });
      } catch (error) {
        if (number === command.current) {
          setStarting(false);
          setPaused(true);
          setProblem(error instanceof Error ? error.message : 'Spotify could not start playback.');
        }
      }
    });
  }

  function close() {
    command.current++;
    activeUri.current = undefined;
    setStarting(false);
    setPaused(true);
    const player = sdkPlayer.current;
    if (player && device.current) {
      playbackQueue.current = playbackQueue.current.then(() => player.pause().catch(() => {}));
    }
  }

  function toggle() {
    const player = sdkPlayer.current;
    if (!player) return;
    void player.activateElement().catch(() => {});
    setProblem('');
    void (paused ? player.resume() : player.pause()).catch(() => {
      setProblem('Spotify could not change playback. Try playing the track again.');
    });
  }

  function changeVolume(value: number) {
    const player = sdkPlayer.current;
    if (!player) return;
    const previous = volumeRef.current;
    volumeRef.current = value;
    setVolume(value);
    if (value > 0) lastVolume.current = value;
    void player.setVolume(value).catch(() => {
      if (volumeRef.current !== value) return;
      volumeRef.current = previous;
      setVolume(previous);
      setProblem('This browser could not change playback volume.');
    });
  }

  return { play, toggle, changeVolume, mute: () => changeVolume(volume > 0 ? 0 : lastVolume.current), close, ready, paused, starting, volume, problem, fallback };
}

export function spotifyTrack(track: Track) {
  return /^spotify:(track|episode):([A-Za-z0-9]+)$/.exec(track.uri ?? '');
}

export function PlaylistPlayer({ track, playback, enabled, enableUrl, close }: {
  track: Track; playback: ReturnType<typeof usePlaylistPlayback>; enabled: boolean; enableUrl: string; close: () => void;
}) {
  const match = spotifyTrack(track);
  if (!match) return null;
  const [uri, kind, id] = match;
  const browserPlayer = enabled && playback.ready && !playback.fallback;
  const url = track.url ?? `https://open.spotify.com/${kind}/${id}`;
  return <section className="review-player" aria-label="Spotify player">
    <div className="review-player-bar">
      <div className="track-name"><Artwork src={track.artwork} href={url} /><span><strong>{track.title}</strong><small>{track.artist}</small></span></div>
      {browserPlayer && <div className="player-controls">
        <button className="icon player-toggle" aria-label={playback.paused ? 'Resume playback' : 'Pause playback'}
          disabled={playback.starting} onClick={playback.toggle}>{playback.paused ? <Play /> : <Pause />}</button>
        <button className="icon" aria-label={playback.volume ? 'Mute' : 'Unmute'} onClick={playback.mute}>
          {playback.volume ? <Volume2 /> : <VolumeX />}
        </button>
        <input type="range" aria-label="Volume" aria-valuetext={`${Math.round(playback.volume * 100)} percent`}
          min="0" max="100" value={Math.round(playback.volume * 100)} onChange={event => playback.changeVolume(Number(event.target.value) / 100)} />
      </div>}
      <div className="player-links">
        <a className="secondary" href={uri}>Open Spotify desktop</a>
        <SpotifyLink url={url}>Web player</SpotifyLink>
        <button className="icon" aria-label="Close player" onClick={close}><X /></button>
      </div>
    </div>
    {playback.starting && <small className="player-message" role="status">Starting playback…</small>}
    {playback.problem && <p className="player-message" role="status">{playback.problem}</p>}
    {!browserPlayer && <>
      {!enabled && <div className="playback-enable"><Headphones size={17} /><a href={enableUrl}>Enable one-click playback and volume</a></div>}
      <iframe key={id} title={`Spotify player for ${track.title}`} src={`https://open.spotify.com/embed/${kind}/${id}`}
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" height="152" width="100%" />
    </>}
  </section>;
}
