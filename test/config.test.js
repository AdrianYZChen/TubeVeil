"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  STORAGE_KEY,
  DEFAULT_CONFIG,
  makeFilter,
  normalizeConfig,
  loadConfig,
  saveConfig,
  encodeConfig,
  storageBytes,
  QUOTA_BYTES_PER_ITEM,
} = require("../extension/src/config.js");

const DEFAULTS = {
  version: 1,
  enabled: true,
  style: { blurPx: 14, color: "#1f1f1f" },
  surfaces: { home: true, upnext: true, search: true, subs: true, shorts: true },
  filters: [],
};

test("DEFAULT_CONFIG matches the data model", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULT_CONFIG)), DEFAULTS);
});

test("normalizeConfig returns defaults for garbage input and never throws", () => {
  const garbage = [undefined, null, 0, 42, "", "config", [], [1, 2], true, () => {}, Symbol("x"), NaN];
  for (const g of garbage) {
    assert.deepEqual(normalizeConfig(g), DEFAULTS, "input: " + String(g));
  }
});

test("normalizeConfig survives throwing getters", () => {
  const evil = {};
  Object.defineProperty(evil, "style", {
    get() {
      throw new Error("boom");
    },
    enumerable: true,
  });
  assert.deepEqual(normalizeConfig(evil), DEFAULTS);
});

test("normalizeConfig fixes bad global fields", () => {
  const c = normalizeConfig({
    enabled: "yes",
    style: { blurPx: "abc", color: "red" },
    surfaces: { home: "no", upnext: 0, bogus: false },
    filters: "nope",
  });
  assert.deepEqual(c, DEFAULTS);
});

test("normalizeConfig clamps blur and keeps valid style", () => {
  assert.equal(normalizeConfig({ style: { blurPx: 999 } }).style.blurPx, 30);
  assert.equal(normalizeConfig({ style: { blurPx: -5 } }).style.blurPx, 4);
  const c = normalizeConfig({ enabled: false, style: { blurPx: 20, color: "#ABCDEF" } });
  assert.equal(c.enabled, false);
  assert.deepEqual(c.style, { blurPx: 20, color: "#ABCDEF" });
});

test("normalizeConfig drops bad filters and fills missing filter fields", () => {
  const c = normalizeConfig({
    filters: [
      null,
      "spoiler",
      42,
      { pattern: "" },
      { pattern: "   " },
      { pattern: 7 },
      { id: "keep", pattern: "spoiler" },
      {
        id: "full",
        pattern: "/gta/",
        fields: ["channel", "bogus"],
        mode: "remove",
        cover: { thumbnail: false, meta: true, extra: true },
        style: "solid",
        enabled: false,
      },
      { pattern: "/(invalid/", fields: [], mode: "weird" },
    ],
  });
  assert.equal(c.filters.length, 3);
  assert.deepEqual(c.filters[0], {
    id: "keep",
    pattern: "spoiler",
    fields: ["title", "channel"],
    mode: "reveal",
    cover: { thumbnail: true, title: true, channel: false, meta: false },
    style: "blur",
    search: "auto",
    enabled: true,
  });
  assert.deepEqual(c.filters[1], {
    id: "full",
    pattern: "/gta/",
    fields: ["channel"],
    mode: "remove",
    cover: { thumbnail: false, title: true, channel: false, meta: true },
    style: "solid",
    search: "auto",
    enabled: false,
  });
  // Invalid regex is kept so the options page can flag it; the matcher skips it.
  assert.equal(c.filters[2].pattern, "/(invalid/");
  assert.match(c.filters[2].id, /^f_[0-9a-z]+$/);
  assert.deepEqual(c.filters[2].fields, ["title", "channel"]);
  assert.equal(c.filters[2].mode, "reveal");
});

test("normalizeConfig gives duplicate ids fresh ones", () => {
  const c = normalizeConfig({ filters: [{ id: "x", pattern: "a" }, { id: "x", pattern: "b" }] });
  assert.equal(c.filters[0].id, "x");
  assert.notEqual(c.filters[1].id, "x");
});

test("normalizeConfig is idempotent and does not mutate its input", () => {
  const raw = { filters: [{ id: "a", pattern: "x", fields: ["title"] }] };
  const before = JSON.stringify(raw);
  const once = normalizeConfig(raw);
  assert.equal(JSON.stringify(raw), before);
  assert.deepEqual(normalizeConfig(once), once);
});

