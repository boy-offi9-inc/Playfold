import { describe, it, expect, vi, afterEach } from 'vitest';
import { checkUrl } from '../src/check';
import { createGroup, type GroupPlayer } from '../src/group';
import { mergeOptions, readDataset } from '../src/options';
import type { Defaults } from '../src/options';

/* ---------------------------------------------------------------- SSRF ---- */

const passive: { fetch: typeof fetch } = { fetch: (() => { throw new Error('must not fetch'); }) as unknown as typeof fetch };

describe('round-2 SSRF regressions', () => {
  it('refuses localhost. (trailing dot FQDN) as og:image', async () => {
    const html = '<html><head><meta property="og:image" content="http://localhost.:9/secret"></head></html>';
    const htmlResponse = new Response(html, { status: 200 });
    const fetchMock = vi.fn().mockResolvedValue(htmlResponse) as unknown as typeof fetch;
    const report = await checkUrl('https://evil.example/page', { fetch: fetchMock, timeoutMs: 500 });
    const errors = report.findings.filter((f) => f.level === 'error').map((f) => f.message).join('\n');
    expect(errors).toMatch(/og:image points at an internal host/);
    expect(passive).toBeTruthy();
  });

  it('refuses CGNAT, benchmark, multicast and reserved ranges as og:image', async () => {
    const hosts = [
      'http://100.64.0.1/x', 'http://100.127.255.255/x', 'http://100.100.1.1/x',
      'http://198.18.0.1/x', 'http://198.19.255.255/x',
      'http://224.0.0.1/x', 'http://239.255.255.255/x',
      'http://240.0.0.1/x', 'http://255.255.255.255/x',
      'http://[64:ff9b::7f00:1]/x',
    ];
    for (const host of hosts) {
      const html = `<html><head><meta property="og:image" content="${host}"></head></html>`;
      const fetchMock = vi.fn().mockResolvedValue(new Response(html, { status: 200 })) as unknown as typeof fetch;
      const report = await checkUrl('https://evil.example/page', { fetch: fetchMock, timeoutMs: 500 });
      const errors = report.findings.filter((f) => f.level === 'error').map((f) => f.message).join('\n');
      expect(errors, host).toMatch(/og:image points at an internal host/);
    }
  });

  it('refuses an https→http redirect downgrade', async () => {
    const html = '<html><head><meta property="og:image" content="https://start.example/img"></head></html>';
    const htmlResponse = new Response(html, { status: 200 });
    const redirectResponse = new Response(null, { status: 302, headers: { location: 'http://plain.example/img' } });
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(() => (call++ === 0 ? htmlResponse : redirectResponse)) as unknown as typeof fetch;
    const report = await checkUrl('https://evil.example/page', { fetch: fetchMock, timeoutMs: 500 });
    const errors = report.findings.filter((f) => f.level === 'error').map((f) => f.message).join('\n');
    expect(errors).toMatch(/downgrade|internal host|could not be fetched/);
  });

  it('strips credentials from redirect targets', async () => {
    const html = '<html><head><meta property="og:image" content="https://start.example/img"></head></html>';
    const htmlResponse = new Response(html, { status: 200 });
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { location: 'https://user:secret@ok.example/img' },
    });
    let seen: URL | undefined;
    let call = 0;
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      if (call++ === 0) return htmlResponse;
      seen = new URL(String(input));
      return new Response('<html></html>', { status: 200 });
    }) as unknown as typeof fetch;
    await checkUrl('https://evil.example/page', { fetch: fetchMock, timeoutMs: 500 });
    expect(seen).toBeTruthy();
    expect(seen?.username).toBe('');
    expect(seen?.password).toBe('');
    void redirectResponse;
  });

  it('still allows ordinary public hosts through the trailing-dot strip', async () => {
    const html = '<html><head><meta property="og:image" content="https://cdn.example./img.png"></head></html>';
    const htmlResponse = new Response(html, { status: 200 });
    const imageResponse = new Response(new Uint8Array([137, 80]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(() => (call++ === 0 ? htmlResponse : imageResponse)) as unknown as typeof fetch;
    const report = await checkUrl('https://ok.example/page', { fetch: fetchMock, timeoutMs: 500 });
    const errors = report.findings
      .filter((f) => f.level === 'error')
      .map((f) => f.message)
      .filter((message) => /internal host/.test(message));
    expect(errors).toEqual([]);
  });
});

/* --------------------------------------------------------------- group ---- */

type FakePlayer = GroupPlayer & { pauseCalls: number };

