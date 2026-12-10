import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildOEmbed } from '../src/meta';
import { checkUrl } from '../src/check';
import { createQueue, type QueuePlayer } from '../src/queue';

describe('security regressions from the 1.11.0 bug hunt', () => {
  it('exports map only uses ./-prefixed keys (Node rejects mixed maps outright)', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const keys = Object.keys(pkg.exports ?? {});
    for (const key of keys) {
      expect(key === '.' || key.startsWith('./'), `exports key "${key}" must start with "./"`).toBe(true);
    }
    expect(pkg.exports['./browser']).toBeDefined();
  });

  it('buildOEmbed falls back to defaults on non-numeric width/height (iframe attribute injection)', () => {
    const evil = buildOEmbed({
      url: 'https://s.example/t',
      title: 'x',
      playerUrl: 'https://s.example/p',
      width: '" onload="alert(1)' as unknown as number,
      height: '" onerror="alert(2)' as unknown as number,
    });
    expect(evil.html).not.toContain('onload');
    expect(evil.html).not.toContain('onerror');
  });

  it('checkUrl refuses to fetch og:* URLs that point at internal hosts (SSRF)', async () => {
    const page = new Response(
      '<html><head><meta property="og:image" content="http://169.254.169.254/latest/meta-data/"></head></html>',
      { headers: { 'content-type': 'text/html' } },
    );
    const fetcher = (async () => page) as unknown as typeof fetch;
    const report = await checkUrl('https://s.example/page', { fetch: fetcher });
    const joined = report.findings.map((i) => i.message).join(' ');
    expect(joined).toContain('internal host');
    expect(joined).not.toContain('could not be fetched');
  });

  it('queue.destroy() stops firing change to listeners added later and blocks add', async () => {
    const loads: Array<Record<string, unknown>> = [];
    const player: QueuePlayer = {
      load: async (track) => {
        loads.push(track as unknown as Record<string, unknown>);
      },
      getState: async () => ({ paused: true, currentTime: 0, duration: 10, muted: false, volume: 1, readyState: 4 } as never),
      seek: async () => undefined,
      on: (() => () => undefined) as QueuePlayer['on'],
    };
    const queue = createQueue(player, [{ src: 'https://s.example/a.wav', title: 'a' }, { src: 'https://s.example/b.wav', title: 'b' }]);
    queue.destroy();
    await expect(queue.next()).rejects.toThrow('destroyed');
    expect(() => queue.add({ src: 'https://s.example/c.wav', title: 'c' })).not.toThrow();
    expect(queue.items).toHaveLength(2);
    let fired = 0;
    queue.on('change', () => {
      fired += 1;
    });
    await expect(queue.jump(0)).rejects.toThrow('destroyed');
    expect(fired).toBe(0);
  });
});
