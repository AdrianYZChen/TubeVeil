"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const EXT = path.join(__dirname, "..", "extension");
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));

test("manifest is MV3 with only the allowed permissions", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.host_permissions, ["https://www.youtube.com/*"]);
});

test("every file referenced by the manifest exists", () => {
  const files = [
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    manifest.action.default_popup,
    manifest.options_ui.page,
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  ];
  for (const f of files) {
    assert.ok(fs.existsSync(path.join(EXT, f)), `missing ${f}`);
  }
});

test("manifest and package.json versions match", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(EXT, "..", "package.json"), "utf8"));
  assert.equal(manifest.version, pkg.version);
});

test("background opens the options page on first install only", () => {
  const src = fs.readFileSync(path.join(EXT, manifest.background.service_worker), "utf8");
  let listener = null;
  let opened = 0;
  const chrome = {
    runtime: {
      onInstalled: { addListener: (l) => (listener = l) },
      openOptionsPage: () => opened++,
    },
  };
  new Function("chrome", src)(chrome);
  listener({ reason: "update", previousVersion: "0.2.0" });
  listener({ reason: "chrome_update" });
  assert.equal(opened, 0);
  listener({ reason: "install" });
  assert.equal(opened, 1);
});
