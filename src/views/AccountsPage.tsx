import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { LogIn } from "lucide-solid";
import { accountProviders, accountRemove, fsDirs, pickFolder, spaceGhLogin, spaceGitIdentity, spaceTools, inTauri, type FoundModel, type HubAccount } from "../lib/native";
import { ownSpaces, projectsShown, setState, state, tasksShown, uid, updateAccount } from "../state/store";
import { mirror, setMirror } from "../state/mirror";
import type { Account, SpaceId } from "../state/types";
import { creditsOf, emails, loadEmail, poolOf, refreshLimits, usageOf } from "../state/limits";
import { confirmAsk, ctxFor, openMenuAt, type MenuEntry } from "../ui/taskMenu";
import { busyIn, moveSpace, moving } from "../engine/spaceMove";
import { hostName } from "../engine/hosts";
import { setView, toast } from "../state/ui";
import { engine, expand, tilde } from "../engine/rpc";
import { refreshModels } from "../engine/modelList";
import { presetOf } from "../engine/connections";
import { installCommand, removeCommand } from "../engine/spaceCli";
import { accountName } from "../ui/AccountPicker";
import { LimitBars, LimitLine } from "../ui/LimitBars";
import { UsageBoard } from "../ui/UsageBoard";
import { trails, type Trails } from "../state/usageTrail";
import { chooseAccount } from "../engine/tasks";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import { Icon } from "../ui/Icon";
import { Logo, logoFor } from "../ui/Logos";
import { Sheet } from "../ui/Sheet";
import { now } from "../ui/bits";
import { inLang, t } from "../i18n";
import { CodeSheet, farLogin, LoginSheet, type LoginDriver } from "./Login";
import { followRun } from "../engine/farRuns";
import { openFrom } from "../engine/farOpen";
import { ConnectionSheet, type ConnOps, type ConnSave } from "./Connection";
import { farData, FarLoaded } from "./farData";
import { FoldRow, GroupTitle, PageHead } from "./Settings";
import { Fold } from "../ui/Fold";
import { kept } from "../state/viewState";
import { MoreButton } from "../ui/kit";

const folderName = (f: string | undefined) => (!f || f === "~" ? t("홈 폴더") : f);

const providerName = (p: string) =>
  /anthropic|claude/.test(p) ? "Claude" : /codex|chatgpt|openai/.test(p) ? "ChatGPT" : /gemini|google/.test(p) ? "Gemini" : /copilot/.test(p) ? "Copilot" : p;
const servicesOf = (a: Account) => (a.connection ? [] : [...new Set(a.providers.map(providerName))]);
const ownLabel = (a: Account) => {
  const made = ["기본", "계정", ...state.spaces.map((s) => s.label)].flatMap((l) => [l, t(l)]);
  return a.label && !made.some((l) => a.label === l || a.label.startsWith(`${l} `)) ? a.label : "";
};
const signedIn = (a: Account) => (a.providers.length > 0 && !a.signedOut) || !!a.connection;
const loginWord = (a: Account) => (signedIn(a) ? "서비스 추가" : "로그인");
const kindOf = (c: NonNullable<Account["connection"]>) => (presetOf(c.preset).local || /localhost|127\.0\.0\.1|0\.0\.0\.0|\.local\b/.test(c.baseUrl) ? t("로컬") : t("API"));
const madeName = (a: Account) => state.spaces.find((s) => s.id === a.space)?.label ?? "계정";
const autoName = (a: Account) => servicesOf(a).join(" · ") || (a.connection ? t(presetOf(a.connection.preset).name) : "") || accountName({ ...a, label: madeName(a) });

export const renameAccount = (id: string, v: string) => updateAccount(id, (x) => (x.label = v.trim() && v.trim() !== autoName(x) ? v.trim() : madeName(x)));
export const removeAccount = (id: string) => {
  accountRemove(id);
  setState("accounts", (l) => l.filter((x) => x.id !== id));
};
const keptLabel = (stored: string, typed: string) => ([inLang("ko", () => t(stored)), inLang("en", () => t(stored))].includes(typed) ? stored : typed);
export const renameSpace = (id: SpaceId, typed: string) => {
  const cur = state.spaces.find((x) => x.id === id);
  const l = typed.trim();
  if (cur && l) setState("spaces", (x) => x.id === id, "label", keptLabel(cur.label, l));
};

export interface AccountView {
  id: string;
  space: string;
  own: string;
  auto: string;
  title: string;
  sub: string;
  logo: string;
  baseUrl?: string;
  conn: boolean;
  signedIn: boolean;
  loginWord: string;
  windows: ReturnType<typeof usageOf>;
  service?: string;
  credits?: string;
  email?: string;
  trails?: Trails;
  next?: boolean;
  pool?: { rows: HubAccount[]; err: string };
}
export interface SpaceView {
  id: string;
  label: string;
  shown: string;
  folder: string;
  rules: string;
  command?: string;
  cliHome?: string;
  tasks: number;
  held: number;
  busy: number;
}
export interface AccountsView {
  spaces: SpaceView[];
  accounts: AccountView[];
  hosts: { id: string; name: string }[];
  moving?: { space: string; done: number; total: number };
  home: string;
}

