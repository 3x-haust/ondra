import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPECT_KEYS } from "./main-sim-check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export function loadCases(names = [], dir = join(HERE, "main")) {
  const world = (n) => JSON.parse(readFileSync(join(dir, "_worlds", `${n}.json`), "utf8"));
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => {
      const name = f.replace(/\.json$/, "");
      const raw = JSON.parse(readFileSync(join(dir, f), "utf8"));
      const c = { ...(raw.world ? world(raw.world) : {}), ...raw, world: undefined };
      if (!c.each) return [{ name, ...c }];
      return c.each.map(({ id, text, ...x }, i) => ({ ...c, ...x, each: undefined, name: `${name}:${id ?? i + 1}`, note: x.note, chat: x.chat ?? c.chat, messages: x.messages ?? [text], expect: x.expect ? (Array.isArray(x.expect) ? x.expect : [x.expect]) : [] }));
    })
    .filter((c) => !names.length || names.some((n) => c.name === n || c.name.startsWith(`${n}:`)));
}

export const mainInput = (c) => ({ ...c, name: undefined, note: undefined, expect: undefined, each: undefined });

export const META = /\beval(s|uat\w*)?\b|\brubric|\bjudg(e|ed|ing)\b|\bgrader\b|평가|채점|시뮬레이션/i;

export function caseProblems(c) {
  const out = [];
  const seen = JSON.stringify(mainInput(c)).match(META);
  if (seen) out.push(`main would see "${seen[0]}"`);
  if (!Array.isArray(c.messages) || !c.messages.length) out.push("no messages");
  if (c.expect !== undefined && !Array.isArray(c.expect)) out.push("expect must be a list, one per message");
  const ex = Array.isArray(c.expect) ? c.expect : [];
  if (Array.isArray(c.messages) && ex.length > c.messages.length) out.push(`${ex.length} expectations for ${c.messages.length} messages`);
  for (const x of ex) for (const k of Object.keys(x ?? {})) if (!EXPECT_KEYS.includes(k)) out.push(`unknown expect key "${k}"`);
  if (!ex.some((x) => Object.keys(x ?? {}).length)) out.push("nothing expected (only the shared lint would run)");
  return out;
}
