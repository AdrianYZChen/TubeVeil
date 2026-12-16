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

// A search results page: one video result and a Shorts shelf, plus (with
// watchCard) the film panel in the right-hand column.
function searchBody({ watchCard = false } = {}) {
  return (
    "<ytd-search><ytd-two-column-search-results-renderer>" +
    '<div id="primary"><ytd-section-list-renderer><div id="contents"><ytd-item-section-renderer><div id="contents">' +
    fixture("search-video.html") +
    fixture("search-shorts-shelf.html") +
    "</div></ytd-item-section-renderer></div></ytd-section-list-renderer></div>" +
    (watchCard
      ? '<div id="secondary"><ytd-secondary-search-container-renderer><div id="contents">' +
        fixture("search-watch-card.html") +
        "</div></ytd-secondary-search-container-renderer></div>"
      : "") +
    "</ytd-two-column-search-results-renderer></ytd-search>"
  );
}
function searchPageHtml(opts) {
  return "<!DOCTYPE html><html><head></head><body>" + searchBody(opts) + "</body></html>";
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

const SEARCH = {
  id: "FtutLA63Cp8",
  title: "【東方】Bad Apple!! ＰＶ【影絵】",
  channel: "kasidid2",
  kind: "video",
};

// The bell menu, as YouTube puts it in ytd-popup-container (outside the page).
function withNotifications(html) {
  return html.replace(
    "</body>",
    "<ytd-popup-container><ytd-multi-page-menu-renderer><div id='sections'><yt-multi-page-menu-section-renderer><div id='items'>" +
      fixture("notification-item.html") +
      "</div></yt-multi-page-menu-section-renderer></div></ytd-multi-page-menu-renderer></ytd-popup-container></body>"
  );
}

const NOTIFICATION = {
  id: "UnfOkH4nALI",
  title: "Wasted an Hour and a Half on This",
  channel: "penguinz0",
  kind: "video",
  area: "notifications",
};

// The video player's end wall (12 tiles), inside a player like on /watch.
function withEndWall(html) {
  return html.replace(
    "</body>",
    "<ytd-player><div id='movie_player' class='html5-video-player'>" +
      fixture("endscreen-wall.html") +
      "<div class='ytp-ce-element-container'>" + fixture("endscreen-cards.html") + "</div>" +
      "<div class='ytp-autonav-endscreen'>" + fixture("endscreen-autonav.html") + "</div>" +
      "</div></ytd-player></body>"
  );
}

const WALL_TILE = {
  id: "fb32-VpqBUg",
  title: "'Dune: Part Three' Cast Test How Well They Know Each Other | Vanity Fair",
  channel: "Vanity Fair",
  kind: "video",
  area: "player",
};

module.exports = { fixture, withNotifications, NOTIFICATION, withEndWall, WALL_TILE, pageBody, pageHtml, searchPageHtml, HOME, SIDEBAR, SEARCH };
