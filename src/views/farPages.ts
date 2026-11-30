// A settings tab of this device as another device's Settings shows it, when that device picked this
// one (engine/remote.ts settingsPage, settingsChange): read here, written in that device's language,
// seen there and changed from there through the same helpers this device's own tabs use. Each line
// says how it may be changed (a switch, a pick, a text, buttons); a change names the line by its id
// and is checked here against what this device has now. Names only where a value is kept away (the
// secrets, the services' keys): a secret's value comes in once and never goes back.
import { fsRead, hooksLoad, petList, secretDelete, secretList, secretSet, skillList, toolStatus, type SkillFile } from "../lib/native";
import { ownSpaces, setState, state, updateAccount } from "../state/store";
import type { Routine, SpaceId } from "../state/types";
import { emails } from "../state/limits";
import { inLang, t, type Lang } from "../i18n";
import { accountName, service } from "../ui/AccountPicker";
import { hostState } from "../ui/ComputerPicker";
import { EFFORTS, effortOf } from "../ui/ModelPicker";
import { ago } from "../ui/bits";
import { remote, secretCalls } from "../engine/remote";
import { addCustomServer, readServers, removeServer, setEnabled, type Server } from "../engine/services";
import { removeRoutine, routineLine, runRoutine, saveRoutine, addRoutine } from "../engine/routines";
import { describeWhen } from "../engine/routineTime";
import { petConfig, pickPet, PET_SIZE } from "../engine/pet";
import { BUILTIN, parseSpec } from "../pet/spec";
import { changed, reset } from "../lib/keybindings";
import { overrides } from "../lib/shortcuts";
import { menuHidden } from "../engine/skillMenu";
import { SETTINGS } from "../engine/appSettings";
import { modelsNow } from "../engine/modelList";
import { setModelEffort, effortFor } from "../engine/models";
import { connModelLabel, effortLevels, effortShown } from "../engine/connections";
import { reviewersFor } from "../engine/crosscheck";
import { command, loadLocalChecks, setCheckOff } from "../engine/localChecks";
import { importFrom, scan, sources } from "../engine/importer";
import { forgetSecret, noteSecrets } from "../engine/secretMemory";
import { loadWorkerTools } from "./contextData";
import { groupsOf, toolOn, turnTool } from "./Tools";
import { commandPatch, EVENTS, forTools, newHook, saveHooks, type Hook, type HookEvent } from "./Hooks";
import { dropSkill, FROM, KIND_LABEL, lineOf, mineEntries, newSkill, ondraEntry, parseSkill, writeSkill, type Entry } from "./SkillsTab";
import { MAX_REVIEWERS, setReviewers } from "./ReviewSettings";
import { keyRows, removeAccount, renameAccount, renameSpace, writeBindings } from "./Settings";
import { keyText } from "./ShortcutSheet";

export interface FarOption { id: string; label: string }
/** how a line is changed there: shown at once, sent when it changes (a text when it is left) */
export type FarControl =
  | { kind: "switch"; on: boolean }
  | { kind: "pick"; value: string; options: FarOption[] }
  | { kind: "text"; value: string; placeholder?: string; long?: boolean }
  | { kind: "range"; value: number; min: number; max: number; step: number };
/** a value a button or a form takes first; `load`: its starting value is read when it opens (a skill's text) */
export interface FarField { id: string; label: string; kind: "text" | "long" | "secret" | "pick"; value?: string; options?: FarOption[]; placeholder?: string; load?: true }
/** a button on a line or a page: asks first when `danger`; with `input`, takes that value first */
export interface FarAction { id: string; label: string; danger?: boolean; input?: FarField }
/** one line of the page: its name, a line under it, what it is set to at the right; dimmed when off.
 *  `id` names it in a change */
export interface FarRow { id?: string; title: string; sub?: string; value?: string; off?: boolean; control?: FarControl; actions?: FarAction[] }
/** a group's 추가: the fields of a new one */
export interface FarForm { id: string; label: string; fields: FarField[] }
export interface FarGroup { title?: string; rows: FarRow[]; add?: FarForm }
/** a tab as another device shows it: its groups, or the one line said when there is nothing to show;
 *  `note`: why it is only seen there; `said`: what the last change did, said once */
export interface FarPage { groups: FarGroup[]; empty?: string; note?: string; actions?: FarAction[]; said?: string }
/** a change asked from there: a line's value, a button (a page's: row ""), a group's new one, or a value to start a field with */
export type FarChange = { row: string; set: unknown } | { row: string; do: string; input?: unknown } | { add: string; values: Record<string, unknown> } | { row: string; read: string };

