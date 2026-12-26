import { PROTOCOL_VERSION, isMessage, parseTrack } from './protocol';
import type { CommandMessage, EventMessage, EventName, PlayerState, ResponseMessage, TrackInfo } from './protocol';

/** Anything the embedding page can control. Implement this for players that are not a media element. */
export interface HostAdapter {
  play(): void | Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  /** Optional: the `setMuted` command answers a clean error without it. */
  setMuted?(muted: boolean): void;
  /** Optional: the `setPlaybackRate` command answers a clean error without it. */
  setPlaybackRate?(rate: number): void;
  getState(): PlayerState;
  /** Call `emit` when playback changes. Return a function that stops listening. */
  subscribe?(emit: (name: EventName, data?: unknown) => void): () => void;
}

export interface HostOptions {
  /** Origins allowed to control this player. Default `'*'`, as for any public embed. */
  allowedOrigins?: string[] | '*';
  /** Window that embeds this page. Default `window.parent`. */
  parent?: Window;
  /**
   * Lets the embedding page switch tracks with `player.load()`. Off unless you pass a handler.
   * The handler gets a checked track and must decide which sources it accepts. It may return a
   * promise: the command resolves when that promise does.
   */
  load?: (track: TrackInfo) => void | Promise<void>;
}

export type { TrackInfo } from './protocol';

export interface HostConnection {
  emit(name: EventName, data?: unknown): void;
  destroy(): void;
}

function isMediaElement(value: unknown): value is HTMLMediaElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    'currentTime' in value &&
    'paused' in value &&
    typeof (value as HTMLMediaElement).addEventListener === 'function'
  );
}

