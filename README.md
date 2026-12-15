# TubeVeil

Hide YouTube recommendations that match your keywords. For each filter you choose whether the video is **covered** (blurred or blocked out, with a hover label showing what matched and an "unhide?" button) or **removed** (it simply doesn't appear).

> Status: early development (v0.1). Chrome / Chromium, Manifest V3.
> Not affiliated with or endorsed by YouTube or Google.

## Features

- **Keyword filters** match the video title and/or the channel name.
  Plain text (case-insensitive, CJK-aware) or `/regex/flags`.
- **Two modes per filter**
  - **Reveal**: the card stays in place but is covered. Hover to see which keyword matched (`Matched "spoiler" · Unhide?`); click to unhide that video for the rest of the session.
  - **Remove**: the card is not shown at all.
- **Per-filter cover parts** (reveal mode): pick any of *thumbnail*, *title*, *channel* (name + avatar), *meta* (views, date, badges).
- **Cover style per filter**: blur or a solid colour. Blur strength and the colour are shared settings.
- **Where it works**: home feed and the watch-page "Up next" sidebar. Search results are a stretch goal.
- **Options page** to add, edit, enable/disable and delete filters, with a "test a title" box.
- **Hover previews are blocked** on covered cards, so hovering doesn't autoplay what you hid.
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
| Pattern | `minecraft` (substring, case-insensitive) or `/\bgta ?6\b/i` (regex) |
| Match in | Title, Channel, or both |
| Mode | Reveal (cover + unhide on hover) or Remove |
| Cover | Thumbnail / Title / Channel / Meta — reveal mode only |
| Style | Blur or Solid — reveal mode only |
| Enabled | Toggle without deleting |

If several filters match one video: **Remove wins**; otherwise the covered parts are the union of all matching filters (a part covered by both a blur and a solid filter is solid), and the hover label lists every matched keyword.

Unhidden videos stay visible until the tab is closed or reloaded.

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
  matcher.test.js   # node --test
  dom.test.js       # jsdom against saved YouTube HTML fixtures
  fixtures/         # real card HTML copied from YouTube DevTools
```

```bash
npm install        # only dev dependency: jsdom
npm test           # node --test test/
```

### When YouTube changes its layout

YouTube changes its markup often. Every selector is in `extension/src/selectors.js`. To fix a breakage:

1. In DevTools, right-click a card → *Copy outerHTML*, and save it in `test/fixtures/`.
2. Update `selectors.js` until `npm test` passes on the new fixture.
3. Open a PR including the fixture.

## Contributing

Issues and PRs welcome. Please keep the extension dependency-free at runtime and permission-light (`storage` + YouTube host access only).

## License

MIT. See `LICENSE`.
