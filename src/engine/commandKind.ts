const WAIT = /^(sleep|tail|head|cat|less|ls|ps|pgrep|date|grep|rg|wc|cut|echo|printf|test|\[|cd|for|while|do|done|if|then|else|fi|break|true|jq|sed -n|awk|sort|uniq|stat|file|which|pwd|seq)(?=\W|$)|^\w+=(?:"[^"]*"|'[^']*'|\S*)$/;
const MUTATE = /\s(-X\s*|--method[= ]\s*|--request[= ]\s*)(POST|PUT|PATCH|DELETE)\b|\s(-d|--data[\w-]*|-F|--form|-f|--field|--raw-field|--input|-T|--upload-file)\b/i;
const STATUS = [
  /^gh\s+(run\s+(view|list|watch)|pr\s+(view|checks|list|status|diff)|release\s+(view|list)|issue\s+(view|list)|repo\s+view|workflow\s+(view|list)|api)\b/,
  /^asc\s+(status|builds?|apps?|versions?|reviews?|list)\b/,
  /^curl\b/,
  /^git\s+(status|log|diff|show|branch|rev-parse|remote|fetch|ls-files|ls-remote|describe|blame|reflog|shortlog|worktree\s+list|stash\s+list|config\s+--get|tag(\s+-l|\s*$))\b/,
  /^xcrun\s+simctl\s+list\b|^adb\s+devices\b|^emulator\s+-list-avds\b/,
  /^kubectl\s+(get|describe|logs|top|rollout\s+status|version|config\s+(view|current-context|get-contexts))\b/,
  /^docker\s+(ps|logs|images|inspect|stats|version|info)\b|^docker\s+(compose\s+)?(ps|logs)\b/,
];
const HELP = /(^|\s)(--help|-h|help)(\s|$)/;
const CHECK = /(^|[\s/:])(test|tests|typecheck|type-check|tsc|vitest|jest|pytest|build|lint|eslint|clippy|check|check:[\w:-]+|vet|xcodebuild|assemble\w*)(\s|$|:)/;

function bare(part: string): string {
  return part
    .trim()
    .replace(/^\(+|\)+$/g, "")
    .replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s+)+/, "")
    .replace(/^(timeout\s+\d+[smh]?\s+|command\s+|exec\s+|time\s+)+/, "")
    .replace(/\s\d?>&?\d?\s*\S*$/g, "")
    .trim();
}

const parts = (cmd: string) => cmd.split(/;|&&|\|\||\||\n/).map(bare).filter(Boolean);

