import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

export const REPO = "https://github.com/3x-haust/ondra";
export const cacheDir = () => process.env.ONDRA_COMPONENT_CACHE ?? join(homedir(), ".cache", "ondra-build", "components");
export const assetName = (c) => `${c.name}-${c.version}.tar.xz`;
export const releaseUrl = (tag, c) => `${REPO}/releases/download/${tag}/${assetName(c)}`;
const PLAIN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,95}$/;
export const ASSET_LIMIT = 2 * 1024 ** 3;

export function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), base) : [relative(base, join(dir, e.name))]));
}

export function treeHash(dir, signedWith = []) {
  const h = createHash("sha256");
  for (const f of signedWith) h.update(readFileSync(f)).update("\0");
  for (const f of files(dir)) h.update(f).update("\0").update(readFileSync(join(dir, f))).update("\0");
  return h.digest("hex").slice(0, 12);
}

export const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export function plan(built, previous, tag) {
  const components = built.map((c) => {
    if (!PLAIN.test(c.name) || !PLAIN.test(c.version)) throw new Error(`component name or version not plain: ${c.name} ${c.version}`);
    if (c.files) return { name: c.name, version: c.version, sha256: c.sha256, size: c.size, url: c.url, lazy: true, files: c.files };
    const before = previous?.components?.find((p) => p.name === c.name && p.version === c.version);
    const { lazy: _, ...kept } = before ?? {};
    const entry = before ? kept : { name: c.name, version: c.version, sha256: c.sha256, size: c.size, url: releaseUrl(tag, c) };
    return c.lazy ? { ...entry, lazy: true } : entry;
  });
  const upload = components.filter((c) => c.url === releaseUrl(tag, c)).map((c) => c.name);
  return { manifest: { components }, upload };
}

export function pack({ name, version, fill, sign = [], lazy = false, log = () => {} }) {
  const identity = process.env.APPLE_SIGNING_IDENTITY ?? "";
  const signer = identity || "adhoc";
  const cache = cacheDir();
  mkdirSync(cache, { recursive: true });
  const base = join(cache, `${name}-${version}`);
  const [tree, archive, stamp] = [base, `${base}.tar.xz`, `${base}.json`];
  if (existsSync(stamp) && existsSync(tree) && existsSync(archive)) {
    const m = JSON.parse(readFileSync(stamp, "utf8"));
    if (m.signer === signer && statSync(archive).size === m.size) {
      log(`${name} ${version} (cached)`);
      return { name, version, sha256: m.sha256, size: m.size, tree, archive, lazy };
    }
  }
  for (const p of [tree, archive, stamp, `${base}.tmp`, `${archive}.part`]) rmSync(p, { recursive: true, force: true });
  const work = `${base}.tmp`;
  mkdirSync(work, { recursive: true });
  fill(work);
  if (identity) {
    for (const item of sign) {
      const rel = typeof item === "string" ? item : item.path;
      const extra = typeof item === "string" || !item.entitlements ? [] : ["--entitlements", item.entitlements];
      execFileSync("/usr/bin/codesign", ["--force", "--sign", identity, ...(identity === "-" ? [] : ["--options", "runtime", "--timestamp"]), ...extra, join(work, rel)], { stdio: "inherit" });
      execFileSync("/usr/bin/codesign", ["--verify", "--strict", join(work, rel)], { stdio: "inherit" });
    }
  }
  log(`${name} ${version}: packing…`);
  execFileSync("/usr/bin/tar", ["--no-mac-metadata", "--options", "xz:compression-level=9,xz:threads=0", "-cJf", `${archive}.part`, "-C", work, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdio: "inherit",
  });
  renameSync(`${archive}.part`, archive);
  renameSync(work, tree);
  const sha256 = sha256File(archive);
  const size = statSync(archive).size;
  writeFileSync(stamp, `${JSON.stringify({ name, version, sha256, size, signer }, null, 2)}\n`);
  log(`${name} ${version}: ${(size / 1e6).toFixed(1)} MB`);
  if (size >= ASSET_LIMIT) throw new Error(`${name} ${version} is ${size} bytes: a release asset must stay under ${ASSET_LIMIT}`);
  return { name, version, sha256, size, tree, archive, lazy };
}

export async function previousManifest() {
  const from = process.env.ONDRA_PREVIOUS_COMPONENTS;
  if (from) return existsSync(from) ? JSON.parse(readFileSync(from, "utf8")) : null;
  try {
    const res = await fetch(`${REPO}/releases/latest/download/components.json?at=${Date.now()}`, { signal: AbortSignal.timeout(15_000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
