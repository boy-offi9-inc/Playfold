import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectHost, mediaAdapter } from '../src/host';
import { PROTOCOL_VERSION } from '../src/protocol';
import type { EventMessage } from '../src/protocol';

/**
 * The `waiting`/`playing` events are additive protocol surface (1.11.0+ hosts).
 * These tests prove the media adapter forwards the element's native stall events
 * over the wire with the documented payloads.
 */
describe('buffering events over the wire', () => {
  beforeEach(() => vi.stubGlobal('window', { parent: { postMessage() {} }, addEventListener() {}, removeEventListener() {} }));

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A media element stub whose listeners can be driven by the test. */
  function setup() {
    const posted: EventMessage[] = [];
    const parent = { postMessage: (m: EventMessage) => posted.push(m) } as unknown as Window;
    vi.stubGlobal('window', {
      parent,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    const registry = new Map<string, Array<() => void>>();
    const el = {
      currentTime: 4.25,
      duration: 30,
      paused: false,
      ended: false,
      volume: 1,
      muted: false,
      playbackRate: 1,
      addEventListener: (type: string, fn: () => void) => {
        const list = registry.get(type) ?? [];
        list.push(fn);
        registry.set(type, list);
      },
      removeEventListener: () => undefined,
    } as unknown as HTMLMediaElement;

    const connection = connectHost(mediaAdapter(el), { parent });
    const fire = (type: string): void => {
      for (const fn of registry.get(type) ?? []) fn();
    };
    return { connection, posted, fire, el };
  }

  it('forwards the native waiting event with the current time', () => {
    const { connection, posted, fire } = setup();
    fire('waiting');
    const message = posted.find((m) => m.kind === 'event' && m.name === 'waiting') as EventMessage | undefined;
    expect(message?.data).toEqual({ currentTime: 4.25 });
    connection.destroy();
  });

  it('forwards playing with a full state snapshot', () => {
    const { connection, posted, fire } = setup();
    fire('playing');
    const message = posted.find((m) => m.kind === 'event' && m.name === 'playing') as EventMessage | undefined;
    expect(message?.data).toMatchObject({ currentTime: 4.25, duration: 30, paused: false });
    connection.destroy();
  });

  it('emits both under the current protocol version', () => {
    const { connection, posted, fire } = setup();
    fire('waiting');
    fire('playing');
    for (const name of ['waiting', 'playing']) {
      const message = posted.find((m) => m.kind === 'event' && m.name === name) as EventMessage;
      expect(message.playfold).toBe(PROTOCOL_VERSION);
    }
    connection.destroy();
  });
});
