// Pure matching logic. Runs as a classic content script and in Node (tests).
"use strict";
(function () {
  const TubeVeil = (globalThis.TubeVeil = globalThis.TubeVeil || {});

  const PART_NAMES = ["thumbnail", "title", "channel", "meta"];
  // Only real JS flag letters count, so "/r/gaming" is plain text, not /r/ + flags.
  const REGEX_RE = /^\/(.+)\/([dgimsuvy]*)$/s;
  // g and y make RegExp.test stateful (lastIndex), so they are dropped.
  const ALLOWED_FLAGS = new Set(["i", "m", "s", "u"]);

  // NFKC (full-width -> half-width), lowercase, collapse whitespace.
  function normalize(s) {
    if (typeof s !== "string") return "";
    return s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }

  // "/source/flags" -> RegExp (always case-insensitive in v0.1). Throws on an
  // invalid regex; returns null if the pattern is plain text.
  function parseRegex(pattern) {
    const m = REGEX_RE.exec(pattern);
    if (!m) return null;
    let flags = "i";
    for (const f of m[2]) {
      if (ALLOWED_FLAGS.has(f) && !flags.includes(f)) flags += f;
    }
    return new RegExp(m[1], flags);
  }

  // Why a pattern can't be used, as a message for the options page, or null if it's fine.
  function patternError(pattern) {
    if (typeof pattern !== "string" || !normalize(pattern)) return "Pattern is empty";
    try {
      parseRegex(pattern);
      return null;
    } catch (e) {
      return "Invalid regex: " + e.message;
    }
  }

  // A pattern that works but may not do what was meant, or null.
  function patternWarning(pattern) {
    if (typeof pattern !== "string" || patternError(pattern)) return null;
    if (pattern.trim().startsWith("/") && !REGEX_RE.test(pattern)) {
      return "Matched as plain text. To use a regex, end it with /";
    }
    return null;
  }

  // Returns { test(text) -> boolean, label, filter } or null if unusable
  // (invalid regex or empty pattern).
  function compileFilter(filter) {
    if (!filter || typeof filter.pattern !== "string") return null;
    const pattern = filter.pattern;
    const label = pattern;

    let re;
    try {
      re = parseRegex(pattern);
    } catch (_) {
      return null;
    }
    if (re) return { test: (text) => re.test(normalize(text)), label, filter, regex: true };

    const needle = normalize(pattern);
    if (!needle) return null;
    return { test: (text) => normalize(text).includes(needle), label, filter, needle };
  }

  function compileFilters(filters) {
    return (Array.isArray(filters) ? filters : []).map(compileFilter);
  }

  function emptyParts() {
    return { thumbnail: false, title: false, channel: false, meta: false };
  }
  function emptyStyles() {
    return { thumbnail: null, title: null, channel: null, meta: null };
  }

  // ---------- Search pages ----------
  // On a search page a filter can relate to the query in two ways:
  //   "pause": they match each other (query contains the pattern, a regex
  //            pattern matches the query, or the pattern contains the query).
  //            The filter is off for that search.
  //   "soft":  they share a significant word. A remove filter covers instead
  //            of removing; reveal filters are unchanged.
  // (The content script adds a third trigger for "soft": a remove filter that
  // would hide more than half the results.) Filters set to apply "always" in
  // search are never paused or softened.
  const STOPWORDS = new Set(["the", "and", "for", "with", "you", "your", "how", "why", "what", "from", "this", "that", "are", "was", "not", "all", "new", "its", "who"]);
  const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const TOKEN_RE = /[\p{L}\p{N}]+/gu;

  // Significant words: Latin-script words of 3+ characters (not stopwords);
  // for CJK text, which has no spaces, every 2-character run.
  function significantWords(text) {
    const words = new Set();
    for (const token of normalize(text).match(TOKEN_RE) || []) {
      let run = "";
      let other = "";
      const flushOther = () => {
        if ([...other].length >= 3 && !STOPWORDS.has(other)) words.add(other);
        other = "";
      };
      const flushRun = () => {
        const chars = [...run];
        for (let i = 0; i + 1 < chars.length; i++) words.add(chars[i] + chars[i + 1]);
        run = "";
      };
      for (const ch of token) {
        if (CJK_RE.test(ch)) {
          flushOther();
          run += ch;
        } else {
          flushRun();
          other += ch;
        }
      }
      flushOther();
      flushRun();
    }
    return words;
  }

  // -> "pause" | "soft" | null for one compiled filter and a search query.
  function searchRelation(query, cf) {
    if (!cf || !cf.filter || cf.filter.search === "always") return null;
    const q = normalize(query);
    if (!q) return null;
    if (cf.regex) return cf.test(q) ? "pause" : null;
    if (q.includes(cf.needle) || cf.needle.includes(q)) return "pause";
    const qWords = significantWords(q);
    for (const w of significantWords(cf.needle)) {
      if (qWords.has(w)) return "soft";
    }
    return null;
  }

  // -> { paused: Set<filterId>, soft: Set<filterId> } for a search query.
  function searchContext(query, compiledFilters) {
    const ctx = { paused: new Set(), soft: new Set() };
    for (const cf of compiledFilters || []) {
      const rel = searchRelation(query, cf);
      if (rel === "pause") ctx.paused.add(cf.filter.id);
      else if (rel === "soft") ctx.soft.add(cf.filter.id);
    }
    return ctx;
  }

  // Does this compiled filter match the video (ignoring enabled/search state)?
  function matches(cf, video) {
    const fields = Array.isArray(cf.filter.fields) ? cf.filter.fields : ["title", "channel"];
    return fields.some((field) => cf.test((video && video[field]) || ""));
  }

  const SOFT_DEFAULT_COVER = { thumbnail: true, title: true, channel: false, meta: false };

  // video = { id, title, channel }
  // ctx (optional, search pages) = { paused: Set<id>, soft: Set<id> }
  // -> { action: "none" | "remove" | "cover", parts, styles, labels, softened }
  // styles[part] is "blur" | "solid" for covered parts, else null. When filters
  // disagree on a part, "solid" wins (it hides more). `softened` lists labels
  // of remove filters that only cover here because of the search.
  function evaluate(video, compiledFilters, ctx) {
    const removeLabels = [];
    const coverLabels = [];
    const softened = [];
    const parts = emptyParts();
    const styles = emptyStyles();

    for (const cf of compiledFilters || []) {
      if (!cf || !cf.filter || cf.filter.enabled === false) continue;
      const f = cf.filter;
      if (ctx && ctx.paused.has(f.id)) continue;
      if (!matches(cf, video)) continue;

      const soft = f.mode === "remove" && !!ctx && ctx.soft.has(f.id);
      if (f.mode === "remove" && !soft) {
        if (!removeLabels.includes(cf.label)) removeLabels.push(cf.label);
      } else {
        if (!coverLabels.includes(cf.label)) coverLabels.push(cf.label);
        if (soft && !softened.includes(cf.label)) softened.push(cf.label);
        let cover = f.cover || {};
        if (soft && !PART_NAMES.some((p) => cover[p])) cover = SOFT_DEFAULT_COVER;
        const style = f.style === "solid" ? "solid" : "blur";
        for (const p of PART_NAMES) {
          if (!cover[p]) continue;
          parts[p] = true;
          if (styles[p] !== "solid") styles[p] = style;
        }
      }
    }

    if (removeLabels.length) {
      return { action: "remove", parts: emptyParts(), styles: emptyStyles(), labels: removeLabels, softened: [] };
    }
    if (coverLabels.length) return { action: "cover", parts, styles, labels: coverLabels, softened };
    return { action: "none", parts, styles, labels: [], softened: [] };
  }

  const api = {
    PART_NAMES,
    normalize,
    patternError,
    patternWarning,
    compileFilter,
    compileFilters,
    significantWords,
    searchRelation,
    searchContext,
    matches,
    evaluate,
  };
  TubeVeil.matcher = api;
  if (typeof module !== "undefined") module.exports = api;
})();
