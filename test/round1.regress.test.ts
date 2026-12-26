import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkUrl, type CheckOptions } from '../src/check';
import { instrument } from '../src/analytics';
import type { AnalyticsEvent, AnalyticsPlayer } from '../src/analytics';
import { buildOEmbed } from '../src/meta';
import { createQueue } from '../src/queue';
import { connectHost, mediaAdapter } from '../src/host';
import { Player } from '../src/client';
import { PROTOCOL_VERSION } from '../src/protocol';
import type { EventName, PlayerState, TrackInfo } from '../src/protocol';

/* ------------------------------------------------------------------ */
/* check.ts: redirect / SSRF / body-cap regressions                    */
/* ------------------------------------------------------------------ */

const HTML = (extra: string): string =>
  `<!doctype html><html><head><meta property="og:title" content="Page">${extra}</head><body></body></html>`;

function fakeFetch(
  routes: (url: string, init: RequestInit) => Response | undefined,
): typeof fetch & { calls: string[] } {
  const calls: string[] = [];
  const impl = (async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input instanceof URL ? input : input);
    calls.push(url);
    const res = routes(url, init);
    if (res) return res;
    return new Response('nope', { status: 404 });
  }) as typeof fetch & { calls: string[] };
  impl.calls = calls;
  return impl;
}

const run = (f: typeof fetch): ReturnType<typeof checkUrl> =>
  checkUrl('https://page.test/watch', { fetch: f as unknown as CheckOptions['fetch'] } as CheckOptions);

