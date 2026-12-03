import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finalKind, messengerApp, searchLike, sendKey } from "../../extensions/lib/computer-final";
import { ComputerHostHelper, ComputerHostSession, FINAL_TITLE } from "../../extensions/lib/computer-host";

describe("finalKind: a control's name that sends or pays", () => {
  it.each([
    ["전송", "send"], ["보내기", "send"], ["메시지 보내기", "send"], ["전송하기", "send"], ["  전송 ", "send"],
    ["Send", "send"], ["send", "send"], ["Send Now", "send"], ["Send message", "send"], ["Send (3)", "send"], ["Send to Jisoo", "send"],
    ["送信", "send"], ["发送", "send"],
    ["결제", "pay"], ["결제하기", "pay"], ["12,000원 결제하기", "pay"], ["카카오페이로 결제", "pay"], ["바로 구매", "pay"],
    ["구매하기", "pay"], ["주문하기", "pay"], ["송금", "pay"], ["이체하기", "pay"],
    ["Pay", "pay"], ["Pay now", "pay"], ["Pay $12.00", "pay"], ["Pay ₩12,000", "pay"], ["Buy", "pay"], ["Buy with Apple Pay", "pay"],
    ["Purchase", "pay"], ["Place Order", "pay"], ["Place your order", "pay"], ["Confirm purchase", "pay"], ["Confirm and pay", "pay"],
    ["Transfer", "pay"], ["購入", "pay"],
  ])("%s → %s", (label, kind) => expect(finalKind(label)).toBe(kind));

  it.each([
    // more input follows (macOS's ellipsis), arranging shapes, pages about money
    "Send File…", "보내기...", "Send Backward", "Send to Back", "Purchase History", "Pay Later", "Order Details", "Payment Method",
    // the word inside a longer name, a state or a place, not a command
    "Sent", "Sender", "Payment", "Payments", "PayPal", "결제 수단", "결제 완료", "주문 내역", "보내기 취소", "전송됨", "보낸 메시지함",
    "받은 파일 전송 내역 보기 화면", "Send a message to everyone in the team channel now", "Reply", "답장", "Order", "Subscribe",
    "Save", "확인", "", undefined,
  ])("%s → nothing", (label) => expect(finalKind(label as string | undefined)).toBeUndefined());
});

describe("messengerApp", () => {
  it("knows chat apps by name, localized name, bundle ID or the bundle it opened", () => {
    expect(messengerApp("KakaoTalk")).toBe(true);
    expect(messengerApp("카카오톡")).toBe(true);
    expect(messengerApp("com.kakao.KakaoTalkMac")).toBe(true);
    expect(messengerApp("KakaoTalk.exe")).toBe(true);
    expect(messengerApp("C:\\Program Files (x86)\\Kakao\\KakaoTalk\\KakaoTalk.exe")).toBe(true);
    expect(messengerApp("kakao", "/Applications/KakaoTalk.app")).toBe(true);
    expect(messengerApp("Slack")).toBe(true);
    expect(messengerApp("메시지")).toBe(true);
  });
  it("leaves other apps alone, also ones whose names hold a chat app's", () => {
    expect(messengerApp("TextEdit", "/System/Applications/TextEdit.app")).toBe(false);
    expect(messengerApp("Mail")).toBe(false);
    expect(messengerApp("Slack Notes Exporter")).toBe(false);
    expect(messengerApp(undefined)).toBe(false);
  });
});

describe("searchLike and sendKey", () => {
  it("tells a search field from a message box", () => {
    expect(searchLike({ role: "AXTextField", subrole: "AXSearchField" })).toBe(true);
    expect(searchLike({ role: "AXTextField", placeholder: "채팅방 이름 검색" })).toBe(true);
    expect(searchLike({ role: "AXTextField", desc: "Search" })).toBe(true);
    expect(searchLike({ role: "AXTextArea", placeholder: "메시지 입력" })).toBe(false);
  });
  it("Return or Enter sends, alone or with cmd/ctrl; shift or option makes a new line", () => {
    expect(sendKey("return", [])).toBe(true);
    expect(sendKey("Enter", undefined)).toBe(true);
    expect(sendKey("return", ["cmd"])).toBe(true);
    expect(sendKey("return", ["shift"])).toBe(false);
    expect(sendKey("return", ["alt"])).toBe(false);
    expect(sendKey("tab", [])).toBe(false);
  });
});

