import { afterEach, describe, expect, it, vi } from "vitest";
import permissions, { focusSteal, foreignData, githubWrite, hostComputerUse, judgePrompt, modeOf, quietCommand, readVerdict, systemInput, worktreeMergeDelete } from "./permissions";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

afterEach(() => vi.unstubAllEnvs());

describe("host computer-use boundary", () => {
  it.each([
    `sh -c 'osascript -e "return 1"'`,
    `"/usr/bin/osascript" -e 'tell application "Calculator" to activate'`,
    "open -g -a TextEdit document.txt",
    "open -gj -a Calculator",
    "open -a Calculator",
    `sh -c 'open -g -a Calculator'`,
    '"/usr/bin/open" -g -a Calculator',
    `osascript -e 'tell application "TextEdit" to activate'`,
    `python3 -c 'import Quartz; Quartz.CGEventPostToPid(123, event)'`,
  ])("refuses %s even with full permissions and a UI", async (command) => {
    vi.stubEnv("ONDRA_PERMISSION", "full");
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    const select = vi.fn().mockResolvedValue("이 일에서는 계속 허용");
    permissions({ registerCommand: vi.fn(), on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn) });

    const result = await handlers.get("tool_call")!({ toolName: "bash", input: { command } }, { cwd: process.cwd(), hasUI: true, ui: { select } });

    expect(result).toMatchObject({ block: true });
    expect(select).not.toHaveBeenCalled();
  });
});

describe.each(["full", "ask"])("shell execution contexts in %s mode", (mode) => {
  async function decision(command: string) {
    vi.stubEnv("ONDRA_PERMISSION", mode);
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    const select = vi.fn().mockResolvedValue("허용");
    permissions({ registerCommand: vi.fn(), on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn) });
    const result = await handlers.get("tool_call")!({ toolName: "bash", input: { command } }, { cwd: process.cwd(), hasUI: true, ui: { select } });
    return { result, select };
  }

  it.each([
    `bash -lc 'open -g -a Calculator'`,
    `printf "%s" "$(open -g -a Calculator)"`,
    `env FOO=bar open -g -a Calculator`,
    `bash <<'EOF'\nopen -g -a Calculator\nEOF`,
    `sh <<EOF\nopen -g -a Calculator\nEOF`,
    `bash -lc 'osascript -e "return 1"'`,
    `printf "%s" "$(osascript -e 'return 1')"`,
    `env FOO=bar osascript -e 'return 1'`,
    `sh <<'EOF'\nosascript -e 'return 1'\nEOF`,
    `cat <<EOF\n$(open -g -a Calculator)\nEOF`,
    'printf "%s" "`open -g -a Calculator`"',
    `printf "%s" "$(printf '%s' "$(open -g -a Calculator)")"`,
  ])("blocks executable GUI commands: %s", async (command) => {
    const { result, select } = await decision(command);
    expect(result).toMatchObject({ block: true });
    expect(select).not.toHaveBeenCalled();
  });

  it.each([
    `rg -n "osascript" skills`,
    `git log --oneline --grep=osascript`,
    `rg -n 'osascript.*activate' skills`,
    `rg -n 'osascript keystroke' skills`,
    `rg -n osascript skills -- --activate`,
    `printf '%s' '$(open -g -a Calculator)'`,
    `bash -lc 'rg -n "osascript" skills'`,
    `cat <<'EOF'\nosascript -e 'tell application "Calculator" to activate'\n$(open -g -a Calculator)\nEOF`,
    `python3 notes.py <<'EOF'\n{"title":"open source driver"}\nEOF`,
  ])("allows search terms and document data: %s", async (command) => {
    const { result, select } = await decision(command);
    expect(result).toBeUndefined();
    expect(select).toHaveBeenCalledTimes(mode === "ask" ? 1 : 0);
  });
});

describe("host command detection", () => {
  it.each([
    "git status --short",
    "pnpm openapi:gen",
    `echo "done | open it later"`,
    `python3 notes.py <<'EOF'\n{"title":"open source driver"}\nopen questions\nEOF`,
  ])("does not reject ordinary work: %s", (command) => {
    expect(hostComputerUse(command)).toBeUndefined();
  });
});

