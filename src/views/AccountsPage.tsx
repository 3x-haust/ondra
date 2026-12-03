// Settings › 계정과 워크스페이스: each workspace with its model sources (plan logins, API keys, local
// models), and its own setup (name, folder, terminal command, CLI home, GitHub, commit author,
// instructions). Drawn the same for this device and for a connected one (FarAccounts): there it is
// read (accountsView) and changed (accountsOp, engine/farSettingsHost.ts), a sign-in runs on that
// device's engine with its links opened here (views/Login.tsx farLogin), and folders are picked from its
// folders (FolderWalk).
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { LogIn } from "lucide-solid";
import { accountProviders, accountRemove, fsDirs, pickFolder, spaceGhLogin, spaceGitIdentity, spaceTools, inTauri, type FoundModel } from "../lib/native";
import { ownSpaces, projectsShown, setState, state, tasksShown, uid, updateAccount } from "../state/store";
import { mirror, setMirror } from "../state/mirror";
import type { Account, SpaceId } from "../state/types";
import { creditsOf, emails, loadEmail, refreshLimits, usageOf } from "../state/limits";
import { confirmAsk, ctxFor, openMenuAt, type MenuEntry } from "../ui/taskMenu";
import { busyIn, moveSpace, moving } from "../engine/spaceMove";
import { hostName } from "../engine/hosts";
import { setView, toast } from "../state/ui";
import { engine, expand, tilde } from "../engine/rpc";
import { refreshModels } from "../engine/modelList";
import { presetOf } from "../engine/connections";
import { installCommand, removeCommand } from "../engine/spaceCli";
import { accountName } from "../ui/AccountPicker";
import { LimitCards } from "../ui/LimitBars";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import { Icon } from "../ui/Icon";
import { Logo, logoFor } from "../ui/Logos";
import { Sheet } from "../ui/Sheet";
import { now } from "../ui/bits";
import { inLang, t } from "../i18n";
import { farLogin, LoginSheet, type LoginDriver } from "./Login";
import { ConnectionSheet, type ConnOps, type ConnSave } from "./Connection";
import { farData, FarLoaded } from "./farData";
import { GroupTitle, PageHead } from "./Settings";

const folderName = (f: string | undefined) => (!f || f === "~" ? t("홈 폴더") : f);

// ───────────────── what the page shows
const providerName = (p: string) =>
  /anthropic|claude/.test(p) ? "Claude" : /codex|chatgpt|openai/.test(p) ? "ChatGPT" : /gemini|google/.test(p) ? "Gemini" : /copilot/.test(p) ? "Copilot" : p;
const servicesOf = (a: Account) => (a.connection ? [] : [...new Set(a.providers.map(providerName))]);
/** the name the person gave an account; "" when it still has a made-up one ("기본", "회사", "회사 2") */
const ownLabel = (a: Account) => {
  const made = ["기본", "계정", ...state.spaces.map((s) => s.label)].flatMap((l) => [l, t(l)]);
  return a.label && !made.some((l) => a.label === l || a.label.startsWith(`${l} `)) ? a.label : "";
};
/** signed in = the account has a provider login (the same test the account chip uses) */
const signedIn = (a: Account) => (a.providers.length > 0 && !a.signedOut) || !!a.connection;
/** what the per-account sign-in button says (signed in: another service for this account); its sheet carries the same title */
const loginWord = (a: Account) => (signedIn(a) ? "서비스 추가" : "로그인");
/** what kind of model source a row is: a plan login, an API key, or a model on that device */
const kindOf = (a: Account) => (!a.connection ? t("구독") : presetOf(a.connection.preset).local || /localhost|127\.0\.0\.1|0\.0\.0\.0|\.local\b/.test(a.connection.baseUrl) ? t("로컬") : t("API"));
/** an account's name before the person names it: its services, its connection, else its workspace's ("회사 2") */
const madeName = (a: Account) => state.spaces.find((s) => s.id === a.space)?.label ?? "계정";
const autoName = (a: Account) => servicesOf(a).join(" · ") || (a.connection ? t(presetOf(a.connection.preset).name) : "") || accountName({ ...a, label: madeName(a) });

