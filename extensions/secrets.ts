import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MIN_LEN = 6;
const SECRET_KEY = /(KEY|SECRET|TOKEN|PASSW|PWD|PRIVATE|AUTH|CREDENTIAL|SESSION|COOKIE|DSN|SIGNING|WEBHOOK)/i;

export type Secret = { name: string; value: string };

export function variants(value: string): string[] {
  if (value.length < MIN_LEN) return [];
  const b = Buffer.from(value, "utf8");
  const out = new Set([value, b.toString("base64"), b.toString("base64").replace(/=+$/, ""), b.toString("base64url"), encodeURIComponent(value), b.toString("hex")]);
  return [...out].filter((v) => v.length >= MIN_LEN);
}

export function redact(text: string, secrets: Secret[]): { text: string; hits: string[] } {
  const pairs = secrets.flatMap((s) => variants(s.value).map((v) => ({ v, name: s.name }))).sort((a, b) => b.v.length - a.v.length);
  const hits = new Set<string>();
  let out = text;
  for (const { v, name } of pairs) {
    if (!out.includes(v)) continue;
    out = out.split(v).join(`[secret:${name}]`);
    hits.add(name);
  }
  return { text: out, hits: [...hits] };
}

export function dotenvSecrets(text: string, file: string): Secret[] {
  const out: Secret[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    const q = value[0];
    if ((q === '"' || q === "'") && value.endsWith(q) && value.length >= 2) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    if (value.length < MIN_LEN || !SECRET_KEY.test(m[1])) continue;
    out.push({ name: `${file}:${m[1]}`, value });
  }
  return out;
}

const JSON_SECRET_KEY = /(KEY|SECRET|TOKEN|PASSW|PRIVATE|CREDENTIAL|ACCOUNT_ID)/i;

export function jsonSecrets(text: string, file: string): Secret[] {
  const out: Secret[] = [];
  const walk = (v: unknown, key: string) => {
    if (typeof v === "string") {
      if (v.length >= MIN_LEN && JSON_SECRET_KEY.test(key)) out.push({ name: `${file}:${key}`, value: v });
    } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  try {
    walk(JSON.parse(text), "");
  } catch {
  }
  return out;
}

export function codexAuthPaths(env: NodeJS.ProcessEnv): string[] {
  const home = join(env.HOME || homedir(), ".codex", "auth.json");
  const custom = env.CODEX_HOME ? join(env.CODEX_HOME, "auth.json") : home;
  return [...new Set([home, custom])];
}

export function envSecrets(env: NodeJS.ProcessEnv): Secret[] {
  const names = (env.ONDRA_SECRET_NAMES ?? "").split(",").map((n) => n.trim()).filter(Boolean);
  return names.flatMap((name) => {
    const value = env[name];
    return value && value.length >= MIN_LEN ? [{ name, value }] : [];
  });
}

export function maskSecrets(env: NodeJS.ProcessEnv): Secret[] {
  return (env.ONDRA_SECRET_MASKS ?? "").split(",").flatMap((pair) => {
    const [variable, label] = pair.split("=");
    const value = variable ? env[variable.trim()] : undefined;
    return value && label && value.length >= MIN_LEN ? [{ name: label.trim(), value }] : [];
  });
}

export function namesUsed(command: string, names: string[]): string[] {
  return names.filter((n) => new RegExp(`\\$\\{?${n}(?![A-Za-z0-9_])`).test(command));
}

export function secretDirs(env: NodeJS.ProcessEnv): Map<string, string> {
  return new Map(
    (env.ONDRA_SECRET_DIRS ?? "")
      .split(",")
      .map((p) => p.split("=").map((x) => x.trim()))
      .filter((p): p is [string, string] => !!p[0] && !!p[1]),
  );
}

export function promptNote(names: string[], dirs: Map<string, string> = new Map()): string {
  const list = names.map((n) => (dirs.get(n) ? `\`${n}\` (${dirs.get(n)}/.env)` : `\`${n}\``)).join(", ");
  return [
    "## Secrets",
    `These secrets are set as environment variables in your shell: ${list}.`,
    "Use them by name in commands (`$NAME`, or `process.env.NAME` in code you run); never ask the user for their values and never write a value into a file, a commit, memory or a message.",
    "Any value that shows up in a tool result is replaced by [secret:NAME]: that is expected, not an error, and the real value was still used.",
    "What each one is for is kept in memory: `memory_search` its name before picking one. When you learn what a secret is for (the service, the command or script that uses it, test or live, what breaks without it), save that with `memory_save` (about: [\"시크릿\"], `replaces` the piece the search found): the name and its use, never the value.",
    "A secret the work needs but isn't set: ask for it with an ask block that has a `secret` field (`id` = its name), or ask the user to add it in Settings › 시크릿 (never to paste it into the chat). Read the `secrets` skill for details.",
  ].join("\n");
}

const ENV_FILE = /^\.env(\..+)?$/;
const EXAMPLE = /(example|sample|template|dist|defaults)$/i;
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "build", "out", "vendor", "venv", "__pycache__", "Pods", "DerivedData", "coverage", "bower_components", "jspm_packages", "site-packages"]);
const MAX_DEPTH = 6;
const MAX_DIRS = 4000;