const D = "/Users/me/Library/Application Support/ondra";
describe("foreignData", () => {
  const ok = ["t1", "t0"];
  it("lets a job read its own worktree, log and results", () => {
    expect(foreignData(`cat "${D}/worktrees/app-t1/src/a.ts"`, D, ok, "home")).toBeUndefined();
    expect(foreignData(`rg x ${D}/sessions/t0/a.jsonl`, D, ok, "home")).toBeUndefined();
    expect(foreignData(`ls ${D}/artifacts/t1`, D, ok, "home")).toBeUndefined();
    expect(foreignData(`ls ${D}/browser/home/recipes/github.com`, D, ok, "home")).toBeUndefined();
  });
  it("reads a quoted path's folder without the punctuation or words after it", () => {
    expect(foreignData(`git commit -m "shots in \`${D}/artifacts/t1\`."`, D, ok, "home")).toBeUndefined();
    expect(foreignData(`echo "${D}/artifacts/t1였어요."`, D, ok, "home")).toBeUndefined();
    expect(foreignData(`echo "${D}/worktrees/app-t1."`, D, ok, "home")).toBeUndefined();
    expect(foreignData(`echo "${D}/artifacts/t9\`."`, D, ok, "home")).toBe("artifacts/t9");
  });
  it("blocks the app state and anything of other jobs or the other space", () => {
    expect(foreignData(`cat ${D}/state.json`, D, ok, "home")).toBe("state.json");
    expect(foreignData(`cat ${D}/state/t.tmw1.json`, D, ok, "home")).toBe("state/");
    expect(foreignData(`ls ${D}/state`, D, ok, "home")).toBe("state/");
    expect(foreignData(`cat "${D}/state-before-parts.json"`, D, ok, "home")).toBe("state-before-parts.json");
    expect(foreignData(`rg token ${D}/sessions/t9/x.jsonl`, D, ok, "home")).toBe("sessions/t9");
    expect(foreignData(`ls ${D}/sessions/`, D, ok, "home")).toBe("sessions/");
    expect(foreignData(`cat ${D}/worktrees/app-t9/.env`, D, ok, "home")).toBe("worktrees/app-t9");
    expect(foreignData(`ls ${D}/browser/work/recipes`, D, ok, "home")).toBe("browser/work");
    expect(foreignData(`ls ${D}/spaces/work/logs`, D, ok, "home")).toBe("spaces/work");
  });
  it("leaves paths outside the data folder alone", () => {
    expect(foreignData("cat ~/projects/app/README.md", D, ok, "home")).toBeUndefined();
  });
});

describe("focusSteal", () => {
  it("catches what brings a window in front of the user", () => {
    expect(focusSteal(`osascript -e 'tell application "TextEdit" to activate'`)?.what).toMatch(/AppleScript/);
    expect(focusSteal("open -a TextEdit note.txt")).toBeDefined();
    expect(focusSteal("cd x && open https://example.com")).toBeDefined();
  });
  it("only detects explicit foreground requests, not isolation", () => {
    expect(focusSteal("open -g -a TextEdit note.txt")).toBeUndefined();
    expect(focusSteal("open -gj -a Calculator")).toBeUndefined();
    expect(focusSteal(`osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`)).toBeUndefined();
    expect(focusSteal("git log --oneline | head")).toBeUndefined();
    expect(focusSteal("pnpm openapi:gen")).toBeUndefined();
  });
});

describe("systemInput", () => {
  const dir = mkdtempSync(join(tmpdir(), "si-"));
  writeFileSync(join(dir, "keys.swift"), "let s = CGEventSource(stateID: .hidSystemState)\nlet e = CGEvent(keyboardEventSource: s, virtualKey: 0, keyDown: true)\ne?.post(tap: .cghidEventTap)\n");
  writeFileSync(join(dir, "pid.swift"), "let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)\ne?.postToPid(pid)\n".replace("CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)", "makeKey()"));
  writeFileSync(join(dir, "keys"), Buffer.from("\x00\x00_CGEventPost\x00_CGEventSourceCreate\x00", "latin1"), { mode: 0o755 });
  writeFileSync(join(dir, "pidbin"), Buffer.from("\x00_CGEventPostToPid\x00", "latin1"), { mode: 0o755 });
  writeFileSync(join(dir, "notes.log"), "_CGEventPost seen in a crash log\n");
  it("blocks keys and clicks made for the whole system", () => {
    expect(systemInput(`swiftc ${dir}/keys.swift -o /tmp/k && /tmp/k`)).toMatch(/keys\.swift/);
    expect(systemInput(`swift ${dir}/keys.swift`)).toBeDefined();
    expect(systemInput(`${dir}/keys`)).toBeDefined();
    expect(systemInput("cat > /tmp/k.swift <<'EOF'\nlet e = CGEvent(keyboardEventSource: nil, virtualKey: 1, keyDown: true)\ne?.post(tap: .cghidEventTap)\nEOF\nswift /tmp/k.swift")).toBeDefined();
    expect(systemInput(`python3 -c "import Quartz; Quartz.CGEventPost(Quartz.kCGHIDEventTap, e)"`)).toBeDefined();
    expect(systemInput("cliclick c:100,200")).toBe("cliclick");
    expect(systemInput(`osascript -e 'tell application "System Events" to keystroke "v" using command down'`)).toBeDefined();
    expect(systemInput(`osascript -e 'tell application "System Events" to key code 36'`)).toBeDefined();
  });
  it("rejects PID-targeted input in source and executable imports", () => {
    expect(systemInput(`swift ${dir}/pid.swift`)).toBeDefined();
    expect(systemInput(`${dir}/pidbin`)).toBeDefined();
  });
  it("leaves ordinary commands to the other permission checks", () => {
    expect(systemInput(`tail -20 ${dir}/notes.log`)).toBeUndefined();
    expect(systemInput("ondra-browser press Enter")).toBeUndefined();
    expect(systemInput("swift test && git status")).toBeUndefined();
    expect(systemInput(`osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`)).toBeUndefined();
  });
});

