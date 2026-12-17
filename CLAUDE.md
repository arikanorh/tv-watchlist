# tv-watchlist

Personal TradingView-style watchlist: one static `index.html` (vanilla JS, no build, no backend) with live quotes, a TradingView chart widget and multiple watchlists. Goal: reach several lists quickly, see how each is doing (sentiment %), open a symbol's chart when needed. Live at https://arikanorh.github.io/tv-watchlist/ and https://tv-watchlist.pages.dev (both serve `main`). Owner: arikanorh (personal GitHub, not the work GHE).

Where to read more:
- `docs/ARCHITECTURE.md`: the detailed map of the app (state shape, layout per breakpoint, interactions, own chart, alerts and follow alerts, notes and push, quotes, sync and conflict merge, client log, themes, service worker). Read the section for the area you touch before changing it, and update it in the same commit.
- `DATA-SOURCES.md`: the exact TradingView protocols (websocket framing, scanner payloads, widget postMessage API, BOATS overnight, chart websocket, field catalog).
- `README.md`: the feature and data-channel overview for humans.

## Files

| Path | Role |
|---|---|
| `README.md` | Feature overview, the five TradingView data channels with "if it breaks" notes, tricks worth knowing. Keep it current when a channel or trick changes. |
| `index.html` | The whole app: CSS, markup, JS (~4200 lines). Main deliverable. |
| `core.js` | Logic shared by the page and the relay, one copy: alert / point / follow firing, `noteText`, `usPhase`, `fmtPrice`, the three-way `syncMerge`. Pure; the page loads `core.js?v=<APP_VERSION>` (global `TVCore`), the worker imports it. |
| `test/` | `node --test`, no dependencies (alerts, merge, wiring, relay alarm end to end with fakes). Run by `.github/workflows/test.yml`. |
| `sw.js` | Service worker: instant start from cache (see Versioning). |
| `manifest.webmanifest`, `icons/` | PWA (iOS home screen, standalone) and favicons (`icon-32`, `icon-192`). `background_color` = dock color. |
| `relay/worker.js` | Cloudflare Worker: relays the TradingView quote websocket for non-localhost origins, proxies `/search`, keeps synced lists in a `SyncRoom` Durable Object per code (`/state/<code>` REST, `/sync/<code>` websocket push; legacy KV `tv-watchlist-sync` is read once), Web Push per code (`/push/<code>`) with a server-side alert check while no device is connected. |
| `relay/wrangler.toml`, `relay/README.md` | Worker config + deploy notes. |
| `.github/workflows/deploy-relay.yml` | Deploys the worker on push to `main` when `relay/**` or `core.js` changes (secret `CLOUDFLARE_API_TOKEN`); creates and binds the sync KV namespace. |
| `docs/ARCHITECTURE.md` | Detailed architecture reference (moved out of this file). |
| `DATA-SOURCES.md` | Reverse-engineered TradingView endpoints and their quirks. |
| `reference/` | Git-ignored. Field catalog dump and the user's real TradingView watchlist snapshot. |

## Architecture in brief

Details for every point below are in `docs/ARCHITECTURE.md`.

