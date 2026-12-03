#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const [tag, dir] = process.argv.slice(2);
const die = (m) => (console.error(`release-desktop: ${m}`), process.exit(1));
if (!/^v\d+\.\d+\.\d+/.test(tag ?? "") || !dir) die("usage: release-desktop.mjs v<version> <folder>");
const version = tag.slice(1);
const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
if (conf.version !== version) die(`${tag} is not this commit's version (${conf.version})`);

const files = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
const all = files(dir);
const KINDS = [
  { key: "windows-x86_64-nsis", match: /-setup\.exe$/ },
  { key: "linux-x86_64-deb", match: /\.deb$/ },
  { key: "linux-x86_64-rpm", match: /\.rpm$/ },
];
const found = KINDS.map((k) => {
  const pkg = all.filter((f) => k.match.test(f));
  if (pkg.length !== 1) die(`expected one package for ${k.key}, found ${pkg.length}`);
  if (!basename(pkg[0]).includes(version)) die(`${basename(pkg[0])} is not version ${version}`);
  const sig = `${pkg[0]}.sig`;
  if (!existsSync(sig)) die(`${basename(pkg[0])} has no updater signature`);
  return { ...k, file: pkg[0], sig };
});

const gh = (args, opts = {}) => execFileSync("gh", args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...opts });
gh(["release", "upload", tag, "--clobber", ...found.flatMap((f) => [f.file, f.sig])]);
console.log(`release-desktop: uploaded ${found.map((f) => basename(f.file)).join(", ")}`);

const tmp = mkdtempSync(join(tmpdir(), "latest-"));
gh(["release", "download", tag, "--pattern", "latest.json", "--dir", tmp]);
const latest = JSON.parse(readFileSync(join(tmp, "latest.json"), "utf8"));
if (latest.version !== version) die(`latest.json of ${tag} names ${latest.version}`);
const assetUrl = (f) => `https://github.com/${process.env.GH_REPO ?? "3x-haust/ondra"}/releases/download/${tag}/${encodeURIComponent(basename(f))}`;
for (const f of found) latest.platforms[f.key] = { signature: readFileSync(f.sig, "utf8").trim(), url: assetUrl(f.file) };
writeFileSync(join(tmp, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
gh(["release", "upload", tag, "--clobber", join(tmp, "latest.json")]);
console.log(`release-desktop: latest.json now names ${Object.keys(latest.platforms).join(", ")}`);