describe("GitHub writes switched off", () => {
  it.each([
    "gh pr merge 38 --squash",
    "gh issue comment 214 --body done",
    "gh pr create --title x --body y",
    "cd repo && gh release create v1.0.0 app.dmg",
    "gh api repos/acme/web/issues/214/comments -f body=hi",
    "gh api -X DELETE repos/acme/web/labels/bug",
    "gh label create agent-working",
  ])("sees %s as a write", (command) => {
    expect(githubWrite(command)).toBeTruthy();
  });

  it.each(["gh pr view 38 --json state", "gh issue list --search is:open", "gh api repos/acme/web/issues/214", "gh api -X GET user", "git push origin main", "gh run view 1 --log"])(
    "lets %s through",
    (command) => {
      expect(githubWrite(command)).toBeUndefined();
    },
  );

  it("blocks a write only when the switch is off", async () => {
    const run = async (flag: string | undefined) => {
      vi.stubEnv("ONDRA_PERMISSION", "full");
      if (flag !== undefined) vi.stubEnv("ONDRA_GITHUB_WRITE", flag);
      const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
      permissions({ registerCommand: vi.fn(), on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn) });
      return handlers.get("tool_call")!({ toolName: tool, input: { command: "gh pr merge 38" } }, { cwd: process.cwd(), hasUI: true, ui: { select: vi.fn() } });
    };
    let tool = "monitor";
    expect(await run("0")).toMatchObject({ block: true });
    vi.unstubAllEnvs();
    tool = "bash";
    expect(await run("0")).toMatchObject({ block: true });
    vi.unstubAllEnvs();
    expect(await run(undefined)).toBeUndefined();
  });
});

describe("gh pr merge --delete-branch in a worktree", () => {
  const root = mkdtempSync(join(tmpdir(), "wt-"));
  const worktree = join(root, "job");
  const plain = join(root, "repo");
  mkdirSync(join(worktree, "src"), { recursive: true });
  mkdirSync(join(plain, ".git"), { recursive: true });
  writeFileSync(join(worktree, ".git"), `gitdir: ${plain}/.git/worktrees/job\n`);

  it.each(["gh pr merge 38 --squash --delete-branch", "cd x && gh pr merge 38 -d --merge", "gh pr merge --delete-branch=true"])("blocks %s in a worktree", (command) => {
    expect(worktreeMergeDelete(command, worktree)).toBe(true);
    expect(worktreeMergeDelete(command, join(worktree, "src"))).toBe(true);
    expect(worktreeMergeDelete(command, plain)).toBe(false);
  });

  it.each(["gh pr merge 38 --squash", "git push origin --delete task/x", "gh pr view 38 --json headRefName"])("lets %s through", (command) => {
    expect(worktreeMergeDelete(command, worktree)).toBe(false);
  });

  it("names the fix in every mode", async () => {
    vi.stubEnv("ONDRA_PERMISSION", "full");
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    permissions({ registerCommand: vi.fn(), on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn) });
    const out = await handlers.get("tool_call")!({ toolName: "bash", input: { command: "gh pr merge 38 --squash --delete-branch" } }, { cwd: worktree, hasUI: true, ui: { select: vi.fn() } });
    expect(out).toMatchObject({ block: true, reason: expect.stringContaining("git push origin --delete") });
    vi.unstubAllEnvs();
  });
});

describe("auto: what goes through without a judgement", () => {
  it.each([
    "ls -la src",
    "git status && git diff --stat",
    "cd app && pnpm test",
    "rg -n foo src | head -20",
    "npx tsc --noEmit",
    "cargo check 2>&1 | tail -5",
    "git branch --show-current",
    "sed -n 1,40p src/index.ts",
    "find . -name '*.ts' | wc -l",
    "gh pr view 12",
  ])("quiet: %s", (c) => expect(quietCommand(c)).toBe(true));
  it.each([
    "rm -rf dist",
    "git push origin main",
    "git branch -D old",
    "git remote add up git@x:y.git",
    "env FOO=1 rm -rf /",
    "awk 'BEGIN{system(\"rm x\")}'",
    "echo hi > ~/.zshrc",
    "find . -name '*.log' -delete",
    "sed -n 1p -i a.txt",
    "curl -X POST https://api.example.com",
    "ls $(rm -rf x)",
    "npm publish",
    "gh pr merge 3",
  ])("judged: %s", (c) => expect(quietCommand(c)).toBe(false));
});

