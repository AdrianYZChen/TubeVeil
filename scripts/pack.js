#!/usr/bin/env node
// Builds tubeveil-X.Y.Z.zip from extension/ for the Chrome Web Store.
// Not a build step: it zips the folder as is (uses the system `zip`).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const ext = path.join(root, "extension");
const manifest = JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (manifest.version !== pkg.version) {
  console.error(`Version mismatch: manifest.json ${manifest.version}, package.json ${pkg.version}`);
  process.exit(1);
}
const out = path.join(root, `tubeveil-${manifest.version}.zip`);
fs.rmSync(out, { force: true });
// -X: no extra file attributes; skip dotfiles such as .DS_Store.
execFileSync("zip", ["-r", "-X", "-q", out, ".", "-x", ".*", "-x", "*/.*"], { cwd: ext, stdio: "inherit" });
console.log("Wrote " + path.relative(root, out));
