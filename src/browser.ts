import { Player, configure, createPlayer, scan } from './client';
import { connectHost } from './host';
import { createQueue } from './queue';
import { VERSION } from './version';

const api = { Player, createPlayer, configure, scan, createQueue, connectHost, version: VERSION };

(globalThis as unknown as { Playfold?: typeof api; __playfoldLoaded?: boolean }).__playfoldLoaded = true;
Object.defineProperty(globalThis, 'Playfold', {
  value: api,
  writable: false,
  configurable: true,
});

if (typeof document !== 'undefined') {
  const run = (): void => {
    scan();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
}
