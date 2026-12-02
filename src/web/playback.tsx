import { useEffect, useRef, useState } from 'react';
import { Check, Headphones, Pause, Play, RotateCcw, SkipBack, SkipForward, Volume2, VolumeX, X } from 'lucide-react';
import type { Track } from '../model.ts';
import { api, Artwork, SpotifyLink } from './ui.tsx';

type SdkTrack = { uri: string; linked_from?: { uri: string | null } };
type PlayerState = {
  paused: boolean; position?: number; duration?: number;
  track_window: { current_track: SdkTrack; previous_tracks?: SdkTrack[] };
};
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
  seek(position: number): Promise<void>;
  getCurrentState(): Promise<PlayerState | null>;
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

/**
 * Drives Spotify's browser player. `onEnded` runs when the current song finishes;
 * it returns true when it started another song.
 */
export function usePlaylistPlayback(enabled: boolean, onEnded?: () => boolean) {
  const sdkPlayer = useRef<Player | undefined>(undefined);
  const device = useRef<string | undefined>(undefined);
  const activeUri = useRef<string | undefined>(undefined);
  const playingSdkUri = useRef<string | undefined>(undefined);
  const previousUri = useRef<string | undefined>(undefined);
  const startSent = useRef(false);
  const resumedOnce = useRef(false);
  const playbackQueue = useRef(Promise.resolve());
  const command = useRef(0);
  const volumeRef = useRef(0.65);
  const lastVolume = useRef(0.65);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(true);
  const [starting, setStarting] = useState(false);
  const [startAttempt, setStartAttempt] = useState(0);
  const startingRef = useRef(false);
  // The song Spotify has confirmed is loaded, so play/pause can toggle it instead of restarting it.
  const [loaded, setLoaded] = useState<string>();
  const endedFor = useRef<string | undefined>(undefined);
  const lastProgress = useRef({ position: 0, duration: 0 });
  const endedHandler = useRef(onEnded);
  useEffect(() => { endedHandler.current = onEnded; });
  useEffect(() => { startingRef.current = starting; }, [starting]);
  const [volume, setVolume] = useState(0.65);
  const [problem, setProblem] = useState('');
  const [fallback, setFallback] = useState(false);
  // Spotify reports position only on state changes, so the bar extrapolates between them.
  const position = useRef({ at: 0, from: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [length, setLength] = useState(0);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => setElapsed(position.current.from + performance.now() - position.current.at), 250);
    return () => clearInterval(timer);
  }, [paused]);

  function mark(ms: number) {
    position.current = { at: performance.now(), from: ms };
    setElapsed(ms);
  }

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
      player.addListener('initialization_error', ({ message }) => {
        console.warn('Spotify player initialization_error:', message);
        unavailable(`This browser could not initialize Spotify audio${message ? ` (${message})` : ''}.`);
      });
      player.addListener('authentication_error', ({ message }) => {
        console.warn('Spotify player authentication_error:', message);
        unavailable(`Spotify could not authorize browser playback${message ? ` (${message})` : ''}.`);
      });
      player.addListener('account_error', ({ message }) => {
        console.warn('Spotify player account_error:', message);
        unavailable(`Browser playback needs Spotify Premium and Web Playback SDK access${message ? ` (${message})` : ''}.`);
      });
      player.addListener('playback_error', ({ message }) => {
        console.warn('Spotify player playback_error:', message);
        if (!stopped && activeUri.current) {
          setProblem(`Spotify could not play this track${message ? ` (${message})` : ''}. Try again or open it in Spotify.`);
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
        const active = activeUri.current;
        if (stopped || !state || !active) return;
        // Spotify may play a regional copy of a song; linked_from names the song that was asked for.
        const matches = (track?: SdkTrack) => Boolean(track && (
          track.uri === active || track.linked_from?.uri === active || (playingSdkUri.current && track.uri === playingSdkUri.current)
        ));
        const current = state.track_window.current_track;
        const position = state.position ?? 0;
        const finishedHere = matches(current) && state.paused && position === 0
          && (state.track_window.previous_tracks?.some(matches) || lastProgress.current.position >= lastProgress.current.duration - 3000);
        const movedOn = !matches(current) && Boolean(state.track_window.previous_tracks?.some(matches));
        if (!startingRef.current && endedFor.current !== active && lastProgress.current.duration > 0 && (finishedHere || movedOn)) {
          endedFor.current = active;
          setPaused(true);
          mark(lastProgress.current.duration);
          // Without a next song, stop Spotify from continuing with its own autoplay picks.
          if (!endedHandler.current?.()) void player.pause().catch(() => {});
          return;
        }
        const relinkedPlaying = startingRef.current && startSent.current && !state.paused && Boolean(current?.uri && current.uri !== previousUri.current);
        if (!matches(current) && !relinkedPlaying) return;
        // A paused state at 0:00 while starting is Spotify still loading the song.
        if (startingRef.current && state.paused && position === 0) return;
        playingSdkUri.current = current.uri;
        startingRef.current = false;
        setStarting(false);
        setLoaded(active);
        setPaused(state.paused);
        mark(position);
        if (state.duration) setLength(state.duration);
        lastProgress.current = { position, duration: state.duration ?? lastProgress.current.duration };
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
      playingSdkUri.current = undefined;
      previousUri.current = undefined;
      device.current = undefined;
      setReady(false);
      setStarting(false);
    };
  }, [enabled]);

  useEffect(() => {
    if (!starting) return;
    // Spotify sometimes starts the song without sending a state change, or leaves it loaded at 0:00 paused.
    const check = window.setInterval(() => {
      const active = activeUri.current;
      void sdkPlayer.current?.getCurrentState().then(state => {
        const current = state?.track_window.current_track;
        if (!state || !active || !startingRef.current || !current) return;
        const directMatch = current.uri === active || current.linked_from?.uri === active;
        const relinkedPlaying = startSent.current && !state.paused && current.uri !== previousUri.current;
        if (!directMatch && !relinkedPlaying) return;
        if (state.paused && !state.position) {
          if (startSent.current && !resumedOnce.current) {
            resumedOnce.current = true;
            void sdkPlayer.current?.resume().catch(() => {});
          }
          return;
        }
        playingSdkUri.current = current.uri;
        startingRef.current = false;
        setStarting(false);
        setLoaded(active);
        setPaused(state.paused);
        mark(state.position ?? 0);
        if (state.duration) setLength(state.duration);
        lastProgress.current = { position: state.position ?? 0, duration: state.duration ?? 0 };
      }).catch(() => {});
    }, 1200);
    const timeout = window.setTimeout(() => {
      setStarting(false);
      setPaused(true);
      setProblem('Spotify did not confirm playback. Try the track again or open it in Spotify.');
    }, 10_000);
    return () => { clearTimeout(timeout); clearInterval(check); };
  }, [starting, startAttempt]);

  function play(uri: string) {
    const player = sdkPlayer.current;
    const currentDevice = device.current;
    if (!player || !currentDevice) {
      setProblem('Spotify’s browser player is still connecting. Try again in a moment.');
      return;
    }
    const activate = player.activateElement().catch(() => {});
    const number = ++command.current;
    previousUri.current = playingSdkUri.current;
    playingSdkUri.current = undefined;
    activeUri.current = uri;
    startSent.current = false;
    resumedOnce.current = false;
    endedFor.current = undefined;
    lastProgress.current = { position: 0, duration: 0 };
    startingRef.current = true;
    setLoaded(undefined);
    setPaused(true);
    setStarting(true);
    setStartAttempt(count => count + 1);
    mark(0);
    setLength(0);
    setProblem('');
    playbackQueue.current = playbackQueue.current.then(async () => {
      await activate;
      if (number !== command.current) return;
      try {
        await api('/playback/start', 'POST', { uri, device: currentDevice });
        if (number === command.current) startSent.current = true;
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
    playingSdkUri.current = undefined;
    previousUri.current = undefined;
    startSent.current = false;
    resumedOnce.current = false;
    startingRef.current = false;
    setLoaded(undefined);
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

  function seek(ms: number) {
    const player = sdkPlayer.current;
    if (!player) return;
    const previous = position.current.from + (paused ? 0 : performance.now() - position.current.at);
    endedFor.current = undefined;
    mark(ms);
    void player.seek(Math.round(ms)).catch(() => {
      mark(previous);
      setProblem('Spotify could not jump to that point in the track.');
    });
  }

  function replay() {
    const player = sdkPlayer.current;
    if (!player) return;
    seek(0);
    if (paused) void player.resume().catch(() => setProblem('Spotify could not restart the track.'));
  }

  return {
    play, toggle, seek, replay, changeVolume, mute: () => changeVolume(volume > 0 ? 0 : lastVolume.current), close,
    ready, paused, starting, volume, problem, fallback, elapsed, length, loaded,
  };
}

export type Playback = ReturnType<typeof usePlaylistPlayback>;

export function spotifyTrack(track: Track) {
  return /^spotify:(track|episode):([A-Za-z0-9]+)$/.exec(track.uri ?? '');
}

function time(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function PlaylistPlayer({ track, playback, enabled, enableUrl, close, onPrevious, onNext, onRetry, selected, onSelect }: {
  track: Track; playback: ReturnType<typeof usePlaylistPlayback>; enabled: boolean; enableUrl: string; close: () => void;
  onPrevious?: () => void; onNext?: () => void; onRetry?: () => void; selected?: boolean; onSelect?: (selected: boolean) => void;
}) {
  const [scrub, setScrub] = useState<number>();
  const match = spotifyTrack(track);
  if (!match) return null;
  const [uri, kind, id] = match;
  const browserPlayer = enabled && playback.ready && !playback.fallback;
  const url = track.url ?? `https://open.spotify.com/${kind}/${id}`;
  const length = playback.length || track.duration;
  const at = Math.min(scrub ?? playback.elapsed, length || Infinity);
  const commit = () => {
    if (scrub === undefined) return;
    playback.seek(scrub);
    setScrub(undefined);
  };
  return <section className="player" aria-label="Spotify player">
    <div className="player-track">
      <Artwork src={track.artwork} href={url} />
      <span className="player-title"><strong>{track.title}</strong><small>{track.artist}</small></span>
      {onSelect && <button className="icon player-select" aria-pressed={selected} aria-label={`Select ${track.title}`}
        title={selected ? 'Selected' : 'Select this track'} onClick={() => onSelect(!selected)}><Check size={16} /></button>}
    </div>
    <div className="player-center">
      <div className="player-buttons">
        <button className="icon" aria-label="Previous track" disabled={!onPrevious} onClick={onPrevious}><SkipBack size={18} /></button>
        {browserPlayer && <button className="icon player-toggle" aria-label={playback.paused ? 'Resume playback' : 'Pause playback'}
          disabled={playback.starting} onClick={() => playback.loaded === uri ? playback.toggle() : onRetry?.()}>{playback.paused ? <Play size={18} /> : <Pause size={18} />}</button>}
        <button className="icon" aria-label="Next track" disabled={!onNext} onClick={onNext}><SkipForward size={18} /></button>
        {browserPlayer && <button className="icon" aria-label="Replay track" title="Replay from the start" disabled={playback.starting}
          onClick={playback.replay}><RotateCcw size={16} /></button>}
      </div>
      {browserPlayer && <div className="player-seek">
        <span>{time(at)}</span>
        <input type="range" className="range" aria-label="Seek" aria-valuetext={`${time(at)} of ${time(length)}`} min="0" max={Math.max(1, Math.round(length / 1000))}
          step="1" value={Math.round(at / 1000)} disabled={!length || playback.starting} style={{ '--fill': `${length ? (at / length) * 100 : 0}%` } as React.CSSProperties}
          onChange={event => setScrub(Number(event.target.value) * 1000)} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
        <span>{time(length)}</span>
      </div>}
    </div>
    <div className="player-side">
      {browserPlayer && <div className="player-volume">
        <button className="icon" aria-label={playback.volume ? 'Mute' : 'Unmute'} onClick={playback.mute}>
          {playback.volume ? <Volume2 size={17} /> : <VolumeX size={17} />}
        </button>
        <input type="range" className="range" aria-label="Volume" aria-valuetext={`${Math.round(playback.volume * 100)} percent`} min="0" max="100"
          value={Math.round(playback.volume * 100)} style={{ '--fill': `${playback.volume * 100}%` } as React.CSSProperties}
          onChange={event => playback.changeVolume(Number(event.target.value) / 100)} />
      </div>}
      <div className="player-links">
        <a className="text-link" href={uri}>Open Spotify desktop</a>
        <SpotifyLink url={url}>Web player</SpotifyLink>
      </div>
      <button className="icon" aria-label="Close player" onClick={close}><X size={18} /></button>
    </div>
    {(playback.starting || playback.problem || !browserPlayer) && <div className="player-extra">
      {playback.starting && <small role="status">Starting playback…</small>}
      {playback.problem && <p role="status">{playback.problem}</p>}
      {!browserPlayer && <>
        {!enabled && <p className="playback-enable"><Headphones size={16} /><a href={enableUrl}>Enable browser playback for autoplay, seeking, and volume</a></p>}
        <iframe key={id} title={`Spotify player for ${track.title}`} src={`https://open.spotify.com/embed/${kind}/${id}`}
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" height="80" width="100%" />
      </>}
    </div>}
  </section>;
}