// A chat app's two windows in one tree: the list (a search field, a chat named 결제) and a
// chat (its message box, a 전송 button with the word as text inside). Focus follows typing; an
// optional draft starts in the box, focused, as the user left it.
function chatHelper(draft = "") {
  const dir = mkdtempSync(join(tmpdir(), "cu-final-"));
  const path = join(dir, "chat.mjs"), log = join(dir, "acts.jsonl");
  writeFileSync(log, "");
  writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let box = ${JSON.stringify(draft)}, search = "", focus = ${JSON.stringify(draft ? "box" : "")}, buf = "";
const tree = () => ({ id: "app", role: "AXApplication", children: [
  { id: "chat", role: "AXWindow", title: "행동대장들", children: [
    { id: "box", role: "AXTextArea", value: box, placeholder: "메시지 입력", settable: true, ...(focus === "box" ? { focused: true } : {}) },
    { id: "send", role: "AXButton", actions: ["AXPress"], children: [{ id: "sendt", role: "AXStaticText", value: "전송" }] },
    { id: "emoji", role: "AXButton", title: "이모티콘", actions: ["AXPress"] } ] },
  { id: "list", role: "AXWindow", title: "카카오톡", children: [
    { id: "find", role: "AXTextField", placeholder: "채팅방 이름 검색", value: search, ...(focus === "find" ? { focused: true } : {}) },
    { id: "rows", role: "AXTable", children: [{ id: "r1", role: "AXRow", children: [{ id: "r1t", role: "AXStaticText", value: "결제" }] }] } ] } ] });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const req = JSON.parse(line); let result = { env };
    if (req.op === "launch") result = { pid: 42, path: req.app === "kakao" ? "/Applications/KakaoTalk.app" : "/Applications/" + req.app + ".app", env, backgroundPreserved: true };
    if (req.op === "observe") result = { tree: tree(), env };
    if (req.op === "prepare") result = { required: false };
    if (req.op === "act") {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.action) + "\\n");
      const a = req.action;
      if (a.kind === "set-value" || a.kind === "type") {
        const at = a.ref ?? focus;
        if (at === "box") box = a.kind === "set-value" ? a.value : box + a.text;
        if (at === "find") search = a.kind === "set-value" ? a.value : search + a.text;
        focus = at;
      }
      if (a.kind === "press-action" && a.ref === "send") box = "";
      result = { tree: tree(), env, backgroundPreserved: true, via: "ax" };
    }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
  return { path, log };
}

describe("ComputerHostSession: a step that sends or pays waits for the user's yes", () => {
  const open = async (app = "KakaoTalk", draft = "") => {
    const { path, log } = chatHelper(draft);
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start(app);
    const sent = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { session, sent };
  };
  // refs in the tree's order: 1 app · 2 chat window · 3 box · 4 send · 5 its text · 6 emoji · 7 list window · 8 search · 9 table · 10 row
  const refs = { box: 3, send: 4, sendText: 5, emoji: 6, search: 8, row: 10 };

  it("holds a press on 전송 until a yes, naming the chat and the words; nothing goes on no, or with no card to show", async () => {
    const { session, sent } = await open();
    await session.act({ kind: "set-value", ref: refs.box, value: "지금 감" });
    await expect(session.act({ kind: "click", ref: refs.send })).rejects.toThrow("APPROVAL_UNAVAILABLE");
    await expect(session.act({ kind: "click", ref: refs.send }, undefined, async () => false)).rejects.toThrow("APPROVAL_DENIED");
    expect(sent().map((a) => a.ref)).toEqual(["box"]);
    const confirm = vi.fn(async () => true);
    await session.act({ kind: "click", ref: refs.send }, undefined, confirm);
    expect(confirm).toHaveBeenCalledWith("KakaoTalk · 행동대장들: 「전송」 누르기\n보낼 글: “지금 감”", undefined, FINAL_TITLE);
    expect(sent().map((a) => a.ref)).toEqual(["box", "send"]);
    await session.stop();
  });

  it("holds the same press by the text inside the button, by its accessibility action, or by a key on the focused button", async () => {
    const { session } = await open("TextEdit");
    const confirm = vi.fn(async () => true);
    await session.act({ kind: "click", ref: refs.sendText }, undefined, confirm);
    await session.act({ kind: "action", ref: refs.send, name: "Press" }, undefined, confirm);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0][0]).toBe("TextEdit · 행동대장들: 「전송」 누르기");
    await session.stop();
  });

  it("holds a menu command that sends, and leaves other menus, other buttons, rows and right clicks alone", async () => {
    const { session } = await open();
    const confirm = vi.fn(async () => true);
    await session.act({ kind: "click", ref: refs.emoji }, undefined, confirm);
    await session.act({ kind: "click", ref: refs.row }, undefined, confirm);
    await session.act({ kind: "click", ref: refs.send, button: "right" }, undefined, confirm);
    await session.act({ kind: "menu", path: ["Arrange", "Send to Back"] }, undefined, confirm);
    expect(confirm).not.toHaveBeenCalled();
    await session.act({ kind: "menu", path: ["Message", "Send"] }, undefined, confirm);
    expect(confirm).toHaveBeenCalledWith("KakaoTalk · 행동대장들: 메뉴 Message › Send", undefined, FINAL_TITLE);
    await session.stop();
  });

  it("in a chat app, holds Return in the message box after typing, but not in the search field, nor shift+Return", async () => {
    const { session, sent } = await open();
    const confirm = vi.fn(async () => true);
    await session.act({ kind: "type", ref: refs.search, text: "행동" }, undefined, confirm);
    await session.act({ kind: "press", key: "return" }, undefined, confirm);
    expect(confirm).not.toHaveBeenCalled();
    await session.act({ kind: "type", ref: refs.box, text: "ㅎㅇ" }, undefined, confirm);
    await session.act({ kind: "press", key: "return", modifiers: ["shift"] }, undefined, confirm);
    expect(confirm).not.toHaveBeenCalled();
    await expect(session.act({ kind: "press", key: "return" })).rejects.toThrow("APPROVAL_UNAVAILABLE");
    await session.act({ kind: "press", key: "return" }, undefined, confirm);
    expect(confirm).toHaveBeenCalledWith("KakaoTalk · 행동대장들: 메시지 칸에서 Return — 칸의 글이 보내져요\n보낼 글: “ㅎㅇ”", undefined, FINAL_TITLE);
    expect(sent().filter((a) => a.kind === "press").length).toBe(3);
    await session.stop();
  });

  it("holds Return over the user's own unsent draft, which would go too", async () => {
    const { session } = await open("카카오톡", "내일 회의는");
    const confirm = vi.fn(async () => false);
    await expect(session.act({ kind: "press", key: "return" }, undefined, confirm)).rejects.toThrow("APPROVAL_DENIED");
    expect(confirm.mock.calls[0][0]).toContain("보낼 글: “내일 회의는”");
    await session.stop();
  });

  it("knows the chat app by the bundle it opened, and holds a line break typed into the box and a click by position over unsent text", async () => {
    const { session } = await open("kakao");
    const confirm = vi.fn(async () => true);
    await session.act({ kind: "type", ref: refs.box, text: "첫 줄\n둘째 줄" }, undefined, confirm);
    expect(confirm.mock.calls[0][0]).toContain("줄바꿈");
    await session.act({ kind: "type", ref: refs.box, text: "더" }, undefined, confirm);
    await session.act({ kind: "click-at", x: 300, y: 500 }, undefined, confirm);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0]).toContain("(300, 500)");
    await session.stop();
  });

  it("does not hold Return or a click by position outside chat apps", async () => {
    const { session } = await open("TextEdit");
    const confirm = vi.fn(async () => true);
    await session.act({ kind: "type", ref: refs.box, text: "줄\n" }, undefined, confirm);
    await session.act({ kind: "press", key: "return" }, undefined, confirm);
    await session.act({ kind: "click-at", x: 3, y: 4 }, undefined, confirm);
    expect(confirm).not.toHaveBeenCalled();
    await session.stop();
  });

  it("asks once for a batch, and the card says what comes after", async () => {
    const { session } = await open();
    const confirm = vi.fn(async () => true);
    const r = await session.steps([
      { kind: "set-value", ref: refs.box, value: "도착" },
      { kind: "click", find: "전송" },
      { kind: "wait", seconds: 0.2 },
    ], undefined, confirm) as Record<string, any>;
    expect(r.failed).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toBe("KakaoTalk · 행동대장들: 「전송」 누르기\n보낼 글: “도착” (then: wait)");
    await session.stop();
  });
});

