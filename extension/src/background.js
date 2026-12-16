// Service worker: opens the options page once, on first install, so new users
// find where to add filters. Nothing else runs here (no permissions needed).
"use strict";
chrome.runtime.onInstalled.addListener((details) => {
  if (details && details.reason === "install") chrome.runtime.openOptionsPage();
});