const dropHeredocs = (cmd: string) => cmd.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?(\n\s*\2\s*(?=\n|$)|$)/g, "<<$2");
const steps = (cmd: string) => parts(dropHeredocs(cmd)).map((p) => p.replace(/^((do|then|else|elif|\{|\()\s+)+/, "")).filter(Boolean);

const READS = /^(?:\S*\/)?(sed|cat|head|tail|less|more|bat|nl|wc|ls|tree|stat|file|rg|grep|egrep|fgrep|ag|ack|awk|jq|yq|cut|sort|uniq|diff|echo|printf|find|fd|du|which|pwd|test|\[)(?=\s|$)|^git\s+(grep|log|show|diff|status|blame)\b/;
const onlyReads = (part: string) => READS.test(part);
const noPaths = (p: string) => p.replace(/(['"]?)[^\s'"]*(\/|\.[A-Za-z]{1,5}\b)[^\s'"]*\1/g, " ");
const TEST = /\b(test|vitest|jest|pytest|mocha|cargo test|go test)\b/;
const TEST_SCRIPT = /^(?:(?:bash|sh|zsh|node|python3?|bun|deno|tsx)\s+)?(?:\S*\/)?(?:[^\s/]*[-_.])?tests?(?:[-_.][^\s/]*)?\.(sh|m?js|cjs|ts|py)(\s|$)/;

export const isTestRun = (cmd: string) => steps(unwrap(cmd)).some((p) => !onlyReads(p) && (TEST.test(noPaths(p)) || TEST_SCRIPT.test(p)));

export const answeredNo = (cmd: string, out: string | undefined) =>
  /Command exited with code 1\s*$/.test(out ?? "") &&
  steps(unwrap(cmd)).every((p) => onlyReads(p) || /^cd(\s|$)/.test(p));

export function programsOf(cmd: string): string[] {
  const out = new Set<string>();
  for (const p of steps(unwrap(cmd))) {
    if (onlyReads(p) || WAIT.test(p)) continue;
    const words = p.split(/\s+/);
    const name = words[0].replace(/^.*\//, "");
    if (!/^[A-Za-z][\w.+-]*$/.test(name) || /^(cd|export|set|unset|source|\.|eval|exec|env|sudo|nohup|xargs|tee|kill|pkill|rm|mv|cp|mkdir|touch|chmod|ln|open|exit|return|local|read|wait|trap|bash|sh|zsh|time|timeout|python3?|node|npx|bunx|tsx)$/.test(name)) continue;
    out.add(name);
    if (/^(ssh|scp|rsync|sftp)$/.test(name)) {
      const host = words.slice(1).find((w) => !w.startsWith("-") && /^[\w.-]+@?[\w.-]*(:|$)/.test(w) && !/^\d+$/.test(w));
      const h = host?.replace(/^[^@]*@/, "").replace(/:.*$/, "");
      if (h) out.add(h);
    }
  }
  return [...out];
}

export const runsProgram = (cmd: string, program: RegExp) => steps(unwrap(cmd)).some((p) => !onlyReads(p) && program.test(p));

const asRun = (cmd: string) =>
  cmd
    .replace(/'[^']*'/g, "''")
    .replace(/"[^"]*"/g, (q) => q.replace(/[|;&]/g, " "))
    .replace(/\$\(/g, "\n");

export function commandKind(cmd: string): "poll" | "check" | "other" {
  const ps = steps(asRun(cmd));
  if (!ps.length) return "other";
  const look = (p: string) => (STATUS.some((re) => re.test(p)) && (/^(kubectl|docker)\s/.test(p) || !MUTATE.test(` ${p}`))) || HELP.test(p);
  const waits = (p: string) => WAIT.test(p);
  if (ps.every((p) => look(p) || waits(p)) && ps.some((p) => look(p) || /^(sleep|tail|pgrep|ps|date)\b/.test(p))) return "poll";
  if (ps.some((p) => CHECK.test(p) && !look(p) && !onlyReads(p))) return "check";
  return "other";
}

const WALK = /^(?:\S*\/)?(find|fd|fdfind|rg|ag|mdfind|locate|tree|du)(?=\s|$)/;
const LS_R = /^(?:\S*\/)?ls(?=\s)(?:.*\s)?(-[a-zA-Z]*R|--recursive)/;
const GREP_R = /^(?:\S*\/)?[ef]?grep(?=\s)(?:.*\s)?(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive|--dereference-recursive)(?=\s|$)/;

const unwrap = (cmd: string) => cmd.replace(/\$\(|`|<\(/g, "\n");
const words = (s: string) => (s.match(/'[^']*'|"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^['"]|['"]$/g, ""));

export function searchCall(cmd: string): { program: string; arg?: string } | undefined {
  const p = parts(unwrap(cmd))
    .map((x) => x.replace(/^((sudo|env|nohup|nice|builtin|do|then|else)\s+)+/, ""))
    .find((x) => WALK.test(x) || LS_R.test(x) || GREP_R.test(x));
  if (!p) return undefined;
  const [first, arg] = words(p);
  const program = first.split("/").pop()!;
  return { program, arg: arg && !/[$*?[{`]/.test(arg) ? arg : undefined };
}

export const isSearch = (cmd: string) => !!searchCall(cmd);

export const SEARCH_STALL_MS = 90_000;

export function searchStalled(s: { command: string; startedAt: number; changedAt?: number; endedAt?: number; background?: boolean }, now: number, ms = SEARCH_STALL_MS): boolean {
  if (s.endedAt || s.background || !isSearch(s.command)) return false;
  return now - Math.max(s.startedAt, s.changedAt ?? 0) >= ms;
}

const LOOP = /\b(for|while|until)\b[\s\S]*\bsleep\b/;
const LOCAL = /\b(curl|wget)\b[^|;&\n]*(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])|\bnc\s+(-\w+\s+)*-\w*z|\blsof\b[^|;&\n]*-i\s*[:\w]/;
const READY = /listen|local:|started|running (at|on)|localhost|127\.0\.0\.1|https?:\/\/|server|vite|metro|watching|serving/i;
const isReady = (pattern: string) => /\b[Rr]eady\b/.test(pattern) || READY.test(pattern);
const GREP_PATTERN = /\b[ef]?grep\s+(?:(?:-m\s*\d+|-[\w-]+)\s+)*(?:'([^']*)'|"([^"]*)"|([^\s|;&]+))/g;
const readyGrep = (cmd: string) => [...cmd.matchAll(GREP_PATTERN)].some((m) => isReady(m[1] ?? m[2] ?? m[3] ?? ""));

export const isLocalWait = (cmd: string) => /(^|[\s;&|(])(npx\s+)?wait-on\s/.test(cmd) || (LOOP.test(cmd) && (LOCAL.test(cmd) || readyGrep(cmd)));

export const WAIT_STALL_MS = 120_000;

export function waitStalled(s: { command: string; startedAt: number; changedAt?: number; endedAt?: number }, now: number, ms = WAIT_STALL_MS): boolean {
  if (s.endedAt || !isLocalWait(s.command)) return false;
  return now - Math.max(s.startedAt, s.changedAt ?? 0) >= ms;
}

export function shellArg(cmd: string, others: string[] = []): string | undefined {
  const pieces = cmd.split("\n")[0].split(/[\t\\]/).map((p) => p.trim());
  const ok = pieces.filter((p) => p.length >= 12 && !others.some((o) => o.includes(p)));
  return ok.sort((a, b) => b.length - a.length)[0];
}
