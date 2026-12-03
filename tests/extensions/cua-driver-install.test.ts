import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CUA_DRIVER, driverAsset, driverUrl, ensureCuaDriver, type InstallDeps } from "../../extensions/lib/cua-driver-install";

const archive = Buffer.from("a stand-in for the driver zip");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** A fake release: serves `body` in two chunks; extract writes the files the real zip has. */
function deps(body: Buffer, files = ["cua-driver.exe", "cua-driver-uia.exe"]) {
  const fetch = vi.fn<InstallDeps["fetch"]>(async () => ({
    ok: true, status: 200,
    body: (async function* () { yield body.subarray(0, 5); yield body.subarray(5); })(),
  }));
  const extract = vi.fn<InstallDeps["extract"]>(async (_zip, into) => { for (const f of files) writeFileSync(join(into, f), "MZ"); });
  return { fetch, extract, sleep: async () => undefined };
}

const added: string[] = [];
function pin(body: Buffer, arch = `test-${added.length}`) {
  CUA_DRIVER.assets[arch] = { name: `fake-${arch}.zip`, sha256: sha(body), size: body.length };
  added.push(arch);
  return arch;
}
afterEach(() => { for (const a of added.splice(0)) delete CUA_DRIVER.assets[a]; });

describe("cua-driver install", () => {
  it("pins one release, both Windows architectures, by exact size and sha256", () => {
    expect(CUA_DRIVER.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(CUA_DRIVER.tag).toBe(`cua-driver-rs-v${CUA_DRIVER.version}`);
    for (const arch of ["x64", "arm64"]) {
      const a = driverAsset(arch)!;
      expect(a.name).toBe(`cua-driver-rs-${CUA_DRIVER.version}-windows-${arch === "x64" ? "x86_64" : "arm64"}-binary.zip`);
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.size).toBeGreaterThan(1_000_000);
      expect(driverUrl(a)).toBe(`https://github.com/trycua/cua/releases/download/${CUA_DRIVER.tag}/${a.name}`);
    }
    expect(driverAsset("ia32")).toBeUndefined();
    // the notices name the version that is fetched
    expect(readFileSync(fileURLToPath(new URL("../../scripts/notices.mjs", import.meta.url)), "utf8")).toContain(`version: "${CUA_DRIVER.version}"`);
  });

  it("downloads, checks the hash, unpacks, and reuses the checked copy afterwards", async () => {
    const root = mkdtempSync(join(tmpdir(), "cua-install-"));
    const arch = pin(archive);
    const d = deps(archive);
    const exe = await ensureCuaDriver(root, { arch, deps: d });
    expect(exe).toBe(join(root, CUA_DRIVER.version, "cua-driver.exe"));
    expect(d.fetch).toHaveBeenCalledWith(driverUrl(driverAsset(arch)!), expect.objectContaining({ redirect: "follow" }));
    expect(d.extract).toHaveBeenCalledTimes(1);
    // nothing is left of the staging folder
    expect(readdirSync(root)).toEqual([CUA_DRIVER.version]);
    const again = deps(archive);
    expect(await ensureCuaDriver(root, { arch, deps: again })).toBe(exe);
    expect(again.fetch).not.toHaveBeenCalled();
  });

  it("deletes a download whose hash differs and unpacks nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "cua-install-"));
    const arch = pin(archive);
    const tampered = Buffer.from(archive);
    tampered[0] ^= 1;
    const d = deps(tampered);
    await expect(ensureCuaDriver(root, { arch, deps: d })).rejects.toThrow(/HASH_MISMATCH/);
    expect(d.extract).not.toHaveBeenCalled();
    expect(readdirSync(root)).toEqual([]);
  });

  it("stops reading a download that grows past the pinned size", async () => {
    const root = mkdtempSync(join(tmpdir(), "cua-install-"));
    const arch = pin(archive);
    const d = deps(Buffer.concat([archive, Buffer.from("more")]));
    await expect(ensureCuaDriver(root, { arch, deps: d })).rejects.toThrow(/larger than the pinned/);
    expect(d.extract).not.toHaveBeenCalled();
  });

  it("does not trust a folder that was not unpacked from the pinned archive", async () => {
    const root = mkdtempSync(join(tmpdir(), "cua-install-"));
    const arch = pin(archive);
    const dir = join(root, CUA_DRIVER.version);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "cua-driver.exe"), "planted");
    writeFileSync(join(dir, ".ondra-verified"), "0".repeat(64));
    const d = deps(archive);
    const exe = await ensureCuaDriver(root, { arch, deps: d });
    expect(d.fetch).toHaveBeenCalledTimes(1);
    expect(readFileSync(exe, "utf8")).toBe("MZ");
  });

  it("refuses an archive without the driver, an HTTP error, and an architecture with no build", async () => {
    const root = mkdtempSync(join(tmpdir(), "cua-install-"));
    const arch = pin(archive);
    await expect(ensureCuaDriver(root, { arch, deps: deps(archive, ["readme.txt"]) })).rejects.toThrow(/BAD_ARCHIVE/);
    expect(existsSync(join(root, CUA_DRIVER.version))).toBe(false);
    const http = { ...deps(archive), fetch: vi.fn<InstallDeps["fetch"]>(async () => ({ ok: false, status: 404, body: null })) };
    await expect(ensureCuaDriver(root, { arch, deps: http })).rejects.toThrow(/DOWNLOAD_FAILED: HTTP 404/);
    await expect(ensureCuaDriver(root, { arch: "ia32" })).rejects.toThrow(/UNSUPPORTED_ARCH/);
  });

  // Only a Windows runner has System32's tar: unpack a real zip the way a user's PC will.
  it.runIf(process.platform === "win32")("unpacks a real zip with Windows' own tar", async () => {
    const src = mkdtempSync(join(tmpdir(), "cua-zip-src-"));
    writeFileSync(join(src, "cua-driver.exe"), "MZ-real");
    const zipFile = join(mkdtempSync(join(tmpdir(), "cua-zip-")), "driver.zip");
    const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    execFileSync(tar, ["-a", "-c", "-f", zipFile, "-C", src, "cua-driver.exe"], { windowsHide: true });
    const body = readFileSync(zipFile);
    const arch = pin(body);
    const root = mkdtempSync(join(tmpdir(), "cua-install-"));
    const { fetch, sleep } = deps(body);
    const exe = await ensureCuaDriver(root, { arch, deps: { fetch, sleep } });
    expect(readFileSync(exe, "utf8")).toBe("MZ-real");
  });
});
