import { hostHolding, sayHost } from "../state/shelf";
import { similarity } from "./vectors";
import { createEffect, createRoot, untrack } from "solid-js";
import { unwrap } from "solid-js/store";
import { memoryMirror } from "../lib/native";
import { expand } from "./rpc";
import { loaded, onWrite, setState, state, state as store, uid } from "../state/store";
import type { Memory, MemoryKind, Skill, SpaceId } from "../state/types";
import { toast } from "../state/ui";
import { t as tr } from "../i18n";

const SPACE_ALIASES: Record<string, string[]> = { work: ["회사", "업무", "work"], home: ["개인", "personal"] };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function namedSpaces(text: string, here: SpaceId, spaces: { id: SpaceId; label: string }[]): SpaceId[] {
  const own = "(?:공간|쪽|기억|메모리|채팅|대화|세션|자료|레포|폴더|(?:일|거|것|꺼|건)(?:[은는이가을를도만에들로좀]|(?![가-힣])))";
  const loose = "(?:프로젝트|작업|메모)";
  const how = "(?:의|에서\\s*(?:한|했던|하던|쓴|쓰던|만든|본)?|에\\s*있는)";
  return spaces
    .filter((s) => s.id !== here)
    .filter((s) => {
      const names = [...new Set([s.label, ...(SPACE_ALIASES[s.id] ?? [])].filter(Boolean))];
      return names.some((n) => {
        const at = /^[a-z]/i.test(n) ? `(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])` : esc(n);
        return new RegExp(`${at}\\s*${how}?\\s*${own}`, "iu").test(text) || new RegExp(`${at}\\s*${how}\\s*${loose}`, "iu").test(text);
      });
    })
    .map((s) => s.id);
}

export const KINDS: { id: MemoryKind; label: string }[] = [
  { id: "rule", label: "규칙" },
  { id: "preference", label: "취향" },
  { id: "decision", label: "결정" },
  { id: "fact", label: "사실" },
  { id: "procedure", label: "방법" },
  { id: "lesson", label: "배운 점" },
  { id: "term", label: "용어" },
];
export const kindLabel = (k: MemoryKind) => KINDS.find((x) => x.id === k)?.label ?? k;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[.。!]+$/, "").trim();

export function tokens(t: string): string[] {
  return t
    .toLowerCase()
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ")
    .replace(/\b\d{4}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*[.일]?/g, " ")
    .replace(/[^\p{L}\p{N}\s._/-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/(은|는|이|가|을|를|의|에|에서|으로|로|와|과|도|만|요|해요|했어요|돼요|하기|하고|해서)$/u, ""))
    .filter((w) => (w.length >= 2 || /^(웹|앱|폰|봇|맥|탭|창|키)$/.test(w)) && !/^(그리고|있어요|이에요|그냥|이거|그거|the|and|for|with|that|this)$/.test(w));
}
const overlap = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return { n, j: n / Math.max(1, a.size + b.size - n) };
};

function atoms(text: string): string[] {
  const lines = text
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const l of lines) {
    if (l.length <= 220) out.push(l);
    else out.push(...l.split(/(?<=[.!?。]|요\.|다\.)\s+/).map((s) => s.trim()).filter(Boolean));
  }
  return out.filter((s) => s.length >= 3).map((s) => (s.length > 300 ? `${s.slice(0, 299)}…` : s));
}

