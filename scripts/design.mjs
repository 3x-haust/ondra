import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dirname, "..");
const files = readdirSync(join(root, "src"), { recursive: true }).map((f) => join(root, "src", f));
const sheets = files.filter((f) => f.endsWith(".css")).map((f) => [relative(root, f), readFileSync(f, "utf8")]);
const code = files.filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => readFileSync(f, "utf8"));

const SPACE = /^(margin|padding|gap|row-gap|column-gap|scroll-margin|scroll-padding)/;
const RAW_OK = /tokens\.css|pdf\.css|viz[\w-]*\.css/;
const defined = new Set();
for (const text of [...sheets.map(([, css]) => css), ...code])
  for (const m of text.matchAll(/(?<!var\()(--[\w-]+)["'`]?\]?\s*[:,]|@property\s+(--[\w-]+)/g)) defined.add(m[1] ?? m[2]);

const tokens = sheets.find(([f]) => f.endsWith("tokens.css"))[1];
const TOKEN = Object.fromEntries([...tokens.matchAll(/--s-(\d+):\s*(\d+)px/g)].map((m) => [m[2], `var(--s-${m[1]})`]));

const found = [];
for (const [file, css] of sheets) {
  for (const m of css.matchAll(/(?<=[{;]\s*)([a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/g)) {
    const [, prop, value] = m;
    const say = (why) => found.push(`${file}:${css.slice(0, m.index).split("\n").length}  ${prop}: ${value.trim()}  ${why}`);
    for (const v of value.matchAll(/var\((--[\w-]+)\s*\)/g)) if (!defined.has(v[1])) say(`${v[1]} is not defined`);
    if (!RAW_OK.test(file) && !prop.includes("mask") && !css.slice(0, m.index).split("{").at(-2)?.includes("theme-win") && /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\((?!var)/i.test(value)) say("use a color token");
    if (!SPACE.test(prop) || value.includes("calc(")) continue;
    for (const v of value.matchAll(/(?<![\w.])(-?)(\d*\.?\d+)px/g)) {
      const n = Number(v[2]);
      if (n > 2 && n % 4) say("is off the 4px grid");
      else if (!v[1] && TOKEN[v[2]]) say(`use ${TOKEN[v[2]]}`);
    }
  }
}

if (found.length) {
  console.error(`${found.join("\n")}\n\n${found.length} design problem(s). See docs/DESIGN.md.`);
  process.exit(1);
}
console.log(`design: ${sheets.length} stylesheets follow the grid and tokens`);
