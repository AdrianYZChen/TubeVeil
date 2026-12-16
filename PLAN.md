# PLAN.md: TubeVeil

**Status (2026-12-16): v1.0.0 ready.** v0.1, v0.2 and v1.0 (section 8b) are done and checked in Chrome. Next: the user's finishing touches (README rewrite, logo/icons, store screenshots, tutorial video) and the Chrome Web Store listing. Sections 1–7 describe v0.1 as planned; section 7a lists where the build ended up differing.

Goal (v0.1): a working, open-source MV3 Chrome extension that covers or removes YouTube recommendations matching user keyword filters, on the home feed and the watch-page sidebar, with an options page.

This file is written for a Claude Code session. Work phase by phase; each phase ends with its acceptance check passing and a commit.

---

## 0. Working agreements (copy into CLAUDE.md)

- No build step and no runtime dependencies. Plain JS, loaded directly from `extension/`.
- Content scripts are **classic scripts** (MV3 content scripts can't be ES modules). Share code through one global namespace: `globalThis.TubeVeil = {...}`.
- `matcher.js` and `config.js` must also run in Node: end each with `if (typeof module !== "undefined") module.exports = ...`.
- **Every** YouTube DOM selector lives in `selectors.js`. No selector strings anywhere else.
- Permissions: `storage` + host `https://www.youtube.com/*`. Nothing else.
- No network requests, no `eval`, no remote code.
- Run `npm test` before each commit. Commit at the end of every phase.
- If a YouTube selector is uncertain, ask the user for a fixture instead of guessing (see Phase 0).

---

## 1. Data model

```js
// chrome.storage.sync key: "tubeveil.config"
{
  version: 1,
  enabled: true,                       // master switch
  style: {                             // shared by all filters
    blurPx: 14,                        // thumbnail blur; text uses max(8, blurPx*0.6)
    color: "#1f1f1f"                   // solid cover colour
  },
  filters: [
    {
      id: "f_k3x9…",                   // random id
      pattern: "spoiler",              // plain text, or "/regex/flags"
      fields: ["title", "channel"],    // subset of these two
      mode: "reveal",                  // "reveal" | "remove"
      cover: { thumbnail: true, title: true, channel: false, meta: false },
      style: "blur",                   // "blur" | "solid"; solid wins where filters overlap
      enabled: true
    }
  ]
}
```

- `config.js` exports `DEFAULT_CONFIG`, `normalizeConfig(raw)` (fills missing fields, drops bad filters, never throws), `loadConfig()` and `saveConfig(cfg)`.
- sync storage has an 8 KB per-item limit. The object above costs ~170 bytes per filter (full at ~47 filters), so it is **stored compactly**: `{ v: 2, on, b, c, f: [[id, pattern, bits], …] }`, ~25 bytes plus the pattern, so a few hundred filters fit. `normalizeConfig` reads both forms; the options page shows usage and refuses a save that can't fit.
- Unhidden videos for the session are kept in content-script memory (a `Set` of video IDs). They are cleared on tab reload, which is intended.

---

## 2. Matching rules (`matcher.js`)

- `compileFilter(filter)` turns a filter into `{ test(text) → boolean, label }`, or `null` if the regex is invalid.
  - `"/…/flags"` becomes a `RegExp`. Always add the `i` flag unless the pattern contains an uppercase letter and explicit flags. (Keep it simple: always case-insensitive in v0.1.)
  - Otherwise, plain text is matched as a substring after normalisation.
- `normalize(s)`: NFKC (so full-width becomes half-width), lowercase, collapse whitespace.
- There is no `\b` word-boundary matching for plain text, because it breaks Chinese, Japanese and Korean. Whole-word matching for Latin text is a stretch goal.
- `evaluate(video, compiledFilters)` takes `video = { id, title, channel }` and returns
  `{ action: "none" | "remove" | "cover", parts: {thumbnail,title,channel,meta}, labels: [pattern,…] }`.
  - Any matching `remove` filter means action `remove`.
  - Otherwise, any matching `reveal` filter means `cover`, with parts being the OR of the matching filters and labels listing every match.
  - Disabled filters and filters that failed to compile are skipped.

---

## 3. YouTube DOM (`selectors.js`)

**These selectors are starting candidates. Verify them against live fixtures in Phase 0.** YouTube is moving from the older `ytd-*-renderer` cards to `yt-lockup-view-model`, and both can appear on the same page.

```js
CARD_ROOTS = [
  "ytd-rich-item-renderer",                                   // home grid item
  "ytd-watch-next-secondary-results-renderer yt-lockup-view-model", // sidebar (new)
  "ytd-compact-video-renderer",                               // sidebar (legacy)
  // stretch: "ytd-video-renderer" (search)
]
PARTS = {
  thumbnail: ["yt-thumbnail-view-model", "ytd-thumbnail", "[class*='lockup-view-model'][class*='content-image']"],
  title:     ["#video-title", "[class*='lockup-metadata-view-model'][class*='title']", "h3"],
  channel:   ["ytd-channel-name", "#avatar-link", "yt-decorated-avatar-view-model",
              "[class*='content-metadata-view-model'] [class*='metadata-row']:first-child"],
  meta:      ["#metadata-line", "ytd-badge-supported-renderer",
              "[class*='content-metadata-view-model'] [class*='metadata-row']:not(:first-child)"],
}
HOVER_PREVIEW = ["ytd-video-preview", "#inline-preview-player"]
```

Extracting data from a card (`extractVideo(card)`):
- **id**: the first `a[href*="/watch?v="]`, then read the `v` URL parameter. Skip cards without an id, such as ads, Shorts shelves and playlists in v0.1.
- **title**: text of the title node; fall back to the link's `title` attribute, then `aria-label`.
- **channel**: text of the first channel node; fall back to `""`.
- Skip `ytd-rich-item-renderer` items that contain no watch link (Shorts, posts, ads).

---

## 4. Content script behaviour (`content.js`)

1. **Startup** (`run_at: document_start`): inject the `tv-pending` style. Cards not yet checked get `visibility:hidden` until processed, so there's no flash. Load the config and compile the filters.
2. **Scan**: one `MutationObserver` on `document.documentElement` (`childList`, `subtree`). Batch the work with `requestAnimationFrame`: collect the card roots that were added or changed, then process them.
3. **Card recycling (important)**: YouTube reuses card elements for new videos. Store `card.dataset.tvKey = id + "|" + title`. On every pass, recompute the key; if it changed, clear previous effects and re-evaluate. Also re-scan on the `yt-navigate-finish` event.
4. **Apply**
   - `remove`: add `tv-removed` to the card (`display:none !important`).
   - `cover`: add `tv-cover` to each chosen part and `tv-covered` to the card, then add a label element `.tv-label` to the card.
   - `none` or unhidden in this session: remove every `tv-*` class and label.
   - Always mark the card `tv-done`, which clears the pending state.
5. **Reveal UI**: `.tv-label` is absolutely positioned over the card's thumbnail area and appears on card hover. It shows `Matched "kw1", "kw2" · Unhide?`. Clicking it (with `stopPropagation` and `preventDefault`) adds the id to `sessionUnhidden` and re-applies, so the card becomes clean.
6. **Clicks on covered parts**: while covered, `pointer-events:none` on covered parts stops accidental navigation. The label is the only interactive element.
7. **Hover preview**: on `pointerenter` of a covered card, add `tv-no-preview` to `<html>`; remove it on `pointerleave`. CSS: `html.tv-no-preview :is(ytd-video-preview, #inline-preview-player) { display:none !important }`.
8. **Live config**: on `chrome.storage.onChanged`, recompile, clear every `tvKey`, and re-scan everything. No page reload is needed.
9. **Master switch off**: strip all effects and stop processing; keep the observer, which does nothing while off.

### `content.css`

```css
.tv-cover { position: relative; }
html[data-tv-style="blur"]  .tv-cover { filter: blur(var(--tv-blur)); }
html[data-tv-style="solid"] .tv-cover::after {
  content: ""; position: absolute; inset: 0; background: var(--tv-color); border-radius: 8px; z-index: 2;
}
.tv-covered .tv-cover { pointer-events: none; }
.tv-removed { display: none !important; }
.tv-label { /* hidden by default, shown on .tv-covered:hover */ }
```

The content script sets `--tv-blur`, `--tv-color` and `data-tv-style` on `<html>` from the config. Some elements (such as `<img>`) can't hold `::after`. If the solid cover fails on a part, put the class on that part's nearest wrapper element instead. Note in a comment in `selectors.js` which parts need this.

---

## 5. Options page (`options/`)

Plain HTML, CSS and JS. Saves immediately with a 300 ms debounce and a "Saved ✓" indicator.

- **Global**: master enable toggle; style radio (Blur / Solid colour); blur slider (4–30 px); colour picker.
- **Filters table**, one row per filter: pattern input (red outline plus tooltip if the regex is invalid); Title / Channel checkboxes; mode select; four cover checkboxes, disabled when mode = remove; enabled toggle; delete button.
- **Add filter**: a pattern field plus Enter. Defaults: fields both, mode reveal, cover thumbnail + title, enabled.
- **Test box**: enter a sample title and channel to see the `evaluate()` result live (action, parts, labels).
- Stretch: import/export JSON, drag-to-reorder.

## 6. Popup (`popup/`)

Master toggle, the number of cards covered and removed on the current tab (from a `chrome.tabs.sendMessage` count query), and an "Open options" button.

---

## 7. Phases for today

| # | Phase | Est. | Acceptance |
|---|---|---|---|
| 0 | **Scaffold + fixtures**: manifest, folders, `package.json` (`jsdom` dev dependency, `"test": "node --test test/"`), MIT `LICENSE`, placeholder icons. **The user saves 3–4 fixtures** (home card, sidebar card, home Shorts shelf, ad card) to `test/fixtures/` via DevTools → Copy outerHTML. | 30m | Extension loads unpacked with no errors; `npm test` runs. |
| 1 | `matcher.js` + `config.js` + `matcher.test.js` | 45m | Tests cover: substring, CJK substring, full-width input, regex, invalid regex returns null, remove beats reveal, parts union, labels, disabled skipped, `normalizeConfig` on garbage input. |
| 2 | `selectors.js` + `extractVideo` + `dom.test.js` | 45m | jsdom: every fixture card yields the correct `{id,title,channel}`; Shorts and ads are skipped; every part selector finds its node. |
| 3 | `content.js` **remove mode** + observer + recycling | 1h | Manually: a filter on a visible title removes it on home and sidebar; infinite scroll works; navigating home → watch → home stays correct; no flash. |
| 4 | **Cover + reveal** + styles + hover-preview block | 1h | Blur and solid both work per part; the label shows the matched keywords; Unhide works and survives YouTube redrawing the card; hovering a covered thumbnail doesn't start a preview; covered cards aren't clickable except the label. |
| 5 | **Options page** + live reload | 1h | Add, edit and delete filters reflect on an open YouTube tab without reloading; invalid regex is flagged; the test box works. |
| 6 | Popup, polish, README screenshots, tag `v0.1.0` | 30m | Manual QA checklist below passes. |

Total is about 5–6 hours. All phases are done.

### Manual QA checklist (v0.1): passed 2026-12-15

- [x] Home feed: reveal filter covers the chosen parts; remove filter hides the card
- [x] Watch sidebar: same, including after the sidebar's "load more"
- [x] SPA navigation (home → video → another video → home) stays correct
- [x] Changing a filter on the options page updates an open tab within about 1 s
- [x] Master switch off restores everything
- [x] Chinese keyword matches a Chinese title; full-width `ＧＴＡ` matches `gta`
- [x] Unhidden video stays visible until reload
- [x] No console errors; no noticeable scroll jank with about 50 filters

## 7a. Where v0.1 differs from the plan above

Found or decided while building; the code and tests are the source of truth.

- **DOM (verified against fixtures):** home and sidebar both use `yt-lockup-view-model`; the planned legacy selectors (`#video-title`, `ytd-channel-name`, `#metadata-line`) don't appear on current YouTube and are kept only as fallbacks. YouTube's class names are camelCase (`ytContentMetadataViewModelMetadataRow`), not the hyphenated form in section 3. *Channel* = avatar + name + verified tick; *meta* = views, date, the ▷ icon and "·" separators.
- **State as data attributes, not classes** (`data-tv-done`, `data-tv-key`, `data-tv-state`, `data-tv-cover`, `data-tv-cover-style`): YouTube may rewrite `class` on re-render, which could strand a card hidden by the pending style. The pending and hover-preview CSS is generated from `selectors.js`.
- **Style is per filter** (`filter.style`: blur | solid); blur strength and colour stay global. When filters overlap on a part, solid wins. The old global `style.type` is migrated into each filter.
- **Compact storage:** the object in section 1 filled the 8 KB sync quota at ~47 filters, so it's stored as `{ v: 2, on, b, c, f: [[id, pattern, bits]] }`. The options page shows usage.
- **Regex rule:** a pattern is a regex only if it is `/…/` followed by real flag letters (`dgimsuvy`), so `/r/gaming` is plain text. Slash-prefixed plain text (e.g. `/(oops`) gets an amber warning.
- **Clicks on covered cards:** anything that opens the video is blocked; the channel link, avatar and ⋮ menu stay usable unless the channel part is covered.
- **Hover preview:** YouTube lays its preview player *over* the card, outside it in the DOM. Hover events on covered cards are stopped before YouTube sees them, and overlays sitting above a covered card (preview elements, or links to the same video) are treated as part of it via `elementsFromPoint`. The preview element (`ytd-video-preview`, player `#inline-preview-player`) was confirmed on Home and search on 2026-12-16.
- **Popup counts** only include cards on the page in view (YouTube keeps earlier pages in the DOM with `hidden`).
- **Tests run the real scripts in jsdom** (content script, options page, popup) with a fake `chrome` API in `test/helpers/`.

---

## 8. v0.2 plan

Same working agreements. Each item needs fixtures from the user before its selectors are written (DevTools → Copy outerHTML).

**Status:** 8.1, 8.2 and 8.3 done and checked in Chrome; released as v0.2.0 (2026-12-16). 8.4 done.

### 8.1 Per-surface on/off switches (done)

- **Decided:** separate switches for Home, Up next, Search results, **Subscriptions & channels** (`/feed/subscriptions`, `/@handle`, `/channel/`, `/c/`, `/user/`) and Shorts. Any other page is "other" and always filtered. Stored as `s`, a bitmask of switched-off surfaces.

General options: switches for **Home**, **Up next** (watch sidebar), **Search results**, and later **Shorts**.

- Decide the surface from the page address when processing a card, not from the card's tag: `/` home, `/watch` up next, `/results` search. Re-check on `yt-navigate-finish` (already done).
- **Open question:** `ytd-rich-item-renderer` (the "home" card) probably also appears on the Subscriptions feed (`/feed/subscriptions`) and channel Videos tabs, so v0.1 likely filters those too, untested. Either fold them into Home or add a "Subscriptions & channels" switch. Confirm with fixtures or a quick check first.
- Storage: add a surfaces bitmask to the compact format (missing = all on). Popup: show which surface the current tab is.

### 8.2 Search results

- **Fixtures (done):** `search-video.html` is the older `ytd-video-renderer` (the v0.1 LEGACY selectors mostly fit; avatar is `#channel-thumbnail`); its description snippet is covered with the title. `search-shorts-shelf.html` is a `grid-shelf-view-model` whose items (`.ytGridShelfViewModelGridShelfItem`) wrap the same Shorts lockup as Home. No other shelves appeared; channel cards are out of scope (user, 2026-12-15).
- **Search-keyword conflict, decided: option (a).** On a results page, filters that match the search query are **paused** for that page; other filters still apply. Read the query from the `search_query` URL parameter. A filter is paused when, after normalisation, the query contains the pattern, a regex pattern matches the query, or the pattern contains the query.
- **User concern to resolve before building:** substring filters that don't match the query exactly can still hide most results. Example: a search for `nightreign` with the filter `elden ring` pauses nothing, yet most results are titled "Elden Ring Nightreign …", so most of the page disappears. Candidates (pick after trying real searches):
  1. **Shared words:** also pause when pattern and query share a significant word (Latin words of 3+ letters; for CJK, a shared 2-character run). Cheap, but still misses the example above.
  2. **Too-broad check:** if one filter would hide more than about half the results on a search page, pause it there and say so ("Paused `elden ring` on this search: it matched 18 of 20 results"). Catches the example; needs a per-page tally before applying.
  3. **Remove becomes reveal on search:** results stay in place but covered, so they're one click away.
  4. **Per-filter "also apply in search" checkbox** as a manual override.

  Leaning: (1) plus (2) by default, (4) as the override, with the label and popup naming the paused filters so it's never silent. Add a setting to turn search pausing off for strict spoiler protection.

  **Decided (2026-12-15):** an exact relation (rule a) pauses the filter. The soft triggers, shared word (1) and too broad (2: a remove filter matching more than half of at least 4 results; sticky until the query changes), **never pause**. They only turn a *remove* filter into a cover (3), using its cover ticks, or thumbnail + title if none are ticked. Reveal filters are unaffected by soft triggers. Per-filter override (4): "Search: always" (filter bit 512) skips all of this; it replaces the global strict setting. The label and popup name paused and softened filters. Implemented in `matcher.searchRelation/searchContext` and `content.js` `findBroadFilters`.
- **Watch card (done):** on wide windows some searches show a `ytd-universal-watch-card-renderer` in a right-hand column (film/show/artist panel: header title, hero trailer, list of videos). Found 2026-12-16 when searching "avengers": its "Avengers: Doomsday" trailers were not filtered. Header, hero and each listed video are separate cards (nothing wraps header + hero); header and hero take the film's name as title, and unhiding one rescans so the other follows. "Play trailer" is never a safe control. The panel is left out of the too-broad count. Fixture: `search-watch-card.html`.
- Tests: pausing rules in `matcher.test.js` (pure function `pausedBy(query, filter)`), search fixtures in `dom.test.js`, end-to-end in `content.test.js`.

### 8.3 Shorts on the home page (done)

- Shelf items are `ytd-rich-item-renderer` containing `ytm-shorts-lockup-view-model(-v2)`; the fixture `home-shorts-shelf.html` already exists.
- ID from `/shorts/ID`; title from the lockup's `h3`; no channel name on these cards, so channel-only filters won't match Shorts (document this).
- Parts: thumbnail, title, and the view count as meta. `/shorts/` links are blocked on covered cards like watch links. The full-screen Shorts player (`/shorts/…`) stays out of scope.

### 8.4 Small items

- README: add `docs/youtube.png` (covered cards on YouTube, with the hover label) once the user provides it.
- ~~Confirm the hover-preview element's tag name~~ Done 2026-12-16: `ytd-video-preview` / `#inline-preview-player`, already in `HOVER_PREVIEW`.
- README screenshot `docs/youtube.png` added (search page); the user plans a better one and a short feature video later.
- **Leak found in the screenshot (fixed 2026-12-16):** search results can show an AI "✦ Summary" box (`ytd-expandable-metadata-renderer`). It is now covered with the title, which also blocks its expand button. Fixture: `search-video-summary.html`.

### Backlog (later)

- Channel pages, end-screen video wall, full-screen Shorts player
- Search widget survey: other search blocks (playlist and Mix results, film results, "Searches related to" cards). Shelves such as "People also watched" are believed to wrap the same `ytd-video-renderer` cards and so are already filtered; confirm. Collect fixtures as they are spotted rather than guessing.
- Notifications menu (bell): fixture saved as `test/fixtures/notification-item.html` (`ytd-notification-renderer`), not used yet
- Matching on description snippets, duration, or channel ID
- Whole-word matching for Latin text
- Firefox build (MV3 manifest differences), Chrome Web Store listing
- Import/export and filter groups
- Filtering YouTube's data before rendering (the BlockTube approach) as a faster path for remove mode

---

## 8b. v1.0 plan (first store release)

Decided with the user 2026-12-16. Same working agreements; still no new permissions. The user handles the human-facing finishing (README rewrite, logo/icons, store screenshots, tutorial video) separately.

| # | Phase | Needs from user | Acceptance |
|---|---|---|---|
| A | **Release plumbing**: popup "Reload tab" button when the content script isn't running (no permission needed for `tabs.reload`); open the options page once on first install (`background.js` service worker, `onInstalled` reason `install`); `npm run pack` builds `tubeveil-X.Y.Z.zip` from `extension/`; `PRIVACY.md`; manifest/package versions must match (test). | – | Tests; manual: fresh install opens options, old tab shows the Reload button. |
| B | **Options**: export filters + settings to a `.json` file, import (merge or replace, validated by `normalizeConfig`, refuses what won't fit the quota); "Deleted `x` · Undo" for a few seconds after deleting a filter. | – | jsdom tests; manual round trip. |
| C | **Lockup fallback**: any `yt-lockup-view-model` not inside a known card is a card, so surfaces moving to the new layout (search, channel pages, playlists/Mixes) keep working. | Spot-check search + a channel page | `dom.test.js` with a bare lockup; manual. |
| D | **Notifications bell**: items in the bell menu (`ytd-notification-renderer`) are cards; title = the uploaded video's title (after "uploaded: "), channel = the first span. Parts: video thumbnail, message text, avatar. Always filtered (surface "other"); Remove hides the item. | Chrome check | Fixture `notification-item.html`. |
| E | **Watch-page end screens**: in-video end-screen tiles (last ~20 s), the end-of-video wall, and the autoplay "Up next" countdown. Cover/remove like cards; covered tiles can't be clicked. Surface: Up next switch. | Fixtures `endscreen-cards.html`, `endscreen-wall.html`, `endscreen-autonav.html` | `dom.test.js` + manual. |
| F | **Search widget survey**: playlist and Mix results, movie results, shelves ("People also watched", "Latest from", "For you", "Top news"), "Searches related to", podcast/episode shelves. Confirm which are already filtered; add the rest. | Survey tables + fixtures (`search-*.html`) | One fixture test per block; manual. |
| G | **Release**: version 1.0.0, README known-limitations update, manual QA pass (below), tag `v1.0.0`, merge to `main`. | QA pass | `npm test`, `npm run pack`. |

**Status (2026-12-16):** A, B, C, D done (C, D need a Chrome check). E done: end wall (`endscreen-wall.html`; the same tiles serve the fullscreen grid), in-video end-screen elements (`endscreen-cards.html`, no channel name) and the autoplay countdown (`endscreen-autonav.html`); needs a Chrome check. Playlists with only /playlist links (`music-playlist.html`, kind "playlist", id `list:ID`) are cards too; playlist links are blocked on covered cards. F done (survey of 6 searches, 2026-12-16): new cards `ytd-movie-renderer` (synopsis covered with the title; genre/cast lists as meta) and `ytd-grid-video-renderer` (Top news, artist shelves; can hold a Short, read as kind "short"). Already covered: Mix and playlist lockups and the artist card (`yt-official-card-view-model`, lockups; left out of the too-broad count), "Latest from" shelves and video series (`ytd-video-renderer`). Sponsored results (`ytd-search-pyv-renderer`) are skipped like ads. Not seen: "Searches related to", podcast shelves. Channel results stay out of scope. Main colour changed to `#ff0033` (user, 2026-12-16). Buttons with white text use `#d6002b` (contrast 5.4:1), accent text `#d6002b` light / `#ff5c77` dark (user, 2026-12-16).

**Decided (2026-12-16): stop autoplay into filtered videos.** When the autoplay countdown's video is covered or removed, TubeVeil clicks the player's own Cancel button (once per countdown) so the filtered video doesn't start. Done: counting down = the card has the countdown-number span; Cancel is `button.ytp-autonav-endscreen-upnext-cancel-button` in the countdown container (fixtures `endscreen-autonav-full.html`, `endscreen-autonav-hidden.html`). "Play Now" stays usable.

**Fixed (2026-12-16): Unhide on end-screen elements.** YouTube's transparent `a.ytp-ce-covering-overlay` sat above the label, so clicks hit the (blocked) link. Player labels now get `z-index: 1000`, and a click on a covered card whose label is under the pointer (`elementsFromPoint`) counts as Unhide.

### Store checklist (user)

- Chrome Web Store developer account (one-time fee).
- Final icons (128 px, artwork ~96 px with padding), at least one 1280×800 screenshot, optional 440×280 promo tile.
- Listing: single-purpose description, permission justifications (`storage`: save filters; host `youtube.com`: read and cover recommendation cards on YouTube only), privacy tab: no data collected, link to `PRIVACY.md`.
- Upload `tubeveil-1.0.0.zip` from `npm run pack`.

### Manual QA checklist (v1.0)

Checked by the user in Chrome, 2026-12-16:

- [x] v0.1 checklist (section 7) still passes
- [x] Home, Up next, search (incl. each new search block), Subscriptions, a channel page, Shorts shelf
- [x] End-screen tiles, end wall and autoplay countdown covered/removed; covered tiles not clickable; autoplay into a filtered video is cancelled
- [x] Bell menu items covered/removed
- [x] Fresh install opens options; an already-open YouTube tab offers Reload in the popup
- [x] Export → import round trip; Undo after delete
- [ ] Zip from `npm run pack` loads via Load unpacked with no errors

## 9. Prior art (reference, not dependencies)

- BlockTube (GPL-3.0): https://github.com/amitbl/blocktube. Filters YouTube's data before the page renders; regex support.
- FilterTube (MIT): https://github.com/varshneydevansh/FilterTube. Uses both page data and the rendered page; whitelist mode.

Don't copy GPL code into this MIT repo. Re-implement the ideas.
