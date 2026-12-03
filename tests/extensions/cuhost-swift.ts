// Runs pieces of the computer-use helper's own Swift (pure logic, no accessibility calls that
// reach an app) with a small check program: cuhost's logic is tested as it is, not a copy of it.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CUHOST = readFileSync(join(__dirname, "../../src-tauri/helpers/cuhost.swift"), "utf8");

/** Swift (xcrun swiftc) is here: macOS with the developer tools. */
export const hasSwift = (() => {
  if (process.platform !== "darwin") return false;
  try { execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" }); return true; } catch { return false; }
})();

/** The source of a top-level declaration (func/struct/class) of the helper, by its first line's start. */
export function decl(start: string): string {
  const at = CUHOST.indexOf(start);
  if (at < 0) throw new Error(`${start} is not in cuhost.swift`);
  const end = CUHOST.indexOf("\n}\n", at);
  return CUHOST.slice(at, end + 3);
}

/** The source of a top-level constant whose value spans lines and ends with `]` at the line start. */
export function constant(start: string): string {
  const at = CUHOST.indexOf(start);
  if (at < 0) throw new Error(`${start} is not in cuhost.swift`);
  const end = CUHOST.indexOf("\n]\n", at);
  return CUHOST.slice(at, end + 3);
}

/** Compile and run `code` (with Foundation, AppKit and ApplicationServices); its output lines. */
export function runSwift(code: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "cuhost-swift-"));
  const file = join(dir, "main.swift");
  writeFileSync(file, `import AppKit\nimport ApplicationServices\nimport Carbon\nimport Foundation\n${code}\n`);
  try { execFileSync("xcrun", ["swiftc", "-o", join(dir, "check"), file], { stdio: "pipe" }); }
  catch (e) { throw new Error(`swiftc failed:\n${String((e as { stderr?: unknown }).stderr ?? e).slice(0, 2000)}`); }
  return execFileSync(join(dir, "check"), { encoding: "utf8" }).trim().split("\n");
}
