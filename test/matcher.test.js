"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalize,
  compileFilter,
  compileFilters,
  evaluate,
  significantWords,
  searchRelation,
  searchContext,
} = require("../extension/src/matcher.js");

function filter(overrides) {
  return {
    id: "f_test",
    pattern: "spoiler",
    fields: ["title", "channel"],
    mode: "reveal",
    cover: { thumbnail: true, title: true, channel: false, meta: false },
    enabled: true,
    ...overrides,
  };
}

function run(video, filters) {
  return evaluate(video, compileFilters(filters));
}

test("normalize: NFKC, lowercase, collapsed whitespace", () => {
  assert.equal(normalize("  ＧＴＡ　６\n Trailer "), "gta 6 trailer");
  assert.equal(normalize(undefined), "");
});

test("plain text matches as a case-insensitive substring", () => {
  const cf = compileFilter(filter({ pattern: "Spoil" }));
  assert.ok(cf.test("Huge SPOILERS ahead"));
  assert.ok(cf.test("unspoiled")); // substring, not whole-word
  assert.ok(!cf.test("nothing here"));
});

test("plain text collapses whitespace in pattern and text", () => {
  const cf = compileFilter(filter({ pattern: "gta  6" }));
  assert.ok(cf.test("GTA\t6 leaks"));
});

test("CJK substring matches without word boundaries", () => {
  const cf = compileFilter(filter({ pattern: "劇透" }));
  assert.ok(cf.test("【劇透】最終話解說"));
  assert.ok(compileFilter(filter({ pattern: "ネタバレ" })).test("最新話ネタバレ注意"));
  assert.ok(!cf.test("無雷心得"));
});

test("full-width input matches half-width text and vice versa", () => {
  assert.ok(compileFilter(filter({ pattern: "ＧＴＡ" })).test("gta 6 trailer"));
  assert.ok(compileFilter(filter({ pattern: "gta" })).test("ＧＴＡ６"));
});

test("regex patterns are compiled and always case-insensitive", () => {
  const cf = compileFilter(filter({ pattern: "/\\bgta ?6\\b/" }));
  assert.ok(cf.test("GTA 6 trailer"));
  assert.ok(cf.test("gta6"));
  assert.ok(!cf.test("gta 60"));
  assert.ok(compileFilter(filter({ pattern: "/^Final/" })).test("final episode"));
});

test("regex with g flag is not stateful across calls", () => {
  const cf = compileFilter(filter({ pattern: "/spoiler/g" }));
  assert.ok(cf.test("spoiler one"));
  assert.ok(cf.test("spoiler two"));
});

test("regex matches full-width text after normalisation", () => {
  assert.ok(compileFilter(filter({ pattern: "/gta\\s?\\d/" })).test("ＧＴＡ６"));
});

test("invalid regex compiles to null", () => {
  assert.equal(compileFilter(filter({ pattern: "/(unclosed/" })), null);
  assert.equal(compileFilter(filter({ pattern: "/[a-/" })), null);
});

test("empty or missing pattern compiles to null", () => {
  assert.equal(compileFilter(filter({ pattern: "   " })), null);
  assert.equal(compileFilter({}), null);
  assert.equal(compileFilter(null), null);
});

test("a slash-containing plain pattern is treated as text", () => {
  const cf = compileFilter(filter({ pattern: "AC/DC" }));
  assert.ok(cf.test("ac/dc live"));
});

test("no match gives action none", () => {
  const r = run({ id: "a", title: "Cooking pasta", channel: "Chef" }, [filter()]);
  assert.deepEqual(r, {
    action: "none",
    parts: { thumbnail: false, title: false, channel: false, meta: false },
    styles: { thumbnail: null, title: null, channel: null, meta: null },
    labels: [],
    softened: [],
  });
});

test("reveal match gives cover with the filter's parts and label", () => {
  const r = run({ id: "a", title: "Spoiler review", channel: "X" }, [filter()]);
  assert.equal(r.action, "cover");
  assert.deepEqual(r.parts, { thumbnail: true, title: true, channel: false, meta: false });
  assert.deepEqual(r.labels, ["spoiler"]);
});

test("remove beats reveal", () => {
  const r = run({ id: "a", title: "spoiler for minecraft", channel: "X" }, [
    filter({ pattern: "spoiler" }),
    filter({ id: "f2", pattern: "minecraft", mode: "remove" }),
  ]);
  assert.equal(r.action, "remove");
  assert.deepEqual(r.labels, ["minecraft"]);
});

