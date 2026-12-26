import type { EventMap, EventName, TrackInfo } from './protocol';

/**
 * One analytics event. Names follow what the player does: `play`, `pause`, `ended`, `seek`,
 * `load`, quarter-milestone `progress`, and one final `listen`.
 */
export interface AnalyticsEvent {
  name: 'play' | 'pause' | 'ended' | 'seek' | 'load' | 'progress' | 'listen';
  /** Where the player is mounted: the `data-playfold` path, the `data-analytics` label, or a custom `target`. */
  target?: string;
  /** Position in seconds, where the event has one. */
  currentTime?: number;
  /** Duration in seconds, where the event has one. */
  duration?: number;
  /** Percent played, 0..100. Only on `progress` and `listen`. */
  percent?: number;
}

export type AnalyticsHandler = (event: AnalyticsEvent) => void;

/** The part of a `Player` the analytics hook uses. Any object with these members works. */
export interface AnalyticsPlayer {
  on<K extends EventName>(name: K, listener: (data: EventMap[K]) => void): () => void;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(seconds: number): Promise<void>;
  load?(track: TrackInfo): Promise<void>;
}

export interface AnalyticsOptions {
  /** Called for every event. Handler errors are logged, never raised into the player. */
  handler: AnalyticsHandler;
  /** Report this player under this name. Default: the element's `data-analytics` or `data-playfold`. */
  target?: string;
  /**
   * Fire `progress` when playback crosses 25%, 50% and 75%, and `listen` at 100% or on `ended`.
   * Default `true`.
   */
  milestones?: boolean;
}

const QUARTERS = [25, 50, 75] as const;

/**
 * Turn a player's events into a flat stream of analytics events. It changes nothing about how the
 * player works and returns a stop function, so you can point any sink at it.
 *
 * ```ts
 * const stop = instrument(player, { handler: (e) => plausible.track(e.name, e) });
 * ```
 */
const INSTRUMENTED = Symbol('playfold.instrumented');

export function instrument(player: AnalyticsPlayer, options: AnalyticsOptions): () => void {
  if (!options || typeof options.handler !== 'function') {
    throw new TypeError('Playfold: instrument needs a handler function');
  }
  if ((player as unknown as Record<symbol, unknown>)[INSTRUMENTED]) {
    throw new TypeError('Playfold: this player is already instrumented — stop() the first instrument() before calling again');
  }
  const milestones = options.milestones !== false;
  let duration = 0;
  let fired = new Set<number>();
  let listened = false;

  const target = (): string | undefined => {
    if (options.target !== undefined) return options.target;
    const el = (player as { iframe?: HTMLElement }).iframe;
    return el?.dataset?.analytics ?? el?.dataset?.playfold ?? undefined;
  };

  const report = (event: AnalyticsEvent): void => {
    try {
      options.handler(event);
    } catch (error) {
      console.error('[playfold] analytics handler error', error);
    }
  };

  const reset = (): void => {
    fired = new Set<number>();
    listened = false;
  };

  const stops = [
    player.on('play', (state) => report({ name: 'play', target: target(), currentTime: state.currentTime, duration: state.duration })),
    player.on('pause', (state) => report({ name: 'pause', target: target(), currentTime: state.currentTime, duration: state.duration })),
    player.on('ended', (state) => {
      report({ name: 'ended', target: target(), currentTime: state.currentTime, duration: state.duration });
      if (!listened) {
        listened = true;
        report({ name: 'listen', target: target(), currentTime: state.currentTime, duration: state.duration, percent: 100 });
      }
      // No reset() here: a final timeupdate after `ended` (browsers emit one at
      // end-of-media) would re-credit a second `listen` for the same play. The
      // per-track state resets on trackchange / load instead.
    }),
    player.on('durationchange', ({ duration: next }) => {
      duration = next;
    }),
    player.on('timeupdate', ({ currentTime, duration: next }) => {
      if (Number.isFinite(next) && next > 0) duration = next;
      if (!milestones || !(duration > 0)) return;
      const percent = Math.min(100, Math.round((currentTime / duration) * 100));
      for (const mark of QUARTERS) {
        if (percent >= mark && !fired.has(mark)) {
          fired.add(mark);
          report({ name: 'progress', target: target(), currentTime, duration, percent: mark });
        }
      }
      // Seeking straight to (or past) the end is a skip, not a listen — the
      // 'ended' event is the only authority for a completed listen reached
      // this way. Only a listen already credited before the seek counts.
      if (percent >= 100 && !listened && !fired.has(-1)) {
        listened = true;
        report({ name: 'listen', target: target(), currentTime, duration, percent: 100 });
      }
    }),
    player.on('trackchange', () => reset()),
    // Seeks made inside the player page (scrubber, Home/End keys) never pass through
    // player.seek(), so the wrapper cannot see them. The host forwards the media
    // element's native 'seeked' event — apply the same skip logic to it.
    player.on('seeked', (data) => {
      if (!data) return;
      const { currentTime } = data;
      if (!(duration > 0)) return;
      const percent = Math.round((currentTime / duration) * 100);
      for (const mark of QUARTERS) if (mark < percent) fired.add(mark);
      if (percent >= 100 && !listened) fired.add(-1);
    }),
  ];

  const wrapSeek = player.seek.bind(player);
  (player as unknown as Record<symbol, unknown>)[INSTRUMENTED] = true;
  player.seek = (seconds: number): Promise<void> => {
    report({ name: 'seek', target: target(), currentTime: seconds, duration });
    // A seek past a milestone cancels it — that chunk was skipped, not listened
    // to. A seek to (or past) the end suppresses the timeupdate credit path so
    // a skipped-in listen is never reported; 'ended' remains the authority for
    // plays that reach the end however they got there.
    const seekPercent = duration > 0 ? Math.round((seconds / duration) * 100) : 0;
    for (const mark of QUARTERS) if (mark < seekPercent) fired.add(mark);
    if (seekPercent >= 100 && !listened) fired.add(-1);
    return wrapSeek(seconds);
  };
  const wrapLoad = player.load?.bind(player);
  if (wrapLoad) {
    player.load = (track: TrackInfo): Promise<void> => {
      report({ name: 'load', target: target() });
      reset();
      return wrapLoad(track);
    };
  }

  return () => {
    stops.forEach((stop) => stop());
    player.seek = wrapSeek;
    if (wrapLoad) player.load = wrapLoad;
    delete (player as unknown as Record<symbol, unknown>)[INSTRUMENTED];
    duration = 0;
    reset();
  };
}
