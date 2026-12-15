# PLAN.md: TubeVeil v0.1

Goal: a working, open-source MV3 Chrome extension **today** that covers or removes YouTube recommendations matching user keyword filters, on the home feed and the watch-page sidebar, with an options page.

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

Total is about 5–6 hours.

### Manual QA checklist (v0.1)

- [ ] Home feed: reveal filter covers the chosen parts; remove filter hides the card
- [ ] Watch sidebar: same, including after the sidebar's "load more"
- [ ] SPA navigation (home → video → another video → home) stays correct
- [ ] Changing a filter on the options page updates an open tab within about 1 s
- [ ] Master switch off restores everything
- [ ] Chinese keyword matches a Chinese title; full-width `ＧＴＡ` matches `gta`
- [ ] Unhidden video stays visible until reload
- [ ] No console errors; no noticeable scroll jank with about 50 filters

---

## 8. Out of scope for v0.1 (backlog)

- Search results, channel pages, Shorts shelves, end-screen video wall
- Matching on description snippets, duration, or channel ID
- Whole-word matching for Latin text
- Firefox build (MV3 manifest differences), Chrome Web Store listing
- Import/export and filter groups
- Filtering YouTube's data before rendering (the BlockTube approach) as a faster path for remove mode

## 9. Prior art (reference, not dependencies)

- BlockTube (GPL-3.0): https://github.com/amitbl/blocktube. Filters YouTube's data before the page renders; regex support.
- FilterTube (MIT): https://github.com/varshneydevansh/FilterTube. Uses both page data and the rendered page; whitelist mode.

Don't copy GPL code into this MIT repo. Re-implement the ideas.