/** the person's name for an account; cleared (or the made-up one typed): back to that */
export const renameAccount = (id: string, v: string) => updateAccount(id, (x) => (x.label = v.trim() && v.trim() !== autoName(x) ? v.trim() : madeName(x)));
/** an account and its login gone (an older version's 기본 signs in through the user's own ~/.pi/agent: that folder stays) */
export const removeAccount = (id: string) => {
  accountRemove(id);
  setState("accounts", (l) => l.filter((x) => x.id !== id));
};
/** a workspace's name as typed; its default name shown in either language keeps the stored one */
const keptLabel = (stored: string, typed: string) => ([inLang("ko", () => t(stored)), inLang("en", () => t(stored))].includes(typed) ? stored : typed);
export const renameSpace = (id: SpaceId, typed: string) => {
  const cur = state.spaces.find((x) => x.id === id);
  const l = typed.trim();
  if (cur && l) setState("spaces", (x) => x.id === id, "label", keptLabel(cur.label, l));
};

export interface AccountView {
  id: string;
  space: string;
  /** the person's name for it ("" while it has a made-up one) */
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
}
export interface SpaceView {
  id: string;
  /** as stored ("개인"), and as shown */
  label: string;
  shown: string;
  folder: string;
  rules: string;
  command?: string;
  cliHome?: string;
  tasks: number;
  /** jobs and projects that go to 개인 when it is deleted */
  held: number;
  /** jobs under way (it can't move while they run) */
  busy: number;
}
export interface AccountsView {
  spaces: SpaceView[];
  accounts: AccountView[];
  /** the devices it may move a workspace to: connected now */
  hosts: { id: string; name: string }[];
  moving?: { space: string; done: number; total: number };
  home: string;
}

export function accountView(a: Account, at = Date.now()): AccountView {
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
    sub: [kindOf(a), who].filter(Boolean).join(" · "),
    logo: a.connection ? (logoFor(a.connection.preset) ? a.connection.preset : "") : (servicesOf(a)[0] ?? ""),
    ...(a.connection ? { baseUrl: a.connection.baseUrl } : {}),
    conn: !!a.connection,
    signedIn: signedIn(a),
    loginWord: loginWord(a),
    windows: plan ? usageOf(a.id, at) : [],
    service: servicesOf(a)[0],
    ...(plan && creditsOf(a.id) ? { credits: creditsOf(a.id) } : {}),
  };
}

/** this device's workspaces and their accounts, in the language it is called in */
export function accountsView(): AccountsView {
  const m = moving();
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
    accounts: state.accounts.filter((a) => ownSpaces().some((s) => s.id === a.space)).map((a) => accountView(a)),
    hosts: (state.settings.hosts ?? []).filter((h) => mirror.hosts[h.id]?.status === "ok").map((h) => ({ id: h.id, name: hostName(h.id) })),
    ...(m ? { moving: { space: m.space, done: m.done, total: m.total } } : {}),
    home: t(state.spaces.find((s) => s.id === "home")?.label ?? "개인"),
  };
}

// ───────────────── what it does here (also asked for from a connected device)
/** 계정 추가: the account exists once its sign-in went through; else nothing is left behind */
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
  /** none: a new one */
  id?: SpaceId;
  label: string;
  folder: string;
  rules: string;
  command: string;
  /** the commit author, when changed */
  git?: { name: string; email: string };
}

/** what a workspace saved says: its terminal command made (and whether ~/.local/bin is on PATH), or what went wrong */
export type SpaceSaid = { bad?: string; command?: string; offPath?: boolean };
export const spaceSaid = (r: SpaceSaid) =>
  r.bad ? r.bad : r.command ? (r.offPath ? t("~/.local/bin을 PATH에 넣으면 터미널에서 {cmd}로 들어가요", { cmd: r.command }) : t("터미널에서 {cmd}를 치면 이 워크스페이스로 들어가요", { cmd: r.command })) : "";

/** a workspace made or changed, with its terminal command */
export async function saveSpace(o: SpaceSave): Promise<SpaceSaid> {
  const cur = o.id ? state.spaces.find((x) => x.id === o.id) : undefined;
  const l = o.label.trim();
  if (!l) return { bad: t("이름") };
  const id = cur?.id ?? uid("sp");
  if (cur) {
    setState("spaces", (x) => x.id === cur.id, { label: keptLabel(cur.label, l), folder: o.folder, rules: o.rules });
    if (o.git) void spaceGitIdentity(cur, o.git.name, o.git.email);
  } else setState("spaces", (list) => [...list, { id, label: l, folder: o.folder, rules: o.rules }]);
  // its terminal command, made with it (or renamed, or brought in step with its folder)
  const made = state.spaces.find((x) => x.id === id);
  const typed = o.command.trim();
  if (!made || made.id === "home" || (!typed && made.cliHome?.trim())) return {};
  const r = await installCommand(made, typed && typed !== made.command ? typed : undefined);
  if (r.error) return { bad: r.error };
  return r.command && r.command !== cur?.command ? { command: r.command, offPath: !!r.offPath } : {};
}