describe("auto: the judge", () => {
  it("is asked about the job's request and the one action", () => {
    const p = judgePrompt("로그인 버튼 고쳐줘", "Run in a shell:\nrm -rf node_modules", "/w/app");
    expect(p).toContain("로그인 버튼 고쳐줘");
    expect(p).toContain("rm -rf node_modules");
    expect(p).toContain("/w/app");
  });
  it("reads its answer; anything unreadable asks", () => {
    expect(readVerdict('ok {"allow": true, "why": "빌드 산출물만 지워요"}')).toEqual({ allow: true, why: "빌드 산출물만 지워요" });
    expect(readVerdict('{"allow": "yes"}').allow).toBe(false);
    expect(readVerdict("sure").allow).toBe(false);
  });
  it("an older app's \"edits\" is auto", () => {
    expect(modeOf("edits")).toBe("auto");
    expect(modeOf("full")).toBe("full");
    expect(modeOf(undefined)).toBe("auto");
  });

  const run = async (toolName: string, input: Record<string, unknown>, reply: string | Error, cwd = "/w/app") => {
    vi.stubEnv("ONDRA_PERMISSION", "auto");
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    permissions({ registerCommand: vi.fn(), on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn) });
    const select = vi.fn(async () => "막기");
    const streamSimple = vi.fn(() => ({ result: async () => (reply instanceof Error ? Promise.reject(reply) : { content: [{ type: "text", text: reply }] }) }));
    const ctx = {
      cwd,
      hasUI: true,
      ui: { select },
      model: { id: "m" },
      modelRegistry: { streamSimple },
      sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: [{ type: "text", text: "배포 스크립트 정리해줘" }] } }] },
    };
    const out = await handlers.get("tool_call")!({ toolName, input }, ctx);
    return { out, select, streamSimple };
  };
  it("drawing in a file is an edit, looking at one is not", async () => {
    const add = [{ id: "a", x: 0, y: 0 }];
    const inside = await run("drawing", { path: "docs/flow.excalidraw", add }, "");
    expect(inside.out).toBeUndefined();
    expect(inside.streamSimple).not.toHaveBeenCalled();
    const outside = await run("drawing", { path: "/elsewhere/flow.excalidraw", add }, '{"allow": false, "why": "밖이에요"}');
    expect(outside.streamSimple).toHaveBeenCalled();
    expect(outside.out).toMatchObject({ block: true });
    expect((await run("drawing", { path: "/elsewhere/flow.excalidraw" }, "")).out).toBeUndefined();
  });
  it("edits in the folder and quiet commands go through without asking the model", async () => {
    const a = await run("edit", { path: "src/a.ts" }, "");
    expect(a.out).toBeUndefined();
    expect(a.streamSimple).not.toHaveBeenCalled();
    const b = await run("bash", { command: "pnpm test" }, "");
    expect(b.out).toBeUndefined();
    expect(b.streamSimple).not.toHaveBeenCalled();
  });
  it("what the model lets through goes; the rest is asked with its reason", async () => {
    const ok = await run("bash", { command: "rm -rf dist" }, '{"allow": true, "why": "빌드 결과만 지워요"}');
    expect(ok.out).toBeUndefined();
    expect(ok.select).not.toHaveBeenCalled();
    const no = await run("bash", { command: "git push --force origin main" }, '{"allow": false, "why": "main에 강제로 올려요"}');
    expect(no.out).toMatchObject({ block: true });
    expect(no.select.mock.calls[0][0]).toContain("AI 판단: main에 강제로 올려요");
  });
  it("a watch's command is weighed and asked like any other", async () => {
    const no = await run("monitor", { command: "while true; do git push --force origin main; sleep 60; done" }, '{"allow": false, "why": "main에 계속 강제로 올려요"}');
    expect(no.out).toMatchObject({ block: true });
    expect(no.select.mock.calls[0][0]).toContain("명령을 실행해도 될까요?");
    const quiet = await run("monitor", { command: "pnpm test" }, "");
    expect(quiet.out).toBeUndefined();
    expect(quiet.streamSimple).not.toHaveBeenCalled();
  });
  it("the model failing or outside-folder edits it won't allow: asked", async () => {
    const err = await run("bash", { command: "curl -X DELETE https://x" }, new Error("down"));
    expect(err.select).toHaveBeenCalled();
    const out = await run("write", { path: "/etc/hosts" }, '{"allow": false, "why": "시스템 파일이에요"}');
    expect(out.select).toHaveBeenCalled();
  });
});