function guessKind(t: string): MemoryKind {
  if (/(결정|기로\s?(했|정했|함|해요)|정했|골랐|decided|chose)/i.test(t)) return "decision";
  if (/(하지\s?마|하지 않|않아요|금지|절대|항상|반드시|무조건|꼭\s|해야|으?로 해요|never|always|don't|do not|must)/i.test(t)) return "rule";
  if (/(좋아|싫어|선호|원해|원함|편해|prefer|like)/i.test(t)) return "preference";
  if (/(하려면|순서|방법|먼저.+다음|단계|steps?|how to|run `|명령)/i.test(t)) return "procedure";
  if (/(실패|안 됐|안됐|조심|주의|교훈|함정|깨져|lesson|gotcha|pitfall)/i.test(t)) return "lesson";
  return "fact";
}

export const kindOf = (m: Memory): MemoryKind => m.kind ?? guessKind(m.text);
export const isLive = (m: Memory) => !m.invalidAt;

export function strength(m: Memory, now = Date.now()): number {
  if (m.pinned || evergreen(m)) return 1;
  const days = (now - (m.lastUsed ?? m.updatedAt ?? m.createdAt)) / 86_400_000;
  const half = 30 * (m.importance ?? 3) + 14 * Math.min(10, m.uses);
  return Math.pow(0.5, Math.max(0, days) / half);
}
const evergreen = (m: Memory) => m.by === "user" && (m.kind === "rule" || m.kind === "preference");
export const userOwned = (m: Memory) => m.by === "user" || (m.by === undefined && m.source !== "ondra");
export const faded = (m: Memory) => strength(m) < 0.25;
export const forgotten = (m: Memory) => !m.pinned && strength(m) < 0.06;

export const sourcesOf = (m: Memory): string[] => (m.sources?.length ? m.sources : m.taskId ? [m.taskId] : []);
export const unionSources = (a: Memory, b: { sources?: string[]; taskId?: string }) => [...new Set([...sourcesOf(a), ...sourcesOf(b as Memory)])];

const findWords = (m: Memory) => tokens([m.text, ...(m.keys ?? []), ...(m.about ?? [])].join(" "));

type AddOpts = {
  space?: SpaceId;
  project?: string;
  source?: Memory["source"];
  quiet?: boolean;
  kind?: MemoryKind;
  pinned?: boolean;
  importance?: number;
  replaces?: string;
  taskId?: string;
  sources?: string[];
  from?: string;
  keys?: string[];
  about?: string[];
  key?: string;
  paths?: string[];
  cites?: string[];
  by?: "user" | "agent";
  onRefuse?: (why: string) => void;
};

const ONE_OFF = /(\/tmp\/|\/private\/var\/|\/var\/folders\/|localhost:\d+|127\.0\.0\.1:\d+|\b\d{1,3}(\.\d{1,3}){3}:\d+|\b[0-9a-f]{16,}\b|\bpid\s*\d+|이번만|이번 한 ?번|오늘만|임시로|for now|this time only|temporarily)/i;
const oneOff = (t: string) => ONE_OFF.test(t);

const globRe = (g: string) =>
  new RegExp(
    `^${g
      .replace(/^\.\//, "")
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\/?/g, "\u0000")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replace(/\u0000/g, ".*")}$`,
  );
export function pathMatches(m: Memory, file: string, root: string): boolean {
  if (!m.paths?.length) return false;
  const rel = root && file.startsWith(`${root.replace(/\/$/, "")}/`) ? file.slice(root.replace(/\/$/, "").length + 1) : file;
  return m.paths.some((g) => {
    try {
      const re = globRe(g);
      return re.test(rel) || re.test(file) || (!g.includes("/") && re.test(file.split("/").pop() ?? ""));
    } catch {
      return false;
    }
  });
}

export function placeOf(m: Memory): SpaceId | undefined {
  if (m.scope === "global") return undefined;
  if (m.space) return m.space;
  const t = m.taskId ? state.tasks.find((x) => x.id === m.taskId) : undefined;
  if (t) return t.space;
  if (m.scope === "project" && m.project) {
    const dir = expand(m.project);
    const p = (state.projects ?? []).find((x) => expand(x.folder) === dir);
    if (p) return p.space;
    return [...state.spaces].filter((x) => x.folder && x.folder !== "~").sort((a, b) => b.folder.length - a.folder.length).find((x) => dir.startsWith(expand(x.folder)))?.id;
  }
  return undefined;
}

export const inSpace = (m: Memory, space: SpaceId, reach: SpaceId[] = []) => {
  if (m.scope === "global") return true;
  const at = placeOf(m);
  return !!at && (at === space || reach.includes(at));
};

const skillSpace = (s: Skill): SpaceId | undefined => {
  if (s.space) return s.space;
  if (s.source !== "ondra") return undefined;
  const m = state.memory.find((x) => x.skill === s.name);
  return m ? placeOf(m) : undefined;
};
export const skillsIn = (space: SpaceId) => state.skills.filter((s) => s.enabled && (skillSpace(s) ?? space) === space);

export function placeAll() {
  const todo = state.memory.filter((m) => m.scope !== "global" && !m.space).map((m) => [m.id, placeOf(m)] as const).filter((x): x is readonly [string, SpaceId] => !!x[1]);
  if (!todo.length) return 0;
  const at = new Map(todo);
  setState("memory", (m) => at.has(m.id), (m) => ({ space: at.get(m.id) }));
  return todo.length;
}

const sameHome = (m: Memory, scope: Memory["scope"], o: AddOpts) =>
  m.scope === scope && (scope === "global" || placeOf(m) === o.space) && (scope !== "project" || (m.project ?? "") === (o.project ?? ""));

export function addMemory(text: string, scope: Memory["scope"], opts: AddOpts = {}): string | null {
  const by = opts.by ?? (opts.taskId ? "agent" : "user");
  if (scope === "global" && by === "agent" && opts.space) scope = "space";
  if (scope !== "global" && !opts.space) {
    const t = opts.taskId ? state.tasks.find((x) => x.id === opts.taskId) : undefined;
    opts = { ...opts, space: t?.space ?? (scope === "project" && opts.project ? placeOf({ scope, project: opts.project } as Memory) : undefined) ?? state.space };
  }
  const parts = opts.key ? [text.trim().slice(0, 600)].filter(Boolean) : atoms(text.trim());
  if (!parts.length) return null;
  if (by === "agent" && parts.every(oneOff)) {
    opts.onRefuse?.("one-off detail (temp path, local port, id or 'this time only') — not memory");
    return null;
  }
  const now = Date.now();
  const made: Memory[] = [];
  const ids: string[] = [];
  let replaced: Memory | undefined;
  for (const [i, t] of parts.entries()) {
    if (by === "agent" && oneOff(t)) continue;
    const live = state.memory.filter((m) => isLive(m) && sameHome(m, scope, opts));
    const tk = new Set(tokens(t));
    const same = opts.key ? live.find((m) => m.key === opts.key) : undefined;
    const dup = (same && norm(same.text) === norm(t) ? same : undefined) ?? live.find((m) => norm(m.text) === norm(t) || overlap(tk, new Set(tokens(m.text))).j >= 0.75);
    if (dup && opts.from) {
      ids.push(dup.id);
      continue;
    }
    if (dup) {
      setState("memory", (m) => m.id === dup.id, (m) => ({
        updatedAt: now,
        lastUsed: now,
        pinned: false,
        seen: (m.seen ?? 1) + 1,
        importance: Math.min(5, Math.max(m.importance ?? 3, opts.importance ?? (opts.pinned ? 5 : 3))),
        paths: opts.paths?.length ? [...new Set([...(m.paths ?? []), ...opts.paths])] : m.paths,
        sources: opts.sources?.length && !userOwned(m) ? unionSources(m, { sources: opts.sources }) : m.sources,
        by: (m.by === "user" || by === "user" ? "user" : "agent") as Memory["by"],
      }));
      ids.push(dup.id);
      continue;
    }
    if (same) {
      if (userOwned(same) && by === "agent") {
        opts.onRefuse?.(`"${same.key}" is the user's own memory; save a new key instead`);
        continue;
      }
      replaced = same;
    }
    const links = state.memory
      .filter((x) => isLive(x) && (scope === "global" ? x.scope === "global" : x.scope !== "global" && placeOf(x) === opts.space))
      .map((m) => ({ id: m.id, o: overlap(tk, new Set(tokens(m.text))) }))
      .filter((x) => x.o.n >= 2 && x.o.j >= 0.2)
      .sort((a, b) => b.o.j - a.o.j)
      .slice(0, 3)
      .map((x) => x.id);
    const m: Memory = {
      id: uid("m"),
      text: t,
      kind: opts.kind && parts.length === 1 ? opts.kind : guessKind(t),
      scope,
      space: scope === "global" ? undefined : opts.space,
      project: scope === "project" ? opts.project : undefined,
      source: opts.source ?? "ondra",
      taskId: opts.taskId,
      sources: opts.sources?.length ? [...new Set(opts.sources)] : undefined,
      from: opts.from,
      keys: opts.keys?.length ? opts.keys : undefined,
      about: opts.about?.length ? opts.about : undefined,
      key: opts.key ?? (replaced?.key || undefined),
      paths: opts.paths?.length ? opts.paths : replaced?.paths,
      cites: opts.cites?.length ? opts.cites : undefined,
      by,
      seen: 1,
      pinned: false,
      importance: opts.importance ?? (opts.pinned ? 5 : 3),
      links,
      createdAt: now + i,
      updatedAt: now + i,
      uses: 0,
    };
    made.push(m);
    ids.push(m.id);
  }
  for (const m of made) m.links = [...new Set([...(m.links ?? []), ...made.filter((x) => x !== m).map((x) => x.id)])].slice(0, 6);
  if (made.length) {
    setState("memory", (list) => [
      ...list.map((x) => {
        const back = made.filter((m) => m.links?.includes(x.id)).map((m) => m.id);
        return back.length ? { ...x, links: [...new Set([...(x.links ?? []), ...back])] } : x;
      }),
      ...made,
    ]);
  }
  let old = opts.replaces ? state.memory.find((m) => m.id === opts.replaces && isLive(m)) : undefined;
  if (old && by === "agent" && userOwned(old)) {
    opts.onRefuse?.("that memory is the user's own; saved yours next to it");
    old = undefined;
  }
  old ??= replaced;
  if (old && made[0]) retireMemory(old.id, made[0].id, old === replaced ? "새 내용으로 바뀌었어요" : undefined);
  if (!opts.quiet && made.length) {
    const what = made.length > 1 ? tr("메모리 {n}개 저장", { n: made.length }) : tr("메모리에 저장 · {text}", { text: made[0].text.slice(0, 200) });
    toast(old ? tr("{what} · 이전 메모리 대체", { what }) : what, "info", { label: tr("되돌리기"), run: () => made.forEach((m) => removeMemory(m.id)) });
  }
  return ids[0] ?? null;
}

const farMemory = (id: string) => (state.memory.some((m) => m.id === id) ? undefined : hostHolding("memory", id));

export function removeMemory(id: string) {
  if (sayHost(farMemory(id), "removeMemory", id)) return;
  setState("memory", (list) =>
    list
      .filter((m) => m.id !== id)
      .map((m) => (m.links?.includes(id) || m.supersededBy === id ? { ...m, links: m.links?.filter((l) => l !== id), supersededBy: m.supersededBy === id ? undefined : m.supersededBy } : m)),
  );
}

export function updateMemory(id: string, text: string) {
  if (sayHost(farMemory(id), "updateMemory", id, text)) return;
  const t = text.trim();
  if (!t) return;
  setState("memory", (m) => m.id === id, (m) => ({ text: t, updatedAt: Date.now(), kind: m.kind ?? guessKind(t) }));
}

export function setMemory(id: string, patch: Partial<Pick<Memory, "kind" | "pinned" | "importance" | "by" | "paths">>) {
  if (sayHost(farMemory(id), "setMemory", id, patch)) return;
  setState("memory", (m) => m.id === id, { ...patch, ...(patch.paths && !patch.paths.length ? { paths: undefined } : {}), updatedAt: Date.now() });
}

export function retireMemory(id: string, by?: string, why?: string) {
  if (sayHost(farMemory(id), "retireMemory", id)) return;
  setState("memory", (m) => m.id === id, { invalidAt: Date.now(), supersededBy: by, why, pinned: false });
}

export function restoreMemory(id: string) {
  if (sayHost(farMemory(id), "restoreMemory", id)) return;
  setState("memory", (m) => m.id === id, { invalidAt: undefined, supersededBy: undefined, why: undefined, updatedAt: Date.now() });
}

export function markUsed(ids: string[]) {
  if (!ids.length) return;
  const now = Date.now();
  setState("memory", (m) => ids.includes(m.id), (m) => ({ uses: m.uses + 1, lastUsed: now }));
}

const under = (dir: string, folder: string) => dir === folder || dir.startsWith(`${folder}/`);
const sameRepo = (dir: string, folder: string) => {
  const repo = /\/worktrees\/([^/]+)\//.exec(`${dir}/`)?.[1];
  return !!repo && folder.replace(/\/+$/, "").split("/").pop() === repo;
};

export function applying(space: SpaceId, dir: string, expand: (p: string) => string, reach: SpaceId[] = [], list = state.memory): Memory[] {
  return list.filter(
    (m) =>
      isLive(m) &&
      inSpace(m, space, reach) &&
      (m.scope !== "project" || (!!dir && !!m.project && (under(dir, expand(m.project)) || sameRepo(dir, expand(m.project))))),
  );
}

export function chatMemories(space: SpaceId, folder?: string, list = state.memory): Memory[] {
  return folder ? applying(space, expand(folder), expand, [], list) : list.filter((m) => isLive(m) && inSpace(m, space));
}

export const core = (list: Memory[]): Memory[] =>
  list.filter((m) => m.scope === "project" && m.by === "user" && kindOf(m) === "rule" && !m.held).sort((a, b) => a.createdAt - b.createdAt);

export function siteWords(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    const parts = m[1].toLowerCase().split(".").filter(Boolean);
    while (parts.length > 1 && /^(com|net|org|co|so|io|ai|app|dev|site|kr|jp|uk|au|me|page|xyz)$/.test(parts[parts.length - 1])) parts.pop();
    const name = parts[parts.length - 1];
    if (name && name.length >= 3 && !/^(www|localhost)$/.test(name)) out.add(name);
  }
  return [...out];
}

