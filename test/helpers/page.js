"use strict";
// Shared test helpers (not a test file). Rebuilds a YouTube-like page from the
// saved fixtures, with each card in the container it lives in on YouTube, so
// ancestor-based card selectors (e.g. the sidebar one) are exercised.
const fs = require("node:fs");
const path = require("node:path");

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, "..", "fixtures", name), "utf8");
}

const HOME_GRID_OPEN = '<ytd-rich-grid-renderer><div id="contents">';
const HOME_GRID_CLOSE = "</div></ytd-rich-grid-renderer>";
const SIDEBAR_OPEN =
  '<ytd-watch-next-secondary-results-renderer><div id="items"><ytd-item-section-renderer><div id="contents">';
const SIDEBAR_CLOSE = "</div></ytd-item-section-renderer></div></ytd-watch-next-secondary-results-renderer>";

function pageBody() {
  return (
    HOME_GRID_OPEN +
    fixture("home-card.html") +
    fixture("home-shorts-shelf.html") +
    fixture("home-ad-card.html") +
    HOME_GRID_CLOSE +
    SIDEBAR_OPEN +
    fixture("sidebar-card.html") +
    SIDEBAR_CLOSE
  );
}

function pageHtml() {
  return "<!DOCTYPE html><html><head></head><body>" + pageBody() + "</body></html>";
}

const HOME = {
  id: "X_KKkX4HTU4",
  title: "Clavicular vs 20 Anti-LooksMaxxers | Surrounded",
  channel: "Jubilee",
  kind: "video",
};
const SIDEBAR = {
  id: "BXtDH2IXKY8",
  title: "We Asked a CIA Officer 24 Tough Questions | Honesty Box",
  channel: "LADbible Stories",
  kind: "video",
};

module.exports = { fixture, pageBody, pageHtml, HOME, SIDEBAR };
