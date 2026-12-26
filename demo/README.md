# Playfold demo

A dependency-free static demo of [`@boy-offi9-inc/playfold`](https://www.npmjs.com/package/@boy-offi9-inc/playfold),
exercising the **published npm artifact** — both scripts are loaded from unpkg:

- `dist/playfold.global.js` → the client: global `Playfold` (`createPlayer`, `configure`, `scan`, `createQueue`, `connectHost`, `version`)
- `dist/playfold-ui.global.js` → the default player UI: global `PlayfoldUI` (`mountPlayer`, `mountPlaylist`, `follow`, `readParams`, `version`)

No bundler, no build step, no runtime dependencies.

## What it shows

| Section | Feature exercised |
| --- | --- |
| Hero | Repo wordmark (`assets/` copies), SDK version read from the CDN builds |
| Accent picker | 3 accent colors (orange `#f97316`, sky, lime) — updates the page and re-mounts the players with a new `accent` param |
| Theme toggle | Dark (`0b1020`-style) and light variants, players re-mounted with `theme=dark/light`, wordmark variant swaps |
| Audio + video cards | Mounted via `data-playfold` attributes (the CDN build's `scan()`), pointing at `demo/host.html` |
| Control row | Client API only: `play()`, `pause()`, `setMuted()`, `seek()` on the audio player |
| Playlist | `Playfold.createQueue` on the client + `PlayfoldUI.mountPlaylist` + `follow` on the embedding page; row clicks call `queue.jump()`, which sends a `load` command to the same iframe (no reload, autoplay permission retained) |
| Wire events log | Live panel of protocol events (`play`, `pause`, `seeked`, `timeupdate`, …) received over the postMessage wire from the audio player |

## Files

- `index.html` — the demo page (inline CSS/JS)
- `host.html` — the player page embedded in the iframes; hosts `PlayfoldUI.mountPlayer` with `allowLoad: true` and a media-origin allow-list (SoundHelix, MDN cc0-videos)
- `assets/` — wordmark SVGs copied from the repo `assets/` so the demo deploys standalone

## Media

Public-domain / freely usable samples, verified reachable:

- Audio: SoundHelix Song 1–3 (`https://www.soundhelix.com/examples/mp3/SoundHelix-Song-N.mp3`)
- Video: MDN CC0 flower clip (`https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4`)

## Run it

Serve over http (players need a real origin, not `file://`):

```sh
cd demo
python3 -m http.server 8000
# open http://localhost:8000/
```

Works from any base path (a repo checkout, localhost, or GitHub Pages project path): the
page computes `host.html` relative to `location.pathname` and mounts everything on
`location.origin`.

## Notes

- The demo is designed for GitHub Pages via `.github/workflows/pages.yml`, which deploys
  this `demo/` directory on push to `main`.
- `mountPlaylist`/`follow` ship in the `playfold-ui` global build, so the playlist UI works
  without a bundler; `createQueue` comes from the `playfold` client build.
- Transitions use 200–250 ms durations — deliberately nothing faster.
