// Secrets the model can use but not read.
//
// Ondra puts the secrets saved in Settings › 시크릿 into this engine's environment (names in
// ONDRA_SECRET_NAMES, values in the variables themselves; src-tauri/src/secrets.rs). Here:
// - the model is told which names exist and to use them as $NAME in commands;
// - every tool result has each value (and its base64, URL-encoded and hex forms) replaced by
//   [secret:NAME] before the model sees it (background.ts hides them the same way in the messages
//   it sends in, with secretSource);
// - values in the job folder's .env files whose key looks secret are hidden the same way, so
//   `cat .env` or reading it shows the keys but not the values;
// - the tokens in Codex's login files (~/.codex/auth.json and $CODEX_HOME/auth.json) are hidden the
//   same way, so reading that file never puts the user's Codex credentials in a job's history;
// - each command that uses a secret, and each result something was hidden from, is logged to
//   <data dir>/secrets-audit.jsonl (names and the job, never values).
// This keeps values out of the model's context and the job's history; a command written to
// leak a value on purpose in some other encoding is not something text matching can stop.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Shorter values are too likely to be ordinary text ("dev", "8080") to hide everywhere. */
const MIN_LEN = 6;
const SECRET_KEY = /(KEY|SECRET|TOKEN|PASSW|PWD|PRIVATE|AUTH|CREDENTIAL|SESSION|COOKIE|DSN|SIGNING|WEBHOOK)/i;

export type Secret = { name: string; value: string };

/** The forms a value is likely to show up in besides itself. */
export function variants(value: string): string[] {
  if (value.length < MIN_LEN) return [];
  const b = Buffer.from(value, "utf8");
  const out = new Set([value, b.toString("base64"), b.toString("base64").replace(/=+$/, ""), b.toString("base64url"), encodeURIComponent(value), b.toString("hex")]);
  return [...out].filter((v) => v.length >= MIN_LEN);
}

/** Replaces every known secret in `text`; the longest first, so a value inside another goes with it. */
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

/** KEY=value pairs of a .env file whose key looks like it holds a secret. */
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

/** Keys of a JSON credentials file that hold one (or the account it logs in); narrower than SECRET_KEY so "auth_mode": "chatgpt" stays shown. */
const JSON_SECRET_KEY = /(KEY|SECRET|TOKEN|PASSW|PRIVATE|CREDENTIAL|ACCOUNT_ID)/i;

/** String values under secret-looking keys anywhere in a JSON credentials file (tokens, API keys). */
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
    /* not JSON: nothing to take */
  }
  return out;
}

/** Codex's login files: ~/.codex/auth.json, and $CODEX_HOME/auth.json when that is set elsewhere. */
export function codexAuthPaths(env: NodeJS.ProcessEnv): string[] {
  const home = join(env.HOME || homedir(), ".codex", "auth.json");
  const custom = env.CODEX_HOME ? join(env.CODEX_HOME, "auth.json") : home;
  return [...new Set([home, custom])];
}

/** The secrets from Ondra: the names it says it set, with their values from this environment. */
export function envSecrets(env: NodeJS.ProcessEnv): Secret[] {
  const names = (env.ONDRA_SECRET_NAMES ?? "").split(",").map((n) => n.trim()).filter(Boolean);
  return names.flatMap((name) => {
    const value = env[name];
    return value && value.length >= MIN_LEN ? [{ name, value }] : [];
  });
}

/** Values Ondra passed only to be hidden (a deeper folder's key of a name already set): "VAR=label" pairs. */
export function maskSecrets(env: NodeJS.ProcessEnv): Secret[] {
  return (env.ONDRA_SECRET_MASKS ?? "").split(",").flatMap((pair) => {
    const [variable, label] = pair.split("=");
    const value = variable ? env[variable.trim()] : undefined;
    return value && label && value.length >= MIN_LEN ? [{ name: label.trim(), value }] : [];
  });
}