export function envFilesUnder(root: string): string[] {
  const base = resolve(root);
  const recursive = base !== resolve(homedir()) && base !== dirname(base);
  const out: string[] = [];
  const queue: [string, number][] = [["", 0]];
  let seen = 0;
  while (queue.length) {
    const [rel, depth] = queue.pop()!;
    let entries: import("node:fs").Dirent[] = [];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isFile() && ENV_FILE.test(e.name) && !EXAMPLE.test(e.name)) out.push(path);
      else if (recursive && e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && depth + 1 < MAX_DEPTH && seen < MAX_DIRS) {
        seen++;
        queue.push([path, depth + 1]);
      }
    }
  }
  return out.sort();
}

export function secretSource(env: NodeJS.ProcessEnv = process.env): (cwd: string) => Secret[] {
  const own = [...envSecrets(env), ...maskSecrets(env)];

  let cache = { key: "", secrets: [] as Secret[] };
  let walked = { cwd: "", at: 0, files: [] as string[] };
  const folderSecrets = (cwd: string): Secret[] => {
    if (walked.cwd !== cwd || Date.now() - walked.at > 15_000) walked = { cwd, at: Date.now(), files: envFilesUnder(cwd) };
    const files = walked.files;
    const stamps = files.map((f) => {
      try {
        return `${f}@${statSync(join(cwd, f)).mtimeMs}`;
      } catch {
        return f;
      }
    });
    const key = `${cwd}|${stamps.join(",")}`;
    if (key === cache.key) return cache.secrets;
    const secrets = files.flatMap((f) => {
      try {
        return dotenvSecrets(readFileSync(join(cwd, f), "utf8"), f);
      } catch {
        return [];
      }
    });
    cache = { key, secrets };
    return secrets;
  };

  const codex = new Map(codexAuthPaths(env).map((p) => [p, { stamp: -1, secrets: [] as Secret[] }]));
  const codexSecrets = (): Secret[] =>
    [...codex].flatMap(([path, seen]) => {
      let stamp = 0;
      try {
        stamp = statSync(path).mtimeMs;
      } catch {
      }
      if (stamp === seen.stamp) return seen.secrets;
      let secrets: Secret[] = [];
      try {
        if (stamp) secrets = jsonSecrets(readFileSync(path, "utf8"), "codex/auth.json");
      } catch {
      }
      codex.set(path, { stamp, secrets });
      return secrets;
    });

  return (cwd) => [...own, ...codexSecrets(), ...folderSecrets(cwd)];
}

export function auditSecrets(entry: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env) {
  const audit = (env.ONDRA_DATA_DIR ?? "").replace(/\/$/, "");
  if (!audit) return;
  try {
    if (!existsSync(audit)) mkdirSync(audit, { recursive: true });
    const job = env.ONDRA_TASK_ID ?? env.ONDRA_JOB_ID ?? "";
    appendFileSync(join(audit, "secrets-audit.jsonl"), `${JSON.stringify({ t: new Date().toISOString(), job, ...entry })}\n`);
  } catch {
  }
}

export function takeSecrets(args: string, env: NodeJS.ProcessEnv): void {
  let vars: unknown;
  try {
    vars = JSON.parse(args);
  } catch {
    return;
  }
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) return;
  const v = vars as Record<string, unknown>;
  const names = new Set(String(v.ONDRA_SECRET_NAMES ?? "").split(",").filter(Boolean));
  for (const [k, x] of Object.entries(v)) {
    if (typeof x !== "string") continue;
    if (names.has(k) || /^ONDRA_SECRET_(NAMES|MASKS|DIRS|MASK_\d+)$/.test(k)) env[k] = x;
  }
}

export default function (pi: ExtensionAPI) {
  const names = () => envSecrets(process.env).map((s) => s.name);
  let secretsIn = secretSource(process.env);
  const log = (entry: Record<string, unknown>) => auditSecrets(entry);

  pi.registerCommand("ondra-secrets", {
    description: "Ondra: secrets saved since this engine started",
    handler: async (args: string) => {
      takeSecrets(args, process.env);
      secretsIn = secretSource(process.env);
    },
  });

  pi.on("before_agent_start", (event) => {
    const now = names();
    if (now.length) return { systemPrompt: `${event.systemPrompt}\n\n${promptNote(now, secretDirs(process.env))}` };
  });

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === "memory_save") {
      const r = redact(JSON.stringify(event.input ?? {}), secretsIn(ctx?.cwd ?? process.cwd()));
      if (r.hits.length) {
        log({ kind: "refused", tool: event.toolName, names: r.hits });
        return { block: true, reason: `This holds the value of ${r.hits.join(", ")}. Memory keeps the name and what it is for, never the value: write \`NAME\` instead and save again.` };
      }
      return;
    }
    if (event.toolName !== "bash" && event.toolName !== "monitor") return;
    const used = namesUsed(String((event.input as { command?: unknown })?.command ?? ""), names());
    if (used.length) log({ kind: "used", tool: event.toolName, names: used });
  });

  pi.on("tool_result", (event, ctx) => {
    const secrets = secretsIn(ctx.cwd);
    if (!secrets.length || !event.content?.length) return;
    const hits = new Set<string>();
    const content = event.content.map((c) => {
      if (c.type !== "text") return c;
      const r = redact(c.text, secrets);
      r.hits.forEach((h) => hits.add(h));
      return r.hits.length ? { ...c, text: r.text } : c;
    });
    if (!hits.size) return;
    log({ kind: "hidden", tool: event.toolName, names: [...hits] });
    return { content };
  });
}
