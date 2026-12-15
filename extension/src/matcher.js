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
    if (re) return { test: (text) => re.test(normalize(text)), label, filter };

    const needle = normalize(pattern);
    if (!needle) return null;
    return { test: (text) => normalize(text).includes(needle), label, filter };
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

  // video = { id, title, channel }
  // -> { action: "none" | "remove" | "cover", parts, styles, labels }
  // styles[part] is "blur" | "solid" for covered parts, else null. When filters
  // disagree on a part, "solid" wins (it hides more).
  function evaluate(video, compiledFilters) {
    const removeLabels = [];
    const coverLabels = [];
    const parts = emptyParts();
    const styles = emptyStyles();

    for (const cf of compiledFilters || []) {
      if (!cf || !cf.filter || cf.filter.enabled === false) continue;
      const f = cf.filter;
      const fields = Array.isArray(f.fields) ? f.fields : ["title", "channel"];
      const hit = fields.some((field) => cf.test((video && video[field]) || ""));
      if (!hit) continue;

      if (f.mode === "remove") {
        if (!removeLabels.includes(cf.label)) removeLabels.push(cf.label);
      } else {
        if (!coverLabels.includes(cf.label)) coverLabels.push(cf.label);
        const cover = f.cover || {};
        const style = f.style === "solid" ? "solid" : "blur";
        for (const p of PART_NAMES) {
          if (!cover[p]) continue;
          parts[p] = true;
          if (styles[p] !== "solid") styles[p] = style;
        }
      }
    }

    if (removeLabels.length) return { action: "remove", parts: emptyParts(), styles: emptyStyles(), labels: removeLabels };
    if (coverLabels.length) return { action: "cover", parts, styles, labels: coverLabels };
    return { action: "none", parts, styles, labels: [] };
  }

  const api = { PART_NAMES, normalize, patternError, patternWarning, compileFilter, compileFilters, evaluate };
  TubeVeil.matcher = api;
  if (typeof module !== "undefined") module.exports = api;
})();