export function mediaAdapter(el: HTMLMediaElement): HostAdapter {
  const state = (): PlayerState => ({
    currentTime: el.currentTime || 0,
    duration: Number.isFinite(el.duration) ? el.duration : 0,
    paused: el.paused,
    ended: el.ended,
    volume: el.volume,
    muted: el.muted,
    playbackRate: el.playbackRate,
  });

  return {
    play: () => el.play(),
    pause: () => el.pause(),
    seek: (seconds) => {
      el.currentTime = seconds;
    },
    setVolume: (volume) => {
      el.volume = volume;
    },
    setMuted: (muted) => {
      el.muted = muted;
    },
    setPlaybackRate: (rate) => {
      el.playbackRate = rate;
    },
    getState: state,
    subscribe(emit) {
      let last = 0;
      const listen = (type: string, handler: () => void) => {
        el.addEventListener(type, handler);
        return () => el.removeEventListener(type, handler);
      };
      const stops = [
        listen('play', () => emit('play', state())),
        listen('pause', () => emit('pause', state())),
        listen('ended', () => emit('ended', state())),
        listen('timeupdate', () => {
          const now = Date.now();
          if (now - last < 250) return;
          last = now;
          emit('timeupdate', { currentTime: el.currentTime || 0, duration: state().duration });
        }),
        listen('durationchange', () => emit('durationchange', { duration: state().duration })),
        listen('seeked', () => emit('seeked', { currentTime: el.currentTime || 0 })),
        listen('waiting', () => emit('waiting', { currentTime: el.currentTime || 0 })),
        listen('playing', () => emit('playing', state())),
        listen('volumechange', () => emit('volumechange', { volume: el.volume, muted: el.muted })),
        listen('ratechange', () => emit('ratechange', { playbackRate: el.playbackRate })),
        listen('error', () => emit('error', { message: el.error?.message || 'Media error' })),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
}

/** Call this inside the embedded player page so a parent using Playfold can control it. */
export function connectHost(media: HTMLMediaElement | HostAdapter, options: HostOptions = {}): HostConnection {
  const adapter = isMediaElement(media) ? mediaAdapter(media) : media;
  const parent = options.parent ?? window.parent;
  const allowed = options.allowedOrigins ?? '*';
  // The type says string[] | '*', but a runtime string (the natural typo) would
  // otherwise be iterated character by character: one postMessage per char, each
  // with a one-character targetOrigin — the host goes silent with no error.
  const targets = allowed === '*' ? ['*'] : Array.isArray(allowed) ? allowed : [allowed];

  const post = (message: EventMessage | ResponseMessage): boolean => {
    let delivered = false;
    for (const target of targets) {
      try {
        parent.postMessage(message, target);
        delivered = true;
      } catch {
        /* a target that cannot be reached is skipped */
      }
    }
    return delivered;
  };

  const emit = (name: EventName, data?: unknown): void => {
    post({ playfold: PROTOCOL_VERSION, kind: 'event', name, data });
  };

  async function handle(command: CommandMessage): Promise<void> {
    try {
      // `value` arrives over the wire as arbitrary JSON even though the type
      // says number: Number(null) === 0, Number('') === 0, Number([3]) === 3,
      // so a garbage value would silently seek to 0 or mute the player.
      const numeric = (label: string): number => {
        if (typeof command.value !== 'number' || !Number.isFinite(command.value)) {
          throw new TypeError(`${label} expects a finite number`);
        }
        return command.value;
      };
      switch (command.name) {
        case 'hello':
          emit('ready', adapter.getState());
          break;
        case 'play':
          await adapter.play();
          break;
        case 'pause':
          adapter.pause();
          break;
        case 'seek': {
          const seconds = numeric('seek');
          if (seconds < 0) throw new RangeError('seek expects a non-negative number of seconds');
          adapter.seek(seconds);
          break;
        }
        case 'setVolume': {
          const volume = numeric('setVolume');
          if (volume < 0 || volume > 1) throw new RangeError('setVolume expects a number between 0 and 1');
          adapter.setVolume(volume);
          break;
        }
        case 'setMuted': {
          if (!adapter.setMuted) throw new Error('this player does not support mute');
          if (command.value !== 0 && command.value !== 1) throw new RangeError('setMuted expects 0 or 1');
          adapter.setMuted(command.value === 1);
          break;
        }
        case 'setPlaybackRate': {
          if (!adapter.setPlaybackRate) throw new Error('this player does not support playback rate');
          const rate = numeric('setPlaybackRate');
          if (rate <= 0 || rate > 16) throw new RangeError('setPlaybackRate expects a number between 0 (exclusive) and 16');
          adapter.setPlaybackRate(rate);
          break;
        }
        case 'getState':
          break;
        case 'load': {
          if (!options.load) throw new Error('load is not enabled on this player');
          const track = parseTrack(command.payload);
          await options.load(track);
          emit('trackchange', track);
          break;
        }
        default:
          throw new Error(`unknown command "${String(command.name)}"`);
      }
      // `id` arrives over the wire unvalidated; never echo a non-string into the
      // response, and never let a non-cloneable state kill the response: a
      // postMessage that throws is swallowed and the parent would hang until
      // its command timeout. Answer an error instead so the caller learns.
      const safeId = typeof command.id === 'string' ? command.id : String(command.id);
      const ok = post({ playfold: PROTOCOL_VERSION, kind: 'response', id: safeId, ok: true, data: adapter.getState() });
      if (!ok) {
        post({
          playfold: PROTOCOL_VERSION,
          kind: 'response',
          id: safeId,
          ok: false,
          error: 'the command succeeded but its state could not be serialized',
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      post({
        playfold: PROTOCOL_VERSION,
        kind: 'response',
        id: typeof command.id === 'string' ? command.id : String(command.id),
        ok: false,
        error: message,
      });
    }
  }

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== parent) return;
    if (allowed !== '*' && !allowed.includes(event.origin)) return;
    if (!isMessage(event.data) || event.data.kind !== 'command') return;
    void handle(event.data);
  };

  const unsubscribe = adapter.subscribe?.(emit);
  window.addEventListener('message', onMessage);
  emit('ready', adapter.getState());

  return {
    emit,
    destroy() {
      window.removeEventListener('message', onMessage);
      unsubscribe?.();
    },
  };
}