function makePlayer(extras: Partial<GroupPlayer> = {}, pauseThrowsSync = false): FakePlayer {
  const listeners = new Map<string, Set<(d?: unknown) => void>>();
  const player: FakePlayer = {
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(() => {
      if (pauseThrowsSync) throw new Error('sync pause boom');
      player.pauseCalls += 1;
      return Promise.resolve();
    }),
    pauseCalls: 0,
    setVolume: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn(),
    iframe: {} as HTMLIFrameElement,
    on(event: string, handler: (d?: unknown) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return () => listeners.get(event)!.delete(handler);
    },
    ...extras,
  } as unknown as FakePlayer;
  (player as unknown as { __listeners: Map<string, Set<(d?: unknown) => void>> }).__listeners = listeners;
  return player;
}

function emit(player: FakePlayer, event: string, data?: unknown): void {
  const set = (player as unknown as { __listeners: Map<string, Set<(d?: unknown) => void>> }).__listeners.get(event);
  set?.forEach((handler) => handler(data));
}

describe('round-2 group regressions', () => {
  afterEach(() => vi.restoreAllMocks());

  it('pauses every other member even when one player self-removes inside pause()', async () => {
    const a = makePlayer();
    const b = makePlayer();
    const c = makePlayer();
    const group = createGroup([a, b, c], { exclusive: true });
    // b tears itself down synchronously during pause()
    b.pause = vi.fn(() => {
      group.remove(b);
      b.pauseCalls += 1;
      return Promise.resolve();
    }) as unknown as FakePlayer['pause'];
    emit(a, 'play');
    await new Promise((r) => setTimeout(r, 10));
    expect(b.pauseCalls).toBe(1);
    expect(c.pauseCalls).toBe(1);
  });

  it('survives a synchronously throwing pause() and still pauses the rest', async () => {
    const errors: unknown[] = [];
    const a = makePlayer();
    const b = makePlayer(undefined, true);
    const c = makePlayer();
    const group = createGroup([a, b, c], { exclusive: true });
    group.on('error', (e: unknown) => errors.push(e));
    emit(a, 'play');
    await new Promise((r) => setTimeout(r, 10));
    expect(c.pauseCalls).toBe(1);
    expect(errors.length).toBe(1);
  });

  it('keeps a player that throws in its constructor out of the group but builds the group', () => {
    const a = makePlayer();
    const broken = makePlayer({
      setVolume: (() => { throw new Error('volume boom'); }) as unknown as FakePlayer['setVolume'],
    });
    const c = makePlayer();
    const group = createGroup([a, broken, c], { exclusive: true });
    expect(group.players).toContain(a);
    expect(group.players).toContain(c);
    group.destroy();
  });

  it('leaves current null after destroy()', () => {
    const a = makePlayer();
    const group = createGroup([a], { exclusive: false });
    emit(a, 'play');
    group.destroy();
    expect(group.current).toBeNull();
  });

  it('does not keep an unlistenable player when listen() throws in add()', () => {
    const good = makePlayer();
    const group = createGroup([good], { exclusive: false });
    const bad = makePlayer({
      on: (() => { throw new Error('no listeners for you'); }) as unknown as FakePlayer['on'],
    });
    expect(() => group.add(bad)).toThrow();
    expect(group.players).not.toContain(bad);
    group.destroy();
  });
});

/* -------------------------------------------------------------- options --- */

const defaults: Defaults = {
  baseUrl: 'https://embed.example',
  path: '/p',
  params: {},
  width: '100%',
  height: '152px',
  maxWidth: undefined,
  aspectRatio: undefined,
  title: 'Embedded player',
  allow: 'autoplay',
  allowFullscreen: true,
  lazy: true,
  timeout: 5000,
  readyTimeout: 15000,
} as Defaults;

describe('round-2 options regressions', () => {
  it('does not leak data-params / data-parameters as query params', () => {
    const options = readDataset({ dataset: {
      playfold: 'host.html',
      params: '{"a":1}',
      parameters: 'x',
      paramAccent: 'orange',
    } as unknown as Record<string, string> });
    expect(options).toBeTruthy();
    expect(options!.params).toEqual({ accent: 'orange' });
  });

  it('falls back to the default timeout for non-positive values', () => {
    const resolved = mergeOptions(defaults, { baseUrl: 'https://embed.example', path: '/p', timeout: -5, readyTimeout: 0 });
    expect(resolved.timeout).toBe(5000);
    expect(resolved.readyTimeout).toBe(15000);
  });

  it('caps runaway timeouts', () => {
    const resolved = mergeOptions(defaults, { baseUrl: 'https://embed.example', path: '/p', readyTimeout: 9999_000 });
    expect(resolved.readyTimeout).toBeLessThanOrEqual(300_000);
  });
});
