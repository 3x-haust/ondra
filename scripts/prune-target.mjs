import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DAY = 86_400_000;
const ours = /^(lib)?ondra(_lib)?-/;
const keyOf = (dir, name) => {
  const key = name.replace(/-[0-9a-z]{13,16}(?=\.|$)/, "-*");
  return existsSync(join(dir, name, "out")) ? `${key} out` : key;
};

const sizeOf = (path) => {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((n, x) => n + sizeOf(join(path, x)), 0);
};

const entries = (dir, all) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => all || ours.test(name))
        .map((name) => ({ name, path: join(dir, name), key: keyOf(dir, name), at: statSync(join(dir, name)).mtimeMs }))
    : [];

export function stale(list, { now = Date.now(), olderThan } = {}) {
  const newest = new Map();
  for (const e of list) if (!newest.has(e.key) || newest.get(e.key).at < e.at) newest.set(e.key, e);
  return list.filter((e) => newest.get(e.key) !== e && (olderThan === undefined || now - e.at > olderThan));
}

export function pruneTarget(target, { olderThan } = {}) {
  let freed = 0;
  for (const [sub, all] of [["incremental", true], ["deps", false], ["build", false]]) {
    for (const e of stale(entries(join(target, sub), all), { olderThan })) {
      freed += sizeOf(e.path);
      rmSync(e.path, { recursive: true, force: true });
    }
  }
  return freed;
}

export function pruneBuilds(root) {
  const target = join(root, "src-tauri/target");
  return pruneTarget(join(target, "release")) + pruneTarget(join(target, "debug"), { olderThan: 7 * DAY });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const freed = pruneBuilds(join(fileURLToPath(new URL(".", import.meta.url)), ".."));
  console.log(`prune: freed ${(freed / 1e9).toFixed(1)} GB`);
}
