// Settings › 스킬: every skill jobs get. Click one to read its SKILL.md and change it.
// Bundled skills are never written over: a change becomes the user's copy, which
// workers get instead (원래대로 removes it). Skills made here live in the app's data
// folder and in state.skills (which passes them to jobs), like imported ones.
import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js";
import { fsRead, skillList, skillRemove, skillSave, type SkillFile } from "../lib/native";
import { engine, tilde } from "../engine/rpc";
import { setState, state } from "../state/store";
import { toast } from "../state/ui";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { Markdown } from "../ui/Markdown";
import { t } from "../i18n";
import { EmptyState, GroupTitle, PageHead } from "./Settings";
import { skillLine } from "../engine/agentTools";
import { menuHidden } from "../engine/skillMenu";
import { SkillProposals, type ProposalSource } from "./SkillProposals";
import { farData, farFail, FarLoaded } from "./farData";
import type { SkillProposal } from "../state/types";

// the slash list and others read the same line
export { skillLine };

type Kind = "bundled" | "changed" | "mine" | "imported";
export interface Entry {
  key: string;
  name: string;
  description: string;
  /** the SKILL.md */
  path: string;
  kind: Kind;
  /** for skills in state.skills: their entry's path (a folder or a SKILL.md) */
  statePath?: string;
  /** for imported skills: the tool it came from */
  from?: string;
}
export const KIND_LABEL: Record<Kind, string> = { bundled: "기본", changed: "수정됨", mine: "내 스킬", imported: "가져옴" };
export const FROM: Record<string, string> = { claude: "Claude Code", codex: "Codex", pi: "pi", "3xhaust": "3xhaustPi", omo: "OmO", cursor: "Cursor", opencode: "opencode" };
/** a skill's line in the list: ours for a bundled one, else the first sentence of its own */
export const lineOf = (e: { name: string; description: string; kind: Kind }) => skillLine(e, e.kind !== "bundled" && e.kind !== "changed");
const mdOf = (p: string) => (/\.md$/i.test(p) ? p : `${p.replace(/\/$/, "")}/SKILL.md`);
const madeHere = (p: string) => !!engine.info.dataDir && p.startsWith(`${engine.info.dataDir}/skills/`);