describe("computer tool: the send card", () => {
  afterEach(() => vi.unstubAllEnvs());
  const load = (permission: string) => {
    const { path } = chatHelper();
    const bin = join(mkdtempSync(join(tmpdir(), "cu-final-bin-")), "helper.mjs");
    writeFileSync(bin, `#!${process.execPath}\nimport(${JSON.stringify(path)});\n`);
    chmodSync(bin, 0o755);
    vi.stubEnv("ONDRA_COMPUTER_HOST", "1");
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", bin);
    vi.stubEnv("APP_WORKER_ID", "job");
    vi.stubEnv("APP_ARTIFACTS_DIR", realpathSync(mkdtempSync(join(tmpdir(), "cu-final-art-"))));
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", undefined);
    vi.stubEnv("ONDRA_PERMISSION", permission);
    return import("../../extensions/computer").then(({ default: computer }) => {
      let tool: any;
      const hooks = new Map<string, (...a: any[]) => any>();
      computer({ registerTool: (t: any) => (tool = t), on: (e: string, h: any) => hooks.set(e, h) });
      hooks.get("session_start")!();
      return { call: (input: unknown, ctx: unknown) => tool.execute("call", input, undefined, undefined, ctx), close: () => hooks.get("session_shutdown")!() };
    });
  };

  it("shows its own title in auto mode, and goes through without one on full access (the user granted it for the job)", async () => {
    for (const permission of ["auto", "full"]) {
      const { call, close } = await load(permission);
      const confirm = vi.fn(async () => true);
      const ctx = { hasUI: true, ui: { confirm } };
      await call({ action: "start", app: "KakaoTalk" }, ctx);
      const out = await call({ action: "act", steps: [{ kind: "set-value", ref: 3, value: "ㅎㅇ" }, { kind: "click", ref: 4 }] }, ctx);
      expect(out.isError).toBeUndefined();
      if (permission === "auto") expect(confirm).toHaveBeenCalledWith(FINAL_TITLE, "KakaoTalk · 행동대장들: 「전송」 누르기\n보낼 글: “ㅎㅇ”", { signal: undefined, timeout: 600_000 });
      else expect(confirm).not.toHaveBeenCalled();
      await close();
    }
  });
});
