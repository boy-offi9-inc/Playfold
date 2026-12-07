# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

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
