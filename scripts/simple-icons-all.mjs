import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const INDEX = "virtual:simple-icons-all";
const SHARD = "virtual:simple-icons-shard-";
const SHARDS = 24;

let built;
function build() {
  if (built) return built;
  const require = createRequire(import.meta.url);
  const all = Object.values(require("simple-icons")).sort((a, b) => a.slug.localeCompare(b.slug));
  const dir = dirname(require.resolve("simple-icons"));
  const aka = new Map();
  for (const d of JSON.parse(readFileSync(join(dir, "_data", "simple-icons.json"), "utf8")).icons) {
    if (d.aliases?.aka?.length) aka.set(d.slug ?? d.title, d.aliases.aka);
  }
  const shards = Array.from({ length: SHARDS }, () => ({}));
  const index = all.map((i, n) => {
    shards[n % SHARDS][i.slug] = i.path;
    return [i.slug, i.title, i.hex, aka.get(i.slug) ?? aka.get(i.title) ?? [], n % SHARDS];
  });
  built = { index, shards };
  return built;
}

const json = (v) => `JSON.parse(${JSON.stringify(JSON.stringify(v))})`;

export function simpleIconsAll() {
  return {
    name: "simple-icons-all",
    resolveId(id) {
      if (id === INDEX || id.startsWith(SHARD)) return `\0${id}`;
    },
    load(id) {
      if (id === `\0${INDEX}`) {
        const loaders = Array.from({ length: SHARDS }, (_, n) => `() => import("${SHARD}${n}")`).join(",\n  ");
        return `export const icons = ${json(build().index)};\nexport const shards = [\n  ${loaders},\n];\n`;
      }
      if (id.startsWith(`\0${SHARD}`)) {
        const n = Number(id.slice(SHARD.length + 1));
        return `export default ${json(build().shards[n] ?? {})};\n`;
      }
    },
  };
}