export function accountView(a: Account, at = Date.now(), next = false): AccountView {
  const own = ownLabel(a);
  const auto = autoName(a);
  const shown = own || auto;
  const plan = signedIn(a) && !a.connection;
  const who = a.connection ? t("모델 {n}개", { n: a.connection.models.length }) : a.signedOut ? t("로그인 만료 · 다시 로그인해 주세요") : emails[a.id] && !shown.includes(emails[a.id]) ? emails[a.id] : !signedIn(a) ? t("로그인 필요") : "";
  return {
    id: a.id,
    space: a.space,
    own,
    auto,
    title: accountName(a),
    sub: [a.connection ? kindOf(a.connection) : "", who].filter(Boolean).join(" · "),
    logo: a.connection ? (logoFor(a.connection.preset) ? a.connection.preset : "") : (servicesOf(a)[0] ?? ""),
    ...(a.connection ? { baseUrl: a.connection.baseUrl } : {}),
    conn: !!a.connection,
    signedIn: signedIn(a),
    loginWord: loginWord(a),
    windows: plan ? usageOf(a.id, at) : [],
    service: servicesOf(a)[0],
    ...(plan && creditsOf(a.id) ? { credits: creditsOf(a.id) } : {}),
    ...(emails[a.id] ? { email: emails[a.id] } : {}),
    ...(plan && trails[a.id] ? { trails: trails[a.id] } : {}),
    ...(next ? { next } : {}),
    ...(a.connection?.pool && poolOf(a.id) ? { pool: poolOf(a.id) } : {}),
  };
}

const nextAccounts = () =>
  new Set(
    ownSpaces().flatMap((s) => {
      const plan = state.accounts.filter((a) => a.space === s.id && signedIn(a) && !a.connection);
      return plan.length > 1 ? [chooseAccount(s.id, "")] : [];
    }),
  );

export function accountsView(): AccountsView {
  const m = moving();
  const next = nextAccounts();
  return {
    spaces: ownSpaces().map((s) => ({
      id: s.id,
      label: s.label,
      shown: t(s.label),
      folder: s.folder ?? "~",
      rules: s.rules ?? "",
      ...(s.command ? { command: s.command } : {}),
      ...(s.cliHome ? { cliHome: s.cliHome } : {}),
      tasks: tasksShown(s.id).filter((x) => !x.parentId && !x.answer && !x.archived).length,
      held: tasksShown(s.id).length + projectsShown(s.id).length,
      busy: busyIn(state, s.id).length,
    })),
    accounts: state.accounts.filter((a) => ownSpaces().some((s) => s.id === a.space)).map((a) => accountView(a, Date.now(), next.has(a.id))),
    hosts: (state.settings.hosts ?? []).filter((h) => mirror.hosts[h.id]?.status === "ok").map((h) => ({ id: h.id, name: hostName(h.id) })),
    ...(m ? { moving: { space: m.space, done: m.done, total: m.total } } : {}),
    home: t(state.spaces.find((s) => s.id === "home")?.label ?? "개인"),
  };
}

