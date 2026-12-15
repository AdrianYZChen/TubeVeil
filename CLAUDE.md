# CLAUDE.md

TubeVeil is an MV3 Chrome extension that covers or removes YouTube recommendations matching keyword filters. See `PLAN.md` for the design and phases, and `README.md` for user-facing docs.

## Working agreements

- No build step and no runtime dependencies. Plain JS, loaded directly from `extension/`.
- Content scripts are **classic scripts** (MV3 content scripts can't be ES modules). Share code through one global namespace: `globalThis.TubeVeil = {...}`.
- `matcher.js` and `config.js` must also run in Node: end each with `if (typeof module !== "undefined") module.exports = ...`.
- **Every** YouTube DOM selector lives in `extension/src/selectors.js`. No selector strings anywhere else.
- Permissions: `storage` + host `https://www.youtube.com/*`. Nothing else.
- No network requests, no `eval`, no remote code.
- Run `npm test` before each commit. Commit at the end of every phase.
- If a YouTube selector is uncertain, ask the user for a fixture (DevTools → Copy outerHTML into `test/fixtures/`) instead of guessing.
- Don't copy GPL code (e.g. BlockTube) into this MIT repo.

## Commands

- `npm install`: installs the only dev dependency, jsdom.
- `npm test`: runs `node --test test/`. On Node 18, `node --test` only reports per-file results; run `node test/<file>.test.js` to see individual tests and failures.

## Things to know before changing code

- **State lives in `data-tv-*` attributes** on YouTube's elements, not classes (YouTube may rewrite `class`). The only element TubeVeil adds is `div.tv-label` in covered cards. Content-script code must ignore its own mutations (adding a label), or covered cards get processed twice.
- **Stored config is compact** (`config.js`: `{ v: 2, on, b, c, f: [[id, pattern, bits]] }`) because sync storage allows 8 KB per item. A new setting needs `encodeConfig`/`decodeStored` changes, and `normalizeConfig` must keep accepting older stored forms.
- **Tests run the real scripts in jsdom** (`content.test.js`, `options.test.js`, `popup.test.js`) with the fake `chrome` API in `test/helpers/chrome.js` and fixture pages from `test/helpers/page.js`. Register every jsdom window for the `after()` cleanup, or a failed test can leave timers running and hang `npm test`. Objects created inside a jsdom window fail strict `deepEqual` against Node objects; JSON-copy them first.
- **jsdom has no layout or CSS rendering.** Anything visual (cover boxes, label position, hover previews) needs a manual check in Chrome, or a headless Chrome screenshot of a page with a stubbed `chrome` API.
- **Manual checks are done by the user**, who is new to Chrome extension internals: give exact steps (reload at `chrome://extensions`, refresh the YouTube tab, where to paste console snippets). Test filters can be set from the options page's console via `TubeVeil.config.loadConfig()` / `saveConfig()`.
- Development happens on a branch; releases are tagged `vX.Y.Z`. `PLAN.md` holds the roadmap (section 8 = v0.2).
