import type { Block, Task } from "../state/types";
import { taskById, updateTask } from "../state/store";
import { notTheUser } from "./prompts";
import { oneShot } from "./aside";
import { keepDigest } from "./results";

const MAX_IN = 12_000;

const answered = (text: string) => /^"[^\n]*" → /.test(text);

function blockWords(b: Block): string {
  const x = b as unknown as { type: string; columns?: string[]; rows?: unknown[][]; items?: { label?: string; done?: boolean }[]; text?: string; title?: string };
  if (x.type === "table" && x.rows) return [x.columns?.join(" | ") ?? "", ...x.rows.map((r) => r.map(String).join(" | "))].join("\n");
  if (x.type === "checklist" && x.items) return x.items.map((i) => `${i.done ? "[x]" : "[ ]"} ${i.label ?? ""}`).join("\n");
  return "";
}

export function digestInput(t: Task): { ask: string; words: string } | undefined {
  const e = t.entries;
  let from = -1;
  for (let i = e.length - 1; i >= 0; i--) {
    const x = e[i];
    if (x.kind === "user" && !notTheUser(x.text) && !answered(x.text)) { from = i; break; }
  }
  const ask = from >= 0 && e[from].kind === "user" ? (e[from] as { text: string }).text : t.ask;
  const parts = e.slice(from + 1).flatMap((x) => {
    if (x.kind === "text") return [x.text.replace(/```blocks[\s\S]*?```/g, "").trim()];
    if (x.kind === "block") return [blockWords(x.block)];
    return [];
  }).filter(Boolean);
  if (t.summary) parts.push(`(done: ${t.summary})`);
  const words = parts.join("\n\n");
  if (!words.trim()) return undefined;
  return { ask: ask.slice(0, 2000), words: words.length > MAX_IN ? words.slice(-MAX_IN) : words };
}

const korean = (s: string) => /[가-힣]/.test(s);

export function digestPrompt(input: { ask: string; words: string }): string {
  const ko = korean(input.ask);
  return `An agent job just finished work for the user. Below is the user's request and everything the job told them since, in order. Write what came of it for the user, in ${ko ? 'Korean, in a soft polite tone ("~요")' : "the language of the request"}.
- First line: the outcome in one sentence: the answer, the conclusion, or what now works. Not the steps taken.
- Then 1–4 short lines, each starting with "- ": what the user needs to know (the key findings, what changed, what is left or unverified).
- Leave out how the job checked, re-ran or proved things, retries, and anything it was told to fix before finishing.
- Only what the job's words say; never add facts. Plain text: no headings, no code fences, no bold.

# Request
${input.ask}

# What the job told the user
${input.words}`;
}

export function parseDigest(raw: string): { line: string; text: string } | undefined {
  const lines = raw.replace(/```[\s\S]*?```/g, "").split("\n").map((l) => l.replace(/\*\*/g, "").trimEnd()).filter((l) => l.trim());
  const line = lines[0]?.replace(/^[#>\-\s]+/, "").trim();
  if (!line) return undefined;
  return { line: line.length > 200 ? `${line.slice(0, 199)}…` : line, text: lines.slice(1).join("\n").trim() };
}

const running = new Set<string>();

export async function digestJob(t: Task): Promise<void> {
  if (t.status !== "done" || t.parentId || t.answer || t.host || running.has(t.id)) return;
  const input = digestInput(t);
  if (!input) return;
  const at = t.finishedAt;
  running.add(t.id);
  try {
    const d = parseDigest(await oneShot(t.space, t.cwd || "~", digestPrompt(input)));
    const now = taskById(t.id);
    if (!d || !now || now.status !== "done" || now.finishedAt !== at) return;
    updateTask(t.id, (x) => void (x.digest = { ...d, at: Date.now() }));
    keepDigest(t.id, d);
  } catch {
  } finally {
    running.delete(t.id);
  }
}
