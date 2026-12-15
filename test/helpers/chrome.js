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
  };
  return chrome;
}

module.exports = { KEY, fakeChrome };