const literalText = (s: string) => s.normalize().toLowerCase().replace(/\s+/g, " ").trim();

export function memorySearchTerms(query: string) {
  const required: string[] = [];
  const excluded: string[] = [];
  const text = query.replace(/((?<!\S)-)?(?:"([^"]*)"|“([^”]*)”)/g, (match, minus, straight, curly) => {
    const phrase = literalText(straight ?? curly);
    if (phrase) (minus ? excluded : required).push(phrase);
    return minus ? "" : match;
  });
  return { text: text === query ? query : text.replace(/\s+/g, " ").trim(), required, excluded };
}

export function recall(
  list: Memory[],
  query: string,
  opts: { budget?: number; max?: number; folder?: (m: Memory) => boolean; links?: boolean; strict?: boolean; about?: string; need?: number; required?: string[]; excluded?: string[]; skip?: Set<string>; anyAge?: boolean } = {},
): Memory[] {
  const { required = [], excluded = [] } = opts;
  const pool = required.length || excluded.length ? list.filter((m) => {
    const text = literalText(m.text);
    return required.every((phrase) => text.includes(phrase)) && !excluded.some((phrase) => text.includes(phrase));
  }) : list;
  if (!pool.length) return [];
  const q = [...new Set(tokens(query))];
  const aboutWords = new Set(tokens(opts.about ?? ""));
  const docs = pool.map((m) => ({ m, w: findWords(m) }));
  const avg = docs.reduce((n, d) => n + d.w.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d.w)) df.set(w, (df.get(w) ?? 0) + 1);
  const now = Date.now();
  const sims = pool.map((m) => similarity(query, m));
  const got = sims.filter((x): x is number => x !== undefined);
  const mu = got.reduce((a, b) => a + b, 0) / (got.length || 1);
  const sd = Math.sqrt(got.reduce((a, b) => a + (b - mu) ** 2, 0) / (got.length || 1)) || 1;
  const scored = docs.map(({ m, w }, i) => {
    let bm = 0;
    let rare = 0;
    let onTopic = !opts.about;
    for (const t of q) {
      const stem = t.length >= 3 && !/^\d/.test(t);
      const tf = w.filter((x) => x === t || (stem && !/^\d/.test(x) && x.length >= 3 && (x.startsWith(t) || t.startsWith(x)))).length;
      if (!tf) continue;
      if ((df.get(t) ?? 0) <= Math.max(3, docs.length * 0.04)) rare++;
      if (aboutWords.has(t) && (df.get(t) ?? 0) <= Math.max(3, docs.length * 0.25)) onTopic = true;
      const idf = Math.log(1 + (docs.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      bm += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (w.length / avg)));
    }
    const local = opts.folder?.(m) ?? false;
    const fresh = strength(m, now);
    const sim = sims[i];
    const sem = sim === undefined || got.length < 4 ? 0 : Math.min(3, Math.max(0, (sim - mu) / sd - 1.2) * 1.5);
    const hit = opts.strict ? onTopic && (rare >= (opts.need ?? 2) || sem > 0.8) : bm > 0 || sem > 0 || local || required.length > 0;
    const seen = Math.min(0.3, 0.1 * ((m.seen ?? 1) - 1));
    const score = (bm + sem + (hit ? 0.35 * ((m.importance ?? 3) / 5) + 0.25 * fresh + seen + (local ? 0.6 : 0) : 0)) * (opts.anyAge ? 1 : 0.45 + 0.55 * fresh);
    return { m, score: opts.strict && !hit ? 0 : score };
  });
  const out: Memory[] = [];
  let used = 0;
  let skipped = 0;
  const ranked = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  const floor = opts.strict && ranked.length ? ranked[0].score * 0.4 : 0;
  for (const { m } of ranked.filter((s) => s.score >= floor)) {
    if (opts.skip?.has(m.id)) continue;
    if (out.length >= (opts.max ?? 8) || skipped > (opts.max ?? 8)) break;
    if (out.some((o) => norm(o.text) === norm(m.text))) continue;
    if (used + m.text.length > (opts.budget ?? 1800)) {
      skipped++;
      continue;
    }
    out.push(m);
    used += m.text.length;
  }
  if (opts.links && out.length) {
    const inPool = new Set(pool.map((m) => m.id));
    const extra = out
      .flatMap((m) => m.links ?? [])
      .filter((id, i, a) => a.indexOf(id) === i && inPool.has(id) && !out.some((o) => o.id === id))
      .map((id) => pool.find((m) => m.id === id)!)
      .filter((m) => m && isLive(m))
      .slice(0, 2);
    for (const m of extra) if (used + m.text.length <= (opts.budget ?? 1800) * 1.25) (out.push(m), (used += m.text.length));
  }
  return out;
}