export async function finishAdd(id: string, space: SpaceId) {
  const providers = await accountProviders(id).catch(() => [] as string[]);
  if (!providers.length) return void accountRemove(id).catch(() => {});
  const n = state.accounts.filter((a) => a.space === space).length + 1;
  setState("accounts", (l) => [
    ...l,
    { id, space, label: `${t(state.spaces.find((s) => s.id === space)?.label ?? "계정")} ${n}`, providers, model: "", badModels: [], stats: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
  ]);
  void refreshModels(id, true);
  void loadEmail(id).catch(() => {});
}

export interface SpaceSave {
  id?: SpaceId;
  label: string;
  folder: string;
  rules: string;
  command: string;
  git?: { name: string; email: string };
}

export type SpaceSaid = { bad?: string; command?: string; offPath?: boolean };
export const spaceSaid = (r: SpaceSaid) =>
  r.bad ? r.bad : r.command ? (r.offPath ? t("~/.local/bin을 PATH에 넣으면 터미널에서 {cmd}로 들어가요", { cmd: r.command }) : t("터미널에서 {cmd}를 치면 이 워크스페이스로 들어가요", { cmd: r.command })) : "";

export async function saveSpace(o: SpaceSave): Promise<SpaceSaid> {
  const cur = o.id ? state.spaces.find((x) => x.id === o.id) : undefined;
  const l = o.label.trim();
  if (!l) return { bad: t("이름") };
  const id = cur?.id ?? uid("sp");
  if (cur) {
    setState("spaces", (x) => x.id === cur.id, { label: keptLabel(cur.label, l), folder: o.folder, rules: o.rules });
    if (o.git) void spaceGitIdentity(cur, o.git.name, o.git.email);
  } else setState("spaces", (list) => [...list, { id, label: l, folder: o.folder, rules: o.rules }]);
  const made = state.spaces.find((x) => x.id === id);
  const typed = o.command.trim();
  if (!made || made.id === "home" || (!typed && made.cliHome?.trim())) return {};
  const r = await installCommand(made, typed && typed !== made.command ? typed : undefined);
  if (r.error) return { bad: r.error };
  return r.command && r.command !== cur?.command ? { command: r.command, offPath: !!r.offPath } : {};
}

export function deleteSpace(id: SpaceId) {
  const to = "home";
  setState("tasks", (x) => x.space === id, "space", to);
  setState("projects", (p) => p.space === id, "space", to);
  setState("settings", "hostProjects", (l) => (l ?? []).map((p) => (p.space === id ? { ...p, space: to } : p)));
  for (const h of Object.keys(mirror.hosts)) setMirror("hosts", h, "tasks", (x) => x.space === id, "space", to);
  setState("accounts", (a) => a.space === id, "space", to);
  setState("memory", (m) => m.space === id, "space", to);
  setState("captain", (m) => m.space === id, "space", to);
  if (state.space === id) setState("space", to);
  const gone = state.spaces.find((s) => s.id === id);
  if (gone) void removeCommand(gone);
  setState("spaces", (l) => l.filter((s) => s.id !== id));
}

type Tools = Awaited<ReturnType<typeof spaceTools>>;

export interface AccountsSource {
  view: () => AccountsView | undefined;
  device?: string;
  rename: (id: string, v: string) => void;
  move: (id: string, space: string) => void;
  remove: (id: string) => void;
  login?: (accountId: string) => LoginDriver;
  open?: (url: string) => Promise<void>;
  added: (id: string, space: SpaceId) => Promise<void>;
  conn?: (editing?: string) => ConnOps;
  seen?: (id: string) => void;
  tools: (space: SpaceId) => Promise<Tools>;
  saveSpace: (o: SpaceSave) => Promise<SpaceSaid>;
  pickFolder: (title: string, at: string) => Promise<string | null>;
  cliHome: (space: SpaceId, path: string) => void;
  ghLogin: (space: SpaceId) => void | Promise<void>;
  deleteSpace: (id: SpaceId) => void;
  moveSpace: (id: SpaceId, host: string) => Promise<void>;
}

async function refreshProviders() {
  if (!inTauri) return;
  for (const a of state.accounts) {
    const providers = await accountProviders(a.id);
    updateAccount(a.id, (x) => (x.providers = providers));
  }
}

const spaceRef = (id: SpaceId) => state.spaces.find((x) => x.id === id);

type Moved = Awaited<ReturnType<typeof moveSpace>>;
function moved(r: Moved, name: string) {
  toast(t("{space} 워크스페이스를 {name}(으)로 옮겼어요", { space: t(r.label), name }));
  if (r.missing.length) toast(t("{name}에 없는 프로젝트 폴더가 있어요 · {list}", { name, list: r.missing.join(", ") }), "info", undefined, { stay: true });
}

const localAccounts = (): AccountsSource => ({
  view: () => accountsView(),
  rename: renameAccount,
  move: (id, space) => updateAccount(id, (x) => (x.space = space)),
  remove: removeAccount,
  added: finishAdd,
  seen: (id) => {
    const a = state.accounts.find((x) => x.id === id);
    if (a && signedIn(a) && (!a.connection || a.connection.pool)) void refreshLimits(id);
  },
  tools: async (id) => {
    const s = spaceRef(id);
    return s ? spaceTools(s) : null;
  },
  saveSpace,
  pickFolder: async (title) => {
    const p = await pickFolder(title);
    return p ? tilde(p) : null;
  },
  cliHome: (id, path) => setState("spaces", (x) => x.id === id, { cliHome: path }),
  ghLogin: (id) => {
    const s = spaceRef(id);
    if (s) void spaceGhLogin(s);
  },
  deleteSpace: (id) => (deleteSpace(id), toast(t("워크스페이스를 삭제했어요"))),
  moveSpace: async (id, host) => {
    moved(await moveSpace(id, host), hostName(host));
  },
});

const [addFor, setAddFor] = createSignal<SpaceId | null>(null);
export function openAddAccount(space: SpaceId = state.space) {
  setAddFor(space);
  setView({ name: "settings", tab: "accounts" });
}

export function Accounts() {
  onMount(() => {
    void refreshProviders();
    for (const a of state.accounts) void loadEmail(a.id).catch(() => {});
    const again = () => void refreshProviders();
    window.addEventListener("focus", again);
    onCleanup(() => window.removeEventListener("focus", again));
  });
  return <AccountsPage src={localAccounts()} />;
}

export function FarAccounts(props: { host: string }) {
  const far = farData<AccountsView>(props.host, "accounts");
  const timer = setInterval(() => !document.hidden && void far.load(), 15_000);
  onCleanup(() => clearInterval(timer));
  const ask = <R,>(o: Record<string, unknown>) => far.ask<R>(o);
  const [editingAcc, setEditingAcc] = createSignal<Account>();
  const [gh, setGh] = createSignal<{ code?: string; uri?: string }>();
  const openGh = () => gh()?.uri && void openFrom(props.host, gh()!.uri!);
  const hostNameThere = (id: string) => far.data()?.hosts.find((h) => h.id === id)?.name ?? hostName(id);
  const op = (o: Record<string, unknown>) => void far.write(o);
  const failing = async <R,>(o: Record<string, unknown>): Promise<R> => {
    const r = await ask<{ ok?: R; fail?: unknown }>(o);
    if ("fail" in r) throw r.fail;
    return r.ok as R;
  };
  const src: AccountsSource = {
    view: far.data,
    device: hostName(props.host),
    rename: (id, v) => op({ op: "rename", id, v }),
    move: (id, space) => op({ op: "move", id, space }),
    remove: (id) => op({ op: "remove", id }),
    login: (account) => farLogin((o) => far.ask(o, "login"), account),
    open: (url) => openFrom(props.host, url),
    added: async (id, space) => {
      await ask({ op: "added", id, space }).catch(() => {});
      void far.load();
    },
    conn: (editing) => ({
      editing: editing ? editingAcc() : undefined,
      models: (tg) => failing<FoundModel[]>({ op: "connModels", target: tg }),
      check: (tg, id, reasoning) => failing({ op: "connCheck", target: tg, id, reasoning }),
      save: async (o: ConnSave) => {
        try {
          await ask({ op: "connSave", save: o, editing });
        } finally {
          void far.load();
        }
      },
    }),
    tools: (space) => ask<Tools>({ op: "tools", space }).catch(() => null),
    saveSpace: async (o) => {
      try {
        return await ask<SpaceSaid>({ op: "saveSpace", save: o });
      } catch (e) {
        return { bad: e instanceof Error ? e.message : String(e) };
      } finally {
        void far.load();
      }
    },
    pickFolder: (title, at) => walkFolder(title, at, (path) => ask({ op: "dirs", path })),
    cliHome: (space, path) => op({ op: "cliHome", space, path }),
    ghLogin: async (space) => {
      try {
        const r = await ask<{ run?: string } | null>({ op: "ghLogin", space, relay: true });
        if (!r?.run) return void toast(t("{name}의 터미널에서 GitHub에 로그인해 주세요", { name: hostName(props.host) }));
        setGh({});
        await followRun(props.host, r.run, (said) => {
          if (!said.code || !gh() || gh()!.code === said.code) return;
          setGh({ code: String(said.code), uri: String(said.uri) });
          void navigator.clipboard.writeText(String(said.code)).catch(() => {});
          openGh();
        }, { left: () => !gh() });
        toast(t("{name}에 로그인했어요", { name: "GitHub" }));
      } catch (e) {
        if (!(e instanceof Error && e.message === "cancelled")) toast(`${t("로그인하지 못했어요")} · ${e instanceof Error ? e.message : String(e)}`, "bad");
      } finally {
        setGh(undefined);
      }
    },
    deleteSpace: (id) => void far.write({ op: "deleteSpace", id }).then((ok) => ok && toast(t("워크스페이스를 삭제했어요"))),
    moveSpace: async (id, to) => {
      const r = await ask<{ run?: string } | null>({ op: "moveSpace", id, host: to, relay: true });
      void far.load();
      if (!r?.run) return;
      try {
        moved(await followRun<Moved>(props.host, r.run, (said) => typeof said.total === "number" && far.show((v) => ({ ...v, moving: { space: id, done: said.done as number, total: said.total as number } }))), hostNameThere(to));
      } finally {
        void far.load();
      }
    },
  };
  const openConn = async (id: string) => void setEditingAcc(await ask<Account>({ op: "account", id }));
  return (
    <FarLoaded host={props.host} tab="accounts" ready={!!far.data()} older={far.older()}>
      <AccountsPage src={src} beforeEdit={openConn} />
      <Show when={gh()}>{(g) => <CodeSheet title="GitHub" code={g().code} open={openGh} onClose={() => setGh(undefined)} />}</Show>
    </FarLoaded>
  );
}

function AccountsPage(props: { src: AccountsSource; beforeEdit?: (id: string) => Promise<void> }) {
  const src = props.src;
  const v = () => src.view();
  const [login, setLogin] = createSignal<{ id: string; title: string } | null>(null);
  const [pending, setPending] = createSignal<{ id: string; space: SpaceId } | null>(null);
  const add = (space: SpaceId) => {
    const id = uid("acc");
    setPending({ id, space });
    setLogin({ id, title: "계정 추가" });
  };
  createEffect(() => {
    const s = addFor();
    if (!s || src.device) return;
    setAddFor(null);
    if (!pending() && state.spaces.some((x) => x.id === s)) add(s);
  });
  const closed = async () => {
    const p = pending();
    setLogin(null);
    setPending(null);
    if (p) await src.added(p.id, p.space);
  };
  const [editing, setEditing] = createSignal<SpaceId | "new" | null>(null);
  const [conn, setConn] = createSignal<{ space: SpaceId; accountId?: string } | null>(null);
  const [open, setOpen] = kept<string | null>("settings.accounts.open", null);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [total, setTotal] = createSignal(false);
  const plans = () => (v()?.accounts ?? []).filter((a) => a.windows.length);
  const edit = async (space: SpaceId, accountId: string) => {
    await props.beforeEdit?.(accountId).catch(() => {});
    setConn({ space, accountId });
  };
  return (
    <>
      <PageHead tab="accounts">
        <button class="btn sm" onClick={() => setEditing("new")}><Icon name="plus" size={14} />{t("워크스페이스 추가")}</button>
      </PageHead>
      <For each={v()?.spaces ?? []}>
        {(s) => (
          <>
            <GroupTitle title={s.shown}>
              <button class="icon-btn sm" onClick={() => setEditing(s.id)} title={t("워크스페이스 설정")} aria-label={`${s.shown} ${t("워크스페이스 설정")}`}><Icon name="gear" size={14} /></button>
            </GroupTitle>
            <div class="set-group prov-list">
              <For each={(v()?.accounts ?? []).filter((a) => a.space === s.id)}>
                {(a) => <AccountRow a={a} src={src} spaces={v()?.spaces ?? []} open={open() === a.id} toggle={() => setOpen(open() === a.id ? null : a.id)} renaming={renaming() === a.id} rename={(on) => setRenaming(on ? a.id : null)} onLogin={() => setLogin({ id: a.id, title: a.loginWord })} onEdit={() => void edit(a.space, a.id)} />}
              </For>
              <Show when={pending()?.space === s.id}>
                <div class="prov-row">
                  <span class="prov-logo"><span class="spin sm" /></span>
                  <div class="prov-text"><span class="prov-title">{t("새 계정")}</span><span class="prov-sub">{t("로그인 중")}</span></div>
                </div>
              </Show>
              <button
                class="prov-add"
                classList={{ ctx: ctxFor() === `add:${s.id}` }}
                disabled={!!pending()}
                onClick={(e) =>
                  openMenuAt(`add:${s.id}`, () => [
                    { id: "plan", label: t("구독 계정으로 로그인"), icon: "key", run: () => add(s.id) },
                    { id: "api", label: t("API 키 · 로컬 모델 · 프록시"), icon: "link", run: () => setConn({ space: s.id }) },
                  ], e.currentTarget.getBoundingClientRect())
                }
              >
                <Icon name="plus" size={15} />
                {t("연결")}
              </button>
            </div>
          </>
        )}
      </For>
      <Show when={plans().length > 1}>
        <div class="set-group">
          <FoldRow title={t("전체 사용량")} open={total()} set={setTotal}><UsageBoard members={plans()} now={now()} /></FoldRow>
        </div>
      </Show>
      <Show when={login()}>{(l) => <LoginSheet accountId={l().id} title={t(l().title)} driver={src.login?.(l().id)} open={src.open} onClose={() => void closed()} />}</Show>
      <Show when={editing()}>{(id) => <SpaceSheet id={id()} src={src} onClose={() => setEditing(null)} />}</Show>
      <Show when={conn()}>{(c) => <ConnectionSheet space={c().space} accountId={c().accountId} ops={src.conn?.(c().accountId)} onClose={() => setConn(null)} />}</Show>
    </>
  );
}

const hubFail = (e: string) =>
  e === "auth" ? t("관리 키가 맞지 않아요") : e === "unreachable" || e === "timeout" ? t("허브에 닿지 않아요 · 켜져 있는지 확인해 주세요") : t("허브의 한도를 읽지 못했어요");

function AccountRow(props: { a: AccountView; src: AccountsSource; spaces: SpaceView[]; open: boolean; toggle: () => void; renaming: boolean; rename: (on: boolean) => void; onLogin: () => void; onEdit: () => void }) {
  const a = () => props.a;
  onMount(() => props.src.seen?.(a().id));
  const more = () => a().windows.length > 0 || !!a().credits || !!a().pool;
  const menu = (): MenuEntry[] => [
    a().conn ? { id: "edit", label: t("편집"), icon: "pencil", run: props.onEdit } : { id: "login", label: t(a().loginWord), icon: "key", run: props.onLogin },
    { id: "rename", label: t("이름 바꾸기"), icon: "pencil", run: () => props.rename(true) },
    ...(props.spaces.length > 1
      ? (["sep", ...props.spaces.filter((s) => s.id !== a().space).map((s) => ({ id: `to-${s.id}`, label: t("{name}(으)로 옮기기", { name: s.shown }), icon: "arrow", run: () => props.src.move(a().id, s.id) }))] as MenuEntry[])
      : []),
    "sep",
    { id: "delete", label: a().conn ? t("연결 삭제") : t("계정 삭제"), icon: "trash", danger: true, run: () => props.src.remove(a().id) },
  ];
  const name = () => (
    <>
      <span class="prov-title">{a().own || a().auto}</span>
      <Show when={a().sub}><span class="prov-sub">{a().sub}</span></Show>
    </>
  );
  const save = (v: string) => {
    if (!props.renaming) return;
    props.rename(false);
    if (v.trim() !== a().own) props.src.rename(a().id, v);
  };
  return (
    <div class="acc" classList={{ ctx: ctxFor() === `acc:${a().id}`, open: props.open && more() }}>
      <div class="prov-row acc-line" classList={{ more: more() }} onClick={() => more() && !props.renaming && props.toggle()}>
        <span class="prov-logo" title={a().baseUrl}>
          <Show when={a().logo} fallback={<Icon name={a().conn ? "link" : "key"} size={16} />}>
            <Logo name={a().logo === "Claude" ? "claude" : a().logo} size={18} />
          </Show>
        </span>
        <Show
          when={!props.renaming}
          fallback={
            <input
              class="input acc-name"
              aria-label={t("계정 이름")}
              placeholder={a().auto}
              value={a().own}
              ref={(el) => setTimeout(() => (el.focus(), el.select()))}
              onKeyDown={(e) => {
                if (e.isComposing) return;
                if (e.key === "Enter") save(e.currentTarget.value);
                if (e.key === "Escape") (e.stopPropagation(), props.rename(false));
              }}
              onBlur={(e) => save(e.currentTarget.value)}
            />
          }
        >
          <Show when={more()} fallback={<span class="acc-who">{name()}</span>}>
            <button class="acc-who" aria-expanded={props.open} title={a().title}>{name()}</button>
          </Show>
        </Show>
        <Show when={a().next}><span class="acc-next">{t("다음")}</span></Show>
        <span class="spacer" />
        <LimitLine limits={a().windows} service={a().service} now={now()} />
        <Show when={!a().signedIn}>
          <button class="btn sm primary" onClick={(e) => (e.stopPropagation(), props.onLogin())}>{t("로그인")}</button>
        </Show>
        <Show when={more()}><Icon name="chevron" size={14} class="chev" /></Show>
        <MoreButton class="prov-more" id={`acc:${a().id}`} items={menu} />
      </div>
      <Fold open={props.open && more()}>
        <div class="acc-more">
          <LimitBars limits={a().windows} service={a().service} credits={a().credits} now={now()} />
          <Show when={a().windows.length}><UsageBoard one members={[a()]} now={now()} /></Show>
          <Show when={a().pool}>
            {(p) => (
              <div class="hub-pool">
                <Show when={p().err}><span class="hub-fail">{hubFail(p().err)}</span></Show>
                <For each={p().rows}>
                  {(r) => (
                    <div class="hub-one">
                      <span class="hub-name" title={r.name}><Logo name={r.service === "Claude" ? "claude" : r.service} size={14} /><span>{r.name}</span></span>
                      <Show when={!r.fail} fallback={<span class="hub-fail">{r.fail === "429" ? t("잠시 뒤 다시 볼게요") : t("한도를 읽지 못했어요")}</span>}><LimitBars limits={r.limits} service={r.service} now={now()} /></Show>
                    </div>
                  )}
                </For>
              </div>
            )}
          </Show>
        </div>
      </Fold>
    </div>
  );
}

function SpaceSheet(props: { id: SpaceId | "new"; src: AccountsSource; onClose: () => void }) {
  const src = props.src;
  const cur = props.id === "new" ? undefined : src.view()?.spaces.find((x) => x.id === props.id);
  const [label, setLabel] = createSignal(cur?.shown ?? "");
  const [folder, setFolder] = createSignal(cur?.folder ?? "~");
  const [rules, setRules] = createSignal(cur?.rules ?? "");
  const [command, setCommand] = createSignal(cur?.command ?? "");
  const [tools, setTools] = createSignal<Tools>(null);
  const [gitName, setGitName] = createSignal<string>();
  const [gitEmail, setGitEmail] = createSignal<string>();
  const loadTools = () => cur && void src.tools(cur.id).then(setTools);
  loadTools();
  window.addEventListener("focus", loadTools);
  onCleanup(() => window.removeEventListener("focus", loadTools));
  let name!: HTMLInputElement;
  onMount(() => requestAnimationFrame(() => (name.focus(), name.select())));
  let saved = false;
  const save = () => {
    if (saved) return;
    if (name) setLabel(name.value);
    if (!label().trim()) return name.focus();
    saved = true;
    const git = cur && (gitName() !== undefined || gitEmail() !== undefined) ? { name: gitName() ?? tools()?.git_name ?? "", email: gitEmail() ?? tools()?.git_email ?? "" } : undefined;
    void src.saveSpace({ id: cur?.id, label: label(), folder: folder(), rules: rules(), command: command(), git }).then((r) => {
      const said = spaceSaid(r);
      if (said) toast(said, r.bad ? "bad" : undefined);
    });
    props.onClose();
  };
  return (
    <Sheet
      title={cur ? cur.shown : t("새 워크스페이스")}
      class="sp-sheet"
      onClose={props.onClose}
      foot={
        <>
          <Show when={cur && cur.id !== "home"}><SpaceDelete s={cur!} src={src} onDone={props.onClose} /></Show>
          <Show when={cur && cur.id !== "home" && (src.device || state.settings.hosts?.length)}><SpaceMove s={cur!} src={src} onDone={props.onClose} /></Show>
          <span class="spacer" />
          <button class="btn sm" onClick={props.onClose}>{t("취소")}</button>
          <button class="btn primary sm" disabled={!label().trim()} onMouseDown={(e) => e.preventDefault()} onClick={save}>{cur ? t("저장") : t("만들기")}</button>
        </>
      }
    >
      <div class="sp-form">
        <label class="sp-field">
          <span>{t("이름")}</span>
          <input
            ref={name}
            class="input"
            value={label()}
            onInput={(e) => setLabel(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || ignoredKey(e) || !noModifiers(e)) return;
              e.preventDefault();
              save();
            }}
            onCompositionEnd={(e) => setLabel(e.currentTarget.value)}
          />
        </label>
        <div class="sp-field">
          <span>{t("기본 폴더")}</span>
          <button
            class="sp-pick"
            onClick={async () => {
              const p = await src.pickFolder(t("기본 폴더"), folder());
              if (p) setFolder(p);
            }}
          >
            <Icon name="folder" size={14} />
            <Show when={folder() && folder() !== "~"} fallback={<span>{folderName(folder())}</span>}><code title={folder()}>{folder()}</code></Show>
            <span class="spacer" />
            <span class="muted">{t("변경|action")}</span>
          </button>
        </div>
        <Show when={cur?.id !== "home"}>
          <div class="sp-field">
            <span>{t("터미널 명령")}</span>
            <div class="sp-cmd">
              <input
                class="input"
                placeholder={t("만들 때 정해져요")}
                aria-label={t("터미널 명령")}
                autocomplete="off"
                spellcheck={false}
                value={command()}
                onInput={(e) => setCommand(e.currentTarget.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))}
              />
            </div>
          </div>
        </Show>
        <Show when={cur}>
          <div class="sp-field">
            <span>{t("CLI 홈")}</span>
            <button
              class="sp-pick"
              title={tools()?.home ? tilde(tools()!.home!) : undefined}
              onClick={async () => {
                const p = await src.pickFolder(t("CLI 홈 폴더"), cur!.cliHome ?? "~");
                if (!p) return;
                src.cliHome(cur!.id, p);
                setTimeout(loadTools, 300);
              }}
            >
              <LogIn size={14} stroke-width={1.5} absoluteStrokeWidth class="icon" aria-hidden="true" />
              <Show when={tools()?.home} fallback={<span>{t("기본 로그인")}</span>}><code>{tilde(tools()!.home!)}</code></Show>
              <span class="spacer" />
              <span class="muted">{t("변경|action")}</span>
            </button>
          </div>
          <div class="sp-field">
            <span>GitHub</span>
            <div class="sp-gh">
              <Show when={tools()?.gh_user} fallback={<span class="muted">{t("로그인 안 됨")}</span>}>
                <code>{tools()!.gh_user}</code>
              </Show>
              <span class="spacer" />
              <button class="btn sm" onClick={() => void Promise.resolve(src.ghLogin(cur!.id)).then(loadTools)}>{tools()?.gh_user ? t("다시 로그인") : t("로그인")}</button>
            </div>
          </div>
          <div class="sp-field">
            <span>{t("커밋 작성자")}</span>
            <div class="sp-git-row">
              <input class="input" placeholder={t("이름")} aria-label={t("이름")} value={gitName() ?? tools()?.git_name ?? ""} onInput={(e) => setGitName(e.currentTarget.value)} />
              <input class="input" placeholder={t("이메일")} aria-label={t("이메일")} value={gitEmail() ?? tools()?.git_email ?? ""} onInput={(e) => setGitEmail(e.currentTarget.value)} />
            </div>
          </div>
        </Show>
        <label class="sp-field sp-top">
          <span>{t("워크스페이스 지침")}</span>
          <textarea class="textarea" rows={4} placeholder={t("이 워크스페이스 작업에 적용할 지침")} value={rules()} onInput={(e) => setRules(e.currentTarget.value)} />
        </label>
      </div>
    </Sheet>
  );
}

