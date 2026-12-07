import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectHost, mediaAdapter } from '../src/host';
import { instrument } from '../src/analytics';
import { PROTOCOL_VERSION } from '../src/protocol';
import type { CommandMessage, EventMessage, ResponseMessage } from '../src/protocol';

type Posted = ResponseMessage | EventMessage;

/** Same harness as mute.test.ts: a fake embedding window + a media element stub. */
function setup(adapterState: unknown = {}) {
  const posted: Posted[] = [];
  const parent = { postMessage: (m: Posted) => posted.push(m) } as unknown as Window;
  const listeners: Array<(e: MessageEvent) => void> = [];
  vi.stubGlobal('window', {
    parent,
    addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.push(fn),
    removeEventListener: () => undefined,
  });
  const el = {
    currentTime: 0,
    duration: Number.NaN,
    paused: true,
    ended: false,
    volume: 1,
    muted: false,
    playbackRate: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLMediaElement;

  const adapter = {
    ...mediaAdapter(el),
    getState: () => adapterState,
  } as unknown as Parameters<typeof connectHost>[0];
  const connection = connectHost(adapter, { parent });

  const send = async (name: CommandMessage['name'], value?: number): Promise<ResponseMessage> => {
    const command: CommandMessage = { playfold: PROTOCOL_VERSION, kind: 'command', id: '1', name, value };
    listeners.forEach((fn) => fn({ data: command, source: parent } as MessageEvent));
    await Promise.resolve();
    await Promise.resolve();
    const response = posted.find((m) => m.kind === 'response' && (m as ResponseMessage).id === '1') as ResponseMessage;
    posted.length = 0;
    return response;
  };

  return { connection, send, el, posted };
}

describe('hardcore bug hunt regressions', () => {
  beforeEach(() => vi.stubGlobal('window', { parent: { postMessage() {} }, addEventListener() {}, removeEventListener() {} }));

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('BUG A: a successful response with a null/undefined state resolves, not rejects', async () => {
    const { send } = setup(null);
    const response = await send('getState');
    expect(response.ok).toBe(true);
    expect(response.data).toBeNull();
    // The client resolves on ok:true — the host said success; a missing state must not
    // be reported as "Playfold: command failed".
    expect(response.error).toBeUndefined();
  });

  it('BUG C: instrumenting the same player twice throws instead of chaining wrappers', () => {
    const { connection } = setup({ currentTime: 0, duration: 100 });
    const player = {
      on: () => () => undefined,
      play: async () => undefined,
      pause: async () => undefined,
      seek: async () => undefined,
    } as unknown as Parameters<typeof instrument>[0];
    const stop = instrument(player, { handler: () => undefined });
    expect(() => instrument(player, { handler: () => undefined })).toThrow(/already instrumented/);
    stop();
    // After a clean stop, re-instrumenting works.
    expect(() => instrument(player, { handler: () => undefined })).not.toThrow();
    void connection;
  });

  it('BUG D: the host forwards the media element seeked event', () => {
    const { posted, el } = setup({ currentTime: 0, duration: 100 });
    // Simulate the media element firing seeked via the adapter subscription.
    const adapterEvents: Array<() => void> = [];
    const el2 = {
      ...el,
      currentTime: 42,
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'seeked') adapterEvents.push(fn);
      },
    } as unknown as HTMLMediaElement;
    const parent2 = { postMessage: (m: Posted) => posted.push(m) } as unknown as Window;
    const adapter = mediaAdapter(el2);
    adapter.subscribe?.(() => undefined);
    // connectHost subscribes with its own emit; use a fresh connection instead.
    const listeners: Array<(e: MessageEvent) => void> = [];
    vi.stubGlobal('window', {
      parent: parent2,
      addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.push(fn),
      removeEventListener: () => undefined,
    });
    connectHost(el2, { parent: parent2 });
    for (const fire of adapterEvents) fire();
    const seeked = posted.find((m) => m.kind === 'event' && m.name === 'seeked');
    expect(seeked).toBeDefined();
    expect((seeked as { data?: { currentTime?: number } }).data?.currentTime).toBe(42);
  });
});