/** Which of the names a shell command refers to ($NAME, ${NAME}, ${NAME:-…}). */
export function namesUsed(command: string, names: string[]): string[] {
  return names.filter((n) => new RegExp(`\\$\\{?${n}(?![A-Za-z0-9_])`).test(command));
}

/** Where each name came from inside the project ("NAME=Deploy/Front" pairs; none for the project's own .env). */
export function secretDirs(env: NodeJS.ProcessEnv): Map<string, string> {
  return new Map(
    (env.ONDRA_SECRET_DIRS ?? "")
      .split(",")
      .map((p) => p.split("=").map((x) => x.trim()))
      .filter((p): p is [string, string] => !!p[0] && !!p[1]),
  );
}

/** What the model is told: the names, where they are from, how to use them, and that values stay hidden. */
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
/** Folders not worth looking into for .env files (the same list as src-tauri/src/secrets.rs). */
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "build", "out", "vendor", "venv", "__pycache__", "Pods", "DerivedData", "coverage", "bower_components", "jspm_packages", "site-packages"]);
const MAX_DEPTH = 6;
const MAX_DIRS = 4000;

/** Project .env files; home and filesystem roots only contribute their own files. */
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

/**
 * Every value to hide for a job in `cwd`: Ondra's secrets, values in the folder's .env files
 * and Codex's tokens, each read again only when it changed.
 */
export function secretSource(env: NodeJS.ProcessEnv = process.env): (cwd: string) => Secret[] {
  const own = [...envSecrets(env), ...maskSecrets(env)];

  // .env files anywhere in the job's folder: found again at most every 15 s, read again when one changes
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

  // Codex's tokens: read again when the file changes (a token refresh rewrites it)
  const codex = new Map(codexAuthPaths(env).map((p) => [p, { stamp: -1, secrets: [] as Secret[] }]));
  const codexSecrets = (): Secret[] =>
    [...codex].flatMap(([path, seen]) => {
      let stamp = 0;
      try {
        stamp = statSync(path).mtimeMs;
      } catch {
        /* no Codex login here */
      }
      if (stamp === seen.stamp) return seen.secrets;
      let secrets: Secret[] = [];
      try {
        if (stamp) secrets = jsonSecrets(readFileSync(path, "utf8"), "codex/auth.json");
      } catch {
        /* unreadable now: tried again on the next change */
      }
      codex.set(path, { stamp, secrets });
      return secrets;
    });

  return (cwd) => [...own, ...codexSecrets(), ...folderSecrets(cwd)];
}

/** One line in <data dir>/secrets-audit.jsonl: names and the job, never values. */
export function auditSecrets(entry: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env) {
  const audit = (env.ONDRA_DATA_DIR ?? "").replace(/\/$/, "");
  if (!audit) return;
  try {
    if (!existsSync(audit)) mkdirSync(audit, { recursive: true });
    const job = env.ONDRA_TASK_ID ?? env.ONDRA_JOB_ID ?? "";
    appendFileSync(join(audit, "secrets-audit.jsonl"), `${JSON.stringify({ t: new Date().toISOString(), job, ...entry })}\n`);
  } catch {
    /* the log is a record, not a gate */
  }
}

/**
 * Secrets saved after this engine started: Ondra sends its secret variables again
 * (`/ondra-secrets {"NAME": "value", "ONDRA_SECRET_NAMES": "NAME,…", …}`, engine.rs). Only those
 * names and Ondra's own lists are set; anything else in it is left alone.
 */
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
    // memory outlives the job and goes to other jobs: a value in it is refused, the name is fine
    if (event.toolName === "memory_save") {
      const r = redact(JSON.stringify(event.input ?? {}), secretsIn(ctx?.cwd ?? process.cwd()));
      if (r.hits.length) {
        log({ kind: "refused", tool: event.toolName, names: r.hits });
        return { block: true, reason: `This holds the value of ${r.hits.join(", ")}. Memory keeps the name and what it is for, never the value: write \`NAME\` instead and save again.` };
      }
      return;
    }
    // a watch (background.ts) runs a shell command too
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
