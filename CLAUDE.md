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
- `npm test`: runs `node --test test/`.
