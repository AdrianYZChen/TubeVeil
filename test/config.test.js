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
} = require("../extension/src/config.js");

const DEFAULTS = {
  version: 1,
  enabled: true,
  style: { blurPx: 14, color: "#1f1f1f" },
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
    enabled: true,
  });
  assert.deepEqual(c.filters[1], {
    id: "full",
    pattern: "/gta/",
    fields: ["channel"],
    mode: "remove",
    cover: { thumbnail: false, title: true, channel: false, meta: true },
    style: "solid",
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

test("saveConfig stores a normalised config and rejects on quota errors", async () => {
  const area = fakeArea();
  const saved = await saveConfig({ filters: [{ id: "a", pattern: "x" }, null] }, area);
  assert.deepEqual(area.data[STORAGE_KEY], saved);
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
