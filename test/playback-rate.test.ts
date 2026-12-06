import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectHost, mediaAdapter } from '../src/host';
import { PROTOCOL_VERSION } from '../src/protocol';
import type { CommandMessage, EventMessage, ResponseMessage } from '../src/protocol';

type Posted = ResponseMessage | EventMessage;

/** Same harness shape as mute.test.ts: fake parent window + media element stub. */
function setup(adapterOverrides: Partial<Parameters<typeof connectHost>[0]> & object = {}) {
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

  const connection = connectHost(
    Object.keys(adapterOverrides).length ? { ...mediaAdapter(el), ...adapterOverrides } : mediaAdapter(el),
    { parent },
  );

  const send = (name: CommandMessage['name'], value?: number): ResponseMessage => {
    const command: CommandMessage = { playfold: PROTOCOL_VERSION, kind: 'command', id: '1', name, value };
    listeners.forEach((fn) => fn({ data: command, source: parent } as MessageEvent));
    const response = posted.find((m) => m.kind === 'response' && (m as ResponseMessage).id === '1') as ResponseMessage;
    posted.length = 0;
    return response;
  };

  return { connection, send, el, posted };
}

describe('setPlaybackRate over the wire', () => {
  beforeEach(() => vi.stubGlobal('window', { parent: { postMessage() {} }, addEventListener() {}, removeEventListener() {} }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sets the speed on a media element adapter', () => {
    const { send, el, connection } = setup();
    expect(send('setPlaybackRate', 1.5).ok).toBe(true);
    expect(el.playbackRate).toBe(1.5);
    expect(send('setPlaybackRate', 1).ok).toBe(true);
    expect(el.playbackRate).toBe(1);
    connection.destroy();
  });

  it('answers a clean error on a player without rate support', () => {
    const { send, connection } = setup({ setPlaybackRate: undefined });
    const response = send('setPlaybackRate', 2);
    expect(response.ok).toBe(false);
    expect(response.error).toContain('does not support playback rate');
    connection.destroy();
  });

  it('rejects zero, negative and absurd speeds', () => {
    const { send, connection } = setup();
    expect(send('setPlaybackRate', 0).ok).toBe(false);
    expect(send('setPlaybackRate', -1).ok).toBe(false);
    expect(send('setPlaybackRate', 17).ok).toBe(false);
    expect(send('setPlaybackRate', undefined).ok).toBe(false);
    connection.destroy();
  });

  it('reports the speed in getState', () => {
    const { send, connection } = setup();
    send('setPlaybackRate', 2);
    const state = send('getState') as ResponseMessage & { data?: { playbackRate?: number } };
    expect(state.data?.playbackRate).toBe(2);
    connection.destroy();
  });
});
