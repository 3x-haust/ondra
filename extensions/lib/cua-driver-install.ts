// cua-driver (trycua/cua, libs/cua-driver, MIT) for Windows computer use: one pinned release,
// downloaded on first use from its GitHub release and checked against the SHA-256 pinned here
// before anything in it is unpacked. Nothing is bundled with Ondra or committed to the repo, and
// only the driver archive is fetched: never its separately licensed (AGPL) perception extension.
//
// To move to another release: take the new `*-windows-{x86_64,arm64}-binary.zip` hashes from the
// release's SHA256SUMS (and the GitHub asset digests), check them against each other, update
// CUA_DRIVER and the version in scripts/notices.mjs, and run the Windows checks before merging.

import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";

export type DriverAsset = { name: string; sha256: string; size: number };

export const CUA_DRIVER = {
  version: "0.73.0",
  tag: "cua-driver-rs-v0.73.0",
  assets: {
    x64: { name: "cua-driver-rs-0.73.0-windows-x86_64-binary.zip", sha256: "39302a75c925a7ac842d9b9941f23415d50b8a3151d6d8f69997300902d41b37", size: 33_120_362 },
    arm64: { name: "cua-driver-rs-0.73.0-windows-arm64-binary.zip", sha256: "42adb4c6538de72ad2fdde7110f1a7cf7d15736783912908e51b823b862d373b", size: 30_913_034 },
  } as Record<string, DriverAsset>,
};

/** The archive for this machine, or undefined on an architecture upstream does not build. */
export function driverAsset(arch: string = process.arch): DriverAsset | undefined {
  return CUA_DRIVER.assets[arch];
}

export function driverUrl(asset: DriverAsset): string {
  return `https://github.com/trycua/cua/releases/download/${CUA_DRIVER.tag}/${asset.name}`;
}

/** The marker written once an unpacked copy came from an archive with the pinned hash. */
const MARKER = ".ondra-verified";

export type InstallDeps = {
  fetch: (url: string, init: { signal?: AbortSignal; redirect: "follow" }) => Promise<{ ok: boolean; status: number; body: AsyncIterable<Uint8Array> | null }>;
  /** Unpack a zip into an empty folder. */
  extract: (zip: string, into: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
};

/** Windows' own bsdtar (System32\tar.exe, Windows 10 1803 and later) reads zip archives. */
function systemTar(): string {
  const root = [process.env.SystemRoot, process.env.windir].find((d): d is string => !!d && /^[A-Za-z]:\\/.test(d)) ?? "C:\\Windows";
  return win32.join(root, "System32", "tar.exe");
}

const defaultDeps: InstallDeps = {
  fetch: (url, init) => fetch(url, init) as unknown as ReturnType<InstallDeps["fetch"]>,
  extract: (zip, into) => new Promise((done, fail) => {
    execFile(systemTar(), ["-xf", zip, "-C", into], { windowsHide: true, timeout: 120_000 }, (e) => (e ? fail(new Error(`unpacking cua-driver failed: ${e.message}`)) : done()));
  }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export class DriverInstallError extends Error {
  constructor(readonly code: "UNSUPPORTED_ARCH" | "DOWNLOAD_FAILED" | "HASH_MISMATCH" | "BAD_ARCHIVE" | "INSTALL_FAILED", message: string) {
    super(`${code}: ${message}`);
    this.name = "DriverInstallError";
  }
}

/** Download into `file`, hashing as it comes; never more bytes than the pinned size. */
async function download(url: string, file: string, asset: DriverAsset, deps: InstallDeps, signal?: AbortSignal): Promise<string> {
  let res: Awaited<ReturnType<InstallDeps["fetch"]>>;
  try { res = await deps.fetch(url, { signal, redirect: "follow" }); }
  catch (e) { throw new DriverInstallError("DOWNLOAD_FAILED", (e as Error).message); }
  if (!res.ok || !res.body) throw new DriverInstallError("DOWNLOAD_FAILED", `HTTP ${res.status} for ${asset.name}`);
  const hash = createHash("sha256");
  const out = createWriteStream(file, { flags: "wx", mode: 0o600 });
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > asset.size) throw new DriverInstallError("HASH_MISMATCH", `${asset.name} is larger than the pinned ${asset.size} bytes`);
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
  const digest = hash.digest("hex");
  if (size !== asset.size || digest !== asset.sha256) {
    throw new DriverInstallError("HASH_MISMATCH", `${asset.name}: got ${size} bytes, sha256 ${digest}; pinned ${asset.size} bytes, sha256 ${asset.sha256}`);
  }
  return digest;
}

function installed(dir: string, asset: DriverAsset): string | undefined {
  const exe = join(dir, "cua-driver.exe");
  try { return existsSync(exe) && readFileSync(join(dir, MARKER), "utf8").trim() === asset.sha256 ? exe : undefined; }
  catch { return undefined; }
}

const inFlight = new Map<string, Promise<string>>();

/**
 * The pinned cua-driver.exe under `root` (one folder per version), downloading and checking it
 * the first time. A copy is used only if its folder says it came from the pinned archive; a
 * download whose size or hash differs is deleted and nothing is unpacked.
 */
export function ensureCuaDriver(root: string, opts: { arch?: string; deps?: Partial<InstallDeps>; signal?: AbortSignal } = {}): Promise<string> {
  const asset = driverAsset(opts.arch);
  if (!asset) return Promise.reject(new DriverInstallError("UNSUPPORTED_ARCH", `cua-driver has no Windows build for ${opts.arch ?? process.arch}`));
  const dir = join(root, CUA_DRIVER.version);
  const ready = installed(dir, asset);
  if (ready) return Promise.resolve(ready);
  const running = inFlight.get(dir);
  if (running) return running;
  const deps = { ...defaultDeps, ...opts.deps };
  const work = (async () => {
    mkdirSync(root, { recursive: true });
    // a hidden staging folder beside the final one, so the swap is a rename on the same disk
    const stage = join(root, `.${CUA_DRIVER.version}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    mkdirSync(stage);
    try {
      const zip = join(stage, asset.name);
      await download(driverUrl(asset), zip, asset, deps, opts.signal);
      const out = join(stage, "out");
      mkdirSync(out);
      await deps.extract(zip, out);
      if (!existsSync(join(out, "cua-driver.exe"))) throw new DriverInstallError("BAD_ARCHIVE", `${asset.name} has no cua-driver.exe`);
      writeFileSync(join(out, MARKER), `${asset.sha256}\n`);
      // Defender holds a new executable while it scans it: the rename is retried for a while
      for (let attempt = 0; ; attempt++) {
        try {
          if (existsSync(dir) && !installed(dir, asset)) rmSync(dir, { recursive: true, force: true });
          if (!existsSync(dir)) renameSync(out, dir);
          break;
        } catch (e) {
          if (attempt >= 8) throw new DriverInstallError("INSTALL_FAILED", (e as Error).message);
          await deps.sleep(250 * 2 ** Math.min(attempt, 4));
        }
      }
      const exe = installed(dir, asset);
      if (!exe) throw new DriverInstallError("INSTALL_FAILED", "the unpacked driver is not where it was put");
      return exe;
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  })();
  inFlight.set(dir, work);
  return work.finally(() => inFlight.delete(dir));
}