export function memoryLines(list: Memory[], withIds = true): string[] {
  const day = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  return list.map((m) => {
    const tags = [kindLabel(kindOf(m)), (m.seen ?? 1) > 1 ? `${m.seen}번` : "", m.by === "user" ? "사용자" : "", day(m.updatedAt ?? m.createdAt)].filter(Boolean).join(" · ");
    return `- ${(m.importance ?? 3) >= 4 ? "★ " : ""}${withIds ? `[${m.id}] ` : ""}${m.text} (${tags})`;
  });
}

export function migrateMemory() {
  if (state.memory.some((m) => m.pinned)) setState("memory", (m) => !!m.pinned, { pinned: false, importance: 5 });
  if (state.memory.some((m) => !m.by)) setState("memory", (m) => !m.by, (m): Partial<Memory> => ({ by: m.taskId ? "agent" : "user", seen: m.seen ?? 1 }));
  if (state.memory.every((m) => m.kind)) return;
  const out: Memory[] = [];
  for (const m of state.memory) {
    if (m.kind) {
      out.push(m);
      continue;
    }
    const parts = atoms(m.text);
    const ids = parts.map((_, i) => (i === 0 ? m.id : `${m.id}_${i}`));
    parts.forEach((t, i) =>
      out.push({
        ...m,
        id: ids[i],
        text: t,
        kind: guessKind(t),
        pinned: m.source === "ondra",
        importance: 3,
        links: ids.filter((x) => x !== ids[i]),
        updatedAt: m.createdAt,
      }),
    );
    if (!parts.length) out.push({ ...m, kind: guessKind(m.text), pinned: m.source === "ondra" });
  }
  setState("memory", out);
}