test("makeFilter uses the Add filter defaults", () => {
  const f = makeFilter("spoiler");
  assert.match(f.id, /^f_[0-9a-z]{8}$/);
  const { id, ...rest } = f;
  assert.deepEqual(rest, {
    pattern: "spoiler",
    fields: ["title", "channel"],
    mode: "reveal",
    cover: { thumbnail: true, title: true, channel: false, meta: false },
    style: "blur",
    search: "auto",
    enabled: true,
  });
  assert.notEqual(makeFilter("a").id, makeFilter("a").id);
});

function fakeArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(obj) {
      Object.assign(data, obj);
    },
  };
}

test("loadConfig normalises stored data and falls back on errors", async () => {
  assert.deepEqual(await loadConfig(fakeArea()), DEFAULTS);
  const stored = await loadConfig(fakeArea({ [STORAGE_KEY]: { enabled: false, filters: [{ pattern: "x" }] } }));
  assert.equal(stored.enabled, false);
  assert.equal(stored.filters.length, 1);
  const broken = {
    async get() {
      throw new Error("nope");
    },
  };
  assert.deepEqual(await loadConfig(broken), DEFAULTS);
});

test("saveConfig stores a compact normalised config and rejects on quota errors", async () => {
  const area = fakeArea();
  const saved = await saveConfig({ filters: [{ id: "a", pattern: "x" }, null] }, area);
  assert.equal(area.data[STORAGE_KEY].v, 2);
  assert.deepEqual(normalizeConfig(area.data[STORAGE_KEY]), saved);
  assert.deepEqual(await loadConfig(area), saved);
  assert.equal(saved.filters.length, 1);

  const full = {
    async set() {
      throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
    },
  };
  await assert.rejects(saveConfig(DEFAULTS, full), /QUOTA/);
});

test("per-filter style: migrated from the old global style.type, bad values fixed", () => {
  const old = normalizeConfig({
    style: { type: "solid", blurPx: 10, color: "#000000" },
    filters: [{ id: "a", pattern: "x" }, { id: "b", pattern: "y", style: "blur" }, { id: "c", pattern: "z", style: "glitter" }],
  });
  assert.deepEqual(old.filters.map((f) => f.style), ["solid", "blur", "solid"]);
  assert.deepEqual(old.style, { blurPx: 10, color: "#000000" }, "global type dropped");
  const fresh = normalizeConfig({ filters: [{ id: "a", pattern: "x", style: "glitter" }] });
  assert.equal(fresh.filters[0].style, "blur");
});

test("compact format round-trips every filter setting", () => {
  const cfg = normalizeConfig({
    enabled: false,
    style: { blurPx: 22, color: "#abcdef" },
    filters: [
      { id: "a", pattern: "spoiler", fields: ["title"], mode: "reveal", cover: { thumbnail: true, title: false, channel: true, meta: false }, style: "solid", enabled: true },
      { id: "b", pattern: "/gta ?6/", fields: ["channel"], mode: "remove", cover: { thumbnail: false, title: true, channel: false, meta: true }, style: "blur", search: "always", enabled: false },
      { id: "c", pattern: "ネタバレ", fields: ["title", "channel"], mode: "reveal", cover: { thumbnail: true, title: true, channel: true, meta: true }, style: "blur", enabled: true },
    ],
  });
  const stored = JSON.parse(JSON.stringify(encodeConfig(cfg))); // as Chrome would keep it
  assert.equal(stored.v, 2);
  assert.deepEqual(normalizeConfig(stored), cfg);
});

test("old plain-object configs still load", () => {
  const legacy = { version: 1, enabled: true, style: { type: "solid", blurPx: 14, color: "#1f1f1f" }, filters: [{ id: "a", pattern: "x", mode: "remove" }] };
  const c = normalizeConfig(legacy);
  assert.equal(c.filters[0].mode, "remove");
  assert.equal(c.filters[0].style, "solid");
});

test("corrupt compact entries are dropped, not fatal", () => {
  const c = normalizeConfig({ v: 2, on: 1, b: 14, c: "#000000", f: [["a", "ok", 3], ["b", 5, 3], ["c", "x", "nope"], null, "str", ["d", "   ", 3]] });
  assert.deepEqual(c.filters.map((f) => f.pattern), ["ok"]);
});

test("capacity: 200 typical filters fit in one sync item", () => {
  const words = ["spoiler", "minecraft", "/\\bgta ?6\\b/", "ネタバレ", "final episode", "reaction", "劇透", "leak"];
  const filters = Array.from({ length: 200 }, (_, i) => ({ pattern: words[i % words.length] + " " + i }));
  const bytes = storageBytes(normalizeConfig({ filters }));
  assert.ok(bytes < QUOTA_BYTES_PER_ITEM, bytes + " bytes");
});

