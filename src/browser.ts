import { Player, configure, createPlayer, scan } from './client';
import { connectHost } from './host';
import { createQueue } from './queue';
import { VERSION } from './version';

const api = { Player, createPlayer, configure, scan, createQueue, connectHost, version: VERSION };
const globals = globalThis as unknown as { Playfold?: typeof api; __playfoldLoaded?: boolean };

// Define the global first and flag after: if a sealed global already occupies
// `Playfold`, defineProperty throws and the flag must not claim we loaded.
try {
  Object.defineProperty(globalThis, 'Playfold', {
    value: api,
    writable: false,
    configurable: true,
  });
  globals.__playfoldLoaded = true;
} catch {
  /* a non-configurable Playfold global already exists — leave it alone */
}

if (typeof document !== 'undefined') {
  const run = (): void => {
    scan();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
}