/** Removing a space keeps its work: jobs, projects, accounts and memory move to 개인. */
export function deleteSpace(id: SpaceId) {
  const to = "home";
  setState("tasks", (x) => x.space === id, "space", to);
  setState("projects", (p) => p.space === id, "space", to);
  // another device's projects added here move too, and their jobs with them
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

/** what the page reads and does: this device's (localAccounts), or a connected device's (FarAccounts) */
export interface AccountsSource {
  view: () => AccountsView | undefined;
  /** whose page: none for this device's own */
  device?: string;
  rename: (id: string, v: string) => void;
  move: (id: string, space: string) => void;
  remove: (id: string) => void;
  /** signing in for one of its accounts (none: this device's engine) */
  login?: (accountId: string) => LoginDriver;
  added: (id: string, space: SpaceId) => Promise<void>;
  /** an API key or local model connection (none: this device's) */
  conn?: (editing?: string) => ConnOps;
  /** an account shown: its plan numbers kept fresh */
  seen?: (id: string) => void;
  tools: (space: SpaceId) => Promise<Tools>;
  saveSpace: (o: SpaceSave) => Promise<SpaceSaid>;
  /** a folder of that device, or none */
  pickFolder: (title: string, at: string) => Promise<string | null>;
  cliHome: (space: SpaceId, path: string) => void;
  ghLogin: (space: SpaceId) => void;
  deleteSpace: (id: SpaceId) => void;
  moveSpace: (id: SpaceId, host: string) => Promise<void>;
}

async function refreshProviders() {
  // outside the app there is no login to read: keep what the account chip shows
  if (!inTauri) return;
  for (const a of state.accounts) {
    const providers = await accountProviders(a.id);
    updateAccount(a.id, (x) => (x.providers = providers));
  }
}

const spaceRef = (id: SpaceId) => state.spaces.find((x) => x.id === id);

const localAccounts = (): AccountsSource => ({
  view: () => accountsView(),
  rename: renameAccount,
  move: (id, space) => updateAccount(id, (x) => (x.space = space)),
  remove: removeAccount,
  added: finishAdd,
  seen: (id) => {
    const a = state.accounts.find((x) => x.id === id);
    if (a && signedIn(a) && !a.connection) void refreshLimits(id);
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
    const r = await moveSpace(id, host);
    toast(t("{space} 워크스페이스를 {name}(으)로 옮겼어요", { space: t(r.label), name: hostName(host) }));
    if (r.missing.length) toast(t("{name}에 없는 프로젝트 폴더가 있어요 · {list}", { name: hostName(host), list: r.missing.join(", ") }), "info", undefined, { stay: true });
  },
});

// ───────────────── the page
/** a 계정 추가 asked for from outside Settings, waiting for the 계정 tab to pick it up */
const [addFor, setAddFor] = createSignal<SpaceId | null>(null);
/** Opens Settings › 계정 and starts 계정 추가 for this workspace (e.g. from a no-account card). */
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

/** Settings › 계정과 워크스페이스 of a connected device: its workspaces and accounts on this same page */
export function FarAccounts(props: { host: string }) {
  const far = farData<AccountsView>(props.host, "accounts");
  // its plan numbers and a workspace on the move change by themselves
  const timer = setInterval(() => !document.hidden && void far.load(), 15_000);
  onCleanup(() => clearInterval(timer));
  const ask = <R,>(o: Record<string, unknown>) => far.ask<R>(o);
  // an account being changed: as that device has it (its connection, for the sheet)
  const [editingAcc, setEditingAcc] = createSignal<Account>();
  const op = (o: Record<string, unknown>) => void far.write(o);
  /** an RPC error carries a message only: a ProviderFail comes back as a value and is thrown here as itself */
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
    ghLogin: (space) => void far.write({ op: "ghLogin", space }).then((ok) => ok && toast(t("{name}의 터미널에서 GitHub에 로그인해 주세요", { name: hostName(props.host) }))),
    deleteSpace: (id) => void far.write({ op: "deleteSpace", id }).then((ok) => ok && toast(t("워크스페이스를 삭제했어요"))),
    moveSpace: async (id, to) => {
      await ask({ op: "moveSpace", id, host: to });
      void far.load();
    },
  };
  const openConn = async (id: string) => void setEditingAcc(await ask<Account>({ op: "account", id }));
  return (
    <FarLoaded host={props.host} tab="accounts" ready={!!far.data()} older={far.older()}>
      <AccountsPage src={src} beforeEdit={openConn} />
    </FarLoaded>
  );
}