const bad = () => new Error("bad request");
/** what the change asks: a check that fails is a bad request */
function need(ok: unknown): asserts ok {
  if (!ok) throw bad();
}
const str = (v: unknown) => (need(typeof v === "string"), v as string);
const bool = (v: unknown) => (need(typeof v === "boolean"), v as boolean);
const oneOf = (v: unknown, of: FarOption[]) => (need(of.some((o) => o.id === v)), v as string);
const spaceLabel = (id: string) => t(ownSpaces().find((s) => s.id === id)?.label ?? id);
const spaceOptions = () => ownSpaces().map((s) => ({ id: s.id, label: t(s.label) }));
const del = (label = t("삭제")): FarAction => ({ id: "delete", label, danger: true });
/** per workspace of this device's own, the ones with rows (or a form); one workspace: no titles */
const bySpace = (group: (space: SpaceId) => FarGroup): FarGroup[] => {
  const out = ownSpaces().map((s) => ({ ...group(s.id), title: t(s.label) })).filter((g) => g.rows.length || g.add);
  return ownSpaces().length > 1 ? out : out.map(({ title: _, ...g }) => g);
};
const page = (groups: FarGroup[], empty: string): FarPage => (groups.some((g) => g.rows.length) ? { groups } : { groups: groups.filter((g) => g.add).map((g) => ({ ...g, title: undefined })), empty });
const row = (c: FarChange) => ("row" in c ? c.row : undefined);

/** what each tab reads (`load`, may wait), how it reads as lines (`rows`, in that device's language),
 *  and how a change asked from there is made (`change`; what it did, if it says, as a key of t() and its
 *  values, or the starting value a field asked for) */
interface Builder<D> { load: () => Promise<D>; rows: (d: D) => FarPage; change?: (d: D, c: FarChange) => unknown }
const builder = <D,>(b: Builder<D>) => b as Builder<unknown>;
const none = async () => undefined;

// ───────── 일반: what 일반 shows of this device only through these lines (its other rows are shared settings)

const signedIn = () => state.accounts.filter((a) => a.providers.length > 0);
const modelOptions = (id: string, now?: string): FarOption[] => {
  const list = modelsNow(id) ?? [];
  return [...(now && !list.includes(now) ? [now] : []), ...list].map((m) => ({ id: m, label: connModelLabel(id, m) ?? m }));
};
const effortOptions = (id: string, model: string): FarOption[] => {
  const levels = effortLevels(id, model);
  return (levels ? EFFORTS.filter((e) => levels.includes(e.id)) : EFFORTS).map((e) => ({ id: e.id, label: t(e.name) }));
};

