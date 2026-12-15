# TubeVeil

Hide YouTube recommendations that match your keywords. For each filter you choose whether the video is **covered** (blurred or blocked out, with a hover label showing what matched and an "unhide?" button) or **removed** (it simply doesn't appear).

> Status: v0.1.0, early release. Chrome / Chromium, Manifest V3.
> Not affiliated with or endorsed by YouTube or Google.

<p>
  <img src="docs/options.png" alt="TubeVeil options page: filters table with pattern, match-in, mode, cover parts, style and on/off per filter, plus a test box" width="640">
  <img src="docs/popup.png" alt="TubeVeil popup: on/off switch, 7 covered and 2 removed on this tab, Open options button" width="200">
</p>

## Features

- **Keyword filters** match the video title and/or the channel name.
  Plain text (case-insensitive, CJK-aware) or `/regex/flags`.
- **Two modes per filter**
  - **Reveal**: the card stays in place but is covered. Hover to see which keyword matched (`Matched "spoiler" · Unhide?`); click to unhide that video for the rest of the session.
  - **Remove**: the card is not shown at all.
- **Per-filter cover parts** (reveal mode): pick any of *thumbnail*, *title*, *channel* (name + avatar), *meta* (views, date, badges).
- **Cover style per filter**: blur or a solid colour. Blur strength and the colour are shared settings.
- **Where it works**: home feed and the watch-page "Up next" sidebar. Search results are a stretch goal.
- **Options page** to add, edit, enable/disable and delete filters, with a "test a title" box. Changes apply to open YouTube tabs immediately, no reload needed.
- **Toolbar popup**: master on/off switch and how many cards are covered or removed on the current tab.
- **Covered cards can't be opened by accident**: clicks on the thumbnail and title are blocked (the channel link and ⋮ menu still work), and hover previews don't play.
- **Private**: no network requests, no analytics. Settings live in `chrome.storage.sync`.

## Install (unpacked, for development)

1. Clone this repo.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.
4. Open YouTube, click the TubeVeil icon → **Options** to add filters.

After editing code, click the reload icon on the extension card and refresh YouTube.

## Using filters

| Field | Meaning |
|---|---|
| Pattern | `minecraft` (substring, case-insensitive) or `/\bgta ?6\b/` (regex) |
| Match in | Title, Channel, or both |
| Mode | Reveal (cover + unhide on hover) or Remove |
| Cover | Thumbnail / Title / Channel / Meta — reveal mode only |
| Style | Blur or Solid — reveal mode only |
| Enabled | Toggle without deleting |

If several filters match one video: **Remove wins**; otherwise the covered parts are the union of all matching filters (a part covered by both a blur and a solid filter is solid), and the hover label lists every matched keyword.

A pattern is a regex only when it is wrapped in slashes, optionally followed by flags (`/…/`, `/…/s`). Regexes are always case-insensitive. Anything else, including `/r/gaming` or a regex missing its closing slash, is matched as plain text; the options page shows an amber warning for those.

Unhidden videos stay visible until the tab is closed or reloaded.

### Known limitations (v0.1)

- Shorts, search results, channel pages and the end-screen video wall are not filtered yet.
- Matching uses the title and channel name only (not descriptions).
- Plain-text matching is substring matching: `cat` also matches "category".
- Open YouTube tabs need a refresh after the extension is installed or reloaded.

## Development

```
extension/          # the loadable extension (no build step)
  manifest.json
  src/
    matcher.js      # pure matching logic (also runs in Node for tests)
    config.js       # defaults, schema normalisation, storage helpers
    selectors.js    # ALL YouTube DOM selectors live here
    content.js      # scans cards, applies cover/remove, reveal UI
    content.css     # cover styles
  options/          # options page (HTML/CSS/JS)
  popup/            # toolbar popup: master toggle, counts, open options
test/
  matcher.test.js   # matching rules
  config.test.js    # config normalisation + storage helpers
  dom.test.js       # selectors against saved YouTube HTML fixtures (jsdom)
  content.test.js   # the real content script in jsdom with a fake chrome.storage
  options.test.js   # the real options page in jsdom
  popup.test.js     # the real popup in jsdom
  helpers/          # fixture page builder, fake chrome API
  fixtures/         # real card HTML copied from YouTube DevTools
docs/               # README screenshots
```

```bash
npm install        # only dev dependency: jsdom (Node 18+)
npm test           # node --test test/
```

To see what TubeVeil did to a card, inspect it in DevTools: processed cards carry `data-tv-done`, `data-tv-key` and `data-tv-state` (`covered` / `removed`), and covered parts carry `data-tv-cover` and `data-tv-cover-style`.

### When YouTube changes its layout

YouTube changes its markup often. Every selector is in `extension/src/selectors.js`. To fix a breakage:

1. In DevTools, right-click a card → *Copy outerHTML*, and save it in `test/fixtures/`.
2. Update `selectors.js` until `npm test` passes on the new fixture.
3. Open a PR including the fixture.

## Roadmap

Next (v0.2): search results (filters that match your search are paused on that page), separate on/off switches for Home, Up next and Search, and Shorts on the home page. See `PLAN.md` for details.

## Contributing

Issues and PRs welcome. Please keep the extension dependency-free at runtime and permission-light (`storage` + YouTube host access only).

## License

MIT. See `LICENSE`.