describe('check.ts round-1 regressions', () => {
  it('refuses a redirect that lands on an internal host without fetching it', async () => {
    // og:image redirects at a cloud-metadata endpoint: 'follow' validated only
    // the first URL, so the checker fetched 169.254.169.254 on the attacker's behalf.
    const f = fakeFetch((url) => {
      if (url === 'https://page.test/watch') return new Response(HTML('<meta property="og:image" content="https://public.test/img.png">'), { status: 200 });
      if (url === 'https://public.test/img.png') return new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } });
      return undefined;
    });
    const report = await run(f);
    expect(f.calls.some((c) => c.includes('169.254.169.254'))).toBe(false);
    expect(report.findings.some((x) => x.level === 'error' && x.message.includes('og:image'))).toBe(true);
  });

  it('follows a redirect to another public host as before', async () => {
    const f = fakeFetch((url) => {
      if (url === 'https://page.test/watch') return new Response(HTML('<meta property="og:image" content="https://public.test/img.png">'), { status: 200 });
      if (url === 'https://public.test/img.png') return new Response(null, { status: 302, headers: { Location: 'https://cdn2.test/real.png' } });
      if (url === 'https://cdn2.test/real.png') return new Response(null, { status: 200, headers: { 'Content-Type': 'image/png' } });
      return undefined;
    });
    const report = await run(f);
    expect(f.calls.some((c) => c === 'https://cdn2.test/real.png')).toBe(true);
    expect(report.findings.some((x) => x.level === 'error' && x.message.includes('og:image could not be fetched'))).toBe(false);
  });

  it('refuses IPv4-mapped IPv6 loopback without fetching it', async () => {
    const f = fakeFetch((url) => {
      if (url === 'https://page.test/watch') return new Response(HTML('<meta property="og:image" content="http://[::ffff:127.0.0.1]/x.png">'), { status: 200 });
      return undefined;
    });
    const report = await run(f);
    expect(f.calls.some((c) => c.includes('::ffff:'))).toBe(false);
    expect(report.findings.some((x) => x.level === 'error' && x.message.includes('internal host'))).toBe(true);
  });

  it('refuses .internal and *.nip.io host names', async () => {
    const f = fakeFetch((url) => {
      if (url === 'https://page.test/watch')
        return new Response(
          HTML('<meta property="og:image" content="http://metadata.google.internal/x.png"><meta property="og:audio" content="http://box.nip.io/a.mp3">'),
          { status: 200 },
        );
      return undefined;
    });
    const report = await run(f);
    expect(f.calls.some((c) => c.includes('metadata.google.internal') || c.includes('nip.io'))).toBe(false);
    expect(report.findings.filter((x) => x.level === 'error' && x.message.includes('internal host')).length).toBeGreaterThanOrEqual(2);
  });

  it('validates every og:image value, not just the first', async () => {
    const f = fakeFetch((url) => {
      if (url === 'https://page.test/watch')
        return new Response(
          HTML('<meta property="og:image" content="https://cdn.test/ok.png"><meta property="og:image" content="http://[::ffff:127.0.0.1]/evil.png">'),
          { status: 200 },
        );
      if (url === 'https://cdn.test/ok.png') return new Response(null, { status: 200, headers: { 'Content-Type': 'image/png' } });
      return undefined;
    });
    const report = await run(f);
    expect(f.calls.some((c) => c.includes('::ffff:'))).toBe(false);
    expect(report.findings.some((x) => x.level === 'error' && x.message.includes('internal host'))).toBe(true);
  });

  it('caps the crawler body read instead of buffering unbounded input', async () => {
    // 3 MB streamed in two chunks over the 2 MB cap.
    const f = fakeFetch(() => new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(1024 * 1024).fill(65));
          c.enqueue(new Uint8Array(3 * 1024 * 1024).fill(65));
          c.close();
        },
      }),
      { status: 200 },
    ));
    const report = await run(f);
    expect(report.crawlers.every((c) => c.error?.includes('exceeds'))).toBe(true);
    expect(report.findings.some((x) => x.level === 'warn' && x.message.includes('could not fetch'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* analytics / queue / meta regressions                                */
/* ------------------------------------------------------------------ */

type Listener = (data: unknown) => void;
function fakeAnalyticsPlayer(): AnalyticsPlayer & { emit(name: EventName, data?: unknown): void } {
  const listeners = new Map<EventName, Set<Listener>>();
  return {
    play: async () => undefined,
    pause: async () => undefined,
    seek: async () => undefined,
    on(name, listener) {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      set.add(listener as Listener);
      return () => set.delete(listener as Listener);
    },
    emit(name, data) {
      listeners.get(name)?.forEach((fn) => fn(data));
    },
  };
}
const state = (currentTime: number, duration = 100): PlayerState =>
  ({ currentTime, duration, paused: true, ended: false, volume: 1, muted: false }) as PlayerState;

describe('analytics: one listen per play', () => {
  it('a trailing timeupdate after ended does not re-credit the listen', () => {
    const events: AnalyticsEvent[] = [];
    const player = fakeAnalyticsPlayer();
    instrument(player, { handler: (e) => events.push(e), target: 'x' });
    player.emit('play', state(0));
    player.emit('timeupdate', { currentTime: 80, duration: 100 });
    player.emit('ended', state(100));
    player.emit('timeupdate', { currentTime: 100, duration: 100 });
    expect(events.filter((e) => e.name === 'listen').length).toBe(1);
  });

  it('a new track via load resets the per-track state', () => {
    const events: AnalyticsEvent[] = [];
    const player = fakeAnalyticsPlayer();
    instrument(player, { handler: (e) => events.push(e), target: 'x' });
    player.emit('ended', state(100));
    player.emit('trackchange', { src: 'https://a.test/2.mp3', title: 'Two' });
    player.emit('ended', state(100));
    expect(events.filter((e) => e.name === 'listen').length).toBe(2);
  });
});

describe('queue: one end-of-track, one advance', () => {
  const tracks: TrackInfo[] = [
    { src: 'https://a.test/1.mp3', title: 'One' },
    { src: 'https://a.test/2.mp3', title: 'Two' },
    { src: 'https://a.test/3.mp3', title: 'Three' },
  ];
  function fakeQueuePlayer() {
    const listeners = new Map<string, Set<(data: unknown) => void>>();
    const loaded: TrackInfo[] = [];
    const player = {
      async load(track: TrackInfo): Promise<void> {
        loaded.push(track);
      },
      async getState(): Promise<PlayerState> {
        return state(0);
      },
      async seek(): Promise<void> {
        return undefined;
      },
      on(name: string, listener: (data: unknown) => void): () => void {
        const set = listeners.get(name) ?? new Set();
        listeners.set(name, set);
        set.add(listener);
        return () => set.delete(listener);
      },
    };
    const emit = (name: EventName): void => listeners.get(name)?.forEach((fn) => fn(undefined));
    return { player: player as never, loaded, emit };
  }
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

  it('ended plus nexttrack for the same end-of-track advances exactly once', async () => {
    const { player, loaded, emit } = fakeQueuePlayer();
    const queue = createQueue(player, tracks);
    emit('ended');
    emit('nexttrack');
    await flush();
    await flush();
    expect(loaded.length).toBe(1);
    expect(queue.index).toBe(1);
    queue.destroy();
  });

  it('a user-initiated next after an automatic advance still works', async () => {
    const { player, loaded, emit } = fakeQueuePlayer();
    const queue = createQueue(player, tracks);
    emit('ended');
    await flush();
    await queue.next();
    await flush();
    expect(loaded.length).toBe(2);
    expect(queue.index).toBe(2);
    queue.destroy();
  });
});

describe('buildOEmbed: dimension clamping', () => {
  const track = { title: 'Song', url: 'https://a.test/1', playerUrl: 'https://a.test/e/1' };
  it('clamps absurd and fractional values into a sane integer band', () => {
    const huge = buildOEmbed({ ...track, width: 1e300, height: 1e300 });
    expect(huge.width).toBe(10000);
    expect(huge.height).toBe(10000);
    expect(String(huge.width)).not.toMatch(/e\+?300/i);
    const tiny = buildOEmbed({ ...track, width: 0.5, height: 0.2 });
    expect(tiny.width).toBe(1);
    expect(tiny.height).toBe(1);
  });
  it('still honours an oEmbed maxwidth request', () => {
    const out = buildOEmbed({ ...track, width: 800 }, {}, { maxwidth: 320 });
    expect(out.width).toBe(320);
  });
});

/* ------------------------------------------------------------------ */
/* wire regressions: host string-allowedOrigins + uncloneable state     */
/* ------------------------------------------------------------------ */

describe('host wire regressions', () => {
  function harness() {
    const listeners: Array<(e: MessageEvent) => void> = [];
    const posted: Array<{ message: unknown; target: string }> = [];
    const parent = { postMessage: (m: unknown, t: string) => posted.push({ message: m, target: t }) } as unknown as Window;
    vi.stubGlobal('window', {
      parent,
      addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.push(fn),
      removeEventListener: () => undefined,
    });
    const el = {
      currentTime: 0, duration: 10, paused: true, ended: false, volume: 1, muted: false,
      addEventListener: () => undefined, removeEventListener: () => undefined,
    } as unknown as HTMLMediaElement;
    const send = (command: Record<string, unknown>, origin = 'https://embed.test', source: Window = parent): void =>
      listeners.forEach((fn) => fn({ data: command, source, origin } as MessageEvent));
    return { parent, posted, el, send };
  }

  it('coerces a string allowedOrigins instead of iterating its characters', () => {
    const { parent, posted, el, send } = harness();
    const connection = connectHost(mediaAdapter(el), { parent, allowedOrigins: 'https://embed.test' } as never);
    posted.length = 0; // drop the initial ready event
    send({ playfold: PROTOCOL_VERSION, kind: 'command', id: 'c1', name: 'pause' });
    expect(posted.length).toBe(1);
    expect(posted[0].target).toBe('https://embed.test');
    connection.destroy();
  });

  it('answers an error response when the state cannot be cloned', () => {
    const { posted, el, send } = harness();
    // A non-cloneable payload makes postMessage throw (structured clone rules).
    const throwingParent = {
      postMessage: (m: unknown) => {
        if ((m as { data?: { secret?: symbol } }).data && typeof (m as { data: { secret: symbol } }).data.secret === 'symbol') {
          throw new TypeError('#<Symbol> could not be cloned');
        }
        posted.push({ message: m, target: '*' });
      },
    } as unknown as Window;
    const adapter = mediaAdapter(el);
    adapter.getState = () =>
      ({ ...({ currentTime: 0, duration: 10, paused: true, ended: false, volume: 1, muted: false }), secret: Symbol('nope') }) as PlayerState;
    const connection = connectHost(adapter, { parent: throwingParent });
    posted.length = 0;
    send({ playfold: PROTOCOL_VERSION, kind: 'command', id: 'c9', name: 'getState' }, 'https://embed.test', throwingParent);
    const responses = posted.map((p) => p.message as { kind: string; ok?: boolean; error?: string }).filter((m) => m.kind === 'response');
    expect(responses.length).toBe(1);
    expect(responses[0].ok).toBe(false);
    expect(responses[0].error).toContain('serialized');
    connection.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* client regressions: ready hang, forged no-id response, timer clock   */
/* ------------------------------------------------------------------ */

describe('client regressions', () => {
  const BASE = 'https://player.test';
  function setup(options: Record<string, unknown> = {}) {
    const messageListeners: Array<(e: MessageEvent) => void> = [];
    vi.stubGlobal('window', {
      addEventListener: (_: string, fn: (e: MessageEvent) => void) => messageListeners.push(fn),
      removeEventListener: () => undefined,
    });
    const posted: Array<{ message: unknown; target: string }> = [];
    const iframeWin = { postMessage: (m: unknown, t: string) => posted.push({ message: m, target: t }) } as unknown as Window;
    const loadFns: Array<() => void> = [];
    const iframe = {
      style: {} as CSSStyleDeclaration,
      className: '',
      title: '',
      src: '',
      contentWindow: iframeWin,
      setAttribute: () => undefined,
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'load') loadFns.push(fn);
      },
      remove: () => undefined,
    } as unknown as HTMLIFrameElement;
    const target = {
      ownerDocument: { createElement: () => iframe },
      insertBefore: () => undefined,
    } as unknown as HTMLElement;
    const player = new Player(target, { baseUrl: BASE, path: '/embed', timeout: (options as { timeout?: number }).timeout ?? 5000, ...options });
    const dispatch = (data: unknown, origin = BASE): void =>
      messageListeners.forEach((fn) => fn({ data, source: iframeWin, origin } as MessageEvent));
    return { player, dispatch, loadFns, iframeWin };
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('readyTimeout rejects ready and queued commands instead of hanging them', async () => {
    const { player, loadFns } = setup({ readyTimeout: 20 });
    loadFns.forEach((fn) => fn());
    await expect(player.ready).rejects.toThrow('did not announce ready');
    await expect(player.play()).rejects.toThrow(); // queued-behind-ready must settle, not hang
    player.destroy();
  });

  it('a response envelope without an id never settles a queued command', async () => {
    const { player, dispatch, loadFns } = setup({ readyTimeout: 500 });
    loadFns.forEach((fn) => fn());
    let settled = false;
    void player.getState().then(() => {
      settled = true;
    }).catch(() => undefined); // destroy() at test end rejects it — don't leak an unhandled rejection
    dispatch({ playfold: PROTOCOL_VERSION, kind: 'response', ok: true, data: { currentTime: 666 } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    player.destroy();
  });

  it('a late ready after a readyTimeout stays rejected', async () => {
    const { player, dispatch, loadFns } = setup({ readyTimeout: 20 });
    loadFns.forEach((fn) => fn());
    await expect(player.ready).rejects.toThrow('did not announce ready');
    dispatch({ playfold: PROTOCOL_VERSION, kind: 'event', name: 'ready' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await expect(player.ready).rejects.toThrow('did not announce ready');
    player.destroy();
  });

  it('the command timeout clock starts when the command is sent, not at call time', async () => {
    // readyTimeout 200 vs command timeout 50: the ready announce lands at 60 ms,
    // AFTER the old call-time timer would already have killed the command.
    const { player, dispatch, loadFns, iframeWin } = setup({ readyTimeout: 200, timeout: 50 });
    loadFns.forEach((fn) => fn());
    // answer commands as soon as the client posts them
    (iframeWin as unknown as { postMessage: (m: unknown, t: string) => void }).postMessage = (m: unknown) => {
      const command = m as { kind: string; id: string };
      if (command.kind === 'command') {
        dispatch({ playfold: PROTOCOL_VERSION, kind: 'response', id: command.id, ok: true, data: { currentTime: 0 } });
      }
    };
    setTimeout(() => dispatch({ playfold: PROTOCOL_VERSION, kind: 'event', name: 'ready' }), 60);
    await expect(player.play()).resolves.toBeUndefined();
    player.destroy();
  });
});

/* ------------------------------------------------------------------ */
/* follow: a stale out-of-range index must not throw                    */
/* ------------------------------------------------------------------ */

describe('follow: queue/playlist index mismatch', () => {
  it('ignores an out-of-range change instead of throwing', async () => {
    const { follow } = await import('../src/playlist');
    const selections: number[] = [];
    const playlist = {
      select(index: number): void {
        if (index > 1) throw new RangeError('outside the list');
        selections.push(index);
      },
    };
    let changeListener: ((c: { index: number; track: unknown }) => void) | undefined;
    const queue = { on: (_: string, fn: (c: { index: number; track: unknown }) => void) => { changeListener = fn; return () => undefined; } };
    follow(playlist as never, queue as never);
    changeListener?.({ index: 0, track: undefined });
    expect(() => changeListener?.({ index: 5, track: undefined })).not.toThrow();
    expect(selections).toEqual([0]);
  });
});