function SpaceDelete(props: { s: SpaceView; src: AccountsSource; onDone?: () => void }) {
  const [sure, setSure] = createSignal(false);
  const home = () => props.src.view()?.home ?? t("개인");
  return (
    <button
      class="btn ghost sm set-del"
      classList={{ sure: sure() }}
      onClick={() => (sure() ? (props.src.deleteSpace(props.s.id), props.onDone?.()) : setSure(true))}
      onBlur={() => setSure(false)}
      title={props.s.held ? t("작업과 프로젝트 {n}개는 {to} 워크스페이스로 옮겨요", { n: props.s.held, to: home() }) : undefined}
    >
      <Icon name="trash" size={14} />
      {sure() ? t("삭제할까요?") : t("삭제")}
    </button>
  );
}

function SpaceMove(props: { s: SpaceView; src: AccountsSource; onDone?: () => void }) {
  const src = props.src;
  const go = async (host: string) => {
    try {
      await src.moveSpace(props.s.id, host);
      props.onDone?.();
    } catch (e) {
      toast(t("옮기지 못했어요 · {why}", { why: e instanceof Error ? e.message : String(e) }), "bad");
    }
  };
  const ask = (host: string, name: string) => {
    if (props.s.busy) return void toast(t("진행 중인 작업 {n}개가 끝나야 옮길 수 있어요", { n: props.s.busy }), "bad");
    confirmAsk({
      title: t("{space} 워크스페이스를 {name}(으)로 옮길까요?", { space: props.s.shown, name }),
      body: t("코드와 API 키는 이 기기에 남아요"),
      action: t("옮기기"),
      run: () => void go(host),
    });
  };
  const open = (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const on = src.view()?.hosts ?? [];
    if (!on.length) return void toast(t("연결된 기기가 없어요"), "bad");
    openMenuAt("space-move", () => on.map((h) => ({ id: `mv-${h.id}`, label: h.name, icon: "arrow", run: () => ask(h.id, h.name) })), e.currentTarget.getBoundingClientRect());
  };
  const m = () => src.view()?.moving;
  const now = () => (m()?.space === props.s.id ? m() : undefined);
  return (
    <button class="btn ghost sm" disabled={!!m()} onClick={open} title={t("작업과 대화, 메모리, 프로젝트, 루틴, 계정 로그인, 설정이 그 기기로 가요. 다 옮기면 이 기기에서는 빠져요.")}>
      <Icon name="arrow" size={14} />
      {now() ? t("옮기는 중 {pct}%", { pct: Math.floor((now()!.done / Math.max(1, now()!.total)) * 100) }) : t("다른 기기로 옮기기")}
    </button>
  );
}

