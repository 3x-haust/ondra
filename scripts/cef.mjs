import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FRAMEWORK = "Chromium Embedded Framework.framework";
export const HELPERS = ["", " (GPU)", " (Renderer)", " (Plugin)", " (Alerts)"];
export const CEF_VERSION = "158.0.6+g23f1736+chromium-158.0.8127.89";
const ARCHIVES = {
  arm64: { platform: "macosarm64", sha1: "63faae7ccd6a497430c06d26b17c4cac20dca387" },
  x64: { platform: "macosx64", sha1: "49f270a76788af4ff8d5d6de05b1adf22377108c" },
};
const TRIPLES = { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" };

export function cefDir(arch = process.arch) {
  if (process.env.CEF_PATH) return process.env.CEF_PATH;
  return join(homedir(), ".cache", "ondra-build", "cef", `${CEF_VERSION}-${ARCHIVES[arch].platform}`);
}

export async function ensureCef(arch = process.arch, log = console.log) {
  const dir = cefDir(arch);
  if (existsSync(join(dir, FRAMEWORK))) return dir;
  const { platform, sha1 } = ARCHIVES[arch] ?? {};
  if (!platform) throw new Error(`no CEF build for ${arch}`);
  const name = `cef_binary_${CEF_VERSION}_${platform}_minimal.tar.bz2`;
  const cache = join(homedir(), ".cache", "ondra-build");
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, name);
  if (!existsSync(archive)) {
    log(`downloading CEF ${CEF_VERSION} (${platform})…`);
    const res = await fetch(`https://cef-builds.spotifycdn.com/${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`could not get CEF (HTTP ${res.status})`);
    writeFileSync(`${archive}.part`, Buffer.from(await res.arrayBuffer()));
    renameSync(`${archive}.part`, archive);
  }
  const got = createHash("sha1").update(readFileSync(archive)).digest("hex");
  if (got !== sha1) {
    rmSync(archive, { force: true });
    throw new Error(`CEF archive checksum ${got}, expected ${sha1}`);
  }
  const tmp = `${dir}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  execFileSync("/usr/bin/tar", ["-xjf", archive, "-C", tmp]);
  const inner = readdirSync(tmp).find((n) => n.startsWith("cef_binary_"));
  if (!inner) throw new Error("CEF archive had no cef_binary folder");
  mkdirSync(dirname(dir), { recursive: true });
  rmSync(dir, { recursive: true, force: true });
  renameSync(join(tmp, inner), dir);
  if (existsSync(join(dir, "Release", FRAMEWORK))) renameSync(join(dir, "Release", FRAMEWORK), join(dir, FRAMEWORK));
  rmSync(tmp, { recursive: true, force: true });
  log(`CEF → ${dir}`);
  return dir;
}

function plist(name, id, version) {
  const entries = {
    CFBundleDevelopmentRegion: "en",
    CFBundleDisplayName: name,
    CFBundleExecutable: name,
    CFBundleIdentifier: id,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: name,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSMinimumSystemVersion: "11.0",
    LSUIElement: "1",
    NSSupportsAutomaticGraphicsSwitching: true,
  };
  const value = (v) => (v === true ? "<true/>" : `<string>${String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`);
  const body = Object.entries(entries).map(([k, v]) => `  <key>${k}</key>\n  ${value(v)}`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>LSEnvironment</key>\n  <dict>\n    <key>MallocNanoZone</key>\n    <string>0</string>\n  </dict>\n${body}\n</dict>\n</plist>\n`;
}

export function buildHelper(release, arch = process.arch) {
  const triple = TRIPLES[arch];
  const env = { ...process.env, CEF_PATH: cefDir(arch) };
  execFileSync("cargo", ["build", "--manifest-path", join(root, "cefhelper/Cargo.toml"), "--target", triple, ...(release ? ["--release"] : [])], { stdio: "inherit", env });
  return join(root, "cefhelper/target", triple, release ? "release" : "debug", "ondra-cef-helper");
}

export function helperBundles(app = "Ondra") {
  return HELPERS.map((suffix) => `${app} Helper${suffix}.app`);
}

export function assemble({ out, helper, arch = process.arch, app = "Ondra", id = "dev.3xhaust.ondra", version = "1.0.0", link = false }) {
  mkdirSync(out, { recursive: true });
  const fw = join(cefDir(arch), FRAMEWORK);
  if (!existsSync(fw)) throw new Error(`no CEF framework at ${fw}`);
  const dest = join(out, FRAMEWORK);
  rmSync(dest, { recursive: true, force: true });
  if (link) symlinkSync(fw, dest);
  else execFileSync("/bin/cp", ["-Rc", fw, dest]);
  for (const suffix of HELPERS) {
    const name = `${app} Helper${suffix}`;
    const bundle = join(out, `${name}.app`);
    rmSync(bundle, { recursive: true, force: true });
    mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true });
    cpSync(helper, join(bundle, "Contents/MacOS", name));
    chmodSync(join(bundle, "Contents/MacOS", name), 0o755);
    const tag = suffix.replace(/[ ()]/g, "").toLowerCase();
    writeFileSync(join(bundle, "Contents/Info.plist"), plist(name, `${id}.helper${tag ? "." + tag : ""}`, version));
  }
  return out;
}

export function signOrder(dir) {
  const fw = join(dir, FRAMEWORK);
  const libs = existsSync(join(fw, "Libraries")) ? readdirSync(join(fw, "Libraries")).filter((f) => f.endsWith(".dylib")).map((f) => join(FRAMEWORK, "Libraries", f)) : [];
  return [...libs, FRAMEWORK, ...helperBundles()];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const release = process.argv.includes("--release");
  const out = process.argv.find((a, i) => process.argv[i - 1] === "--out") ?? join(root, "src-tauri/resources/cef");
  await ensureCef();
  const helper = buildHelper(release);
  assemble({ out, helper, link: !release });
  console.log(out);
}
