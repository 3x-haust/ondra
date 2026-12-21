import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export function signedBy(path, identity) {
  if (!/^[0-9A-F]{40}$/i.test(identity ?? "")) return false;
  const ok = spawnSync("/usr/bin/codesign", ["--verify", "--strict", `-R=certificate leaf = H"${identity.toUpperCase()}"`, path], { stdio: "ignore" });
  if (ok.status !== 0) return false;
  return signatureFlagsOk(spawnSync("/usr/bin/codesign", ["-dvv", path], { encoding: "utf8" }).stderr ?? "");
}

export const mayJit = (path) =>
  /<key>com\.apple\.security\.cs\.allow-jit<\/key>\s*<true\/>/.test(spawnSync("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", path], { encoding: "utf8" }).stdout ?? "");

export const signatureFlagsOk = (info) => /flags=0x[0-9a-f]+\([^)]*runtime/.test(info) && /^Timestamp=/m.test(info);

export function analyzerMachO(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const s = statSync(p, { throwIfNoEntry: false });
      if (s?.isDirectory()) walk(p);
      else if (s?.isFile() && (name.endsWith(".dylib") || p === join(dir, "bin/radare2"))) out.push(p);
    }
  };
  walk(dir);
  return out;
}

export function analyzerSigned(dir, identity) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  } catch {
    return false;
  }
  const files = analyzerMachO(dir);
  return !!manifest.files && files.length > 0 && files.every((p) => signedBy(p, identity));
}