const [walking, setWalking] = createSignal<{ title: string; at: string; dirs: string[]; list: (path: string) => Promise<{ path: string; dirs: string[] }>; done: (p: string | null) => void }>();

function walkFolder(title: string, at: string, list: (path: string) => Promise<{ path: string; dirs: string[] }>): Promise<string | null> {
  return new Promise((done) => {
    void list(at)
      .catch(() => list("~"))
      .then((r) => setWalking({ title, at: r.path, dirs: r.dirs, list, done }))
      .catch(() => done(null));
  });
}

export async function dirsAt(path: string): Promise<{ path: string; dirs: string[] }> {
  const home = engine.info.home.replace(/\/+$/, "");
  const parts: string[] = [];
  for (const p of expand(path || "~").split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  const abs = `/${parts.join("/")}`;
  if (abs !== home && !abs.startsWith(`${home}/`)) throw new Error("bad request");
  return { path: tilde(abs), dirs: await fsDirs(abs) };
}

export function FolderWalk() {
  const close = (p: string | null) => {
    walking()?.done(p);
    setWalking(undefined);
  };
  const go = (path: string) => {
    const w = walking();
    if (w) void w.list(path).then((r) => setWalking({ ...w, at: r.path, dirs: r.dirs }), (e) => toast(e instanceof Error ? e.message : String(e), "bad"));
  };
  return (
    <Show when={walking()}>
      {(w) => (
        <Sheet
          title={w().title}
          class="sp-sheet"
          onClose={() => close(null)}
          foot={
            <>
              <code class="muted">{w().at}</code>
              <span class="spacer" />
              <button class="btn sm" onClick={() => close(null)}>{t("취소")}</button>
              <button class="btn primary sm" onClick={() => close(w().at)}>{t("이 폴더 선택")}</button>
            </>
          }
        >
          <div class="set-group">
            <Show when={w().at !== "~"}>
              <button class="set-row" style={{ width: "100%" }} onClick={() => go(`${w().at}/..`)}>
                <Icon name="back" size={14} />
                <span>{t("위로")}</span>
              </button>
            </Show>
            <For each={w().dirs} fallback={<div class="empty-line">{t("폴더 없음")}</div>}>
              {(d) => (
                <button class="set-row" style={{ width: "100%" }} onClick={() => go(`${w().at}/${d}`)}>
                  <Icon name="folder" size={14} />
                  <span>{d}</span>
                </button>
              )}
            </For>
          </div>
        </Sheet>
      )}
    </Show>
  );
}