function AccountsPage(props: { src: AccountsSource; beforeEdit?: (id: string) => Promise<void> }) {
  const src = props.src;
  const v = () => src.view();
  /** the sign-in sheet open now, and the words on the button that opened it */
  const [login, setLogin] = createSignal<{ id: string; title: string } | null>(null);
  /** 계정 추가: an account that exists only once its sign-in goes through */
  const [pending, setPending] = createSignal<{ id: string; space: SpaceId } | null>(null);
  const add = (space: SpaceId) => {
    const id = uid("acc");
    setPending({ id, space });
    setLogin({ id, title: "계정 추가" });
  };
  // a request from outside (openAddAccount): start it once this tab is up (this device's own page)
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
  // each workspace with its own accounts: its name, folder and instructions are set here too
  const [editing, setEditing] = createSignal<SpaceId | "new" | null>(null);
  /** 직접 연결: a new one in a workspace, or an existing one to edit */
  const [conn, setConn] = createSignal<{ space: SpaceId; accountId?: string } | null>(null);
  const edit = async (space: SpaceId, accountId: string) => {
    await props.beforeEdit?.(accountId).catch(() => {});
    setConn({ space, accountId });
  };
  return (
    <>
      <PageHead tab="accounts">
        <button class="btn sm" onClick={() => setEditing("new")}><Icon name="plus" size={14} />{t("워크스페이스 추가")}</button>
      </PageHead>
      {/* that device's own workspaces (another device's are set up on it) */}
      <For each={v()?.spaces ?? []}>
        {(s) => (
          <>
            <GroupTitle title={s.shown}>
              <button class="btn ghost sm" onClick={() => setEditing(s.id)} title={`${folderName(s.folder)} · ${t("작업 {n}개", { n: s.tasks })}`}>
                <Icon name="gear" size={14} />
                {t("워크스페이스 설정")}
              </button>
            </GroupTitle>
            {/* every model source of this workspace in one list: plan logins, API keys and local models alike */}
            <div class="set-group prov-list">
              <For each={(v()?.accounts ?? []).filter((a) => a.space === s.id)}>
                {(a) => <AccountRow a={a} src={src} spaces={v()?.spaces ?? []} onLogin={() => setLogin({ id: a.id, title: a.loginWord })} onEdit={() => void edit(a.space, a.id)} />}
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
                    { id: "api", label: t("API 키 · 로컬 모델 연결"), icon: "link", run: () => setConn({ space: s.id }) },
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
      <Show when={login()}>{(l) => <LoginSheet accountId={l().id} title={t(l().title)} driver={src.login?.(l().id)} onClose={() => void closed()} />}</Show>
      <Show when={editing()}>{(id) => <SpaceSheet id={id()} src={src} onClose={() => setEditing(null)} />}</Show>
      <Show when={conn()}>{(c) => <ConnectionSheet space={c().space} accountId={c().accountId} ops={src.conn?.(c().accountId)} onClose={() => setConn(null)} />}</Show>
    </>
  );
}

/**
 * One model source in a workspace's list: its logo, its name with its kind and who it is under,
 * plan use on the right, and the rest (sign in again, edit, move, delete) in its ⋯ menu.
 */
function AccountRow(props: { a: AccountView; src: AccountsSource; spaces: SpaceView[]; onLogin: () => void; onEdit: () => void }) {
  const a = () => props.a;
  const [typed, setTyped] = createSignal<string>();
  let nameEl!: HTMLInputElement;
  // the plan windows the composer shows (5시간 / 주간), only while signed in; a direct connection has none
  onMount(() => props.src.seen?.(a().id));
  const menu = (): MenuEntry[] => [
    a().conn ? { id: "edit", label: t("편집"), icon: "pencil", run: props.onEdit } : { id: "login", label: t(a().loginWord), icon: "key", run: props.onLogin },
    { id: "rename", label: t("이름 바꾸기"), icon: "pencil", run: () => requestAnimationFrame(() => (nameEl.focus(), nameEl.select())) },
    ...(props.spaces.length > 1
      ? (["sep", ...props.spaces.filter((s) => s.id !== a().space).map((s) => ({ id: `to-${s.id}`, label: t("{name}(으)로 옮기기", { name: s.shown }), icon: "arrow", run: () => props.src.move(a().id, s.id) }))] as MenuEntry[])
      : []),
    "sep",
    { id: "delete", label: a().conn ? t("연결 삭제") : t("계정 삭제"), icon: "trash", danger: true, run: () => props.src.remove(a().id) },
  ];
  return (
    <div class="prov-row" classList={{ ctx: ctxFor() === `acc:${a().id}`, "has-lim": a().windows.length > 0 || !!a().credits }}>
      <span class="prov-logo" title={a().baseUrl}>
        <Show when={a().logo} fallback={<Icon name={a().conn ? "link" : "key"} size={16} />}>
          <Logo name={a().logo === "Claude" ? "claude" : a().logo} size={18} />
        </Show>
      </span>
      <div class="prov-text">
        <span class="acc-name-wrap" data-v={typed() ?? (a().own || a().auto)}>
          <input
            ref={nameEl}
            class="acc-name"
            size={1}
            aria-label={t("계정 이름")}
            title={a().title}
            placeholder={a().auto}
            value={a().own}
            onInput={(e) => setTyped(e.currentTarget.value || undefined)}
            onChange={(e) => (props.src.rename(a().id, e.currentTarget.value), setTyped(undefined))}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </span>
        <span class="prov-sub">{a().sub}</span>
      </div>
      <span class="spacer" />
      <Show when={!a().signedIn}>
        <button class="btn sm primary" onClick={props.onLogin}>{t("로그인")}</button>
      </Show>
      <button class="icon-btn sm prov-more" title={t("더 보기")} aria-label={t("더 보기")} onClick={(e) => openMenuAt(`acc:${a().id}`, menu, e.currentTarget.getBoundingClientRect())}>
        <Icon name="more" size={16} />
      </button>
      <LimitCards limits={a().windows} service={a().service} credits={a().credits} now={now()} />
    </div>
  );
}

function SpaceSheet(props: { id: SpaceId | "new"; src: AccountsSource; onClose: () => void }) {
  const src = props.src;
  const cur = props.id === "new" ? undefined : src.view()?.spaces.find((x) => x.id === props.id);
  const [label, setLabel] = createSignal(cur?.shown ?? "");
  const [folder, setFolder] = createSignal(cur?.folder ?? "~");
  const [rules, setRules] = createSignal(cur?.rules ?? "");
  // its terminal command ("work"): Ondra makes it; the user may rename it
  const [command, setCommand] = createSignal(cur?.command ?? "");
  // this space's own GitHub login and git name/email (jobs here push and commit with them)
  const [tools, setTools] = createSignal<Tools>(null);
  const [gitName, setGitName] = createSignal<string>();
  const [gitEmail, setGitEmail] = createSignal<string>();
  const loadTools = () => cur && void src.tools(cur.id).then(setTools);
  loadTools();
  // gh login happens in a terminal and the browser: check again when Ondra is back in front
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
              <span class="set-note">{t("터미널에서 치면 이 워크스페이스의 로그인(gh, git, claude, codex …)으로 바뀌어요. exit로 돌아와요.")}</span>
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
              <button class="btn sm" onClick={() => src.ghLogin(cur!.id)}>{tools()?.gh_user ? t("다시 로그인") : t("로그인")}</button>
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

/** Removing a space keeps its work: jobs, projects, accounts and memory move to 개인. */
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

/** Moving a space to a device this one works on: everything of it goes there and is gone from here. */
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

// ───────────────── a folder of a connected device
const [walking, setWalking] = createSignal<{ title: string; at: string; dirs: string[]; list: (path: string) => Promise<{ path: string; dirs: string[] }>; done: (p: string | null) => void }>();

/** picks a folder by walking that device's folders from `at` (its home and below) */
function walkFolder(title: string, at: string, list: (path: string) => Promise<{ path: string; dirs: string[] }>): Promise<string | null> {
  return new Promise((done) => {
    void list(at)
      .catch(() => list("~"))
      .then((r) => setWalking({ title, at: r.path, dirs: r.dirs, list, done }))
      .catch(() => done(null));
  });
}

/** the folders right in a folder of this device, for a connected device walking them: under its home */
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