const PAGES: Record<string, Builder<unknown>> = {
  general: builder({
    load: () => loadLocalChecks().catch(() => []),
    rows: (checks: Awaited<ReturnType<typeof loadLocalChecks>>) => {
      const many = signedIn().length > 1;
      const models: FarRow[] = signedIn().flatMap((a) => {
        const name = many ? ` · ${accountName(a, true)}` : "";
        const model = a.model ?? "";
        const efforts = model ? effortOptions(a.id, model) : [];
        return [
          { id: `model:${a.id}`, title: `${t("기본 모델")}${name}`, value: model || undefined, control: modelOptions(a.id, model).length ? { kind: "pick" as const, value: model, options: modelOptions(a.id, model) } : undefined },
          ...(efforts.length ? [{ id: `effort:${a.id}`, title: `${t("추론 강도")}${name}`, control: { kind: "pick" as const, value: effortShown(a.id, model, effortOf(effortFor(a.id))), options: efforts } }] : []),
        ];
      });
      const reviews: FarGroup[] = ownSpaces().map((s) => {
        const list = reviewersFor(s.id);
        const accounts = signedIn().filter((a) => a.space === s.id);
        return {
          title: ownSpaces().length > 1 ? `${t("코드 리뷰")} · ${t(s.label)}` : t("코드 리뷰"),
          rows: list.map((r, i) => {
            const a = state.accounts.find((x) => x.id === r.account);
            return { id: `review:${s.id}:${i}`, title: a ? accountName(a, true) : r.account, sub: t("설계 검토 · 코드 검토"), control: { kind: "pick" as const, value: r.model, options: modelOptions(r.account, r.model) }, actions: [{ id: "delete", label: t("빼기") }] };
          }),
          add: list.length < MAX_REVIEWERS && accounts.length ? { id: `review:${s.id}`, label: t("모델 추가"), fields: [{ id: "account", label: t("AI 계정"), kind: "pick" as const, options: accounts.map((a) => ({ id: a.id, label: accountName(a, true) })) }] } : undefined,
        };
      });
      return {
        groups: [
          ...(models.length ? [{ title: t("기본 모델"), rows: models }] : []),
          { title: t("자동 검사"), rows: checks.map((c) => ({ id: `check:${c.dir}`, title: c.rule, sub: `${c.project} · ${command(c)}`, control: { kind: "switch" as const, on: !c.off } })) },
          ...reviews,
        ].filter((g) => g.rows.length || ("add" in g && g.add)),
      };
    },
    change: async (checks: Awaited<ReturnType<typeof loadLocalChecks>>, c) => {
      const id = row(c) ?? "";
      const [kind, ...rest] = id.split(":");
      if ("set" in c && kind === "model") {
        const a = signedIn().find((x) => x.id === rest.join(":"));
        need(a);
        const m = oneOf(c.set, modelOptions(a.id, a.model));
        return updateAccount(a.id, (x) => setModelEffort(x, m, effortFor(a.id, m) ?? ""));
      }
      if ("set" in c && kind === "effort") {
        const a = signedIn().find((x) => x.id === rest.join(":"));
        need(a && a.model);
        const e = oneOf(c.set, effortOptions(a.id, a.model));
        return updateAccount(a.id, (x) => setModelEffort(x, "", e));
      }
      if ("set" in c && kind === "check") {
        const ch = checks.find((x) => x.dir === rest.join(":"));
        need(ch);
        return setCheckOff(ch, !bool(c.set));
      }
      if (kind === "review" && ("set" in c || "do" in c)) {
        const [space, at] = [rest.slice(0, -1).join(":"), Number(rest[rest.length - 1])];
        const list = reviewersFor(space);
        const r = list[at];
        need(ownSpaces().some((s) => s.id === space) && r);
        if ("do" in c) return need(c.do === "delete"), setReviewers(space, list.filter((_, j) => j !== at));
        const m = oneOf(c.set, modelOptions(r.account, r.model));
        return setReviewers(space, list.map((x, j) => (j === at ? { account: x.account, model: m } : x)));
      }
      if ("add" in c && c.add.startsWith("review:")) {
        const space = c.add.slice("review:".length);
        need(ownSpaces().some((s) => s.id === space) && reviewersFor(space).length < MAX_REVIEWERS);
        const a = signedIn().find((x) => x.space === space && x.id === c.values.account);
        need(a);
        return setReviewers(space, [...reviewersFor(space), { account: a.id, model: a.model || "" }]);
      }
      throw bad();
    },
  }),

  accounts: builder({
    load: none,
    rows: () =>
      ({
        groups: bySpace((space) => {
          const sp = state.spaces.find((s) => s.id === space)!;
          const others = ownSpaces().filter((s) => s.id !== space);
          return {
            rows: [
              { id: `space:${space}`, title: t("워크스페이스 이름"), control: { kind: "text", value: t(sp.label) } },
              { id: `rules:${space}`, title: t("워크스페이스 지침"), control: { kind: "text", value: sp.rules ?? "", long: true, placeholder: t("이 워크스페이스의 작업에 적용할 지침") } },
              ...state.accounts
                .filter((a) => a.space === space)
                .map((a): FarRow => {
                  const models = modelOptions(a.id, a.model);
                  const on = a.providers.length > 0 || !!a.connection;
                  return {
                    id: `acc:${a.id}`,
                    title: accountName(a, true),
                    sub: [...new Set(a.providers.map(service))].concat(emails[a.id] ? [emails[a.id]] : []).join(" · ") || undefined,
                    value: !on ? t("로그인 필요") : models.length ? undefined : a.model || t("자동"),
                    off: !on,
                    control: on && models.length ? { kind: "pick", value: a.model ?? "", options: models } : undefined,
                    actions: [
                      { id: "rename", label: t("이름 바꾸기"), input: { id: "name", label: t("계정 이름"), kind: "text", value: a.label } },
                      ...others.map((s) => ({ id: `to:${s.id}`, label: t("{name}(으)로 옮기기", { name: t(s.label) }) })),
                      del(a.connection ? t("연결 삭제") : t("계정 삭제")),
                    ],
                  };
                }),
            ],
          };
        }),
      }) satisfies FarPage,
    change: (_, c) => {
      const id = row(c) ?? "";
      const [kind, ...rest] = id.split(":");
      const key = rest.join(":");
      if (kind === "space" || kind === "rules") {
        need("set" in c && ownSpaces().some((s) => s.id === key));
        const v = str(c.set);
        if (kind === "space") return renameSpace(key as SpaceId, v);
        need(v.length <= 20_000);
        return setState("spaces", (x) => x.id === key, "rules", v);
      }
      need(kind === "acc");
      const a = state.accounts.find((x) => x.id === key && ownSpaces().some((s) => s.id === x.space));
      need(a);
      if ("set" in c) return updateAccount(a.id, (x) => setModelEffort(x, oneOf(c.set, modelOptions(a.id, a.model)), ""));
      need("do" in c);
      if (c.do === "rename") return renameAccount(a.id, str(c.input));
      if (c.do === "delete") return removeAccount(a.id);
      const to = c.do.startsWith("to:") ? ownSpaces().find((s) => s.id === c.do.slice(3) && s.id !== a.space) : undefined;
      need(to);
      return updateAccount(a.id, (x) => (x.space = to.id));
    },
  }),

  remote: builder({
    load: none,
    rows: () => {
      const hosts = state.settings.hosts ?? [];
      const live = new Set(Object.values(remote().live).map((d) => d.id));
      const rows: FarRow[] = [
        ...hosts.map((h) => ({ id: `host:${h.id}`, title: h.name, value: hostState(h.id), actions: [{ id: "rename", label: t("이름 바꾸기"), input: { id: "name", label: t("이름"), kind: "text" as const, value: h.name } }] })),
        ...remote()
          .devices.filter((d) => !hosts.some((h) => h.id === d.id))
          .map((d) => ({ title: d.name, value: live.has(d.id) ? t("연결됨") : t("{ago} 접속", { ago: ago(d.lastSeen) }) })),
      ];
      return { groups: [{ title: t("연결된 기기"), rows }, { rows: [{ id: "awake", title: t("잠자기 방지"), control: { kind: "switch" as const, on: !!state.settings.remoteAwake } }] }].filter((g) => g.rows.length) };
    },
    change: async (_, c) => {
      if ("set" in c && c.row === "awake") return SETTINGS.remoteAwake.set(bool(c.set) as never);
      need("do" in c && c.do === "rename" && c.row.startsWith("host:"));
      const id = c.row.slice(5);
      const name = str(c.input).trim().slice(0, 40);
      need(name && state.settings.hosts?.some((h) => h.id === id));
      setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === id ? { ...x, name } : x)));
    },
  }),

  pet: builder({
    load: () => petList().catch(() => []),
    rows: (list: { id: string; json: string }[]) => {
      const cfg = petConfig();
      const pets = [BUILTIN, ...list.map((p) => parseSpec(p.id, p.json, (f) => f)).filter((p) => !!p)];
      return {
        groups: [
          { rows: [{ id: "on", title: t("화면에 펫 띄우기"), control: { kind: "switch", on: cfg.on } }] },
          {
            title: t("펫 고르기"),
            rows: pets.flatMap((p): FarRow[] => {
              const on = cfg.ids.includes(p.id);
              const name = cfg.names?.[p.id] || p.name;
              return [
                { id: `pet:${p.id}`, title: name, off: !on, control: { kind: "switch", on } },
                ...(on ? [{ id: `size:${p.id}`, title: t("펫 크기"), sub: name, control: { kind: "range" as const, value: cfg.sizes?.[p.id] ?? cfg.size ?? PET_SIZE, min: 48, max: 160, step: 4 } }] : []),
              ];
            }),
          },
        ],
      };
    },
    change: (list: { id: string; json: string }[], c) => {
      need("set" in c);
      if (c.row === "on") return setState("settings", "pet", { ...petConfig(), names: state.settings.pet?.names, on: bool(c.set) });
      const [kind, id] = [c.row.slice(0, c.row.indexOf(":")), c.row.slice(c.row.indexOf(":") + 1)];
      need(id === BUILTIN.id || list.some((p) => p.id === id));
      if (kind === "pet") return bool(c.set) !== petConfig().ids.includes(id) && pickPet(id);
      need(kind === "size" && typeof c.set === "number" && c.set >= 48 && c.set <= 160);
      setState("settings", "pet", { ...petConfig(), sizes: { ...(state.settings.pet?.sizes ?? {}), [id]: Math.round(c.set as number) } });
    },
  }),

  "agent-tools": builder({
    load: () => loadWorkerTools(),
    rows: (c: Awaited<ReturnType<typeof loadWorkerTools>>) => ({
      groups: groupsOf(c).map((g) => ({
        title: t(g.title),
        rows: g.rows.map((r) => ({
          id: r.tool && (r.optional || r.mcp) ? `tool:${r.name}` : undefined,
          title: r.name,
          sub: r.line || undefined,
          value: r.tool && !(r.optional || r.mcp) ? t("항상 켜짐") : undefined,
          off: !toolOn(r),
          control: r.tool && (r.optional || r.mcp) ? { kind: "switch" as const, on: toolOn(r) } : undefined,
        })),
      })),
    }),
    change: (d: Awaited<ReturnType<typeof loadWorkerTools>>, c) => {
      need("set" in c && c.row.startsWith("tool:"));
      const r = groupsOf(d).flatMap((g) => g.rows).find((x) => x.tool && (x.optional || x.mcp) && x.name === c.row.slice(5));
      need(r);
      turnTool(r, bool(c.set));
    },
  }),

  services: builder({
    load: async () => Object.fromEntries(await Promise.all(ownSpaces().map(async (s) => [s.id, await readServers(s.id)] as const))),
    // the name and whether it is on: its address, keys and command stay here
    rows: (all: Record<string, Record<string, Server>>) =>
      page(
        bySpace((space) => ({
          rows: Object.entries(all[space] ?? {}).map(([name, s]) => ({ id: `${space}\n${name}`, title: name, off: s?.enabled === false, control: { kind: "switch" as const, on: s?.enabled !== false }, actions: [del()] })),
          add: { id: space, label: t("직접 추가"), fields: [{ id: "name", label: t("이름"), kind: "text" as const }, { id: "at", label: t("주소"), kind: "text" as const, placeholder: t("https://… 주소 또는 실행할 명령") }] },
        })),
        t("연결한 서비스가 없어요"),
      ),
    change: async (all: Record<string, Record<string, Server>>, c) => {
      if ("add" in c) {
        need(ownSpaces().some((s) => s.id === c.add));
        await addCustomServer(c.add, str(c.values.name), str(c.values.at));
        return;
      }
      const [space, name] = (row(c) ?? "").split("\n");
      need(all[space]?.[name]);
      if ("set" in c) return setEnabled(space, name, bool(c.set));
      need("do" in c && c.do === "delete");
      return removeServer(space, name);
    },
  }),

  skills: builder({
    load: async () => {
      const files = await skillList().catch(() => []);
      return Promise.all(files.map(async (f) => ({ f, text: (await fsRead(f.path).catch(() => ({ text: "" }))).text ?? "" })));
    },
    rows: (files: { f: SkillFile; text: string }[]): FarPage => {
      const edit: FarAction = { id: "edit", label: t("편집"), input: { id: "text", label: "SKILL.md", kind: "long", load: true } };
      const bundled = files.map(({ f, text }) => {
        const e = ondraEntry(f, parseSkill(text).description ?? "");
        const row: FarRow = { id: e.key, title: e.name, sub: lineOf(e) || undefined, value: f.overridden ? t(KIND_LABEL.changed) : undefined, actions: [edit, ...(f.overridden ? [{ id: "drop", label: t("원래대로") }] : [])] };
        return { row, auto: menuHidden(text) };
      });
      const mine = mineEntries().map((e): FarRow => ({
        id: e.key,
        title: e.name,
        sub: lineOf(e) || undefined,
        value: e.kind === "imported" ? (FROM[e.from ?? ""] ?? e.from) : undefined,
        actions: [edit, e.kind === "imported" ? { id: "drop", label: t("목록에서 빼기") } : { ...del(), id: "drop" }],
      }));
      return {
        groups: (<FarGroup[]>[
          { title: t("내 스킬"), rows: mine, add: { id: "skill", label: t("스킬 만들기"), fields: [{ id: "name", label: t("이름"), kind: "text", placeholder: "release-notes" }, { id: "description", label: t("설명"), kind: "text", placeholder: t("언제 쓰는 스킬인지 한 줄로") }, { id: "body", label: t("본문"), kind: "long" }] } },
          { title: t("기본"), rows: bundled.filter((b) => !b.auto).map((b) => b.row) },
          { title: t("기본 · 알아서 써요"), rows: bundled.filter((b) => b.auto).map((b) => b.row) },
        ]).filter((g) => g.rows.length || g.add),
      };
    },
    change: async (files: { f: SkillFile; text: string }[], c) => {
      const all = [...files.map(({ f, text }) => ({ e: ondraEntry(f, ""), text })), ...mineEntries().map((e) => ({ e, text: undefined as string | undefined }))];
      if ("add" in c) {
        need(c.add === "skill");
        return newSkill(str(c.values.name), str(c.values.description), typeof c.values.body === "string" ? c.values.body : "", all.map((x) => x.e.name));
      }
      const hit = all.find((x) => x.e.key === row(c));
      need(hit);
      const e: Entry = hit.e;
      if ("read" in c) return need(c.read === "edit"), hit.text ?? (await fsRead(e.path)).text ?? "";
      need("do" in c);
      if (c.do === "edit") {
        const became = await writeSkill(e, str(c.input));
        return became === "copy" ? "내 사본으로 저장했어요" : became === "own" ? "내 스킬로 저장했어요" : undefined;
      }
      need(c.do === "drop" && e.kind !== "bundled");
      return dropSkill(e);
    },
  }),

  hooks: builder({
    load: async () => {
      const v = JSON.parse(await hooksLoad().catch(() => "[]"));
      return (Array.isArray(v) ? v : []) as Hook[];
    },
    rows: (list: Hook[]) => {
      const events = EVENTS.map((e) => ({ id: e.id, label: t(e.label) }));
      const spaces = [{ id: "", label: t("모든 워크스페이스") }, ...spaceOptions()];
      return page(
        [
          {
            rows: list.map((h) => ({
              id: h.id,
              title: [t(EVENTS.find((e) => e.id === h.event)?.label ?? h.event), h.matcher].filter(Boolean).join(" · "),
              sub: h.command || undefined,
              value: h.space ? spaceLabel(h.space) : t("모든 워크스페이스"),
              off: !h.enabled,
              control: { kind: "switch" as const, on: h.enabled },
              actions: [
                { id: "command", label: t("명령"), input: { id: "command", label: t("명령"), kind: "long" as const, value: h.command } },
                { id: "event", label: t("언제"), input: { id: "event", label: t("언제"), kind: "pick" as const, value: h.event, options: events } },
                ...(forTools(h.event) ? [{ id: "matcher", label: t("도구 이름"), input: { id: "matcher", label: t("도구 이름"), kind: "text" as const, value: h.matcher, placeholder: "edit|write" } }] : []),
                { id: "space", label: t("워크스페이스"), input: { id: "space", label: t("워크스페이스"), kind: "pick" as const, value: h.space ?? "", options: spaces } },
                del(),
              ],
            })),
            add: {
              id: "hook",
              label: t("훅 만들기"),
              fields: [
                { id: "event", label: t("언제"), kind: "pick", options: events, value: "before_tool" },
                { id: "matcher", label: t("도구 이름"), kind: "text", placeholder: "edit|write" },
                { id: "command", label: t("명령"), kind: "long" },
                { id: "space", label: t("워크스페이스"), kind: "pick", options: spaces, value: "" },
              ],
            },
          },
        ],
        t("훅 없음"),
      );
    },
    change: async (list: Hook[], c) => {
      const events = EVENTS.map((e) => ({ id: e.id, label: e.label }));
      const spaces = [{ id: "", label: "" }, ...spaceOptions()];
      if ("add" in c) {
        need(c.add === "hook");
        const event = oneOf(c.values.event, events) as HookEvent;
        const h = newHook(oneOf(c.values.space ?? "", spaces) || undefined, { event, matcher: forTools(event) ? str(c.values.matcher ?? "").trim() : "" });
        return saveHooks([...list, { ...h, ...commandPatch(h, str(c.values.command ?? "")) }]);
      }
      const h = list.find((x) => x.id === row(c));
      need(h);
      const patch = (p: Partial<Hook>) => saveHooks(list.map((x) => (x.id === h.id ? { ...x, ...p } : x)));
      if ("set" in c) return patch({ enabled: bool(c.set) });
      need("do" in c);
      if (c.do === "delete") return saveHooks(list.filter((x) => x.id !== h.id));
      if (c.do === "command") return patch(commandPatch(h, str(c.input)));
      if (c.do === "event") return patch({ event: oneOf(c.input, events) as HookEvent });
      if (c.do === "matcher") return patch({ matcher: str(c.input).trim() });
      need(c.do === "space");
      return patch({ space: oneOf(c.input, spaces) || undefined });
    },
  }),

  routines: builder({
    load: none,
    rows: () =>
      page(
        bySpace((space) => ({
          rows: (state.routines ?? [])
            .filter((r) => r.space === space && !r.agent && !r.draft)
            .map((r) => ({
              id: r.id,
              title: r.title,
              sub: describeWhen(r.when),
              value: routineLine(r),
              off: !r.enabled,
              control: { kind: "switch" as const, on: r.enabled },
              actions: [
                { id: "run", label: t("지금 실행") },
                { id: "title", label: t("이름 바꾸기"), input: { id: "title", label: t("이름"), kind: "text" as const, value: r.title } },
                { id: "prompt", label: t("요청 바꾸기"), input: { id: "prompt", label: t("요청"), kind: "long" as const, value: r.prompt } },
                del(),
              ],
            })),
          add: {
            id: space,
            label: t("루틴 만들기"),
            fields: [
              { id: "prompt", label: t("요청"), kind: "long" },
              { id: "days", label: t("언제"), kind: "pick", options: [{ id: "weekdays", label: t("평일") }, { id: "daily", label: t("매일") }], value: "weekdays" },
              { id: "time", label: t("시간"), kind: "text", value: "09:00", placeholder: "09:00" },
            ],
          },
        })),
        t("루틴 없음"),
      ),
    change: (_, c) => {
      if ("add" in c) {
        need(ownSpaces().some((s) => s.id === c.add));
        const prompt = str(c.values.prompt).trim();
        const time = str(c.values.time).trim();
        const m = /^(\d{1,2}):(\d{2})$/.exec(time);
        need(prompt && m && Number(m[1]) < 24 && Number(m[2]) < 60);
        const days = c.values.days === "daily" ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
        addRoutine({ space: c.add as SpaceId, title: prompt.slice(0, 40), prompt, when: { kind: "daily", time: `${m[1].padStart(2, "0")}:${m[2]}`, days }, mode: "continue", enabled: true });
        return;
      }
      const r: Routine | undefined = (state.routines ?? []).find((x) => x.id === row(c) && !x.agent && !x.draft && ownSpaces().some((s) => s.id === x.space));
      need(r);
      if ("set" in c) return saveRoutine(r.id, { enabled: bool(c.set) });
      need("do" in c);
      if (c.do === "delete") return removeRoutine(r.id);
      if (c.do === "run") return runRoutine(r.id, { manual: true }) ? "시작했어요" : undefined;
      const v = str(c.input).trim();
      need(v);
      if (c.do === "title") return saveRoutine(r.id, { title: v.slice(0, 80) });
      need(c.do === "prompt");
      return saveRoutine(r.id, { prompt: v });
    },
  }),

  // names only: a value never leaves this device
  secrets: builder({
    load: () => secretList(),
    rows: (s: Awaited<ReturnType<typeof secretList>>) => {
      const projects = (state.projects ?? []).filter((p) => !p.host);
      return page(
        <FarGroup[]>[
          {
            title: t("모든 작업"),
            rows: s.global.map((n) => ({ id: `\n${n}`, title: n, actions: [del()] })),
            add: {
              id: "secret",
              label: t("추가"),
              fields: [
                { id: "name", label: t("이름"), kind: "text", placeholder: "NAME" },
                { id: "value", label: t("값"), kind: "secret" },
                { id: "scope", label: t("적용 범위"), kind: "pick", value: "", options: [{ id: "", label: t("모든 작업") }, ...projects.map((p) => ({ id: p.id, label: p.name }))] },
              ],
            },
          },
          ...Object.entries(s.projects).map(([id, names]) => ({ title: projects.find((p) => p.id === id)?.name ?? t("지운 프로젝트"), rows: names.map((n) => ({ id: `${id}\n${n}`, title: n, actions: [del()] })) })),
        ].filter((g) => g.rows.length || ("add" in g && g.add)),
        t("저장한 시크릿이 없어요"),
      );
    },
    change: async (s: Awaited<ReturnType<typeof secretList>>, c) => {
      if ("add" in c) {
        need(c.add === "secret");
        const name = str(c.values.name).trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
        const value = str(c.values.value);
        const scope = str(c.values.scope ?? "");
        need(name && value);
        // a project's goes through the same way as for a device asking about one project (its .env left as it is)
        if (scope) return void (await secretCalls.secretSet({ project: scope, name, value }));
        return void noteSecrets(await secretSet({ name, value }), state.projects ?? []);
      }
      need("do" in c && c.do === "delete");
      const [project, item] = c.row.split("\n");
      need(project ? s.projects[project]?.includes(item) : s.global.includes(item));
      if (project) return void (await secretCalls.secretDelete({ project, name: item }));
      await secretDelete({ name: item });
      forgetSecret(undefined, item);
    },
  }),

  tools: builder({
    load: () => (/Macintosh/.test(navigator.userAgent) ? toolStatus() : Promise.resolve(undefined)),
    rows: (s: Awaited<ReturnType<typeof toolStatus>> | undefined) => {
      if (!s) return { groups: [], empty: t("이 기기에는 macOS 권한이 없어요") };
      const perm = (on: boolean | undefined) => (on ? t("허용됨") : t("허용 필요"));
      return { note: t("macOS 권한은 그 Mac 앞에서 허용해야 해요"), groups: [{ rows: [{ title: t("손쉬운 사용"), value: perm(s.accessibility) }, { title: t("화면 기록"), value: perm(s.screenRecording) }] }] };
    },
  }),

  import: builder({
    load: async () => (sources().length ? sources() : scan()),
    rows: (list: Awaited<ReturnType<typeof scan>>) => {
      const found = list.filter((s) => s.found);
      return {
        groups: [{ title: t("찾은 도구"), rows: list.map((s) => ({ title: s.name, off: !s.found, value: s.found ? [s.rules.length && t("지침 {n}", { n: s.rules.length }), s.skills.length && t("스킬 {n}", { n: s.skills.length }), s.memories.length && t("메모리 {n}", { n: s.memories.length })].filter(Boolean).join(" · ") || t("없음|missing") : t("없음|missing") })) }],
        actions: [
          { id: "scan", label: t("다시 찾기") },
          ...(found.length ? [{ id: "import", label: t("가져오기"), input: { id: "space", label: t("워크스페이스"), kind: "pick" as const, value: ownSpaces()[0]?.id, options: spaceOptions() } }] : []),
        ],
      };
    },
    change: async (list: Awaited<ReturnType<typeof scan>>, c) => {
      need("do" in c && c.row === "");
      if (c.do === "scan") return void (await scan());
      need(c.do === "import");
      const r = importFrom(list.filter((s) => s.found), { rules: true, skills: true, memories: true }, oneOf(c.input, spaceOptions()) as SpaceId);
      const n = r.rules + r.skills + r.memories;
      return n ? ["가져왔어요 · {n}개", { n }] : "새로 가져올 것 없음";
    },
  }),

  // the keys changed from the default, as this device's keyboard writes them
  shortcuts: builder({
    load: none,
    rows: () => {
      const o = overrides();
      const rows = keyRows().filter((r) => changed(o, r.id));
      return { ...page([{ rows: rows.map((r) => ({ id: r.id, title: r.label, sub: r.section, value: keyText(r.id), actions: [{ id: "reset", label: t("기본값으로") }] })) }], t("기본 단축키 그대로예요")), ...(rows.length ? { actions: [{ id: "reset", label: t("모두 기본값으로") }] } : {}) };
    },
    change: (_, c) => {
      need("do" in c && c.do === "reset");
      if (c.row === "") return writeBindings({});
      need(changed(overrides(), c.row));
      writeBindings(reset(overrides(), c.row));
    },
  }),
};

/** a tab of this device's settings, for another device, in its language `l` */
export async function farPage(tab: string, l: Lang): Promise<FarPage> {
  const b = PAGES[tab];
  if (!b) throw bad();
  const data = await b.load();
  return inLang(l, () => b.rows(data));
}

/** a change asked from another device's Settings: made here, then the tab as it is now (with what it
 *  did, said in its language), or the starting value a field asked for */
export async function farChange(tab: string, c: FarChange, l: Lang): Promise<FarPage | string> {
  const b = PAGES[tab];
  if (!b?.change || !c || typeof c !== "object" || ("row" in c && typeof c.row !== "string") || ("add" in c && (typeof c.add !== "string" || !c.values || typeof c.values !== "object"))) throw bad();
  const out = await b.change(await b.load(), c);
  if ("read" in c) return str(out);
  const now = await farPage(tab, l);
  // what it did, in that device's words (said as a key and its values, put in words here)
  const said = typeof out === "string" ? inLang(l, () => t(out)) : Array.isArray(out) ? inLang(l, () => t(out[0], out[1])) : undefined;
  return said ? { ...now, said } : now;
}