const fm = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : String(v));
const safe = (t: string) => t.replace(/[\\/:*?"<>|#^[\]\n\r]+/g, " ").replace(/\s+/g, " ").trim();

export function memoryFileNames(list: Memory[]): Map<string, string> {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const m of [...list].sort((a, b) => a.createdAt - b.createdAt)) {
    let n = (m.key ? safe(m.key) : safe(m.text).slice(0, 48).replace(/[ .]+$/, "")) || m.id;
    if (used.has(n)) n = `${n} (${m.id.slice(-4)})`;
    used.add(n);
    names.set(m.id, n);
  }
  return names;
}
export const journalFileName = (title: string, id: string) => safe(title).slice(0, 48) || id;

function mirrorFiles(): { path: string; text: string; once?: boolean }[] {
  const state = unwrap(store);
  const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
  const spaceLabel = (id?: string) => safe(state.spaces.find((s) => s.id === id)?.label ?? id ?? "공간");
  const folderHome = (folder: string, space?: string) => {
    const p = (state.projects ?? []).find((x) => x.folder.replace(/\/$/, "") === folder.replace(/\/$/, ""));
    const sp = p?.space ?? state.spaces.find((s) => s.folder !== "~" && folder.includes(s.folder.replace(/^~/, "")))?.id ?? space;
    return `${sp ? spaceLabel(sp) : "프로젝트"}/${safe(p?.name ?? base(folder || "기타"))}`;
  };
  const projectHome = (m: Memory) => folderHome(m.project ?? "", m.space);
  const homeRaw = (m: Memory) => (m.scope === "global" ? "모든 일" : m.scope === "space" ? spaceLabel(m.space) : projectHome(m));
  const noteOf = (h: string) => (!h.includes("/") && h !== "모든 일" && state.spaces.some((sp) => spaceLabel(sp.id) === h && sp.folder && sp.folder !== "~") ? "목차" : base(h));
  const names = memoryFileNames(state.memory);
  const link = (id: string) => (names.has(id) ? `[[${names.get(id)}]]` : "");
  const files: { path: string; text: string; once?: boolean }[] = [];
  const olderOf = new Map<string, Memory[]>();
  for (const x of state.memory) if (x.supersededBy) (olderOf.get(x.supersededBy) ?? olderOf.set(x.supersededBy, []).get(x.supersededBy)!).push(x);
  const homeOf = new Map<Memory, string>();
  const home = (m: Memory) => homeOf.get(m) ?? (homeOf.set(m, homeRaw(m)), homeOf.get(m)!);
  for (const m of state.memory) {
    const k = kindOf(m);
    const meta: Record<string, unknown> = {
      id: m.id,
      kind: kindLabel(k),
      scope: m.scope === "global" ? "모든 일" : m.scope === "space" ? `공간 · ${spaceLabel(m.space)}` : `프로젝트 · ${m.project}`,
      ...(m.key ? { key: m.key } : {}),
      by: m.by === "user" || (m.by === undefined && m.source !== "ondra") ? "사용자" : "일",
      importance: m.importance ?? 3,
      ...((m.seen ?? 1) > 1 ? { seen: m.seen } : {}),
      ...(m.paths?.length ? { paths: m.paths } : {}),
      ...(m.cites?.length ? { cites: m.cites.map((c) => c.replace(/^\/Users\/[^/]+/, "~")) } : {}),
      ...(m.skill ? { skill: m.skill } : {}),
      ...(m.sources?.length ? { jobs: m.sources } : {}),
      created: new Date(m.createdAt).toISOString().slice(0, 10),
      ...(m.updatedAt && m.updatedAt - m.createdAt > 60_000 ? { updated: new Date(m.updatedAt).toISOString().slice(0, 10) } : {}),
      uses: m.uses,
      ...(m.invalidAt ? { retired: new Date(m.invalidAt).toISOString().slice(0, 10) } : {}),
      tags: [kindLabel(k).replace(/\s/g, "_"), ...(m.paths?.length ? ["경로_규칙"] : []), ...(m.invalidAt ? ["지난_기억"] : [])],
    };
    const links = (m.links ?? []).map(link).filter(Boolean);
    const older = (olderOf.get(m.id) ?? []).map((x) => link(x.id));
    const body = [
      m.text,
      "",
      ...(m.supersededBy ? [`바뀐 기억: ${link(m.supersededBy)}`] : []),
      ...(older.length ? [`예전 기억: ${older.join(" ")}`] : []),
      ...(links.length ? [`이어진 기억: ${links.join(" ")}`] : []),
      ...(m.about?.length ? [`주제: ${m.about.map((a) => `[[${safe(a)}]]`).join(" ")}`] : []),
      ...(m.from ? [`가져온 곳: ${m.from.replace(/^\/Users\/[^/]+/, "~")}`] : []),
      ...(m.why ? [`내린 이유: ${m.why}`] : []),
      `위치: [[${noteOf(home(m))}]]`,
    ];
    files.push({
      path: `${home(m)}/${m.invalidAt ? "지난 기억" : kindLabel(k)}/${names.get(m.id)}.md`,
      text: `---\n${Object.entries(meta).map(([key, v]) => `${key}: ${Array.isArray(v) ? `[${v.join(", ")}]` : fm(v)}`).join("\n")}\n---\n\n${body.join("\n")}\n`,
    });
  }
  const homes = new Map<string, Memory[]>();
  for (const m of state.memory.filter(isLive)) {
    const h = home(m);
    const l = homes.get(h);
    if (l) l.push(m);
    else homes.set(h, [m]);
  }
  for (const h of [...homes.keys()]) {
    const parent = h.split("/").slice(0, -1).join("/");
    if (parent && !homes.has(parent)) homes.set(parent, []);
  }
  const section = (list: Memory[]) =>
    KINDS.flatMap((k) => {
      const l = list.filter((m) => kindOf(m) === k.id);
      return l.length ? [`## ${k.label} (${l.length})`, ...l.map((m) => `- ${link(m.id)}`), ""] : [];
    });
  for (const [h, list] of homes) {
    const subs = [...homes.keys()].filter((x) => x.startsWith(`${h}/`) && !x.slice(h.length + 1).includes("/"));
    files.push({
      path: `${h}/${base(h)}.md`,
      text: [`# ${base(h)}`, "", ...(subs.length ? ["## 프로젝트", ...subs.map((x) => `- [[${base(x)}]]`), ""] : []), ...section(list), h.includes("/") ? `위로: [[목차]]` : "", ""].join("\n"),
    });
  }
  const live = state.memory.filter(isLive);
  const past = state.memory.filter((m) => !isLive(m));
  const topics = new Map<string, Memory[]>();
  for (const m of live)
    for (const a of m.about ?? []) {
      const t = safe(a);
      const l = topics.get(t);
      if (l) l.push(m);
      else topics.set(t, [m]);
    }
  for (const [t, all] of topics) {
    if (all.length < 2 || !t) continue;
    for (const h of new Set(all.map(home)))
      files.push({ path: `${h}/주제/${t}.md`, text: [`# ${t}`, "", ...all.filter((m) => home(m) === h).map((m) => `- ${link(m.id)}`), "", `위로: [[${noteOf(h)}]]`, ""].join("\n") });
  }
  const byHome = [...homes.keys()].sort((x, y) => (x === "모든 일" ? -1 : y === "모든 일" ? 1 : x.localeCompare(y)));
  files.push({
    path: "목차.md",
    text: [
      "# 목차",
      "",
      `지금 ${live.length}개 · 지난 ${past.length}개 · 일 기록 ${(state.journal ?? []).length}개`,
      "",
      ...byHome.flatMap((h) => {
        const l = homes.get(h) ?? [];
        if (!l.length) return [];
        const sp = state.spaces.find((x) => x.folder && x.folder !== "~" && spaceLabel(x.id) === h.split("/")[0]);
        if (sp) return h.includes("/") ? [] : [`## ${h}`, `${sp.folder.replace(/^\/Users\/[^/]+/, "~").replace(/\/$/, "")}/.ondra/memory/목차.md · ${live.filter((m) => home(m).split("/")[0] === h).length}개`, ""];
        return [`## ${h}`, ...l.map((m) => `- ${link(m.id)} — ${kindLabel(kindOf(m))} · ${m.text.replace(/\s+/g, " ").slice(0, 90)}`), ""];
      }),
    ].join("\n"),
  });
  const jn = new Set<string>();
  for (const j of state.journal ?? []) {
    const d = new Date(j.at);
    const ym = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
    const dd = String(d.getDate()).padStart(2, "0");
    let n = journalFileName(j.title, j.id);
    if (jn.has(`${j.space}/${ym}/${dd}/${n}`)) n = `${n} (${j.id.slice(-4)})`;
    jn.add(`${j.space}/${ym}/${dd}/${n}`);
    const learned = (j.learned ?? []).map(link).filter(Boolean);
    files.push({
      path: `${spaceLabel(j.space)}/일 기록/${ym}/${dd}/${n}.md`,
      text: [
        "---",
        `job: ${j.taskId}`,
        `at: ${new Date(j.at).toISOString().slice(0, 16).replace("T", " ")}`,
        `outcome: ${j.outcome}`,
        ...(j.project ? [`project: ${fm(j.project.replace(/^\/Users\/[^/]+/, "~"))}`] : []),
        "---",
        "",
        `# ${j.title}`,
        "",
        j.ask,
        "",
        j.text,
        ...(learned.length ? ["", `배운 것: ${learned.join(" ")}`] : []),
        "",
      ].join("\n"),
    });
  }
  for (const [k, n] of Object.entries(state.memoryNow ?? {})) {
    const at = /^([^:/~]+):(.*)$/s.exec(k);
    const folder = at ? at[2] : k;
    files.push({ path: `${folderHome(folder, at?.[1])}/지금.md`, text: [`# 지금 · ${base(folder)}`, "", n.text, "", `${new Date(n.at).toISOString().slice(0, 16).replace("T", " ")} · 일 ${n.taskId}`, ""].join("\n") });
  }
  return files;
}

function mirrorPlan(): { space?: string; files: { path: string; text: string; once?: boolean }[] }[] {
  const all = mirrorFiles();
  const roots = unwrap(store).spaces
    .filter((sp) => sp.folder && sp.folder !== "~" && sp.folder !== "/")
    .map((sp) => ({ label: safe(sp.label), dir: expand(sp.folder).replace(/\/$/, "") }));
  const app: { path: string; text: string; once?: boolean }[] = [];
  const out = new Map<string, { path: string; text: string; once?: boolean }[]>();
  for (const f of all) {
    const r = roots.find((x) => f.path.startsWith(`${x.label}/`));
    if (!r) {
      app.push(f);
      continue;
    }
    const rest = f.path.slice(r.label.length + 1);
    const list = out.get(r.dir) ?? [];
    list.push({ ...f, path: rest === `${r.label}.md` ? "목차.md" : rest });
    out.set(r.dir, list);
  }
  return [{ files: app }, ...[...out].map(([space, files]) => ({ space, files }))];
}

const MIRRORED = new Set(["memory", "spaces", "projects", "journal", "memoryNow"]);
createRoot(() => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let placed = false;
  const run = () => {
    timer = undefined;
    for (const p of mirrorPlan()) void memoryMirror(p.files, p.space).catch(() => {});
  };
  const soon = () => void (timer ??= setTimeout(run, 1200));
  createEffect(() => {
    if (!loaded() || location.search.includes("fixture")) return;
    untrack(() => {
      if (placed) return;
      placed = true;
      placeAll();
      soon();
      onWrite((args) => (typeof args[0] !== "string" || MIRRORED.has(args[0])) && soon());
    });
  });
});
