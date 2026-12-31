import type { EngineModel } from "../engine/modelLevels";
import type { MergeWay, PrReview } from "../engine/pulls";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { t } from "../i18n";
import { state } from "../state/store";
import { logWarn } from "./log";
import { FIXTURE_HUB, FIXTURE_HUB_MODELS, FIXTURE_USAGE } from "../state/fixture";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type WebhookRoute = { name: string; project: string; channel: string };
export const webhookList = () => call<WebhookRoute[]>("webhook_list", {}, []);
export const webhookCheck = (route: WebhookRoute) => call<void>("webhook_check", { ...route });
export const webhookStop = (name: string) => call<void>("webhook_stop", { name });
export const webhookAck = (route: WebhookRoute, id: string, task: string) => call<void>("webhook_ack", { ...route, id, task });
export function webhookStream(route: WebhookRoute, receive: (event: unknown) => void) {
  const events = new Channel<unknown>();
  events.onmessage = receive;
  return call<void>("webhook_stream", { ...route, events });
}

const call = <T>(cmd: string, args?: Record<string, unknown>, fallback?: T): Promise<T> =>
  inTauri ? invoke<T>(cmd, args).catch((e) => (failed(cmd, e), Promise.reject(e))) : Promise.resolve(fallback as T);

const failedAt = new Map<string, number>();
function failed(cmd: string, e: unknown) {
  if (cmd === "log_append") return;
  const line = `${cmd}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
  const now = Date.now();
  if (now - (failedAt.get(line) ?? 0) < 60_000) return;
  if (failedAt.size > 200) failedAt.clear();
  failedAt.set(line, now);
  logWarn("native", line);
}

export type Env = [string, string][];

export interface EngineInfo {
  enginePath: string | null;
  engineVersion: string | null;
  dataDir: string;
  home: string;
  browser?: boolean;
  computer?: boolean;
}
export const engineInfo = () =>
  call<EngineInfo>("engine_info", undefined, { enginePath: "/dev/engine", engineVersion: "dev", dataDir: "/tmp/ondra", home: "/Users/me" });

export const agentSpawn = async (id: string, cwd: string, args: string[], env: Env) => {
  await componentGate("engine");
  return call<void>("agent_spawn", { id, cwd, args, env });
};
export const agentSend = (id: string, command: Record<string, unknown>) => call<void>("agent_send", { id, command });
export const agentKill = (id: string) => call<void>("agent_kill", { id });
export const agentStopCommand = (id: string, program: string, arg?: string) => call<number>("agent_stop_command", { id, program, arg: arg ?? null }, 0);
export const agentAlive = () => call<string[]>("agent_alive", undefined, []);
const DEMO_LEVELS = { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
const demoModel = (id: string, full = true): EngineModel => ({ id, reasoning: true, map: full ? DEMO_LEVELS : null });
export const engineModels = (accountId: string) =>
  call<(string | EngineModel)[]>("engine_models", { accountId }, accountId === "default"
    ? ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-5.6-terra", "gpt-5.6-sol", "gpt-5.6-luna"].map((m) => demoModel(`openai-codex/${m}`))
    : [demoModel("anthropic/claude-opus-5-6"), demoModel("anthropic/claude-opus-5-5"), demoModel("anthropic/claude-sonnet-4-5", false), demoModel("anthropic/claude-opus-4-5", false), demoModel("anthropic/claude-haiku-4-5", false)]);

const fakeShell = () => (import.meta.env.DEV && !inTauri ? import("../state/fixtureShell") : undefined);
export const ptyOpen = async (id: string, cwd: string, command: string | null, args: string[], env: Env, cols: number, rows: number) => {
  (await fakeShell())?.openShell(id, cwd);
  await call<void>("pty_open", { id, cwd, command, args, env, cols, rows });
};
export const ptyWrite = async (id: string, data: string) => {
  (await fakeShell())?.typeShell(id, data);
  await call<void>("pty_write", { id, data });
};
export const ptyResize = (id: string, cols: number, rows: number) => call<void>("pty_resize", { id, cols, rows });
export const ptyClose = async (id: string) => {
  (await fakeShell())?.closeShell(id);
  await call<void>("pty_close", { id });
};

export const stateLoad = () => call<string | null>("state_load", undefined, null);
export const stateSaveParts = (names: string[], fields: Record<string, string>, order: string[], tasks: Record<string, string>) =>
  call<{ fields: string[]; tasks: string[] }>("state_save_parts", { names, fields, order, tasks }, { fields: [], tasks: [] });
export const stateFlushed = () => call<void>("state_flushed");
export const pickFolder = (prompt: string) => call<string | null>("pick_folder", { prompt }, null);
export const revealPath = (path: string) => call<void>("reveal_path", { path });
export const fileManager = () => (/Windows/.test(navigator.userAgent) ? t("탐색기") : /Macintosh/.test(navigator.userAgent) ? "Finder" : t("파일 관리자"));
export const revealLabel = () => t("{app}에서 보기", { app: fileManager() });
export const openExternal = (url: string) => call<void>("open_url", { url });
export const openNotices = () => call<void>("open_notices", {});
export const logAppend = (day: string, lines: string[], keepFrom?: string) => call<void>("log_append", { day, lines, keepFrom: keepFrom ?? null });
export const logsRecent = (maxBytes: number) => call<string>("logs_recent", { maxBytes }, "2026-11-10 17:20:01 INFO  [app] start 0.38.5 · Mac OS X 15.1\n2026-11-10 17:21:44 ERROR [task] t1 failed: 엔진 종료 (코드 1)\n");
export const osVersion = () => call<string>("os_version", undefined, "macOS");
export interface OpenApp {
  name: string;
  path: string;
  icon: string;
}
const sampleApp = (name: string): OpenApp => ({ name, path: `/Applications/${name}.app`, icon: `/src-tauri/target/app-icons/${name}.png` });
const sampleApps = (path: string) => (/\.(png|jpe?g|gif|webp)$/i.test(path) ? ["Preview", "Safari"] : ["Visual Studio Code", "Xcode", "TextEdit"]).map(sampleApp);
export const appsFor = (path: string) => call<OpenApp[]>("apps_for", { path }, inTauri ? [] : sampleApps(path));
export const openWith = (path: string, app: string) => call<void>("open_with", { path, app });
export const saveCopy = (path: string) => call<boolean>("save_copy", { path }, false);
export const openInEditor = (path: string) => call<void>("open_in_editor", { path });

export interface GitFile {
  path: string;
  add: number;
  del: number;
  status: string;
}
export interface GitChanges {
  isRepo: boolean;
  branch: string | null;
  files: GitFile[];
  patch: string;
}
const README_PATCH = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,14 +1,11 @@
 # ondra
 
-ondra is an experimental agent workspace. It was started as a weekend
-project and grew from there. Some of the notes below are out of date.
+여러 에이전트를 나란히 돌리는 macOS 작업 공간이에요.
 
-## Install (old)
-
-1. Install Rust nightly
-2. Install node 18
-3. Run \`make bootstrap\`
-4. Run \`make dev\`
+## 설치
+
+    pnpm install
+    pnpm tauri dev
 
 ## 구조
-See the wiki.
+\`src/\` 화면 · \`src-tauri/\` 네이티브 · \`engine/\` 에이전트
diff --git a/docs/setup.md b/docs/setup.md
--- a/docs/setup.md
+++ b/docs/setup.md
@@ -3,3 +3,5 @@
 ## 필요한 것
-- node 18
+- node 22
+- pnpm 10
+- Xcode 명령줄 도구
`;
export const gitChanges = (cwd: string, base?: string, scoped = false): Promise<GitChanges> =>
  inTauri || base === "readme"
    ? call<GitChanges>("git_changes", { cwd, base: base ?? null, scoped }, {
        isRepo: true,
        branch: "task/t3",
        files: [
          { path: "README.md", add: 6, del: 9, status: "M" },
          { path: "docs/setup.md", add: 3, del: 1, status: "M" },
        ],
        patch: README_PATCH,
      })
    : import("../state/fixtureChanges").then((m) => m.fixtureChanges());
export interface FileAt {
  text: string | null;
  size: number;
  binary: boolean;
  missing: boolean;
  cut: boolean;
}
export const gitFileAt = (cwd: string, rev: string | null, path: string, scoped = false): Promise<FileAt> =>
  inTauri ? invoke<FileAt>("git_file_at", { cwd, rev, path, scoped }) : import("../state/fixtureChanges").then((m) => m.fixtureFileAt(rev, path));
export interface Merged {
  from: string;
  to: string;
  changes: GitChanges;
}
export const gitMerged = (repo: string, branch: string, into: string | undefined, base: string, scoped = false): Promise<Merged | null> =>
  inTauri ? invoke<Merged | null>("git_merged", { repo, branch, into: into ?? null, base, scoped }) : import("../state/fixtureChanges").then((m) => m.fixtureMerged());

interface WorktreeInfo {
  repo: string;
  path: string;
  branch: string;
  base: string;
  sub: string;
}
export const worktreeCreate = (cwd: string, dest: string, branch: string, env: Env = []) =>
  inTauri ? invoke<WorktreeInfo>("worktree_create", { cwd, dest, branch, env }) : Promise.reject(new Error(t("macOS 앱에서만 쓸 수 있어요")));
export const worktreeMerge = (repo: string, path: string, branch: string, message: string, env: Env = []) =>
  inTauri ? invoke<string>("worktree_merge", { repo, path, branch, message, env }) : Promise.reject(new Error(t("macOS 앱에서만 쓸 수 있어요")));
export const worktreeLanded = (path: string, env: Env = []) =>
  inTauri ? invoke<string | null>("worktree_landed", { path, env }) : Promise.resolve(null);
export const worktreeRemove = (repo: string, path: string, branch: string, keepBranch: boolean, env: Env = []) =>
  inTauri ? invoke<void>("worktree_remove", { repo, path, branch, keepBranch, env }) : Promise.resolve();
export const fsRepos = (root: string) => call<string[]>("fs_repos", { root }, ["/Users/me/Work/projects/acme", "/Users/me/Work/projects/acme-web"]);
export const fsDirs = (path: string) => call<string[]>("fs_dirs", { path }, ["Work", "Personal", "Documents"]);
export const fsFiles = (cwd: string, scoped = false) => call<string[]>("fs_files", { cwd, scoped }, ["src/router.ts", "src/auth/session.ts", "src/auth/oauth.ts", "README.md", "package.json"]);
export interface FileText {
  text: string | null;
  size: number;
  binary: boolean;
  modified?: number;
}
const demoDrawing = (path: string) => (!inTauri && path.endsWith(".excalidraw") ? import("../state/fixtureDrawing") : undefined);
export const fsRead = (path: string) =>
  demoDrawing(path)?.then((m) => m.drawingFile(path)) ??
  call<FileText>("fs_read", { path }, path.endsWith("/AGENT.md") ? { text: "멘션하지 않아도 #배포 채널은 듣기\n결과는 한 줄로 먼저 말하기", size: 80, binary: false } : { text: "import { restore } from './auth/session';\n\nexport async function guard(to) {\n  await restore();\n  return to;\n}\n", size: 80, binary: false });
export const fsGrep = (cwd: string, query: string, scoped = false) =>
  call<{ path: string; line: number; text: string }[]>("fs_grep", { cwd, query, scoped }, [
    { path: "src/router.ts", line: 4, text: "await restore();" },
    { path: "src/auth/session.ts", line: 12, text: "export async function restore() {" },
  ]);
export const fsWrite = (path: string, text: string, expect?: number) =>
  demoDrawing(path)?.then((m) => m.keepDrawing(path, text, expect)) ?? call<number>("fs_write", { path, text, expect: expect ?? null }, Date.now());
export const fsKeep = (path: string, text: string) => call<number>("fs_write", { path, text, create: true }, Date.now());
export const mcpServers = (space: string) => call<Record<string, any>>("mcp_servers", { space }, {});
export const mcpSave = (space: string, servers: Record<string, any>) => call<void>("mcp_save", { space, servers });
export const mcpCli = (space: string, args: string[]) => call<{ code: number; out: string }>("mcp_cli", { space, args }, { code: 0, out: '{"servers":[],"errors":[]}' });
export const mcpSecretSet = (space: string, server: string, value: string) => call<void>("mcp_secret_set", { space, server, value });
export const mcpSecretFrom = (space: string, server: string, name: string) => call<void>("mcp_secret_from", { space, server, name });
export const mcpSecretDelete = (space: string, server: string) => call<void>("mcp_secret_delete", { space, server });
export const pickFiles = (prompt: string) => call<string[]>("pick_files", { prompt }, []);

export const accountDirPath = (accountId: string) => call<string | null>("account_dir_path", { accountId }, null);
export const accountProviders = (accountId: string) => call<string[]>("account_providers", { accountId }, []);
export const accountRemove = (accountId: string) => call<void>("account_remove", { accountId });

export type ProviderTarget = {
  baseUrl: string;
  api: string;
  key: string | null;
  headers: { name: string; value: string | null }[];
  stored: { accountId: string; provider: string } | null;
};
export type FoundModel = { id: string; name?: string; contextWindow?: number; maxTokens?: number; tools?: boolean; reasoning?: boolean; image?: boolean };
export type ProviderFail = { kind: string; status?: number | null; detail: string };
const SAMPLE: FoundModel[] = [
  { id: "qwen3-coder:30b", contextWindow: 262144, tools: true },
  { id: "llama3.1:8b", tools: true },
  { id: "gemma3:4b", tools: false, image: true },
];
export const providerModels = (target: ProviderTarget) => call<FoundModel[]>("provider_models", { target }, target.api === "anthropic-messages" ? FIXTURE_HUB_MODELS : SAMPLE);
export const providerCheck = (target: ProviderTarget, model: string, reasoning: boolean) =>
  call<{ tools: boolean | null; ms: number }>("provider_check", { target, model, reasoning }, { tools: !model.includes("gemma"), ms: 420 });
export const providerSave = (accountId: string, provider: string, entry: object, key: string | null, headers: { name: string; value: string | null }[]) =>
  call<void>("provider_save", { accountId, provider, entry, key, headers });
export const sessionsPrune = (dir: string) => call<void>("sessions_prune", { dir }, undefined);

export type SourceId = "claude" | "codex" | "pi" | "3xhaust" | "omo" | "cursor" | "opencode";

export interface ImportSession {
  source: SourceId;
  path: string;
  cwd: string;
  title: string;
  updatedAt: number;
  messages: number;
}

export interface ImportSource {
  id: SourceId;
  name: string;
  found: boolean;
  root: string;
  rules: { path: string; text: string }[];
  skills: { name: string; path: string; description: string }[];
  memories: { path: string; project: string; text: string }[];
  sessions: ImportSession[];
  loggedIn: boolean;
}
export const scanAgents = () => call<ImportSource[]>("scan_agents", undefined, []);

export interface Transcript {
  cwd: string;
  turns: { role: "user" | "assistant" | "tool"; text: string }[];
}
export const readTranscript = (source: SourceId, path: string) => call<Transcript>("read_transcript", { source, path }, { cwd: "", turns: [] });

export interface ToolStatus {
  browserVersion: string | null;
  chromeReady: boolean;
  desktopVersion: string | null;
  accessibility: boolean;
  screenRecording: boolean;
}
export const toolStatus = () =>
  call<ToolStatus>("tool_status", undefined, { browserVersion: "1.0.0", chromeReady: true, desktopVersion: "0.4.7", accessibility: true, screenRecording: true });
export const requestAccessibility = () => call<boolean>("request_accessibility", undefined, true);
export const openPrivacySettings = (pane: "accessibility" | "screen" | "microphone" | "speech") => call<void>("open_privacy_settings", { pane });
export const remoteStart = () => call<void>("remote_start");
export const remoteCmd = (cmd: Record<string, unknown>) => call<void>("remote_cmd", { cmd });
export const remoteHostName = () => call<string>("remote_host_name", undefined, "Mac");
export const remoteAwake = (on: boolean) => call<void>("remote_awake", { on });
export const remoteDevices = () => call<{ id: string; name: string; addedAt: number; lastSeen: number }[]>("remote_devices", undefined, []);
export const remoteForget = (id: string) => call<{ id: string; name: string; addedAt: number; lastSeen: number }[] | null>("remote_forget", { id });
export const onRemote = (fn: (ev: Record<string, unknown>) => void): Promise<UnlistenFn> =>
  inTauri ? listen<Record<string, unknown>>("remote", (e) => fn(e.payload)) : Promise.resolve(() => {});
export const dictateStart = (id: number, lang: string) => call<void>("dictate_start", { id, lang });
export const dictateStop = (id: number) => call<void>("dictate_stop", { id });
export const dictateCancel = (id: number) => call<void>("dictate_cancel", { id });
export const onDictate = (fn: (ev: Record<string, unknown>) => void): Promise<UnlistenFn> =>
  inTauri ? listen<Record<string, unknown>>("dictate", (e) => fn(e.payload)) : Promise.resolve(() => {});
export const permissionGuide = (pane: "accessibility" | "screen", title: string, sub: string) => call<void>("permission_guide", { pane, title, sub });
export const devWorkerEnv: Env = [];
export const workerEnv = async (workerId: string, space?: string) => {
  if (workerId !== "tools") await Promise.all([componentGate("chrome"), componentGate("cef")]);
  const env = await call<Env>("worker_env", { workerId, space: space ?? null }, []);
  return (import.meta.env.DEV || import.meta.env.VITE_TEST_HOOKS === "1") && devWorkerEnv.length ? [...env, ...devWorkerEnv] : env;
};
export const workerSkills = () => call<string[]>("worker_skills", undefined, []);
type SpaceRef = { id: string; cliHome?: string };
export const spaceEnv = (s: SpaceRef) => call<[string, string][]>("space_env", { space: s.id, home: s.cliHome }, []);
export const spaceTools = (s: SpaceRef) =>
  call<{ home: string | null; gh_user: string | null; git_name: string | null; git_email: string | null } | null>("space_tools", { space: s.id, home: s.cliHome }, null);
export const spaceCliInstall = (s: SpaceRef & { label: string; folder: string }, command: string, previous?: string) =>
  call<{ path: string; off_path: boolean }>("space_cli_install", { space: s.id, home: s.cliHome, command, label: s.label, folder: s.folder, previous: previous ?? null }, { path: "", off_path: false });
export const spaceCliRemove = (command: string) => call<void>("space_cli_remove", { command }, undefined);
export const spaceGhLogin = (s: SpaceRef) => call<void>("space_gh_login", { space: s.id, home: s.cliHome }, undefined);
export const spaceGitIdentity = (s: SpaceRef, name: string, email: string) => call<void>("space_git_identity", { space: s.id, home: s.cliHome, name, email }, undefined);
export const globalSkills = () => call<{ name: string; path: string; description: string }[]>("global_skills", undefined, []);
export interface Limit {
  provider: string;
  window: number;
  used: number;
  resetsAt?: number | null;
  credits?: string;
}
export const accountLimits = (accountId: string) =>
  call<Limit[]>("account_limits", { accountId }, FIXTURE_USAGE[accountId]?.limits ?? [
    { provider: "openai-codex", window: 300, used: 41, resetsAt: Date.now() + 2.4 * 3_600_000 },
    { provider: "openai-codex", window: 10080, used: 71, resetsAt: Date.now() + 5.1 * 86_400_000 },
    { provider: "openai-codex", window: 0, used: 0, credits: "12.5" },
  ]);
export interface HubAccount { id: string; name: string; service: string; limits: Limit[]; fail?: string }
export const hubLimits = (accountId: string, provider: string) => call<HubAccount[]>("hub_limits", { accountId, provider }, FIXTURE_HUB);
export const hubKeySave = (accountId: string, provider: string, key: string) => call<void>("hub_key_save", { accountId, provider, key });
export const accountRenew = (accountId: string) => call<"fresh" | "signedOut" | "failed" | "none">("account_renew", { accountId }, "fresh");
export const accountEmail = (accountId: string) => call<string | null>("account_email", { accountId }, FIXTURE_USAGE[accountId]?.email ?? "me@example.com");
export const gitCommit = (cwd: string, message: string, env: Env = []) => call<string>("git_commit", { cwd, message, env }, "abc1234");
export const gitPush = (cwd: string, env: Env = []) => call<string>("git_push", { cwd, env }, "task/demo");
export const ghPrState = (url: string, env: Env = []) => call<string>("gh_pr_state", { url, env }, "");
const demoPulls = () => import("../state/fixturePulls");
export const ghRunView = (cwd: string, run: string, repo: string | undefined, fields: string, env: Env = []) =>
  inTauri ? call<string>("gh_run_view", { cwd, run, repo: repo ?? null, fields, env }, "") : demoPulls().then((m) => m.ciRun(run));
export const ghRunLog = (job: string, repo: string, env: Env = []) => (inTauri ? call<string>("gh_run_log", { job, repo, env }, "") : demoPulls().then((m) => m.ciLog()));
export const ghRunList = (cwd: string, workflow: string, repo: string | undefined, env: Env = []) =>
  call<string>("gh_run_list", { cwd, workflow, repo: repo ?? null, env }, "[]");
export const ghPrChecks = (cwd: string, pr: string, repo: string | undefined, env: Env = []) =>
  call<string>("gh_pr_checks", { cwd, pr, repo: repo ?? null, env }, "");
export const ghIssues = (cwd: string, search: string, env: Env = []) =>
  call<string>("gh_issues", { cwd, search, env }, JSON.stringify([
    { number: 214, title: "로그인 후 대시보드로 가지 않아요", state: "OPEN", labels: [{ name: "bug", color: "d73a4a" }], assignees: [{ login: "me" }], author: { login: "mina" }, updatedAt: new Date(Date.now() - 3.6e6).toISOString(), url: "https://github.com/acme/web/issues/214" },
    { number: 209, title: "요금제 페이지에 연간 결제 추가", state: "OPEN", labels: [{ name: "feature", color: "a2eeef" }, { name: "billing", color: "5319e7" }], assignees: [], author: { login: "jun" }, updatedAt: new Date(Date.now() - 8.6e7).toISOString(), url: "https://github.com/acme/web/issues/209" },
    { number: 198, title: "다크 모드에서 표 테두리가 안 보여요", state: "OPEN", labels: [{ name: "design", color: "fbca04" }], assignees: [], author: { login: "me" }, updatedAt: new Date(Date.now() - 2.6e8).toISOString(), url: "https://github.com/acme/web/issues/198" },
  ]));
export const ghIssue = (cwd: string, number: number, env: Env = []) =>
  call<string>("gh_issue", { cwd, number, env }, JSON.stringify({ number, title: "로그인 후 대시보드로 가지 않아요", state: "OPEN", body: "로그인하면 `/login`에 그대로 머물러요.\n\n- 크롬, 사파리 둘 다\n- 새로고침하면 대시보드로 가요", labels: [{ name: "bug", color: "d73a4a" }], assignees: [], author: { login: "mina" }, url: `https://github.com/acme/web/issues/${number}`, comments: [{ author: { login: "jun" }, body: "저도 같아요. 세션을 되살리기 전에 화면이 먼저 넘어가는 것 같아요.", createdAt: new Date(Date.now() - 1.8e6).toISOString() }] }));
export const ghPrView = (url: string, env: Env = []) => (inTauri ? call<string>("gh_pr_view", { url, env }, "") : demoPulls().then((m) => m.view(url)));
export const ghPrList = (cwds: string[], env: Env = [], state = "open") => (inTauri ? call<string>("gh_pr_list", { cwds, env, state }, "") : demoPulls().then((m) => m.list(state)));
export const ghPrReview = (url: string, review: PrReview, env: Env = []) => (inTauri ? call<string>("gh_pr_review", { url, review, env }, "") : demoPulls().then((m) => m.review(url, review)));
export const ghPrReply = (url: string, comment: number, body: string, env: Env = []) => (inTauri ? call<string>("gh_pr_reply", { url, comment, body, env }, "") : demoPulls().then((m) => m.reply(url, comment, body)));
export const ghPrMerge = (url: string, how: MergeWay, sha: string, env: Env = []) => (inTauri ? call<string>("gh_pr_merge", { url, how, sha, env }, "") : demoPulls().then((m) => m.merge(url)));
export const gitOnGithub = (cwd: string) => call<boolean>("git_on_github", { cwd }, false);
export type Synced = { state: "updated" | "current" | "skipped"; branch: string; note: string };
export const gitSyncHome = (cwd: string, env: Env = []) => call<Synced>("git_sync_home", { cwd, env }, { state: "current", branch: "main", note: "" });
export const gitPr = (cwd: string, title: string, body: string, env: Env = []) => call<string>("git_pr", { cwd, title, body, env }, "https://github.com/acme/app/pull/42");
export const notify = (title: string, body: string, o: { sound?: boolean; tag?: string } = {}) => call<void>("notify", { title, body, sound: o.sound ?? null, tag: o.tag ?? null });
export const playSound = (name: string, volume: number) => call<void>("play_sound", { name, volume });
export const workerExtensions = () => call<string[]>("worker_extensions", undefined, []);
export interface SkillFile {
  name: string;
  path: string;
  overridden: boolean;
  original: string;
}
export const skillList = () =>
  call<SkillFile[]>("skill_list", undefined, [
    { name: "browser-use", path: "/skills/browser-use/SKILL.md", overridden: false, original: "/skills/browser-use/SKILL.md" },
    { name: "code-review", path: "/data/skill-overrides/code-review/SKILL.md", overridden: true, original: "/skills/code-review/SKILL.md" },
    { name: "device-use", path: "/skills/device-use/SKILL.md", overridden: false, original: "/skills/device-use/SKILL.md" },
  ]);
export const skillSave = (name: string, text: string, changed: boolean) =>
  call<string>("skill_save", { name, text, changed }, `/data/${changed ? "skill-overrides" : "skills"}/${name}`);
export const skillRemove = (name: string, changed: boolean) => call<void>("skill_remove", { name, changed });
export const hooksLoad = () => call<string>("hooks_load", undefined, "[]");
export const hooksSave = (json: string) => call<void>("hooks_save", { json });
export const browserStreamPort = (workerId: string, space?: string) => call<number | null>("browser_stream_port", { workerId, space: space ?? null }, null);
export const browserRelease = (workerId: string, space?: string) => call<void>("browser_release", { workerId, space: space ?? null });
export const browserCheck = (space?: string) => call<number>("browser_check", { space: space ?? null }, 0);

export const inBrowserShow = (r: { x: number; y: number; w: number; h: number }, space: string, url?: string) => call<void>("inbrowser_show", { ...r, url: url ?? null, space });
export const inBrowserHide = () => call<void>("inbrowser_hide");
export type ChromeProfiles = { active: string; list: { key: string; name: string }[] };
export type ChromeSource = { id: string; browser: string; name: string; cookies: number; passwords: number; extensions: number };
export type ChromeImported = { cookies: number; passwords: number; extensions: number; skipped: string[] };
export const chromeProfileProxy = (key: string) => call<string>("chrome_profile_proxy", { key }, "");
export const chromeProfileSetProxy = (key: string, proxy: string) => call<string>("chrome_profile_set_proxy", { key, proxy });
export type ChromeExtension = { id: string; name: string; version: string; on: boolean; popup?: string | null };
export const chromeExtensionOpen = (space: string, id: string) => call<void>("chrome_extension_open", { space, id });
export const chromeDim = (job = false) => call<void>("chrome_dim", { job }, undefined);
export const chromeCorners = (c: { radius: number; corners: number; border: number; edge: number[]; outside: number[] }) => call<void>("chrome_corners", c, undefined);
export const chromeSnapshot = (job = false) => call<string>("chrome_snapshot", { job }, "");
export const chromeState = () => call<{ ready: boolean }>("chrome_state", {}, { ready: false }).catch(() => ({ ready: false }));
export const chromeProfiles = (space: string) => call<ChromeProfiles>("chrome_profiles", { space });
export const chromeProfileAdd = (space: string, name: string) => call<ChromeProfiles>("chrome_profile_add", { space, name });
export const chromeProfileUse = (space: string, key: string) => call<ChromeProfiles>("chrome_profile_use", { space, key });
export const chromeProfileRename = (space: string, key: string, name: string) => call<ChromeProfiles>("chrome_profile_rename", { space, key, name });
export const chromeProfileRemove = (space: string, key: string) => call<ChromeProfiles>("chrome_profile_remove", { space, key });
export const chromeSources = () => call<ChromeSource[]>("chrome_sources", {}, []);
export const chromeImport = (space: string, source: string, what: { cookies: boolean; passwords: boolean; extensions: boolean }) => call<ChromeImported>("chrome_import", { space, source, ...what });
export const chromeExtensions = () => call<ChromeExtension[]>("chrome_extensions", {}, []);
export const chromeExtensionAdd = (input: string) => call<string>("chrome_extension_add", { input });
export const chromeExtensionSet = (id: string, on: boolean) => call<void>("chrome_extension_set", { id, on });
export const chromeExtensionRemove = (id: string) => call<void>("chrome_extension_remove", { id });
export const browserTabShow = (workerId: string, space: string | undefined, r: { x: number; y: number; w: number; h: number }) =>
  call<boolean>("browser_tab_show", { workerId, space: space ?? null, ...r }, false);
export const browserTabHide = () => call<void>("browser_tab_hide", {}, undefined);
export const browserHold = (workerId: string, space: string | undefined, on: boolean) => call<boolean>("browser_hold", { workerId, space: space ?? null, on }, on);
export const browserTabAlive = (workerId: string, space: string | undefined) => call<boolean>("browser_tab_alive", { workerId, space: space ?? null }, false);
export const inBrowserShare = (space: string, url?: string) => call<void>("inbrowser_share", { url: url ?? null, space });
export const inBrowserGo = (action: "open" | "back" | "forward" | "reload" | "find" | "find-next" | "find-prev" | "find-stop" | "rec-start" | "rec-stop", space: string, url?: string) => call<void>("inbrowser_go", { action, url: url ?? null, space });
export const chromeSiteLogins = (space: string, url: string) => call<string[]>("chrome_site_logins", { space, url }, []);
export const chromeLoginFill = (space: string, url: string, username: string) => call<void>("chrome_login_fill", { space, url, username });
export const chromeLoginAnswer = (space: string, answer: "save" | "skip" | "never") => call<string>("chrome_login_answer", { space, answer }, "");
export const onInBrowserLogin = (f: (p: { space: string; host: string; username: string; update: boolean }) => void): Promise<UnlistenFn> =>
  inTauri ? listen<{ space: string; host: string; username: string; update: boolean }>("inbrowser-login", (e) => f(e.payload)) : Promise.resolve(() => {});
export const onInBrowserFind = (f: (space: string) => void): Promise<UnlistenFn> =>
  inTauri ? listen<string>("inbrowser-find", (e) => f(e.payload)) : Promise.resolve(() => {});
export const onInBrowserRec = (f: (p: { space: string; step: string }) => void): Promise<UnlistenFn> =>
  inTauri ? listen<{ space: string; step: string }>("inbrowser-rec", (e) => f(e.payload)) : Promise.resolve(() => {});
export const onInBrowserFound = (f: (p: { space: string; count: number; active: number }) => void): Promise<UnlistenFn> =>
  inTauri ? listen<{ space: string; count: number; active: number }>("inbrowser-found", (e) => f(e.payload)) : Promise.resolve(() => {});
export const onInBrowserPage = (f: (p: { url: string; loading: boolean; space: string }) => void): Promise<UnlistenFn> =>
  inTauri ? listen<{ url: string; loading: boolean; space: string }>("inbrowser-page", (e) => f(e.payload)) : Promise.resolve(() => {});

export const hideCapture = () => call<void>("hide_capture");
export const submitCapture = (text: string, space: string) => call<void>("submit_capture", { text, space });
export const setFocusGuard = (on: boolean) => call<void>("focus_guard", { on });
export const setTrayCount = (running: number, waiting: number) => call<void>("set_tray_count", { running, waiting });

export interface PetConfig {
  on: boolean;
  ids: string[];
  size: number;
  names?: Record<string, string>;
  sizes?: Record<string, number>;
  v?: number;
  hands?: boolean;
  talk?: boolean;
}
export type PetCallEvent =
  | { kind: "call"; phase: "offline" | "starting" | "connecting" | "ready" | "hearing" | "thinking" | "speaking" | "failed"; ready?: boolean; heard?: string; said?: string; awake?: boolean; step?: string; error?: string }
  | { kind: "confirm"; id: string; title?: string; message?: string; closed?: boolean }
  | { kind: "turn"; id: string; text: string; recent: string[][] };
export const petCall = (args: { action: "start" | "configure" | "stop" | "status" | "reply" | "say" | "wake"; options?: LabOptions; style?: string; memory?: string; name?: string; id?: string; approved?: boolean; said?: string; question?: string }) =>
  inTauri ? call<PetCallEvent>("pet_call", args) : import("../state/fixtureLab").then((m) => m.fixturePetCall(args.action));
export interface PetHand {
  x?: number;
  y?: number;
  ms?: number;
  press?: boolean;
  kind?: string;
  done?: boolean;
}
export type PetWord =
  | { kind: "done" | "waiting" | "failed"; taskId: string; title: string; at: number; ask?: { decisionId: string; question: string; options: { id: string; label: string; primary?: boolean }[] } }
  | { kind: "clear"; taskId: string }
  | { kind: "busy"; n: number };
export const petList = () => call<{ id: string; dir: string; json: string }[]>("pet_list", undefined, []);
export const petDelete = (id: string) => call<void>("pet_delete", { id });
export const petExport = (id: string) => call<string>("pet_export", { id });
export const petImport = (path: string) => call<string>("pet_import", { path });
export const petOpened = () => call<string[]>("pet_opened", undefined, []);
export const petSet = (config: PetConfig) => call<void>("pet_set", { config });
export const petGet = () => call<PetConfig | null>("pet_get", undefined, null);
export const petSay = (word: PetWord) => call<void>("pet_say", { word });
export const petClicked = (word: { taskId?: string; settings?: boolean }) => call<void>("pet_clicked", { word });
export const petTell = (word: { answer?: { decisionId: string; optionId: string }; hide?: boolean; talk?: boolean; mic?: boolean }) => call<void>("pet_tell", { word });
export const petFrame = (x: number, y: number, w: number, h: number) => call<void>("pet_frame", { x, y, w, h });
export const petWindows = () => call<{ id: number; x: number; y: number; w: number; h: number }[]>("pet_windows", undefined, []);
export const applyKeys = (keys: { capture: string | null; quit: string | null; closePane: string | null }, save = true) =>
  call<string[]>("keys_apply", { keys, save }, []);

const drivePath = (path: string) => /^[a-z]:[\\/]/i.test(path);
export const sampleFiles = new Map<string, string>();
export const fileSrc = (path: string) => {
  if (inTauri) return path.startsWith("/") || drivePath(path) ? convertFileSrc(path) : path;
  return [...sampleFiles].find(([end]) => path.endsWith(`/${end}`))?.[1] ?? path;
};
export const pageSrc = (path: string) => {
  if (!inTauri) return path;
  if (drivePath(path)) return convertFileSrc("") + path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
  return path.startsWith("/") ? convertFileSrc("/") + path.slice(1).split("/").map(encodeURIComponent).join("/") : path;
};
export const pdfSrc = (path: string, modified?: number) => `/pdf.html?${new URLSearchParams({ file: fileSrc(path) + (modified === undefined ? "" : `?v=${modified}`) })}`;

export function onEvent<T>(name: string, fn: (payload: T) => void): Promise<UnlistenFn> {
  if (!inTauri) return name.startsWith("pty:") && fakeShell() ? fakeShell()!.then((m) => m.hearShell(name, fn as (p: unknown) => void)) : Promise.resolve(() => {});
  return listen<T>(name, (e) => fn(e.payload));
}
export const savePaste = (bytes: number[], ext: string) => call<string | null>("save_paste", { bytes, ext }, null);
export const clipboardFiles = () => call<string[]>("clipboard_files", undefined, []);
export interface ArtifactFile {
  path: string;
  name: string;
  size: number;
  modified: number;
}
export const artifactsList = (workerId: string) => call<ArtifactFile[]>("artifacts_list", { workerId }, []);
export const reverseTrace = (workerId: string, from: number): Promise<{ text: string; end: number }> =>
  inTauri ? invoke("reverse_trace", { workerId, from }) : fixtureTrace(workerId, from);
async function fixtureTrace(workerId: string, from: number) {
  if (!import.meta.env.DEV || workerId !== "t_re" || from > 0) return { text: "", end: from };
  const text = (await import("../state/fixture-reverse.jsonl?raw")).default;
  return { text, end: text.length };
}

export interface Device {
  id: string;
  name: string;
  platform: "ios" | "android";
  kind: "simulator" | "emulator" | "phone";
  runtime: string;
  booted: boolean;
  serial?: string | null;
  lastUsed?: number | null;
}
export const devicesList = () =>
  call<Device[]>("devices_list", undefined, [
    { id: "A1B2", name: "iPhone 17 Pro", platform: "ios", kind: "simulator", runtime: "iOS 26.3", booted: true, lastUsed: Date.now() - 60_000 },
    { id: "C3D4", name: "pay-test", platform: "ios", kind: "simulator", runtime: "iOS 26.3", booted: false, lastUsed: Date.now() - 86_400_000 },
    { id: "Pixel_9", name: "Pixel 9", platform: "android", kind: "emulator", runtime: "Android 에뮬레이터", booted: true, serial: "emulator-5554" },
    { id: "pixel_test", name: "pixel test", platform: "android", kind: "emulator", runtime: "Android 에뮬레이터", booted: false },
  ]);
export interface AndroidSdk {
  sdk: string;
  adb: boolean;
  emulator: boolean;
  avd: boolean;
  busy?: "adb" | "emulator" | null;
  percent: number;
  error?: string | null;
  size: number;
  license?: string | null;
  accel?: "windows" | "kvm" | null;
  stateDir?: string | null;
}
export const androidSdkStatus = (full = false) =>
  call<AndroidSdk>("android_sdk_status", { full }, { sdk: "", adb: true, emulator: true, avd: true, percent: 0, size: 0 });
export const androidSdkGet = (what: "adb" | "emulator") => call<void>("android_sdk_get", { what });
export const onAndroidSdk = (f: (s: AndroidSdk) => void): Promise<UnlistenFn> =>
  inTauri ? listen<AndroidSdk>("android-sdk", (e) => f(e.payload)) : Promise.resolve(() => {});
export const jobDevicesRelease = (keep: string[]) => call<string[]>("job_devices_release", { keep }, []);
export const deviceBoot = (d: Device) => call<void>("device_boot", { platform: d.platform, id: d.id });
export const deviceShutdown = (d: Device) => call<void>("device_shutdown", { platform: d.platform, id: d.id, serial: d.serial ?? null });
export const deviceDelete = (d: Device) => call<void>("device_delete", { platform: d.platform, id: d.id });
export const deviceShot = (d: Device) => !inTauri ? import("../state/fixturePhone").then((m) => m.fixtureShot(d.platform)) : call<string>("device_shot", { platform: d.platform, id: d.id, serial: d.serial ?? null }, "");
export type DeviceAction = "tap" | "swipe" | "text" | "home" | "back" | "enter";
export const deviceInput = (d: Device, action: DeviceAction, o: { x?: number; y?: number; x2?: number; y2?: number; text?: string; ms?: number } = {}) =>
  call<void>("device_input", { platform: d.platform, id: d.id, serial: d.serial ?? null, action, x: o.x ?? null, y: o.y ?? null, x2: o.x2 ?? null, y2: o.y2 ?? null, text: o.text ?? null, ms: o.ms ?? null });
export const deviceStream = (d: Device, o: { max: number; fps: number }, onFrame: (frame: ArrayBuffer) => void): Promise<number | null> => {
  if (!inTauri) return Promise.resolve(null);
  const ch = new Channel<ArrayBuffer>();
  ch.onmessage = (m) => onFrame(m instanceof ArrayBuffer ? m : new Uint8Array(m as unknown as number[]).buffer);
  return invoke<number>("device_stream", { platform: d.platform, id: d.id, serial: d.serial ?? null, max: Math.round(o.max), fps: Math.round(o.fps), onFrame: ch });
};
export const deviceStreamStop = (token: number) => call<void>("device_stream_stop", { token });
export const deviceStreamPoke = (token: number) => call<void>("device_stream_poke", { token });
export const deviceInputWarm = (d: Device) => call<void>("device_input_warm", { id: d.id });
export const deviceTouch = (d: Device, phase: "down" | "move" | "up", x: number, y: number) => call<void>("device_touch", { id: d.id, phase, x, y });
export const deviceRelease = (d: Device) => call<void>("device_release", { id: d.id });
export const deviceKey = (d: Device, k: { key: string; code: string; shift: boolean }) =>
  call<void>("device_key", { platform: d.platform, id: d.id, serial: d.serial ?? null, key: k.key, code: k.code, shift: k.shift });
export const deviceKeyboard = (d: Device) => call<boolean>("device_keyboard", { id: d.id }, false);
export const deviceRotate = (d: Device) => call<boolean>("device_rotate", { platform: d.platform, id: d.id, serial: d.serial ?? null }, false);
export const deviceLandscape = (d: Device) => call<boolean>("device_landscape", { id: d.id }, false);
export const deviceScreenshot = (d: Device, space = "") => call<string>("device_screenshot", { platform: d.platform, id: d.id, serial: d.serial ?? null, name: `${space ? `${space} ` : ""}${d.name}` }, "");
export const deviceRecord = (d: Device, space = "") => call<string>("device_record", { platform: d.platform, id: d.id, serial: d.serial ?? null, name: `${space ? `${space} ` : ""}${d.name}` }, "");
export const deviceRecording = () => call<string[]>("device_recording", undefined, []);
export const ensureDir = (path: string) => call<string>("ensure_dir", { path }, path);
export const spaceLogs = (space: string, ids: string[]) => call<string>("space_logs", { space, ids }, "");
export const memorySources = (folder: string) => call<{ path: string; text: string }[]>("memory_sources", { folder }, []);
export const memoryMirror = (files: { path: string; text: string; once?: boolean }[], space?: string) => call<string>("memory_mirror", { files, space: space ?? null }, "");
export const memoryFolder = () => call<string>("memory_folder", undefined, "");
export const memoryGitCommit = (msg: string, snapshot: string) => call<string | null>("memory_git_commit", { msg, snapshot }, null);
export const memoryGitLog = (limit = 60) => call<{ sha: string; at: number; msg: string }[]>("memory_git_log", { limit }, []);
export const memoryGitShow = (sha: string) => call<string>("memory_git_show", { sha }, "");
export const pathsExist = (paths: string[]) => call<boolean[]>("paths_exist", { paths }, paths.map(() => true));

export const embedTexts = (texts: string[], query = false) => call<number[][]>("embed_texts", { texts, query }, []);
export const bridgeReply = (id: number, value: string) => call<void>("bridge_reply", { id, value });
export const bridgeEnv = () => call<Env>("bridge_env", undefined, []);

export interface ComponentStatus {
  name: "engine" | "chrome" | "binary-analysis" | string;
  version: string;
  state: "queued" | "copying" | "downloading" | "ready" | "failed" | "absent";
  percent: number;
  size: number;
  error: string | null;
}
export const componentsStatus = (): Promise<ComponentStatus[]> =>
  inTauri ? call<ComponentStatus[]>("components_status", undefined, []) : import("../state/fixtureLab").then((m) => m.fixtureParts());
export const onComponents = (f: (list: ComponentStatus[]) => void): Promise<UnlistenFn> =>
  inTauri ? listen<ComponentStatus[]>("components:status", (e) => f(e.payload)) : Promise.resolve(() => {});
export const componentsInstall = (names: string[]) => call<ComponentStatus[]>("components_install", { names }, []);
export const componentsWait = (name: string) => call<ComponentStatus["state"]>("components_wait", { name }, "ready");
let componentGate: (name: string) => Promise<unknown> = componentsWait;
export const setComponentGate = (gate: (name: string) => Promise<unknown>) => void (componentGate = gate);

export const checkForUpdate = () => call<{ version: string; notes?: string } | null>("update_check", {}, null);
export const prepareUpdate = () => call<boolean>("update_prepare", {}, false);
export const installUpdate = () => call<void>("update_install");
export const onUpdateProgress = (f: (p: { version: string; percent: number }) => void): Promise<UnlistenFn> =>
  inTauri ? listen<{ version: string; percent: number }>("update:progress", (e) => f(e.payload)) : Promise.resolve(() => {});
export const copyImage = (bytes: number[]) => call<void>("copy_image", { bytes });
export const saveDownload = (bytes: number[], name: string) => call<string>("save_download", { bytes, name }, `~/Downloads/${name}`);
export interface DiscordMessage {
  id: string;
  voice?: { joined: boolean; canJoin: boolean; same: boolean; mentioned: boolean; owner?: boolean; humans?: number; bots?: number; unknown?: number } | null;
  channel: string;
  guild?: string | null;
  author: { id: string; name: string; bot: boolean; user?: string };
  content: string;
  mentions: string[];
  reply_to?: string | null;
  reply_msg?: string | null;
  quoted?: { id: string; who: string; name: string; text: string; files: string[] };
  files: string[];
  at: string;
  app?: string;
  interaction?: string;
}
export interface DiscordInteraction {
  id: string;
  kind: "component" | "command" | "modal";
  channel: string;
  guild?: string | null;
  user: { id: string; name: string; bot: boolean };
  message?: string;
  custom_id?: string;
  values?: string[];
  fields?: Record<string, string | string[]>;
  command?: string;
  options?: { name: string; value?: unknown; options?: unknown[] }[];
}
export type DiscordEvent =
  | { kind: "ready"; id: string; name: string }
  | { kind: "resumed" }
  | { kind: "reconnecting"; in: number }
  | { kind: "stopped"; why: string }
  | { kind: "message"; message: DiscordMessage }
  | { kind: "typing"; channel: string; user: string }
  | { kind: "interaction"; interaction: DiscordInteraction };
export interface ChatRoute {
  send: (channel: string, text: string, replyTo?: string, pings?: string[]) => Promise<string[]>;
  sendFile: (channel: string, path: string, text?: string) => Promise<string[]>;
  sendFiles: (channel: string, paths: string[], text?: string) => Promise<string[]>;
  react: (channel: string, message: string, emoji: string) => Promise<void>;
  unreact: (channel: string, message: string, emoji: string) => Promise<void>;
  remove: (channel: string, message: string) => Promise<void>;
  typing: (channel: string) => Promise<void>;
  history: (channel: string, before?: string, limit?: number) => Promise<DiscordMessage[]>;
  api: (method: string, path: string, body?: unknown, files?: string[]) => Promise<any>;
  reply: (id: string, body: unknown, followUp?: boolean) => Promise<any>;
  saveFile: (url: string) => Promise<string>;
  servers: () => Promise<{ id: string; name: string }[]>;
  channels: (guild: string) => Promise<DiscordChannel[]>;
  channelCreate: (guild: string, name: string, o: { kind?: "text" | "category"; category?: string; topic?: string; only?: string[] }) => Promise<DiscordChannel>;
  channelDelete: (channel: string) => Promise<void>;
  search?: (guild: string, q: ChatSearch) => Promise<{ total: number; messages: DiscordMessage[] }>;
}
export type ChatSearch = { from?: string; text?: string; channel?: string; offset?: number };
const chatRoutes = new Map<string, ChatRoute>();
let ownerDmRoute: ((to?: string) => string | undefined) | undefined;
export const setChatRoute = (prefix: string, r: ChatRoute | undefined) => void (r ? chatRoutes.set(prefix, r) : chatRoutes.delete(prefix));
export const setOwnerDmRoute = (fn: ((to?: string) => string | undefined) | undefined) => void (ownerDmRoute = fn);
export const chatPrefix = (id?: string | null) => /^([a-z]{2}):/.exec(id ?? "")?.[1];
const routeOf = (id?: string | null) => {
  const p = chatPrefix(id);
  return p ? chatRoutes.get(p) : undefined;
};
const noRoute = (id: string) => Promise.reject(new Error(`${id}: 그 메신저는 지금 꺼져 있어요`));
const routed = (id: string): ChatRoute | undefined => (chatPrefix(id) ? (routeOf(id) ?? ({ api: () => noRoute(id), send: () => noRoute(id) } as unknown as ChatRoute)) : undefined);
const pathChannel = (path: string) => /^\/channels\/([^/?]+)/.exec(path)?.[1];
const fileRoutes: [RegExp, string][] = [[/^tg-file:/, "tg"], [/^https:\/\/files\.slack\.com\//, "sl"], [/^im-file:/, "im"]];
const modalStore = new Map<string, unknown>();
export const modalFor = (customId: string) => modalStore.get(customId);
export const labSpeak = (id: string, uid: string, room: string, reply: string, origin: string) => call<boolean | null>("lab_speak", { id, uid, room, reply, origin });
export type LabOptions = { images: boolean; camera: boolean; computer: boolean; profile?: { account: string; model: string } };
export const discordStart = (live?: boolean, options?: LabOptions) => call<void>("discord_start", { live, options });
export const discordStop = () => call<void>("discord_stop", undefined, undefined);
const discordCall = <T>(cmd: string, args?: Record<string, unknown>, fallback?: T): Promise<T> =>
  state.settings.agent?.messengers?.discord === false ? noRoute("discord") : call<T>(cmd, args, fallback);
export const discordSend = (channel: string, text: string, replyTo?: string, pings?: string[]) =>
  routed(channel)?.send(channel, text, replyTo, pings) ?? discordCall<string[]>("discord_send", { channel, text, replyTo, pings });
export const discordSendFile = (channel: string, path: string, text?: string) => routed(channel)?.sendFile(channel, path, text) ?? discordCall<string[]>("discord_send_file", { channel, path, text });
export const discordSendFiles = async (channel: string, paths: string[], text = "", pings: string[] = []): Promise<string[]> => {
  const r = routed(channel);
  if (r) return r.sendFiles(channel, paths, text);
  const before = text.length > 2000 ? await discordSend(channel, text, undefined, pings) : [];
  const m = await discordApi("POST", `/channels/${channel}/messages`, { content: before.length ? "" : text, allowed_mentions: { parse: [], ...(pings.length ? { users: pings } : {}) } }, paths.slice(0, 10));
  return [...before, ...(m?.id ? [String(m.id)] : [])];
};
export const discordOwner = () => discordCall<string | null>("discord_owner", undefined, null);
export const discordReact = (channel: string, message: string, emoji: string) => routed(channel)?.react(channel, message, emoji) ?? discordCall<void>("discord_react", { channel, message, emoji });
export const discordSaveFile = (url: string) => {
  const hit = fileRoutes.find(([re]) => re.test(url));
  const r = hit ? chatRoutes.get(hit[1]) : undefined;
  return hit ? (r ? r.saveFile(url) : noRoute(url)) : discordCall<string>("discord_save_file", { url });
};
export const discordUnreact = (channel: string, message: string, emoji: string) => routed(channel)?.unreact(channel, message, emoji) ?? discordCall<void>("discord_unreact", { channel, message, emoji });
export const discordDelete = (channel: string, message: string) => routed(channel)?.remove(channel, message) ?? discordCall<void>("discord_delete", { channel, message });
export const discordTyping = (channel: string) => routed(channel)?.typing(channel) ?? discordCall<void>("discord_typing", { channel }, undefined);
export const discordHistory = (channel: string, before?: string, limit?: number) => routed(channel)?.history(channel, before, limit) ?? discordCall<DiscordMessage[]>("discord_history", { channel, before, limit }, []);
export const discordTokenSet = (token: string) => call<void>("discord_token_set", { token });
export const discordTokenFromSecret = (name: string) => call<void>("discord_token_from_secret", { name });
export type DiscordChannel = { id: string; name: string; kind: string; category?: string | null; topic?: string | null; position?: number };
export const discordGuilds = async () => {
  const own = chatRoutes.size ? await discordCall<{ id: string; name: string }[]>("discord_guilds").catch(() => []) : await discordCall<{ id: string; name: string }[]>("discord_guilds");
  const far = await Promise.all([...chatRoutes.values()].map((r) => r.servers().catch(() => [])));
  return [...(own ?? []), ...far.flat()];
};
export const chatSearch = (guild: string, q: ChatSearch) => {
  const r = routed(guild);
  if (!r) return undefined;
  return r.search ? r.search(guild, q) : Promise.reject(new Error("이 메신저에서는 검색할 수 없어요. read로 채널을 읽어 주세요"));
};
export const discordChannels = (guild: string) => routed(guild)?.channels(guild) ?? discordCall<DiscordChannel[]>("discord_channels", { guild });
export const discordChannelCreate = (guild: string, name: string, o: { kind?: "text" | "category"; category?: string; topic?: string; only?: string[] } = {}) =>
  routed(guild)?.channelCreate(guild, name, o) ?? discordCall<DiscordChannel>("discord_channel_create", { guild, name, kind: o.kind, category: o.category, topic: o.topic, only: o.only });
export const discordChannelDelete = (channel: string) => routed(channel)?.channelDelete(channel) ?? discordCall<void>("discord_channel_delete", { channel });
export const discordApi = (method: string, path: string, body?: unknown, files?: string[]) => {
  if (path === "/users/@me/channels" && method.toUpperCase() === "POST") {
    const to = (body as { recipient_id?: string } | undefined)?.recipient_id;
    const dm = ownerDmRoute?.(to);
    if (dm) return Promise.resolve({ id: dm });
    const r = to ? routed(to) : undefined;
    if (r) return r.api(method, path, body, files);
  }
  const c = pathChannel(path);
  const r = c ? routed(decodeURIComponent(c)) : undefined;
  return r ? r.api(method, path, body, files) : discordCall<any>("discord_api", { method, path, body, files });
};
export const discordInteractionReply = (id: string, body: unknown, followUp?: boolean) => routed(id)?.reply(id, body, followUp) ?? discordCall<any>("discord_interaction_reply", { id, body, followUp });
export const discordModalSet = (customId: string, modal: unknown) => {
  if (modal) modalStore.set(customId, modal);
  else modalStore.delete(customId);
  if (modalStore.size > 500) modalStore.delete(modalStore.keys().next().value!);
  return call<void>("discord_modal_set", { customId, modal }, undefined);
};
export const discordTokenHas = () => call<boolean>("discord_token_has", undefined, false);
export const telegramStart = () => call<void>("telegram_start");
export const telegramStop = () => call<void>("telegram_stop", undefined, undefined);
export const telegramApi = (method: string, body?: unknown) => call<any>("telegram_api", { method, body });
export const telegramSendFile = (chat: string, path: string, o: { caption?: string; entities?: unknown[]; thread?: number; replyTo?: number } = {}) =>
  call<any>("telegram_send_file", { chat, path, caption: o.caption, entities: o.entities, thread: o.thread, replyTo: o.replyTo });
export const telegramSendAlbum = (chat: string, paths: string[], o: { caption?: string; entities?: unknown[]; thread?: number; replyTo?: number } = {}) => call<{ message_id?: number }[]>("telegram_send_album", { chat, paths, caption: o.caption, entities: o.entities, thread: o.thread, replyTo: o.replyTo });
export const telegramSaveFile = (file: string, name?: string) => call<string>("telegram_save_file", { file, name });
export const telegramTokenSet = (token: string) => call<void>("telegram_token_set", { token });
export const telegramTokenHas = () => call<boolean>("telegram_token_has", undefined, false);

export const slackStart = () => call<void>("slack_start");
export const slackStop = () => call<void>("slack_stop", undefined, undefined);
export const slackApi = (method: string, body?: unknown) => call<any>("slack_api", { method, body });
export const slackSendFile = (channel: string, path: string, o: { text?: string; thread?: string } = {}) => call<any>("slack_send_file", { channel, path, text: o.text, thread: o.thread });
export const slackSaveFile = (url: string, name?: string) => call<string>("slack_save_file", { url, name });
export const slackTokenSet = (which: "bot" | "app", token: string) => call<void>("slack_token_set", { which, token });
export const slackTokenHas = () => call<{ bot: boolean; app: boolean }>("slack_token_has", undefined, { bot: false, app: false });

export type IMessageRow = { row: number; guid: string; chat: string; ident?: string | null; title?: string | null; group: boolean; handle?: string | null; mine: boolean; text: string; files: string[]; at: number; reaction: boolean; reply?: string | null };
export const imessageStart = () => call<void>("imessage_start");
export const imessageStop = () => call<void>("imessage_stop", undefined, undefined);
export const imessageSend = (chat: string, text: string) => call<void>("imessage_send", { chat, text });
export const imessageSendFile = (chat: string, path: string) => call<void>("imessage_send_file", { chat, path });
export const imessageHistory = (chat: string, before?: number, limit?: number) => call<IMessageRow[]>("imessage_history", { chat, before, limit }, []);
export const imessageChats = () => call<{ chat: string; ident?: string | null; title?: string | null; group: boolean }[]>("imessage_chats", undefined, []);
export const imessageSaveFile = (path: string) => call<string>("imessage_save_file", { path });

export interface SavedSecrets {
  global: string[];
  projects: Record<string, string[]>;
}
export const secretList = () => call<SavedSecrets>("secret_list", undefined, { global: [], projects: {} });
export const secretSet = (o: { name: string; value: string; project?: string; folder?: string; writeDotenv?: boolean; addIgnore?: boolean }) =>
  call<SavedSecrets>("secret_set", o, { global: [], projects: {} });
export const secretDelete = (o: { name: string; project?: string; folder?: string }) => call<SavedSecrets>("secret_delete", o, { global: [], projects: {} });
export const secretSync = (projects: [string, string][]) =>
  call<{ saved: SavedSecrets; added: string[] }>("secret_sync", { projects }, { saved: { global: [], projects: {} }, added: [] });
export interface SecretGroup {
  names: string[];
  places: { project?: string | null; item: string }[];
}
export const secretOverview = () => call<SecretGroup[]>("secret_overview", undefined, []);
export const ghWatch = (cwd: string, event: string, search: string, env: Env = []) => call<string>("gh_watch", { cwd, event, search, env }, "[]");

export interface FarStat { size: number; modified: number; dir: boolean; sensitive?: boolean }
export const farStat = (path: string) => demoDrawing(path)?.then((m) => m.drawingStat(path)) ?? call<FarStat | null>("far_stat", { path }, null);
export const farPiece = (path: string, offset: number, len: number) =>
  call<{ data: string; size: number; modified: number }>("far_piece", { path, offset, len }, { data: "", size: 0, modified: 0 });
export const farReal = (paths: string[]) => call<(string | null)[]>("far_real", { paths }, paths);
export const farPut = (kind: "cache" | "attachment" | "upload" | "site" | "move", name: string, offset: number, data: string) =>
  call<string>("far_put", { kind, name, offset, data }, `/tmp/ondra/${kind}/${name}`);
export const farCached = (name: string) => call<string | null>("far_cached", { name }, null);
export const spaceMovesIn = (transfer: string, items: { kind: string; from: string; to: string }[]) => call<boolean[]>("space_moves_in", { transfer, items }, items.map(() => true));
export const spaceMoveClear = (transfer: string) => call<void>("space_move_clear", { transfer }, undefined);

export interface OfficialLogo {
  light: string;
  dark?: string | null;
  tone?: "dark" | "light" | null;
  source: string;
}
export const logoFetch = (name: string) => call<OfficialLogo | null>("logo_fetch", { name }, null);
export interface LinkCardInfo {
  title?: string | null;
  description?: string | null;
  site?: string | null;
  icon?: string | null;
}
export const linkCard = (url: string) => call<LinkCardInfo | null>("link_card", { url }, null);
