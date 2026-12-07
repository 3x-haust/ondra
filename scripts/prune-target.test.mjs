import { mkdirSync, mkdtempSync, existsSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pruneTarget } from "./prune-target.mjs";

const at = (path, days) => {
  const t = new Date(Date.now() - days * 86_400_000);
  utimesSync(path, t, t);
};
const make = (path, days, dir = false) => {
  if (dir) mkdirSync(path, { recursive: true });
  else writeFileSync(path, "x".repeat(10));
  at(path, days);
};

describe("old builds", () => {
  it("keeps the newest of each build and drops the older ones, other crates' files left alone", () => {
    const t = mkdtempSync(join(tmpdir(), "prune-"));
    for (const d of ["incremental", "deps", "build"]) mkdirSync(join(t, d));
    make(join(t, "incremental/ondra_lib-14yk10tzhj3yb"), 3, true);
    make(join(t, "incremental/ondra_lib-3rbny8djntl52"), 0, true);
    make(join(t, "incremental/ondra-2dtgiv7rbric0"), 2, true);
    make(join(t, "deps/ondra-07cc7b51dc56a054"), 3);
    make(join(t, "deps/ondra-0a6e755bed980e08"), 0);
    make(join(t, "deps/ondra-07cc7b51dc56a054.d"), 3);
    make(join(t, "deps/serde-1111111111111111.rlib"), 9);
    make(join(t, "deps/serde-2222222222222222.rlib"), 0);
    mkdirSync(join(t, "build/ondra-104527bdf5046bf1/out"), { recursive: true });
    make(join(t, "build/ondra-104527bdf5046bf1"), 1, true);
    make(join(t, "build/ondra-17dc732f82f3fe4a"), 1, true);
    mkdirSync(join(t, "build/ondra-26316f3dccf7c5b6/out"), { recursive: true });
    make(join(t, "build/ondra-26316f3dccf7c5b6"), 5, true);

    expect(pruneTarget(t)).toBeGreaterThan(0);
    const has = (p) => existsSync(join(t, p));
    expect(has("incremental/ondra_lib-14yk10tzhj3yb")).toBe(false);
    expect(has("incremental/ondra_lib-3rbny8djntl52")).toBe(true);
    expect(has("incremental/ondra-2dtgiv7rbric0")).toBe(true);
    expect(has("deps/ondra-07cc7b51dc56a054")).toBe(false);
    expect(has("deps/ondra-0a6e755bed980e08")).toBe(true);
    expect(has("deps/ondra-07cc7b51dc56a054.d")).toBe(true);
    expect(has("deps/serde-1111111111111111.rlib")).toBe(true);
    expect(has("build/ondra-104527bdf5046bf1")).toBe(true);
    expect(has("build/ondra-17dc732f82f3fe4a")).toBe(true);
    expect(has("build/ondra-26316f3dccf7c5b6")).toBe(false);
  });

  it("with an age, keeps what was used lately even if older builds exist", () => {
    const t = mkdtempSync(join(tmpdir(), "prune-"));
    mkdirSync(join(t, "incremental"));
    make(join(t, "incremental/ondra_lib-aaaaaaaaaaaaa"), 2, true);
    make(join(t, "incremental/ondra_lib-bbbbbbbbbbbbb"), 10, true);
    make(join(t, "incremental/ondra_lib-ccccccccccccc"), 0, true);
    pruneTarget(t, { olderThan: 7 * 86_400_000 });
    expect(existsSync(join(t, "incremental/ondra_lib-aaaaaaaaaaaaa"))).toBe(true);
    expect(existsSync(join(t, "incremental/ondra_lib-bbbbbbbbbbbbb"))).toBe(false);
  });
});
