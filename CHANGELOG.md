# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.11.2] - 2026-12-28

### Security

- **SSRF: `localhost.` (trailing-dot FQDN) is now refused** — it is a valid URL
  that still resolves to the loopback; the private-host check previously let it
  through, both directly and as a redirect target. All trailing dots are
  stripped before the host test.
- **SSRF: CGNAT (`100.64/10`), benchmarking (`198.18/15`), multicast (`224/4`),
  reserved (`240/4`) and NAT64 (`64:ff9b::/96`) ranges are refused** as internal
  hosts.
- **Redirects can no longer downgrade https to http**, and credentials
  (`user:pass@`) in a redirect `Location` are stripped before the next hop.
- **Demo host page locks the wire to same-origin** (`allowedOrigins:
  [location.origin]`) and both demo pages ship a Content-Security-Policy meta
  (`default-src 'none'`, unpkg-only scripts, no connect-src).

### Fixed

- `createGroup` exclusive pause: iterates a snapshot so a player that removes
  itself from inside `pause()` no longer makes the loop skip the remaining
  members, and a synchronously throwing `pause()` can no longer escape into the
  page's event handler (it fires the group `error` event instead).
- `group.add()` listens before pushing, so a player that throws during wiring is
  not left in `group.players` unlistened; one broken member no longer aborts
  `createGroup`; `destroy()` now nulls `current`.
- `readDataset` no longer treats `data-params` / `data-parameters` as query
  parameter attributes (only `data-paramFoo` maps to `?foo`).
- `mergeOptions` falls back to the default (and caps at 5 minutes) for
  non-positive or runaway `timeout` / `readyTimeout` values; `cssSize` treats
  negative sizes as unset instead of emitting `-40px`.
- `browser.ts` sets `__playfoldLoaded` only after the global is defined, so a
  sealed `Playfold` global can no longer leave the flag set while `scan()` never
  ran.
- `cli.ts` warns on unrecognized flags instead of silently ignoring them.
- `metaHandler` clamps `cacheSeconds` to >= 0, matches `oembedPath`
  case-insensitively, and bounds `author_name` to 512 characters in
  `buildOEmbed`.

### Demo

- The control wiring (play/pause labels, seek, time display) is re-attached
  after an accent/theme remount — previously the seek bar went permanently dead
  after the first theme change.
- The seek drag guard works (drag no longer snaps back on the next timeupdate).
- `type=audio` / `type=video` params replace the silently-ignored `kind=` ones.

## [1.11.1] - 2026-12-26

### Security

- **`checkUrl`/asset probes no longer follow redirects blindly** — every hop is
  re-validated against the internal-host rules (`redirect: 'manual'` + a checked
  redirect loop, max 5 hops). An attacker page could previously 302 its
  `og:image` straight at `http://169.254.169.254/…` (or exploit DNS rebinding,
  the same TOCTOU shape) and the checker fetched it.
- **Internal-host refusal closes the notation gaps**: IPv4-mapped IPv6
  (`[::ffff:127.0.0.1]`, hex forms), `.internal` and `*.nip.io` names are now
  refused alongside the existing ranges.
- **Every `og:image` value is validated**, not just the first — platforms often
  keep the last of several tags.
- **Crawler body reads are capped** at 2 MB, so a hostile page cannot stream
  unbounded data into the checker's memory. Responses without a streaming body
  fall back to `text()` (mock compatibility).

### Fixed

- **`player.ready` no longer hangs forever on `readyTimeout`** — it rejects, and
  queued `waitForReady` commands settle with the same error; a late host
  `ready` after the timeout stays rejected.
- **`allowedOrigins` passed as a string no longer kills the host silently** —
  it was iterated character by character (one `postMessage` per character, each
  with a one-character `targetOrigin`, all swallowed). It is coerced to
  `[allowed]`.
- **A response envelope without an `id` can no longer settle a queued
  pre-ready command** with fabricated data — the id must be a string and match
  a sent command.
- **Command timeout clock starts when the command is sent**, not at call time —
  a slow-loading but healthy player page no longer makes every control call
  fail before it is even sent.
- **The host answers an error response when the state cannot be cloned**
  (non-cloneable values made `postMessage` throw, was swallowed, and the parent
  hung to its timeout), and never echoes a non-string command `id`.
- **Analytics credits one `listen` per play** — the trailing `timeupdate` after
  `ended` re-credited a second full listen; per-track state now resets on
  trackchange/load only.
- **One end-of-track advances the queue once** — `ended` and `nexttrack` fire
  together for the same event (headset/lockscreen); background moves are
  coalesced instead of loading two tracks.
- **`follow` tolerates a stale queue index** after the playlist shrinks instead
  of throwing on every later change.
- **oEmbed dimensions are clamped** to integers 1–10000 and a sub-1 `maxwidth`
  no longer floors to `width="0"`.

## [1.11.0] - 2026-12-10

### Added

- **`waiting` and `playing` events** — the host forwards the media element's stall
  cycle, so an embedding page can show its own buffering indicator: `waiting`
  carries `{ currentTime }` when playback paused to refill its buffer, `playing`
  carries a full `PlayerState` once playback resumes. Both are optional in
  `EventMap` (older hosts never send them), like `seeked` in 1.10.0. The default
  UI's own spinner was already wired to these element events; what was missing was
  the wire — a client could not see buffering at all.
