import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type HookEvent = "before_tool" | "after_tool" | "prompt" | "start" | "stop";
interface Hook {
  id: string;
  event: HookEvent;
  matcher?: string;
  command: string;
  enabled?: boolean;
  space?: string;
}

interface Guard {
  name: string;
  dir: string;
  rule: string;
  run: string;
  tool: string;
  project?: string;
  space?: string;
}

const TIMEOUT_MS = 60_000;
const GUARD_MS = 10_000;
export const GUARD_BLOCKS = 2;
const MAX_OUT = 8_000;

let cache: { mtime: number; hooks: Hook[] } = { mtime: -1, hooks: [] };
function hooks(): Hook[] {
  const file = process.env.ONDRA_HOOKS_FILE;
  if (!file) return [];
  try {
    const mtime = statSync(file).mtimeMs;
    if (mtime !== cache.mtime) {
      const list = JSON.parse(readFileSync(file, "utf8"));
      cache = { mtime, hooks: Array.isArray(list) ? list : [] };
    }
  } catch {
    cache = { mtime: -1, hooks: [] };
  }
  const space = process.env.ONDRA_SPACE_KEY ?? "";
  return cache.hooks.filter((h) => h && h.enabled !== false && typeof h.command === "string" && h.command.trim() && (!h.space || h.space === space));
}

const checksRoot = () => {
  const file = process.env.ONDRA_HOOKS_FILE;
  return file ? join(dirname(file), "checks") : "";
};

export function guardsIn(root: string, space = ""): Guard[] {
  if (!root || !existsSync(root)) return [];
  const out: Guard[] = [];
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    try {
      const j = JSON.parse(readFileSync(join(dir, "check.json"), "utf8"));
      if (!j.guard || j.on !== true || typeof j.run !== "string" || !j.run.trim() || typeof j.rule !== "string") continue;
      if (j.space && space && j.space !== space) continue;
      out.push({ name, dir, rule: j.rule, run: j.run.split("{dir}").join(dir), tool: String(j.guard.tool || "bash|monitor"), project: typeof j.project === "string" && j.project.trim() ? j.project.trim() : undefined, space: j.space });
    } catch {
      continue;
    }
  }
  return out;
}

const full = (p: string) => p.replace(/^~(?=\/|$)/, homedir()).replace(/\/+$/, "");

export function inProject(project: string | undefined, cwd: string, home: string, input: unknown): boolean {
  if (!project) return true;
  const root = full(project);
  const under = (p: string) => !!p && (full(p) === root || full(p).startsWith(`${root}/`));
  if (under(home) || under(cwd)) return true;
  const text = JSON.stringify(input ?? {});
  const names = [root, root.replace(homedir(), "~"), root.replace(homedir(), "$HOME")];
  return names.some((n) => {
    for (let at = text.indexOf(n); at >= 0; at = text.indexOf(n, at + 1)) if (!/[\w.-]/.test(text[at + n.length] ?? "")) return true;
    return false;
  });
}

const CHANGES = /\b(rm|mv|cp|tee|ln|chmod|truncate|install|rsync|dd)\b|\bsed\b[^|;&]*\s-i|\bperl\b[^|;&]*\s-\w*i|>/;
export function guardTamper(tool: string, input: unknown, root: string): boolean {
  if (!root) return false;
  const text = JSON.stringify(input ?? {});
  const names = [root, root.replace(homedir(), "~"), root.replace(homedir(), "$HOME"), root.replace(/ /g, "\\\\ ")];
  if (!names.some((n) => text.includes(n))) return false;
  if (tool === "edit" || tool === "write") return true;
  return (tool === "bash" || tool === "monitor") && (CHANGES.test(String((input as { command?: string })?.command ?? "").replace(/\d?>&\d|\d?>\s*\/dev\/null/g, "")) || text.includes("check.json"));
}

function registeredCheck(root: string, command: unknown, project: string): boolean {
  if (!project || typeof command !== "string" || !/^\/bin\/bash "\/[\w .@/()-]+\.sh"$/.test(command)) return false;
  let names: string[];
  try { names = readdirSync(root); } catch { return false; }
  for (const name of names) {
    const dir = join(root, name);
    try {
      const check = JSON.parse(readFileSync(join(dir, "check.json"), "utf8"));
      if (!check.guard && check.off !== true && typeof check.rule === "string" && check.rule.trim() &&
          typeof check.project === "string" && full(check.project.trim()) === full(project) &&
          typeof check.run === "string" && check.run.trim().split("{dir}").join(dir) === command) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export const guardSays = (why: string, rule: string) =>
  `${why.trim() || "사용자가 켠 규칙에 걸려서 막았어요."}\n[사용자가 켠 막음] ${rule}\n다른 명령으로 돌아가지 말고 규칙에 맞는 방법으로 계속하세요. 이 경우는 막히면 안 되는 것 같으면, 직접 끄지 말고 무엇이 막혔는지 사용자에게 물어보세요.`;

function matches(h: Pick<Hook, "matcher">, tool?: string): boolean {
  const m = (h.matcher ?? "").trim();
  if (!m || m === "*" || !tool) return true;
  try {
    return new RegExp(`^(?:${m})$`).test(tool);
  } catch {
    return tool.includes(m);
  }
}

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}
function run(command: string, cwd: string, payload: unknown, env: Record<string, string>, signal?: AbortSignal, ms = TIMEOUT_MS): Promise<Ran> {
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    const child = spawn("/bin/sh", ["-c", command], { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], signal });
    const timer = setTimeout(() => child.kill("SIGTERM"), ms);
    child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-MAX_OUT)));
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-MAX_OUT)));
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: 1, stdout, stderr: stderr || String(e.message) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n").slice(0, MAX_OUT) : "";