test("saveConfig refuses an oversized config without writing", async () => {
  let wrote = false;
  const area = { async set() { wrote = true; } };
  const filters = Array.from({ length: 300 }, (_, i) => ({ pattern: "a much longer keyword phrase " + i }));
  await assert.rejects(saveConfig({ filters }, area), (e) => /quota/i.test(e.message) && e.bytes > QUOTA_BYTES_PER_ITEM);
  assert.equal(wrote, false);
});

test("surface switches: normalised, round-trip compactly, missing means on", () => {
  const off = normalizeConfig({ surfaces: { search: false, shorts: false, extra: false } });
  assert.deepEqual(off.surfaces, { home: true, upnext: true, search: false, subs: true, shorts: false });
  const stored = JSON.parse(JSON.stringify(encodeConfig(off)));
  assert.equal(stored.s, 4 | 16);
  assert.deepEqual(normalizeConfig(stored).surfaces, off.surfaces);
  // A v0.1 compact config has no `s`: every surface stays on.
  const v01 = normalizeConfig({ v: 2, on: 1, b: 14, c: "#000000", f: [] });
  assert.deepEqual(v01.surfaces, DEFAULTS.surfaces);
  const garbage = normalizeConfig({ v: 2, on: 1, b: 14, c: "#000000", s: "x", f: [] });
  assert.deepEqual(garbage.surfaces, DEFAULTS.surfaces);
});

test("per-filter search mode: defaults to auto, bad values fixed, old compact filters are auto", () => {
  const c = normalizeConfig({ filters: [{ id: "a", pattern: "x" }, { id: "b", pattern: "y", search: "always" }, { id: "c", pattern: "z", search: "never" }] });
  assert.deepEqual(c.filters.map((f) => f.search), ["auto", "always", "auto"]);
  const old = normalizeConfig({ v: 2, on: 1, b: 14, c: "#000000", f: [["a", "x", 3]] });
  assert.equal(old.filters[0].search, "auto");
});

test("export -> import round-trips the whole config", () => {
  const { exportData, parseImport } = require("../extension/src/config.js");
  const cfg = normalizeConfig({
    enabled: false,
    style: { blurPx: 9, color: "#abcdef" },
    surfaces: { search: false },
    filters: [{ id: "a", pattern: "x", mode: "remove" }, { id: "b", pattern: "猫", fields: ["channel"], style: "solid" }],
  });
  const file = JSON.stringify(exportData(cfg, new Date("2026-12-16T00:00:00Z")));
  assert.match(file, /"tubeveil":1/);
  assert.deepEqual(parseImport(file), cfg);
  // A bare config, the compact stored form, and a BOM are accepted too.
  assert.deepEqual(parseImport(JSON.stringify(cfg)), cfg);
  assert.deepEqual(parseImport(JSON.stringify(encodeConfig(cfg))), cfg);
  assert.deepEqual(parseImport("\uFEFF" + file), cfg);
});

test("parseImport rejects files that aren't TubeVeil settings", () => {
  const { parseImport } = require("../extension/src/config.js");
  assert.throws(() => parseImport("not json"), /valid JSON/);
  for (const bad of ["{}", "[]", "null", '{"config":{"enabled":true}}', '{"filters":"x"}']) {
    assert.throws(() => parseImport(bad), /TubeVeil settings/, bad);
  }
});

test("mergeConfigs adds new filters, skips duplicates, keeps my settings and unique ids", () => {
  const { mergeConfigs } = require("../extension/src/config.js");
  const mine = normalizeConfig({ style: { blurPx: 20 }, filters: [{ id: "a", pattern: "Spoiler" }, { id: "b", pattern: "x", mode: "remove" }] });
  const theirs = normalizeConfig({
    style: { blurPx: 5 },
    filters: [
      { id: "a", pattern: " spoiler " }, // duplicate (case, spaces)
      { id: "b", pattern: "x" }, // same pattern, other mode: added
      { id: "c", pattern: "new" },
    ],
  });
  const { config, added, skipped } = mergeConfigs(mine, theirs);
  assert.equal(added, 2);
  assert.equal(skipped, 1);
  assert.equal(config.style.blurPx, 20);
  assert.deepEqual(config.filters.map((f) => f.pattern), ["Spoiler", "x", "x", "new"]);
  assert.equal(new Set(config.filters.map((f) => f.id)).size, 4);
});