- **State**: one `state` object in `localStorage` `tvwl.state.v2`; `load()` runs fixes and one-time migrations (recorded in `state.migrated`). Bumping `KEY` would reset everyone's lists. One auto list sits at the end and fills itself: **Earnings** (Reported / Upcoming); it can't be edited by hand. (The Points list was removed in v19.17.)
- **Layout**: mobile first. Phones show one pane at a time (`body[data-view]` = `list` / `chart`) with the list dock at the bottom; at ≥768px `body` is a grid (list 380px | optional details 300px | chart). `placeTools` moves the same nodes between the phone and desktop spots, so check both widths.
- **Interactions**: one delegated `click` handler on `document` dispatches on `data-act`. Sheets go through `openSheet` / `closeSheet` (bottom sheets on phones, dialogs on desktop). Destructive actions ask for a second tap and offer undo.
- **Charts**: the TradingView widget (symbol / interval via the iframe postMessage API, never a reload) and our own Lightweight Charts chart on TradingView's chart websocket. The own chart is the default and the only one with rays, alerts, follow alerts, RSI, measure and long press.
- **Quotes**: quote websocket (direct on localhost, through the relay elsewhere) with BOATS twins overnight, scanner poll as the fallback. `renderQuotes()` patches cells in place.
- **Official feed** (on by default as Fallback): Finnhub (US stocks, regular session) through the relay, which holds the key as the worker secret `FINNHUB_KEY` (`/finnhub/ws`, `/finnhub/quote`; a per-device key is optional), and Binance's public stream (`BINANCE:` pairs), behind `onQuote` (`altApply`), used where TradingView is down / delayed / stale (Prefer: always). The relay's alert check also fills unpriced US stocks from Finnhub. Details in docs/ARCHITECTURE.md.
- **Alerts**: lines in `state.lines` (alert / buy / sell / follow pairs). With a sync code the relay's `SyncRoom` alarm is the single source that fires and pushes; without one the device checks once a minute. Firing and note text (`noteText`, the relay's `pushText`) live once in `core.js`.
- **Sync**: one `SyncRoom` Durable Object per code; every PUT carries `base`, a 409 triggers the three-way `syncMerge` (`core.js`). Lists, flags, sort, lines, seen, pins and the notification log sync; view, symbol, interval and chart options stay per device.
- **Versioning**: bump `APP_VERSION` and the `core.js?v=` script tag together on every push to `main` (a test checks it); deployed pages reload themselves when the live version differs, and `sw.js` serves the shell from cache.
- **Client log**: `clog()` posts to the sync room; read it with `curl https://tv-watchlist-relay.tv-watchlist.workers.dev/log/<CODE>`. A daily cloud routine digests code A1234's log (details in ARCHITECTURE).

## Vocabulary

The owner calls a watchlist's aggregate move **sentiment**: *sentiment yüzdesi* = the list's day % (`listValue`, from `summarySymbols`: equities only, TR → XU100, Krip → USDT pairs only; outside regular hours it uses the extended move); *sentiment grafiği* = its history chart (`renderSentiment`, desktop only). The per-symbol *sentiment bar'ı* of earlier versions is not in 1.0.

## Development workflow

- Dev server: `.claude/launch.json` in `~/workspace/comeon` has `tv-watchlist` → `python3 -m http.server 8787 --directory ~/workspace/orhan/tv-watchlist`; open http://localhost:8787/ (LAN: http://192.168.1.89:8787/). Any static server works.
- Work on `main` (push only when the owner says so). No `gh` CLI; PRs via the GitHub API with the token in macOS Keychain (`github.com`, user `arikanorh`). Repo-local git identity `arikanorh@users.noreply.github.com`.
- Relay deploy is automatic from Actions; manual: `cd relay && CLOUDFLARE_API_TOKEN=… npx wrangler@4 deploy`. Add new page origins to `ALLOWED_ORIGINS` in `worker.js`.
- Verify in the browser after UI changes, at phone width too (an iframe harness works when the pane can't be resized); check `quoteSource`, `ws.readyState`, `Object.keys(quotes).length`, console errors.

## Constraints and decisions

- One page plus `core.js` (logic shared with the relay), no framework, no backend, no build step. Change alert / follow / note-text / merge logic in `core.js` only, with a test (`node --test`).
- Mobile first; information at the top, interaction at the bottom.
- Nothing may depend on the user's logged-in TradingView account. Only on an explicit "listeleri güncelle" request: read `GET /api/v1/symbols_list/custom/` from a TradingView tab the user opened, snapshot to `reference/`, update `seed()`.
- The chart widget is official; the websocket, scanner, symbol search and iframe postMessage API are reverse-engineered and may break without notice. Keep the polling fallback working.
- Replies to the user in Turkish with English technical terms; terse progress updates.

## Known gaps / ideas

- `OANDA:XAUEUR`, `FX_IDC:XAUTRYG`, `INDEX:S5FI` have no scanner data (websocket covers them).
- Ideas: none recorded yet. Section editing is done; see "Sections (groups)" in `docs/ARCHITECTURE.md`.