test("cover parts are the union of matching filters; labels list every match", () => {
  const r = run({ id: "a", title: "GTA 6 spoiler", channel: "Rockstar Fan" }, [
    filter({ pattern: "spoiler", cover: { thumbnail: true, title: false, channel: false, meta: false } }),
    filter({ id: "f2", pattern: "rockstar", cover: { thumbnail: false, title: false, channel: true, meta: true } }),
    filter({ id: "f3", pattern: "unrelated", cover: { thumbnail: false, title: true, channel: false, meta: false } }),
  ]);
  assert.equal(r.action, "cover");
  assert.deepEqual(r.parts, { thumbnail: true, title: false, channel: true, meta: true });
  assert.deepEqual(r.labels, ["spoiler", "rockstar"]);
});

test("duplicate labels are listed once", () => {
  const r = run({ id: "a", title: "spoiler", channel: "" }, [filter(), filter({ id: "f2" })]);
  assert.deepEqual(r.labels, ["spoiler"]);
});

test("fields restrict where a filter looks", () => {
  const titleOnly = filter({ fields: ["title"] });
  const channelOnly = filter({ fields: ["channel"] });
  const v = { id: "a", title: "Daily vlog", channel: "Spoiler Central" };
  assert.equal(run(v, [titleOnly]).action, "none");
  assert.equal(run(v, [channelOnly]).action, "cover");
});

test("disabled filters are skipped", () => {
  const r = run({ id: "a", title: "spoiler", channel: "" }, [
    filter({ enabled: false }),
    filter({ id: "f2", pattern: "spoiler", mode: "remove", enabled: false }),
  ]);
  assert.equal(r.action, "none");
});

test("filters that failed to compile are skipped", () => {
  const r = run({ id: "a", title: "(unclosed spoiler", channel: "" }, [
    filter({ pattern: "/(unclosed/", mode: "remove" }),
    filter({ id: "f2" }),
  ]);
  assert.equal(r.action, "cover");
  assert.deepEqual(r.labels, ["spoiler"]);
});

test("evaluate tolerates missing video fields and null compiled entries", () => {
  assert.equal(evaluate({ id: "a" }, [null, compileFilter(filter())]).action, "none");
  assert.equal(evaluate(null, []).action, "none");
});

test("patternError explains unusable patterns and accepts good ones", () => {
  const { patternError } = require("../extension/src/matcher.js");
  assert.equal(patternError("spoiler"), null);
  assert.equal(patternError("/gta ?6/"), null);
  assert.equal(patternError("AC/DC"), null);
  assert.match(patternError("/(unclosed/"), /^Invalid regex: /);
  assert.equal(patternError("   "), "Pattern is empty");
  assert.equal(patternError(undefined), "Pattern is empty");
});

test("only real flag letters make a regex: /r/gaming is plain text", () => {
  const cf = compileFilter(filter({ pattern: "/r/gaming" }));
  assert.ok(cf.test("best of /r/gaming"));
  assert.ok(!cf.test("random rant"), "must not act as the regex /r/");
  assert.ok(compileFilter(filter({ pattern: "/spoil/ims" })).test("SPOIL"));
});

test("patternWarning flags slash patterns that are plain text", () => {
  const { patternWarning } = require("../extension/src/matcher.js");
  assert.match(patternWarning("/(oops"), /plain text/);
  assert.match(patternWarning("/r/gaming"), /plain text/);
  assert.equal(patternWarning("/(oops/"), null, "invalid regex is an error, not a warning");
  assert.equal(patternWarning("/gta/"), null);
  assert.equal(patternWarning("spoiler"), null);
  assert.equal(patternWarning("AC/DC"), null);
  assert.equal(patternWarning(""), null);
});

test("styles: each covered part gets its filter's style; solid wins on overlap", () => {
  const r = run({ id: "a", title: "spoiler gta", channel: "" }, [
    filter({ pattern: "spoiler", style: "blur", cover: { thumbnail: true, title: true, channel: false, meta: false } }),
    filter({ id: "f2", pattern: "gta", style: "solid", cover: { thumbnail: false, title: true, channel: false, meta: true } }),
  ]);
  assert.deepEqual(r.styles, { thumbnail: "blur", title: "solid", channel: null, meta: "solid" });
  const missing = run({ id: "a", title: "spoiler", channel: "" }, [filter({ style: undefined })]);
  assert.equal(missing.styles.thumbnail, "blur", "default is blur");
  const removed = run({ id: "a", title: "spoiler", channel: "" }, [filter({ mode: "remove", style: "solid" })]);
  assert.deepEqual(removed.styles, { thumbnail: null, title: null, channel: null, meta: null });
});

