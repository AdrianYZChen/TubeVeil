"use strict";
// Shared test helper (not a test file): a fake chrome.storage.sync + onChanged.
const KEY = "tubeveil.config";

function fakeChrome(initialConfig) {
  const data = initialConfig ? { [KEY]: initialConfig } : {};
  const listeners = [];
  const chrome = {
    _data: data,
    _sets: 0, // number of successful set() calls
    _failWith: null, // set to an Error to make set() reject (e.g. quota)
    storage: {
      sync: {
        async get(key) {
          return key in data ? { [key]: data[key] } : {};
        },
        async set(obj) {
          if (chrome._failWith) throw chrome._failWith;
          chrome._sets++;
          const changes = {};
          for (const k of Object.keys(obj)) changes[k] = { oldValue: data[k], newValue: obj[k] };
          Object.assign(data, obj);
          for (const l of listeners) l(changes, "sync");
        },
      },
      onChanged: {
        addListener(l) {
          listeners.push(l);
        },
      },
    },
    // runtime + tabs, for the content script's message handler and the popup.
    _messageListeners: [],
    _optionsOpened: 0,
    _tabs: [], // what tabs.query resolves to
    _reloaded: [], // tab ids passed to tabs.reload
    _sendMessage: async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    },
    runtime: {
      onMessage: {
        addListener(l) {
          chrome._messageListeners.push(l);
        },
      },
      openOptionsPage() {
        chrome._optionsOpened++;
      },
    },
    tabs: {
      async query() {
        return chrome._tabs;
      },
      sendMessage(tabId, msg) {
        return chrome._sendMessage(tabId, msg);
      },
      async reload(tabId) {
        chrome._reloaded.push(tabId);
      },
    },
  };
  // Deliver a message to the page's runtime.onMessage listeners, like Chrome would.
  chrome._deliver = (msg) =>
    new Promise((resolve) => {
      for (const l of chrome._messageListeners) l(msg, {}, resolve);
    });
  return chrome;
}

module.exports = { KEY, fakeChrome };