/** name / description from a SKILL.md's front matter, and the body after it. */
export function parseSkill(text: string): { name?: string; description?: string; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { body: text };
  const field = (k: string) => {
    const lines = m[1].split(/\r?\n/);
    const i = lines.findIndex((l) => l.startsWith(`${k}:`));
    if (i < 0) return undefined;
    let v = lines[i].slice(k.length + 1).trim();
    // folded / literal block: the indented lines under it
    if (v === ">" || v === "|" || v === ">-" || v === "|-") {
      const rest: string[] = [];
      for (const l of lines.slice(i + 1)) {
        if (!/^\s+/.test(l)) break;
        rest.push(l.trim());
      }
      v = rest.join(" ");
    }
    return v.replace(/^["']|["']$/g, "");
  };
  return { name: field("name"), description: field("description"), body: text.slice(m[0].length) };
}

const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

const compose = (name: string, description: string, body: string) =>
  `---\nname: ${name}\ndescription: ${description.replace(/\s+/g, " ").trim()}\n---\n\n${body.trim()}\n`;

/** a skill as the list shows it: one of Ondra's (bundled, or changed into this device's copy) */
export const ondraEntry = (f: SkillFile, description: string): Entry => ({ key: `o:${f.name}`, name: f.name, description, path: f.path, kind: f.overridden ? "changed" : "bundled" });
/** the skills in state.skills: made here, or imported from another tool */
export const mineEntries = (): Entry[] =>
  state.skills.map((s) => ({
    key: `i:${s.path}`,
    name: s.name,
    description: s.description,
    path: mdOf(s.path),
    statePath: s.path,
    kind: madeHere(s.path) ? "mine" : "imported",
    from: madeHere(s.path) ? undefined : s.source,
  }));

/** a skill's SKILL.md saved: a bundled one becomes this device's copy, an imported one a skill of its own */
export async function writeSkill(e: Entry, text: string): Promise<"own" | "copy" | "saved"> {
  if (e.kind === "imported") {
    const name = slug(parseSkill(text).name || e.name) || "skill";
    const dir = await skillSave(name, text, false);
    setState("skills", (x) => x.path === e.statePath, (x) => ({ ...x, name, path: dir, source: "ondra" as const }));
    return "own";
  }
  await skillSave(e.name, text, e.kind === "bundled" || e.kind === "changed");
  if (e.kind === "mine") {
    const d = parseSkill(text).description;
    if (d) setState("skills", (x) => x.path === e.statePath, "description", d);
  }
  return e.kind === "bundled" ? "copy" : "saved";
}
/** an imported skill out of the list, a changed one back to the original, one made here deleted */
export async function dropSkill(e: Entry) {
  if (e.kind === "changed") return skillRemove(e.name, true);
  if (e.kind === "mine") await skillRemove(e.path.split("/").slice(-2, -1)[0] ?? e.name, false);
  setState("skills", (l) => l.filter((s) => s.path !== e.statePath));
}
/** a new skill of this device's own; throws why not */
export async function newSkill(name: string, description: string, body: string, taken: string[]) {
  const id = slug(name);
  if (!id) throw new Error(t("이름은 영문, 숫자, -만 돼요"));
  if (taken.includes(id)) throw new Error(t("같은 이름의 스킬이 있어요"));
  if (!description.trim()) throw new Error(t("설명을 적어 주세요"));
  const dir = await skillSave(id, compose(id, description, body), false);
  setState("skills", (l) => [...l, { name: id, path: dir, description: description.trim(), source: "ondra" as const, enabled: true, menu: true }]);
}

/** what the page reads and changes: this device's skills, or a connected device's (FarSkills) */
export interface SkillSource {
  ondra: () => Promise<{ f: SkillFile; description: string; hidden: boolean }[]>;
  mine: () => Entry[];
  read: (e: Entry) => Promise<string>;
  write: (e: Entry, text: string) => Promise<"own" | "copy" | "saved">;
  drop: (e: Entry) => Promise<void>;
  create: (name: string, description: string, body: string, taken: string[]) => Promise<void>;
  /** where its SKILL.md is, as that device writes it */
  where: (e: Entry) => string;
  proposals?: ProposalSource;
}

const localSkills: SkillSource = {
  ondra: async () => {
    const list = await skillList();
    // descriptions come from each SKILL.md
    return Promise.all(
      list.map(async (f: SkillFile) => {
        const r = await fsRead(f.path).catch(() => ({ text: "" }));
        return { f, description: parseSkill(r.text ?? "").description ?? "", hidden: menuHidden(r.text ?? "") };
      }),
    );
  },
  mine: mineEntries,
  read: async (e) => (await fsRead(e.path)).text ?? "",
  write: writeSkill,
  drop: dropSkill,
  create: newSkill,
  where: (e) => tilde(e.path),
};

function SkillSheet(props: { src: SkillSource; entry: Entry; onClose: () => void; onChanged: () => void }) {
  const [text, { mutate }] = createResource(() => props.entry, (e) => props.src.read(e));
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [sure, setSure] = createSignal(false);
  const parsed = createMemo(() => parseSkill(text() ?? ""));
  const e = () => props.entry;

  const save = async () => {
    setBusy(true);
    try {
      const became = await props.src.write(e(), draft());
      if (became === "own") {
        toast(t("내 스킬로 저장했어요"));
        props.onChanged();
        props.onClose();
        return;
      }
      mutate(draft());
      setEditing(false);
      toast(became === "copy" ? t("내 사본으로 저장했어요") : t("저장했어요"));
      props.onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "bad");
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const k = e().kind;
    if (k === "mine" && !sure()) return void setSure(true);
    try {
      await props.src.drop(e());
      toast(k === "imported" ? t("목록에서 뺐어요") : k === "changed" ? t("원래대로 돌렸어요") : t("삭제했어요"));
    } catch (err) {
      toast(String(err), "bad");
    }
    props.onChanged();
    props.onClose();
  };

  return (
    <Sheet
      title={e().name}
      onClose={props.onClose}
      foot={
        <>
          <Show when={e().kind === "changed"}><button class="btn sm ghost" onClick={remove}><Icon name="refresh" size={14} />{t("원래대로")}</button></Show>
          <Show when={e().kind === "mine"}>
            <button class="btn sm ghost set-del" classList={{ sure: sure() }} onClick={remove} onBlur={() => setSure(false)}><Icon name="trash" size={14} />{sure() ? t("삭제할까요?") : t("삭제")}</button>
          </Show>
          <Show when={e().kind === "imported"}><button class="btn sm ghost" onClick={remove}>{t("목록에서 빼기")}</button></Show>
          <span class="spacer" />
          <Show
            when={editing()}
            fallback={<button class="btn sm" disabled={text.loading} onClick={() => (setDraft(text() ?? ""), setEditing(true))}><Icon name="pencil" size={14} />{t("편집")}</button>}
          >
            <button class="btn sm" onClick={() => setEditing(false)}>{t("취소")}</button>
            <button class="btn sm primary" disabled={busy() || draft() === text()} onClick={save}>{t("저장")}</button>
          </Show>
        </>
      }
    >
      <div class="sk-meta">
        <div><span class="pill">{t(KIND_LABEL[e().kind])}{e().from ? ` · ${FROM[e().from!] ?? e().from}` : ""}</span></div>
        <Show when={parsed().description || e().description}><p>{parsed().description || e().description}</p></Show>
        <span class="sk-path selectable">{props.src.where(e())}</span>
      </div>
      <Show when={!text.loading} fallback={<p class="muted">{t("불러오는 중…")}</p>}>
        <Show when={editing()} fallback={<Markdown text={parsed().body} />}>
          <textarea class="sk-edit" spellcheck={false} value={draft()} onInput={(ev) => setDraft(ev.currentTarget.value)} />
        </Show>
      </Show>
    </Sheet>
  );
}

function NewSkill(props: { src: SkillSource; onClose: () => void; onChanged: () => void; taken: string[] }) {
  const [name, setName] = createSignal("");
  const [desc, setDesc] = createSignal("");
  const [body, setBody] = createSignal("");
  const [err, setErr] = createSignal("");
  const id = () => slug(name());
  const save = async () => {
    try {
      await props.src.create(name(), desc(), body(), props.taken);
      toast(t("스킬을 만들었어요"));
      props.onChanged();
      props.onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Sheet
      title={t("새 스킬")}
      onClose={props.onClose}
      foot={
        <>
          <Show when={err()}><p class="sk-err">{err()}</p></Show>
          <span class="spacer" />
          <button class="btn sm" onClick={props.onClose}>{t("취소")}</button>
          <button class="btn sm primary" onClick={save}>{t("만들기")}</button>
        </>
      }
    >
      <div class="sk-form">
        <label>
          <span>{t("이름")}<Show when={id() && id() !== name()}><span class="muted"> · {id()}</span></Show></span>
          <input class="input" placeholder="release-notes" value={name()} onInput={(e) => (setName(e.currentTarget.value), setErr(""))} />
        </label>
        <label>
          <span>{t("설명")}</span>
          <input class="input" placeholder={t("언제 쓰는 스킬인지 한 줄로")} value={desc()} onInput={(e) => (setDesc(e.currentTarget.value), setErr(""))} />
        </label>
        <label>
          <span>{t("본문")}</span>
          <textarea class="sk-edit" spellcheck={false} placeholder={t("# 릴리스 노트\n\n1. 지난 태그 이후 커밋을 봐요\n2. ...")} value={body()} onInput={(e) => setBody(e.currentTarget.value)} />
        </label>
      </div>
    </Sheet>
  );
}

export function SkillsTab() {
  // every skill is always given to jobs and offered in the menu
  onMount(() => {
    if (state.skills.some((s) => !s.enabled || !s.menu)) setState("skills", () => true, (s) => ({ ...s, enabled: true, menu: true }));
  });
  return <SkillsPage src={localSkills} />;
}

/** Settings › 스킬 of a connected device: its skills on this same page, read and changed there */
export function FarSkills(props: { host: string }) {
  const far = farData<{ mine: Entry[]; proposals: SkillProposal[]; where: Record<string, string> }>(props.host, "skills");
  const ask = async <T,>(op: Record<string, unknown>): Promise<T> => {
    try {
      return await far.ask<T>(op);
    } finally {
      void far.load();
    }
  };
  const src: SkillSource = {
    ondra: () => far.ask({ op: "ondra" }),
    mine: () => far.data()?.mine ?? [],
    read: (e) => far.ask({ op: "read", key: e.key }),
    write: (e, text) => ask({ op: "write", key: e.key, text }),
    drop: (e) => ask({ op: "drop", key: e.key }),
    create: (name, description, body) => ask({ op: "create", name, description, body }),
    where: (e) => far.data()?.where[e.key] ?? e.path,
    proposals: { list: () => far.data()?.proposals ?? [], apply: (id) => ask({ op: "apply", id }), dismiss: (id) => void ask({ op: "dismiss", id }).catch((e) => farFail(props.host, e)) },
  };
  return (
    <FarLoaded host={props.host} tab="skills" ready={!!far.data()} older={far.older()}>
      <SkillsPage src={src} />
    </FarLoaded>
  );
}

function SkillsPage(props: { src: SkillSource }) {
  const src = props.src;
  const [files, { refetch }] = createResource(() => src.ondra());
  const [open, setOpen] = createSignal<Entry | null>(null);
  const [adding, setAdding] = createSignal(false);
  // every skill is always given to jobs and offered in the menu
  onMount(() => {
    if (state.skills.some((s) => !s.enabled || !s.menu)) setState("skills", () => true, (s) => ({ ...s, enabled: true, menu: true }));
  });
  const ondra = createMemo<(Entry & { hidden: boolean })[]>(() => (files() ?? []).map(({ f, description, hidden }) => ({ ...ondraEntry(f, description), hidden })));
  // the ones the user calls with "/skill:…", and the ones the work picks up by itself (not in the menu)
  const callable = createMemo(() => ondra().filter((e) => !e.hidden));
  const auto = createMemo(() => ondra().filter((e) => e.hidden));
  const mine = createMemo<Entry[]>(() => src.mine());
  const Row = (p: { e: Entry }) => (
    <div class="item-row sk-row" role="button" tabIndex={0} onClick={() => setOpen(p.e)} onKeyDown={(ev) => ev.key === "Enter" && setOpen(p.e)}>
      <Icon name="skill" size={16} class="muted" />
      <div class="item-main">
        <b>{p.e.name}</b>
        <Show when={lineOf(p.e)}><p title={p.e.description || undefined}>{lineOf(p.e)}</p></Show>
      </div>
      <Show when={p.e.kind === "changed" || p.e.kind === "imported"}>
        <span class="pill" title={p.e.kind === "imported" ? t("가져옴") : undefined}>{p.e.kind === "imported" ? FROM[p.e.from ?? ""] ?? p.e.from ?? t("가져옴") : t(KIND_LABEL[p.e.kind])}</span>
      </Show>
      <Icon name="chevron" size={14} class="muted" />
    </div>
  );
  return (
    <>
      <PageHead tab="skills" />
      <SkillProposals src={src.proposals} />
      <GroupTitle title={t("기본")} />
      <div class="set-group">
        <For each={callable()} fallback={<div class="empty-line">{files.loading ? t("불러오는 중…") : t("스킬 없음")}</div>}>
          {(e) => <Row e={e} />}
        </For>
      </div>
      <Show when={auto().length}>
        <GroupTitle title={t("기본 · 알아서 써요")} />
        <div class="set-group">
          <For each={auto()}>{(e) => <Row e={e} />}</For>
        </div>
      </Show>
      <GroupTitle title={t("내 스킬")}>
        <Show when={mine().length}>
          <button class="btn ghost sm" onClick={() => setAdding(true)}><Icon name="plus" size={14} />{t("추가")}</button>
        </Show>
      </GroupTitle>
      <div class="set-group">
        <For each={mine()} fallback={
          <EmptyState icon="skill" title={t("내 스킬 없음")} desc={t("자주 시키는 방법을 스킬로 적어 두면 작업이 알아서 꺼내 써요")}>
            <button class="btn sm" onClick={() => setAdding(true)}><Icon name="plus" size={14} />{t("스킬 만들기")}</button>
          </EmptyState>
        }>
          {(e) => <Row e={e} />}
        </For>
      </div>
      <Show when={open()}>
        {(e) => <SkillSheet src={src} entry={e()} onClose={() => setOpen(null)} onChanged={() => void refetch()} />}
      </Show>
      <Show when={adding()}>
        <NewSkill src={src} onClose={() => setAdding(false)} onChanged={() => void refetch()} taken={[...ondra(), ...mine()].map((e) => e.name)} />
      </Show>
    </>
  );
}
