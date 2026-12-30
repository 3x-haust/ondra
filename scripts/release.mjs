#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assetName, cacheDir, REPO, releaseUrl, sha256File } from "./components.mjs";
import { pruneBuilds } from "./prune-target.mjs";
import { mayJit } from "./signed.mjs";
import { problems as newsProblems, releaseProblem } from "./whatsnew.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const publish = args.includes("--publish");
const skipBuild = args.includes("--skip-build");
const notes = args.find((a) => !a.startsWith("--"));
const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const { productName: name, version } = conf;
const tag = `v${version}`;
const bundle = join(root, "src-tauri/target/release/bundle");
const macos = join(bundle, "macos");
const app = join(macos, `${name}.app`);
const full = join(bundle, "full", `${name}.app`);
const say = (m) => console.log(`release: ${m}`);
const die = (m) => {
  console.error(`release: ${m}`);
  process.exit(1);
};
const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { cwd: root, stdio: "inherit", ...opts });
const mb = (path) => `${(statSync(path).size / 1e6).toFixed(1)} MB`;
const onPath = (bin) => {
  try {
    return execFileSync("/usr/bin/which", [bin], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
};

if (notes && !existsSync(notes)) die(`no notes file ${notes}`);
const newsProblem = [...(args.includes("--no-news") ? [] : [releaseProblem(version)]), ...newsProblems()].filter(Boolean).join("\n");
if (newsProblem) die(newsProblem);
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) die("TAURI_SIGNING_PRIVATE_KEY is not set: the updater checks the package with it");
const dotenv = existsSync(join(root, ".env")) ? readFileSync(join(root, ".env"), "utf8") : "";
for (const name of ["VITE_POSTHOG_KEY", "VITE_POSTHOG_SURVEY"])
  if (!process.env[name] && !new RegExp(`^${name}=\\S+`, "m").test(dotenv)) die(`${name} is not set (.env): see docs/TELEMETRY.md`);
const identity = process.env.APPLE_SIGNING_IDENTITY ?? "";
if (!identity && publish) die("APPLE_SIGNING_IDENTITY is not set");
if (!identity) say("APPLE_SIGNING_IDENTITY is not set: signing ad hoc (not for publishing)");
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

const res = await fetch(`${REPO}/releases/latest/download/components.json?at=${Date.now()}`, { signal: AbortSignal.timeout(30_000) }).catch((e) => die(`newest release: ${e.message}`));
if (!res.ok && res.status !== 404) die(`newest release's components.json: HTTP ${res.status}`);
const previous = res.ok ? await res.json() : null;
const previousFile = join(root, "src-tauri/target/release/components-previous.json");
mkdirSync(dirname(previousFile), { recursive: true });
writeFileSync(previousFile, `${JSON.stringify(previous)}\n`);
say(previous ? `newest release has ${previous.components.map((c) => `${c.name} ${c.version}`).join(", ")}` : "newest release has no components yet: this update carries the full app once");

if (!skipBuild) run("pnpm", ["tauri", "build", "--bundles", "app"], { env: { ...process.env, ONDRA_PREVIOUS_COMPONENTS: previousFile } });
if (!skipBuild) say(`old builds removed: ${(pruneBuilds(root) / 1e9).toFixed(1)} GB freed`);
const manifestFile = join(app, "Contents/Resources/components.json");
if (!existsSync(manifestFile)) die(`${manifestFile} is missing`);
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
if (!manifest.components?.length) die("the app was built without components (a development bundle?)");
const trees = manifest.components.filter((c) => !c.lazy).map((c) => {
  const tree = join(cacheDir(), `${c.name}-${c.version}`);
  if (!existsSync(tree)) die(`no built ${c.name} ${c.version} in ${cacheDir()}`);
  return { c, tree };
});

rmSync(dirname(full), { recursive: true, force: true });
mkdirSync(dirname(full), { recursive: true });
run("ditto", [app, full]);
for (const { c, tree } of trees) run("ditto", [tree, join(full, "Contents/Resources/components", c.name)]);
run("/usr/bin/codesign", ["--force", "--sign", identity || "-", ...(identity ? ["--timestamp"] : []), "--preserve-metadata=entitlements,requirements,flags,runtime", full]);
run("/usr/bin/codesign", ["--verify", "--deep", "--strict", full]);
if (identity && !mayJit(join(full, "Contents/Resources/components/engine/ondra-engine"))) die("the engine is signed without allow-jit: scripts in the main chat would fail");
say(`full app signed and verified`);

const first = !previous;
const source = first ? full : app;
const archive = join(macos, `${name}.app.tar.gz`);
rmSync(archive, { force: true });
rmSync(`${archive}.sig`, { force: true });
const gz = onPath("libdeflate-gzip") ? "libdeflate-gzip -12" : "gzip -9";
execFileSync("/bin/sh", ["-c", `/usr/bin/tar --no-mac-metadata -cf - -C "$1" "$2" | ${gz} -c > "$3"`, "sh", dirname(source), basename(source), archive], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
  stdio: "inherit",
});
run("pnpm", ["-s", "tauri", "signer", "sign", "--app-version", version, archive], { stdio: ["ignore", "ignore", "inherit"] });
if (!existsSync(`${archive}.sig`)) die("signing the update package failed");
say(`update package ${mb(archive)}${first ? " (full app, once)" : ""}`);

const dmg = join(bundle, "dmg", `${name}_${version}_aarch64.dmg`);
mkdirSync(dirname(dmg), { recursive: true });
run(process.env.ONDRA_PYTHON || "python3", [join(root, "scripts/dmg/build.py"), full, dmg], { stdio: ["ignore", "ignore", "inherit"] });
say(`dmg ${mb(dmg)}`);

run("node", [join(root, "scripts/release-manifest.mjs"), ...(notes ? [notes] : [])], { stdio: ["ignore", "ignore", "inherit"] });
copyFileSync(manifestFile, join(macos, "components.json"));
const fresh = manifest.components.filter((c) => c.url === releaseUrl(tag, c));
const parts = fresh.map((c) => {
  const file = join(cacheDir(), assetName(c));
  if (!existsSync(file) || sha256File(file) !== c.sha256) die(`${file} is not the archive components.json names`);
  say(`new component ${c.name} ${c.version}: ${mb(file)}`);
  return file;
});
for (const c of manifest.components.filter((c) => !fresh.includes(c))) say(`${c.name} ${c.version}: ${c.files ? `${c.files.length} files from ${new URL(c.url).host}` : `unchanged (from ${c.url.split("/download/")[1].split("/")[0]})`}`);

const assets = [dmg, archive, join(macos, "latest.json"), join(macos, "components.json"), ...parts];
const gh = ["release", "create", tag, "--target", head, "--title", `${name} ${version}${/^0\./.test(version) ? " Beta" : ""}`, ...(notes ? ["--notes-file", notes] : ["--notes", ""]), ...assets];
if (publish) {
  run("gh", gh);
  say(`published ${tag}`);
  const dmgDir = dirname(dmg);
  for (const file of readdirSync(dmgDir).filter((f) => f.endsWith(".dmg"))) {
    const v = file.match(/_(\d[^_]*)_aarch64\.dmg$/)?.[1];
    if (!v) continue;
    try {
      execFileSync("gh", ["release", "view", `v${v}`, "--json", "tagName"], { cwd: root, stdio: "ignore" });
    } catch {
      continue;
    }
    rmSync(join(dmgDir, file), { force: true });
    say(`removed ${file} (on GitHub)`);
  }
} else {
  const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
  console.log(`\nTo publish:\n  gh ${gh.map(quote).join(" ")}`);
}