// ---------- v0.2: search pages ----------

const rel = (query, pattern, extra = {}) => searchRelation(query, compileFilter(filter({ pattern, ...extra })));

test("searchRelation: pause when query and filter match each other", () => {
  assert.equal(rel("elden ring nightreign", "elden ring"), "pause", "query contains pattern");
  assert.equal(rel("ＥＬＤＥＮ  Ring", "elden ring"), "pause", "normalised");
  assert.equal(rel("gta", "gta 6 trailer"), "pause", "pattern contains query");
  assert.equal(rel("gta 6 leaks", "/gta ?6/"), "pause", "regex matches query");
  assert.equal(rel("進撃の巨人 最終回", "進撃の巨人"), "pause", "CJK substring");
});

test("searchRelation: soft when they share a significant word", () => {
  assert.equal(rel("elden ring dlc", "ring of fire"), "soft");
  assert.equal(rel("巨人 ネタバレ", "進撃の巨人"), "soft", "shared 2-character CJK run");
  assert.equal(rel("Minecraft speedrun", "speedruns"), null, "words must be equal, not just similar");
});

test("searchRelation: unrelated, short or stop words, regex and 'always' filters", () => {
  assert.equal(rel("nightreign", "elden ring"), null, "left to the too-broad check");
  assert.equal(rel("how to cook", "how it ends"), null, "stop word");
  assert.equal(rel("gt 7 review", "gt sport"), null, "2-letter words don't count");
  assert.equal(rel("gta online", "/gta ?6/"), null, "regex: no shared-word rule");
  assert.equal(rel("elden ring", "elden ring", { search: "always" }), null);
  assert.equal(rel("", "elden ring"), null);
  assert.equal(searchRelation("x", null), null);
});

test("significantWords: Latin words of 3+ letters, CJK 2-character runs", () => {
  assert.deepEqual([...significantWords("The GTA-6 trailer, by Rockstar")].sort(), ["gta", "rockstar", "trailer"]);
  assert.deepEqual([...significantWords("進撃の巨人")], ["進撃", "撃の", "の巨", "巨人"]);
  assert.deepEqual([...significantWords("ネタバレ注意 spoiler")].sort(), ["spoiler", "ネタ", "タバ", "バレ", "レ注", "注意"].sort());
});

test("evaluate with a search context: paused filters are skipped", () => {
  const filters = [filter({ id: "a", pattern: "elden ring", mode: "remove" }), filter({ id: "b", pattern: "boss", mode: "reveal" })];
  const compiled = compileFilters(filters);
  const ctx = searchContext("elden ring dlc", compiled);
  assert.deepEqual([...ctx.paused], ["a"]);
  const r = evaluate({ id: "v", title: "Elden Ring final boss", channel: "" }, compiled, ctx);
  assert.equal(r.action, "cover");
  assert.deepEqual(r.labels, ["boss"]);
});

test("evaluate with a search context: soft remove filters cover instead, reveal unchanged", () => {
  const filters = [
    filter({ id: "a", pattern: "elden ring", mode: "remove", cover: { thumbnail: false, title: false, channel: false, meta: false }, style: "solid" }),
    filter({ id: "b", pattern: "spoiler", mode: "reveal", cover: { thumbnail: false, title: true, channel: false, meta: false } }),
  ];
  const compiled = compileFilters(filters);
  const ctx = { paused: new Set(), soft: new Set(["a", "b"]) };
  const r = evaluate({ id: "v", title: "Elden Ring spoiler ending", channel: "" }, compiled, ctx);
  assert.equal(r.action, "cover");
  assert.deepEqual(r.labels, ["elden ring", "spoiler"]);
  assert.deepEqual(r.softened, ["elden ring"], "reveal filters are never 'softened'");
  // A remove filter with no parts ticked covers thumbnail + title, in its own style.
  assert.deepEqual(r.parts, { thumbnail: true, title: true, channel: false, meta: false });
  assert.equal(r.styles.thumbnail, "solid");
  // Without the context it is removed as usual.
  assert.equal(evaluate({ id: "v", title: "Elden Ring", channel: "" }, compiled).action, "remove");
});