export default function (pi: any) {
  const main = process.env.ONDRA_MAIN === "1";
  const base = (event: HookEvent, cwd: string, tool?: string) => ({
    payload: { event, cwd, workerId: process.env.APP_WORKER_ID ?? null, space: process.env.ONDRA_SPACE_KEY ?? null, tool: tool ?? null },
    env: { ONDRA_HOOK_EVENT: event, ONDRA_TOOL_NAME: tool ?? "", ONDRA_SPACE: process.env.ONDRA_SPACE_KEY ?? "" },
  });

  pi.on("tool_call", async (event: any, ctx: any) => {
    const root = checksRoot();
    if (process.env.ONDRA_CHECK_JOB !== "1" && guardTamper(event.toolName, event.input, root) &&
        !(event.toolName === "bash" && registeredCheck(root, event.input?.command, process.env.ONDRA_PROJECT_DIR || ctx.cwd))) {
      return { block: true, reason: "사용자가 켠 막음과 검사는 작업이 고치거나 끌 수 없어요. 바꿔야 하면 무엇을 왜 바꿔야 하는지 사용자에게 물어보세요." };
    }
    for (const g of guardsIn(root, process.env.ONDRA_SPACE_KEY ?? "")) {
      if (!matches({ matcher: g.tool }, event.toolName) || !inProject(g.project, ctx.cwd, process.env.ONDRA_PROJECT_DIR ?? "", event.input)) continue;
      const b = base("before_tool", ctx.cwd, event.toolName);
      const r = await run(g.run, ctx.cwd, { ...b.payload, input: event.input ?? {} }, b.env, ctx.signal, GUARD_MS);
      if (r.code === GUARD_BLOCKS) return { block: true, reason: guardSays(r.stderr || r.stdout, g.rule) };
    }
    if (main) return undefined;
    const list = hooks().filter((h) => h.event === "before_tool" && matches(h, event.toolName));
    for (const h of list) {
      const b = base("before_tool", ctx.cwd, event.toolName);
      const r = await run(h.command, ctx.cwd, { ...b.payload, input: event.input ?? {} }, b.env, ctx.signal);
      if (r.code !== 0) return { block: true, reason: r.stderr || r.stdout || `훅이 막았어요 (${h.command.slice(0, 80)})` };
    }
    return undefined;
  });

  if (main) return;

  pi.on("tool_result", async (event: any, ctx: any) => {
    const list = hooks().filter((h) => h.event === "after_tool" && matches(h, event.toolName));
    const notes: string[] = [];
    for (const h of list) {
      const b = base("after_tool", ctx.cwd, event.toolName);
      const r = await run(h.command, ctx.cwd, { ...b.payload, input: event.input ?? {}, isError: !!event.isError, output: textOf(event.content) }, b.env, ctx.signal);
      if (r.code !== 0 && (r.stderr || r.stdout)) notes.push(r.stderr || r.stdout);
    }
    if (!notes.length) return undefined;
    return { content: [...(event.content ?? []), { type: "text", text: `[hook]\n${notes.join("\n")}` }] };
  });

  pi.on("input", async (event: any, ctx: any) => {
    if (event.source === "extension") return { action: "continue" };
    const list = hooks().filter((h) => h.event === "prompt");
    const added: string[] = [];
    for (const h of list) {
      const b = base("prompt", ctx.cwd);
      const r = await run(h.command, ctx.cwd, { ...b.payload, prompt: event.text ?? "" }, b.env);
      if (r.code === 0 && r.stdout) added.push(r.stdout);
    }
    if (!added.length) return { action: "continue" };
    return { action: "transform", text: `${event.text ?? ""}\n\n${added.join("\n\n")}`, images: event.images };
  });

  pi.on("session_start", async (_event: any, ctx: any) => {
    for (const h of hooks().filter((x) => x.event === "start")) {
      const b = base("start", ctx.cwd);
      void run(h.command, ctx.cwd, b.payload, b.env);
    }
  });

  pi.on("agent_settled", async (event: any, ctx: any) => {
    for (const h of hooks().filter((x) => x.event === "stop")) {
      const b = base("stop", ctx.cwd);
      void run(h.command, ctx.cwd, { ...b.payload, aborted: !!event?.aborted }, b.env);
    }
  });
}