- React `PlayfoldPlayer` gains `onSeeked`, `onWaiting` and `onPlaying` props.
- Tests: host unit tests for the new wire events and a real-browser e2e that
  throttles a track's range requests and asserts the client sees `waiting` then
  `playing` (124 unit + 43 e2e assertions).

### Fixed

- **Package**: `exports` map now uses `./`-prefixed keys throughout. The previous
  mixed map made Node reject every subpath import (`ERR_INVALID_PACKAGE_CONFIG`);
  the published 1.10.0 tarball is affected. A packaging smoke test now guards this.
- **Package**: `files` now includes `assets/` so README images resolve on npm.
- **Security**: the link-meta handler no longer lets a request path choose the
  fetch origin (backslash escape); `checkUrl` refuses to fetch `og:image`,
  `og:video` or player URLs pointing at internal hosts (localhost, link-local,
  private ranges) instead of probing them server-side.
- **Security**: oEmbed iframe `width`/`height` fall back to defaults on
  non-numeric track values (attribute-injection guard).
- **Host**: `seek`/`setVolume`/`setPlaybackRate` commands reject non-number wire
  values instead of coercing them (`Number(null) === 0`, `Number([3]) === 3`).
- **Client**: `destroy()` settles `ready` and pending awaited commands instead of
  leaving awaiters hung forever.
- **Queue**: `destroy()` blocks later `add()`, moves and listener registration.

## [1.10.0] - 2026-12-07

### Fixed

- **Successful responses with a missing state resolve instead of rejecting** — a host whose
  `getState()` returns null/undefined answered `ok: true` with no data, which the client
  reported as "Playfold: command failed". The `ok` flag is now the authority; `data` stays
  optional.
- **Double instrumentation fails loudly** — calling `instrument()` twice on the same player
  chained the seek wrappers (duplicate events, a stuck wrapper after a FIFO stop). It now
  throws a clear "already instrumented" error; after `stop()`, re-instrumenting works.

### Added

- **`seeked` event** — the host forwards the media element's native `seeked` (optional in
  `EventMap`; older hosts never send it). Analytics uses it to apply skip-suppression to
  seeks made inside the player page (scrubber, Home/End keys), which previously were
  invisible — only client-side `player.seek()` calls were seen.
- **React `PlayfoldPlayerHandle` gains `setMuted`, `mute`, `unmute`, `toggleMute` and
  `setPlaybackRate`** — the 1.6.0/1.7.0 client features, previously unreachable through
  the React wrapper's ref.

## [1.9.0] - 2026-12-07

### Added

- **Playback-speed button in the default UI** — a text button showing the current
  rate (e.g. `1.5×`); clicking cycles 1× → 1.25× → 1.5× → 2× → back to 1×. It
  follows the host's `setPlaybackRate` command in real time through the media
  element's `ratechange` event, so both control paths stay in sync.
- New `speed` label in `PlayerLabels` (default "Playback speed") for translation.

## [1.8.0] - 2026-12-07

### Fixed

- **Analytics honesty on seeks** — seeking past a quarter milestone (e.g. jumping
  from 0% to 90%) no longer fires those milestones as if they were listened to;
  the skipped chunk is marked skipped. Seeking to (or past) the end no longer
  credits a `listen` from the timeupdate path — `ended` remains the sole
  authority, so a skipped-in play reports exactly one `listen`.
- **Queue after destroy** — `queue.add()` on a destroyed queue is now a no-op
  instead of silently growing a dead array.

### Added

- 3 tests covering the seek-suppression and destroy-guard behavior (118 total).

## [1.7.0] - 2026-12-07

### Added

- **Playback rate control** — `player.setPlaybackRate(rate)` on the client;
  the host accepts multipliers in the range `(0, 16]`.
- `ratechange` event with `{ playbackRate }`, wired to the media element's
  native event.
- `PlayerState.playbackRate` (optional, additive — absent from older hosts, no
  protocol version bump).
- Custom adapters may implement optional `setPlaybackRate?(rate)`; adapters
  without support answer with the same clean "does not support" error as mute.
- Script-tag build (`playfold.global.js`) ships the feature.

## [1.6.0] - 2026-12-06

### Added

- **Mute control** — `player.setMuted(muted)` command, plus convenience
  methods `player.mute()`, `player.unmute()`, `player.toggleMute()`.
- Custom adapters may implement optional mute support with the same graceful
  "does not support" fallback.

## [1.5.0] - 2026-11-27

### Added

- Default tracklist UI — `mountPlaylist()` with follow-current-track behavior
  and bundled playlist CSS.

## [1.4.0]

### Added

- Multi-player groups with exclusive-pause coordination.
- Analytics hooks (`progress`, `listen`, `play` events with percent + duration).
- Cached metadata resolves (`meta` entry point, LRU with error eviction).

## [1.3.1]

### Added

- `check` entry point flags crawlers that are blocked, plus a queue demo.

## [Earlier]

- `player.load()` and a play queue, link previews (origin-checked oEmbed),
  security model (origin-checked `postMessage` both directions), React helper
  entry point, script-tag global build.
