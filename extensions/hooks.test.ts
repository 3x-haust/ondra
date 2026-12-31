import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import hooks, { guardsIn, guardTamper, inProject } from "./hooks";

const GUARD = `import { execFileSync } from "node:child_process";
let raw = "";
for await (const c of process.stdin) raw += c;
const { cwd, input } = JSON.parse(raw);
if (!/\\bgit\\b.*\\bcommit\\b/.test(input.command ?? "")) process.exit(0);
let branch = "";
try { branch = execFileSync("git", ["branch", "--show-current"], { cwd, encoding: "utf8" }).trim(); } catch { process.exit(0); }
if (branch !== "main") process.exit(0);
console.error("작업 브랜치를 만들고 거기에 커밋하세요.");
process.exit(2);
`;
let data = "";
let repo = "";
const env = { ...process.env };

const guard = (o: Record<string, unknown> = {}, script = GUARD, name = "no-main") => {
  const dir = join(data, "checks", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "check.json"), JSON.stringify({ rule: "main에 바로 커밋하지 않아요", guard: { tool: "bash" }, run: 'node "{dir}/guard.mjs"', project: repo, on: true, ...o }));
  writeFileSync(join(dir, "guard.mjs"), script);
};
const load = () => {
  const on = new Map<string, (e: any, c: any) => Promise<any>>();
  hooks({ on: (k: string, f: any) => on.set(k, f) });
  return on;
};
const call = (command: string, cwd = repo, toolName = "bash") => load().get("tool_call")!({ toolName, input: { command } }, { cwd });

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "ondra guards-"));
  repo = mkdtempSync(join(tmpdir(), "ondra-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  process.env.ONDRA_HOOKS_FILE = join(data, "hooks.json");
  for (const k of ["ONDRA_MAIN", "ONDRA_CHECK_JOB", "ONDRA_SPACE_KEY", "ONDRA_PROJECT_DIR"]) delete process.env[k];
});
afterEach(() => {
  process.env = { ...env };
});

describe("guards the user turned on", () => {
  it("stop the call before it runs and say what to do instead, in jobs and in the main chat", async () => {
    guard();
    for (const main of ["", "1"]) {
      process.env.ONDRA_MAIN = main;
      const r = await call("git commit -m x");
      expect(r.block).toBe(true);
      expect(r.reason).toContain("작업 브랜치를 만들고");
      expect(r.reason).toContain("main에 바로 커밋하지 않아요");
      expect(await call("git status")).toBeUndefined();
    }
    execFileSync("git", ["checkout", "-q", "-b", "feat/x"], { cwd: repo });
    expect(await call("git commit -m x")).toBeUndefined();
  });

  it("do nothing until turned on, for another tool, another space or another project", async () => {
    guard({ on: false });
    expect(await call("git commit -m x")).toBeUndefined();
    guard();
    expect(await call("git commit -m x", repo, "read")).toBeUndefined();
    const other = mkdtempSync(join(tmpdir(), "ondra-other-"));
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: other });
    expect(await call("git commit -m x", other)).toBeUndefined();
    process.env.ONDRA_PROJECT_DIR = repo;
    expect((await call("git commit -m x", other)).block).toBe(true);
    guard({ space: "work" });
    process.env.ONDRA_SPACE_KEY = "home";
    expect(await call("git commit -m x")).toBeUndefined();
  });

  it("a broken guard lets work through instead of stopping everything", async () => {
    guard({}, "syntax error here (");
    expect(await call("git commit -m x")).toBeUndefined();
    guard({ run: "node /no/such/file.mjs" });
    expect(await call("git commit -m x")).toBeUndefined();
    writeFileSync(join(data, "checks", "no-main", "check.json"), "{ broken");
    expect(guardsIn(join(data, "checks"))).toEqual([]);
    expect(await call("git commit -m x")).toBeUndefined();
  });

  it("can't be turned off or rewritten by a job; running a check still works", async () => {
    guard();
    const root = join(data, "checks");
    const file = join(root, "no-main", "check.json");
    expect((await call(`sed -i '' 's/true/false/' "${file}"`)).block).toBe(true);
    expect((await call(`rm -rf "${root}/no-main"`)).block).toBe(true);
    expect(guardTamper("write", { path: file, content: "{}" }, root)).toBe(true);
    expect(guardTamper("bash", { command: `echo '{}' > ${file}` }, root)).toBe(true);
    expect(guardTamper("bash", { command: `node ${root}/notes/check.mjs notes.md 2>&1` }, root)).toBe(false);
    expect(guardTamper("bash", { command: "rm -rf dist" }, root)).toBe(false);
    process.env.ONDRA_CHECK_JOB = "1";
    expect(await call(`rm -rf "${root}/no-main"`)).toBeUndefined();
  });

  it("runs a registered shell check whose filename contains a change verb", async () => {
    const dir = join(data, "checks", "phone-check");
    const script = join(dir, "install.sh");
    const command = `/bin/bash "${script}"`;
    expect((await call(command)).block).toBe(true);
    mkdirSync(dir, { recursive: true });
    const register = (run = '  /bin/bash "{dir}/install.sh"  ', off = false) => writeFileSync(join(dir, "check.json"), JSON.stringify({ rule: "Run the phone check", project: repo, run, off }));
    register();
    writeFileSync(script, "exit 0\n");
    expect(await call(command)).toBeUndefined();
    expect((await call(`rm "${script}"`)).block).toBe(true);
    expect((await call(`${command} > "${script}"`)).block).toBe(true);
    expect((await call(command, data)).block).toBe(true);
    register('/bin/bash "{dir}/install.sh" > "{dir}/install.sh"');
    expect((await call(`${command} > "${script}"`)).block).toBe(true);
    register();
    guard({}, "process.exit(2);");
    expect((await call(command)).reason).toContain("[사용자가 켠 막음]");
    register(undefined, true);
    expect((await call(command)).reason).toContain("검사는 작업이 고치거나 끌 수 없어요");
  });

  it("the user's own hooks stay out of the main chat", async () => {
    writeFileSync(join(data, "hooks.json"), JSON.stringify([{ id: "h", event: "before_tool", command: "exit 1", enabled: true }]));
    expect((await call("ls")).block).toBe(true);
    process.env.ONDRA_MAIN = "1";
    expect(await call("ls")).toBeUndefined();
    expect([...load().keys()]).toEqual(["tool_call"]);
  });

  it("know a project by the job's folder, the working folder or a path in the call", () => {
    const p = "~/Work/acme";
    const home = homedir();
    expect(inProject(undefined, "/x", "", {})).toBe(true);
    expect(inProject(p, `${home}/Work/acme/src`, "", {})).toBe(true);
    expect(inProject(p, "/x", `${home}/Work/acme`, {})).toBe(true);
    expect(inProject(p, "/x", "", { command: "cd ~/Work/acme && git commit" })).toBe(true);
    expect(inProject(p, "/x", "", { command: "cd ~/Work/acme-old && git commit" })).toBe(false);
    expect(inProject(p, `${home}/Work/acme-old`, "", {})).toBe(false);
  });
});
