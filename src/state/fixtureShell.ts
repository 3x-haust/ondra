type Say = (name: string, payload: unknown) => void;
interface Fake {
  dir: string;
  line: string;
  say: (text: string) => void;
}
const HOME = "/Users/me";
const FILES: Record<string, string[]> = { "": ["README.md", "package.json", "public", "src", "tests"], src: ["auth", "data", "legacy", "router.ts"], "src/auth": ["guard.ts", "oauth.ts", "session.test.ts", "session.ts"], public: ["logo.png"], tests: ["router.guard.test.ts"] };
const shells = new Map<string, Fake & { root: string }>();
const listeners = new Map<string, Set<(p: unknown) => void>>();
const tell: Say = (name, payload) => listeners.get(name)?.forEach((f) => f(payload));

export function hearShell(name: string, fn: (p: unknown) => void) {
  const all = listeners.get(name) ?? new Set();
  listeners.set(name, all.add(fn));
  return () => void all.delete(fn);
}

const last = (dir: string) => (dir === HOME ? "~" : (dir.split("/").pop() ?? "/"));
const prompt = (s: Fake) => s.say(`me@MacBook-Pro ${last(s.dir)} % `);
const inside = (s: { root: string; dir: string }) => s.dir.slice(s.root.length).replace(/^\//, "");

function run(id: string, text: string) {
  const s = shells.get(id)!;
  const [cmd, ...args] = text.trim().split(/\s+/);
  const out = (x: string) => s.say(`${x.replace(/\n/g, "\r\n")}\r\n`);
  const here = FILES[inside(s)] ?? [];
  if (!cmd) return;
  if (cmd === "clear") return s.say("\x1b[2J\x1b[H");
  if (cmd === "pwd") return out(s.dir);
  if (cmd === "ls") return here.length ? out(here.map((f) => (f.includes(".") ? f : `\x1b[34m${f}\x1b[0m`)).join("   ")) : undefined;
  if (cmd === "echo") return out(args.join(" ").replace(/^["']|["']$/g, ""));
  if (cmd === "date") return out(new Date().toString());
  if (cmd === "whoami") return out("me");
  if (cmd === "cd") {
    const to = args[0] ?? "~";
    if (to === "~") s.dir = HOME;
    else if (to === "..") s.dir = s.dir.split("/").slice(0, -1).join("/") || "/";
    else if (here.includes(to) && !to.includes(".")) s.dir = `${s.dir}/${to}`;
    else out(`cd: no such file or directory: ${to}`);
    return;
  }
  if (cmd === "git" && args[0] === "status") return out("On branch fix/login-redirect\nChanges not staged for commit:\n\t\x1b[31mmodified:   src/router.ts\x1b[0m\n\t\x1b[31mmodified:   src/auth/session.ts\x1b[0m");
  if (cmd === "exit") return (shells.delete(id), tell("pty:exit", { id, code: 0 }));
  out(`zsh: command not found: ${cmd}`);
}

export function openShell(id: string, dir: string) {
  const s = { dir, root: dir, line: "", say: (data: string) => tell("pty:data", { id, data }) };
  shells.set(id, s);
  prompt(s);
}
export function typeShell(id: string, data: string) {
  for (const ch of data) {
    const s = shells.get(id);
    if (!s) return;
    if (ch === "\r") {
      const line = s.line;
      s.line = "";
      s.say("\r\n");
      run(id, line);
      if (shells.has(id)) prompt(s);
    } else if (ch === "\x7f") s.line && ((s.line = s.line.slice(0, -1)), s.say("\b \b"));
    else if (ch === "\x03") ((s.line = ""), s.say("^C\r\n"), prompt(s));
    else if (ch >= " ") ((s.line += ch), s.say(ch));
  }
}
export const closeShell = (id: string) => void shells.delete(id);
