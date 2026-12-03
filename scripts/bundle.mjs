import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleBinaryAnalysis } from "./bundle-binary-analysis.mjs";
import { analyzerSigned } from "./signed.mjs";
import { pack, plan, previousManifest, treeHash } from "./components.mjs";
import { CHROME_VARIANT, CHROME_VERSION, chromeZip } from "./chrome.mjs";
import { assemble, buildHelper, CEF_VERSION, ensureCef, helperBundles, signOrder } from "./cef.mjs";
import { engineNotices, writeAppNotices } from "./notices.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform === "win32" || process.env.TAURI_ENV_TARGET_TRIPLE?.includes("-windows-")) {
  const { bundleWindows } = await import("./bundle-windows.mjs");
  await bundleWindows(root);
  process.exit(0);
}
if (process.platform === "linux" || process.env.TAURI_ENV_TARGET_TRIPLE?.includes("-linux-")) {
  const { bundleLinux } = await import("./bundle-linux.mjs");
  await bundleLinux(root);
  process.exit(0);
}

const tauri = join(root, "src-tauri");
const binDir = join(tauri, "binaries");
const resDir = join(tauri, "resources");

const archs = { arm64: "aarch64", x64: "x86_64" };
const nodeArch = process.env.APP_TOOLS_ARCH ?? process.arch;
const triple = `${archs[nodeArch]}-apple-darwin`;
if (process.platform !== "darwin" || !archs[nodeArch]) {
  console.error(`bundle: only macOS is supported (got ${process.platform}/${nodeArch})`);
  process.exit(1);
}
const log = (msg) => console.log(`bundle: ${msg}`);
mkdirSync(binDir, { recursive: true });
mkdirSync(resDir, { recursive: true });

execFileSync("sh", [join(tauri, "helpers", "build.sh")], { stdio: "inherit" });

const identity = process.env.APPLE_SIGNING_IDENTITY;
const analyzerDir = join(resDir, "binary-analysis");
if (identity && analyzerSigned(analyzerDir, identity)) {
  delete process.env.APPLE_SIGNING_IDENTITY;
  try {
    await bundleBinaryAnalysis();
  } finally {
    process.env.APPLE_SIGNING_IDENTITY = identity;
  }
  if (!analyzerSigned(analyzerDir, identity)) await bundleBinaryAnalysis();
  else log("binary-analysis: signed already");
} else await bundleBinaryAnalysis();

const engineDist =
  process.env.ONDRA_ENGINE_DIST ??
  [join(root, "..", "3xhaustpi-engine-build", "packages", "coding-agent", "dist"), join(root, "..", "3xhaustpi", "packages", "coding-agent", "dist")].find((d) => existsSync(join(d, "pi"))) ??
  join(root, "..", "3xhaustpi", "packages", "coding-agent", "dist");
if (!existsSync(join(engineDist, "pi"))) {
  const pkg = dirname(engineDist);
  if (!existsSync(join(pkg, "package.json"))) {
    console.error(`bundle: engine not found at ${engineDist}. Set ONDRA_ENGINE_DIST to 3xhaustpi/packages/coding-agent/dist.`);
    process.exit(1);
  }
  log("building engine binary (npm run build:binary)…");
  execFileSync("npm", ["run", "build:binary"], { cwd: pkg, stdio: "inherit" });
}
const engineRes = join(resDir, "engine");
rmSync(engineRes, { recursive: true, force: true });
mkdirSync(engineRes, { recursive: true });
copyFileSync(join(engineDist, "pi"), join(engineRes, "ondra-engine"));
chmodSync(join(engineRes, "ondra-engine"), 0o755);
for (const item of ["package.json", "theme", "assets", "export-html", "photon_rs_bg.wasm"]) {
  const src = join(engineDist, item);
  if (existsSync(src)) cpSync(src, join(engineRes, item), { recursive: true });
}
for (const item of ["README.md", "docs", "examples"]) {
  const src = join(dirname(engineDist), item);
  if (existsSync(src)) cpSync(src, join(engineRes, item), { recursive: true, filter: (f) => !/node_modules|\.git/.test(f) });
}
const engineRepo = join(engineDist, "..", "..", "..");
if (!existsSync(join(engineRepo, "LICENSE"))) {
  console.error(`bundle: the engine's LICENSE is missing at ${engineRepo}`);
  process.exit(1);
}
copyFileSync(join(engineRepo, "LICENSE"), join(engineRes, "LICENSE"));
writeFileSync(join(engineRes, "THIRD_PARTY_NOTICES.txt"), engineNotices(dirname(engineDist)));
log("engine assets");

const variant = CHROME_VARIANT;
const platform = nodeArch === "arm64" ? "mac-arm64" : "mac-x64";
const chromeDest = join(resDir, "chrome");
const stamp = join(chromeDest, ".version");
const zip = await chromeZip(platform, log);
const want = `${variant} ${CHROME_VERSION}`;
if (existsSync(stamp) && readFileSync(stamp, "utf8") === want) {
  log(`chrome (up to date: ${want})`);
} else {
  rmSync(chromeDest, { recursive: true, force: true });
  mkdirSync(chromeDest, { recursive: true });
  execFileSync("ditto", ["-x", "-k", zip, chromeDest]);
  try {
    execFileSync("xattr", ["-dr", "com.apple.quarantine", chromeDest]);
  } catch {}
  writeFileSync(stamp, want);
  log(`chrome → resources/chrome (${want})`);
}

const releasing = process.argv.includes("--release");
const cefRes = join(resDir, "cef");
await ensureCef(nodeArch, log);
assemble({ out: cefRes, helper: buildHelper(releasing, nodeArch), arch: nodeArch, link: !releasing });
log(`cef → resources/cef (${CEF_VERSION})`);

writeAppNotices();
log("third-party notices");

const manifestFile = join(resDir, "components.json");
if (process.argv.includes("--release")) {
  const conf = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
  const enginePkg = JSON.parse(readFileSync(join(engineRes, "package.json"), "utf8"));
  const analyzer = JSON.parse(readFileSync(join(resDir, "binary-analysis", "manifest.json"), "utf8"));
  const ditto = (from) => (dir) => execFileSync("ditto", [from, dir]);
  const built = [
    pack({ name: "engine", version: `${enginePkg.version}-${treeHash(engineRes)}`, fill: ditto(engineRes), sign: ["ondra-engine"], log }),
    pack({ name: "chrome", version: variant === "chrome-headless-shell" ? CHROME_VERSION : `${CHROME_VERSION}-${variant}`, fill: ditto(chromeDest), log }),
    pack({
      name: "cef",
      version: `${CEF_VERSION.split("+")[0]}-${treeHash(cefRes)}`,
      fill: ditto(cefRes),
      sign: signOrder(cefRes).map((path) => (helperBundles().includes(path) ? { path, entitlements: join(tauri, "CefHelper.entitlements") } : path)),
      log,
    }),
    pack({ name: "binary-analysis", version: `${analyzer.version}-${analyzer.recipe.slice(0, 12)}`, fill: ditto(join(resDir, "binary-analysis")), log }),
  ];
  const { manifest, upload } = plan(built, await previousManifest(), `v${conf.version}`);
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  log(`components.json (new in this release: ${upload.join(", ") || "none"})`);
} else {
  writeFileSync(manifestFile, `${JSON.stringify({ components: [] }, null, 2)}\n`);
}
