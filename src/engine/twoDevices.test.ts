import { reconcile } from "solid-js/store";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const A = "a".repeat(64);
const B = "b".repeat(64);
const posted = vi.fn(async () => ({ id: "posted" }));

type Hear = (ev: Record<string, unknown>) => void;
interface Device {
  id: string;
  name: string;
  hear: Hear;
  inbound: Map<number, string>;
  m: Awaited<ReturnType<typeof load>>;
}
const devices = new Map<string, Device>();
let conns = 0;
const later = (f: () => void) => setTimeout(f, 5);
const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

function net(me: string) {
  const dev = () => devices.get(me)!;
  return {
    inTauri: true,
    fsDirs: async (path: string) => (me === B && path === "/h" ? ["work"] : []),
    fsMakeDir: async () => {},
    farStat: async (path: string) => me === B && path === "/b/pomo/clip.mp4" ? { size: 3, modified: 1, dir: false } : null,
    farPiece: async () => ({ data: "YWJj", size: 3, modified: 1 }),
    farCached: async () => null,
    farPut: async (kind: string) => me === A && kind === "attachment" ? "/cache/out.mp4" : "",
    discordApi: posted,
    onRemote: async (fn: Hear) => ((dev().hear = fn), () => {}),
    remoteStart: async () => {},
    remoteAwake: async () => {},
    remoteDevices: async () => [],
    remoteForget: async () => [],
    remoteHostName: async () => dev().name,
    engineInfo: async () => ({ enginePath: "/e", engineVersion: "1", dataDir: "/d", home: "/h", browser: false, computer: false }),
    agentSpawn: () => new Promise(() => {}),
    remoteCmd: async (cmd: Record<string, unknown>) => {
      const them = devices.get(String(cmd.peer ?? ""));
      if (cmd.cmd === "dial" && them && !cmd.bye) {
        const conn = ++conns;
        them.inbound.set(conn, me);
        later(() => them.hear({ ev: "open", conn, device: { id: me, name: dev().name, both: true } }));
        later(() => dev().hear({ ev: "peer", peer: them.id, state: "ok" }));
      } else if (cmd.cmd === "peer-send" && them) {
        const conn = [...them.inbound].find(([, from]) => from === me)?.[0];
        const data = wire(cmd.data);
        if (conn) later(() => them.hear({ ev: "msg", conn, data }));
      } else if (cmd.cmd === "send") {
        const to = devices.get(dev().inbound.get(Number(cmd.conn)) ?? "");
        const data = wire(cmd.data);
        if (to) later(() => to.hear({ ev: "peer-msg", peer: me, data }));
      }
    },
  };
}

async function load() {
  return {
    store: await import("../state/store"),
    mirror: await import("../state/mirror"),
    remote: await import("./remote"),
    hosts: await import("./hosts"),
    captain: await import("./captain"),
    view: await import("../state/viewState"),
    drafts: await import("../state/drafts"),
    shared: await import("../state/shared"),
    settings: await import("./appSettings"),
    tasks: await import("./tasks"),
    rpc: await import("./rpc"),
    places: await import("./agentPlaces"),
    agentJobs: await import("./agentJobs"),
    aside: await import("./aside"),
    hands: await import("./discordHands"),
    shelf: await import("../state/shelf"),
    projects: await import("../state/projects"),
    results: await import("./results"),
    routines: await import("./routines"),
    memory: await import("./memory"),
    book: await import("../state/memoryBook"),
    runs: await import("./farRuns"),
  };
}

async function device(id: string, name: string, other: string, otherName: string): Promise<Device> {
  vi.resetModules();
  vi.doMock("../lib/native", async (orig) => ({ ...(await orig<object>()), ...net(id) }));
  vi.doMock("../ui/AccountPicker", () => ({ accountName: (a: { id: string }) => a.id, service: (p: string) => p }));
  vi.doMock("../views/farPages", async () => {
    const { state } = await import("../state/store");
    const { inLang, t } = await import("../i18n");
    return { farPage: async (tab: string, l: "ko" | "en") => inLang(l, () => ({ groups: [{ title: `${tab} · ${t("모든 작업")}`, rows: (state.routines ?? []).map((r) => ({ title: r.title })) }] })) };
  });
  const d: Device = { id, name, hear: () => {}, inbound: new Map(), m: undefined as never };
  devices.set(id, d);
  d.m = await load();
  const { setState, freshState } = d.m.store;
  setState(reconcile(freshState()));
  setState("settings", "hosts", [{ id: other, name: otherName }]);
  return d;
}

const wait = (f: () => void) => vi.waitFor(f, { timeout: 1500, interval: 20 });
let a: Device;
let b: Device;
const theirs = `h:${B}:home`;

beforeAll(async () => {
  a = await device(A, "노트북", B, "맥북프로");
  b = await device(B, "맥북프로", A, "노트북");
  b.m.store.setState("projects", [{ id: "pomo", space: "home", name: "pomo", folder: "/b/pomo" }]);
  a.m.store.setState("projects", [{ id: "mine", space: "home", name: "mine", folder: "/a/mine" }]);
  a.m.remote.initRemote();
  b.m.remote.initRemote();
  await wait(() => {
    expect(a.m.mirror.mirror.hosts[B]?.status).toBe("ok");
    expect(b.m.mirror.mirror.hosts[A]?.status).toBe("ok");
    expect(a.m.store.state.spaces.some((s) => s.id === theirs)).toBe(true);
  });
}, 60_000);
afterAll(() => vi.resetModules());

describe("the main chat is one chat on both devices", () => {
  it("what was typed on B's main shows in B's workspace on A, live", async () => {
    b.m.captain.throwThought("내일 배포 준비해 줘", "home");
    await wait(() => expect(a.m.shared.chatIn(theirs).map((m) => m.text)).toContain("내일 배포 준비해 줘"));
    const reply = b.m.store.state.captain[b.m.store.state.captain.length - 1];
    expect(reply.from).toBe("captain");
    b.m.store.setState("captain", (m) => m.id === reply.id, { pending: false, error: undefined, reply: "준비할게요" });
    await wait(() => expect(a.m.shared.chatIn(theirs).find((m) => m.id === reply.id)?.reply).toBe("준비할게요"));
  });

  it("what A types in B's workspace goes to B's main and shows on both at once", async () => {
    const replyId = a.m.captain.throwThought("테스트도 돌려 줘", theirs);
    expect(a.m.shared.chatIn(theirs).some((m) => m.text === "테스트도 돌려 줘")).toBe(true);
    await wait(() => {
      const mine = b.m.store.state.captain.filter((m) => m.space === "home" && !m.project);
      expect(mine.some((m) => m.from === "me" && m.text === "테스트도 돌려 줘")).toBe(true);
      expect(mine[mine.length - 1].id).toBe(replyId);
    });
    expect(a.m.store.state.captain.some((m) => m.text === "테스트도 돌려 줘")).toBe(false);
    expect(a.m.shared.chatIn("home").some((m) => m.text === "테스트도 돌려 줘")).toBe(false);
    await wait(() => expect(a.m.shared.chatIn(theirs).filter((m) => m.text === "테스트도 돌려 줘")).toHaveLength(1));
  });

  it("a project's chat of B is the same chat on A", async () => {
    b.m.captain.throwThought("타이머 고쳐 줘", "home", { project: "pomo" });
    await wait(() => expect(a.m.shared.chatIn(theirs, `r:${B}:pomo`).map((m) => m.text)).toContain("타이머 고쳐 줘"));
    expect(a.m.shared.chatIn(theirs).map((m) => m.text)).not.toContain("타이머 고쳐 줘");
  });

  it("main's question on B shows in its chat on A and A's answer goes back to B", async () => {
    const key = "home";
    b.m.store.setState("decisions", (l) => [...l, { id: "q1", taskId: `main:${key}`, at: 1, question: "어느 브랜치?", options: [{ id: "x", label: "main" }, { id: "y", label: "dev" }], context: [], kind: "ask" }]);
    await wait(() => expect(a.m.store.allDecisions().find((d) => d.id === "q1")?.taskId).toBe(`main:${theirs}`));
    expect(a.m.store.allDecisions().some((d) => d.taskId === "main:home")).toBe(false);
    await a.m.tasks.decide("q1", "y");
    await wait(() => expect(b.m.store.state.decisions.some((d) => d.id === "q1")).toBe(false));
    await wait(() => expect(b.m.store.state.captain.some((m) => m.from === "me" && m.text?.endsWith("→ dev"))).toBe(true));
  });

  it("stop and clear from A act on B's main", async () => {
    b.m.captain.throwThought("하나 더", "home");
    await wait(() => expect(a.m.shared.chatIn(theirs).some((m) => m.text === "하나 더")).toBe(true));
    await a.m.captain.resetMain(theirs);
    await wait(() => expect(b.m.store.state.chatCleared?.home).toBeGreaterThan(0));
  });

  it("the Discord agent's chat shows on A as that agent's, never in main", async () => {
    b.m.store.setState("captain", (l) => [...l, { id: "ag1", at: Date.now(), space: "home", project: "@agent", from: "me", text: "에이전트 채널 얘기" }]);
    b.m.captain.throwThought("에이전트 다음 말", "home");
    await wait(() => expect(a.m.shared.chatIn(theirs, "@agent").map((m) => m.text)).toContain("에이전트 채널 얘기"));
    expect(a.m.shared.chatIn(theirs).some((m) => m.text === "에이전트 채널 얘기")).toBe(false);
    await wait(() => expect(a.m.mirror.mirror.hosts[B].agent?.name).toBe("메타몽"));
  });
});

describe("screen state follows the workspace", () => {
  it("a sidebar fold made on B shows on A, and one made on A shows on B", async () => {
    const [bFold, setBFold] = b.m.view.kept(() => b.m.view.inSpace("home", "fold/p:pomo"), false);
    setBFold(true);
    const [aFold, setAFold] = a.m.view.kept(() => a.m.view.inSpace(theirs, `fold/p:r:${B}:pomo`), false);
    await wait(() => expect(aFold()).toBe(true));
    setAFold(false);
    await wait(() => expect(bFold()).toBe(false));
  });

  it("canvas card positions move on both", async () => {
    b.m.shared.setCanvasPos("home", "p:pomo", { x: 40, y: 80 });
    await wait(() => expect(a.m.shared.canvasPos(theirs, `p:r:${B}:pomo`)).toEqual({ x: 40, y: 80 }));
    a.m.shared.setCanvasPos(theirs, "main", { x: -10, y: 5 });
    await wait(() => expect(b.m.store.state.canvas?.["home:main"]).toEqual({ x: -10, y: 5 }));
  });

  it("values naming B's projects read as its projects on A (unfolded lanes, the board)", async () => {
    const [, setB] = b.m.view.kept(() => b.m.view.inSpace("home", "canvas.unfolded"), [] as string[]);
    setB(["pomo"]);
    const [aGet] = a.m.view.kept(() => a.m.view.inSpace(theirs, "canvas.unfolded"), [] as string[]);
    await wait(() => expect(aGet()).toEqual([`r:${B}:pomo`]));
    const [, setBoardB] = b.m.view.kept(() => b.m.view.inSpace("home", "reqBoard"), false);
    setBoardB(true);
    const [boardA] = a.m.view.kept(() => a.m.view.inSpace(theirs, "reqBoard"), false);
    await wait(() => expect(boardA()).toBe(true));
  });

  it("text typed but not sent in B's main shows in A's input for it, and back", async () => {
    b.m.drafts.setDraft("main:home", "아직 안 보낸 말");
    await wait(() => expect(a.m.drafts.draftOf(`main:${theirs}`)?.text).toBe("아직 안 보낸 말"));
    a.m.drafts.setDraft(`main:${theirs}`, "A에서 고친 말");
    await wait(() => expect(b.m.drafts.draftOf("main:home")?.text).toBe("A에서 고친 말"));
  });

  it("A's own workspace state stays A's", () => {
    const [, setMine] = a.m.view.kept(() => a.m.view.inSpace("home", "fold/projects"), false);
    setMine(true);
    const [bSees] = b.m.view.kept(() => b.m.view.inSpace("home", "fold/projects"), false);
    expect(bSees()).toBe(false);
  });
});

describe("another device's app settings", () => {
  it("A sees B's settings and a change made on A applies on B", async () => {
    b.m.store.setState("settings", "theme", "dark");
    await wait(() => expect(a.m.shared.farSettings(B)?.theme).toBe("dark"));
    await a.m.shared.setFarSetting(B, "theme", "light");
    await wait(() => expect(b.m.store.state.settings.theme).toBe("light"));
    await a.m.shared.setFarSetting(B, "instructions", "항상 한국어로");
    await wait(() => expect(b.m.store.state.settings.instructions).toBe("항상 한국어로"));
    expect(a.m.store.state.settings.instructions).not.toBe("항상 한국어로");
  });

  it("A sees B's agent settings as B has them, and follows when B changes them", async () => {
    b.m.store.setState("settings", "agent", { on: false, name: "도리", ownerId: "42", channels: ["c1"], places: [{ channel: "c1", label: "#orbit · 서버", space: "home" }] });
    await wait(() => expect(a.m.mirror.mirror.hosts[B].agent?.settings).toMatchObject({ token: false, ownerId: "42", others: true, channels: ["c1"], places: [{ channel: "c1", label: "#orbit · 서버", space: "home" }], spaces: { home: { label: "개인" } } }));
    expect(a.m.mirror.mirror.hosts[B].agent?.settings?.space).toBeUndefined();
    expect(a.m.mirror.mirror.hosts[B].agent?.name).toBe("도리");
    b.m.store.setState("settings", "agent", "others", false);
    await wait(() => expect(a.m.mirror.mirror.hosts[B].agent?.settings?.others).toBe(false));
    expect(a.m.store.state.settings.agent?.name).not.toBe("도리");
  });

  it("A asks for a tab of B's settings and gets B's own, in A's language", async () => {
    b.m.store.setState("routines", [{ id: "r1", space: "home", title: "아침 PR 정리" }] as never);
    a.m.store.setState("routines", [{ id: "r2", space: "home", title: "A의 루틴" }] as never);
    expect(await a.m.hosts.askHost(B, "settingsPage", ["routines", "en"])).toEqual({ groups: [{ title: "routines · All jobs", rows: [{ title: "아침 PR 정리" }] }] });
    b.m.store.setState("routines", [] as never);
    a.m.store.setState("routines", [] as never);
  });

  it("only what the settings page offers can be changed from afar", async () => {
    await expect(a.m.shared.setFarSetting(B, "hosts", [])).rejects.toThrow();
    await expect(a.m.shared.setFarSetting(B, "agent.on", true)).rejects.toThrow();
    expect(b.m.store.state.settings.hosts?.length).toBe(1);
  });
});

describe("the Discord agent on A, in a channel placed in B's workspace: B talks for it", () => {
  const channel = "111111";
  const discord = { channel, message: "222222" };

  it("B says it can, and takes the agent's words only from the device that holds the bot", async () => {
    await wait(() => expect(a.m.mirror.mirror.hosts[B].info?.agentTalk).toBe(true));
    await expect(a.m.hosts.askHost(B, "agentSay", [{ space: "home", project: "@agent", text: "몰래" }])).rejects.toThrow("bad request");
    a.m.store.setState("settings", "agent", { on: true, name: "메타몽", places: [{ channel, space: theirs }] });
    await wait(() => expect(b.m.mirror.mirror.hosts[A].hub?.on).toBe(true));
    expect(a.m.places.talkHost(a.m.store.state.settings.agent!, channel)).toBe(B);
    expect(a.m.places.agentHome(a.m.store.state.settings.agent!, channel)).toBe(theirs);
  });

  it("words that reach B after A gave up waiting are refused, so the work is not done twice", async () => {
    const before = b.m.store.state.captain.length;
    await expect(a.m.hosts.askHost(B, "agentSay", [{ space: "home", project: "@agent", text: "늦은 말", discord, by: Date.now() - 1 }])).rejects.toThrow("too late");
    expect(b.m.store.state.captain.length).toBe(before);
  });

  it("the words go to B's agent chat with where they came from; its reply is told on A once", async () => {
    const told: string[] = [];
    const off = a.m.hosts.onFarMainSaid((id) => told.push(id));
    const replyId = a.m.captain.throwThought("배포 준비해 줘", theirs, { project: "@agent", note: "(Ondra) 메모", discord, endNote: "끝 줄" });
    await wait(() => {
      const chat = b.m.store.state.captain.filter((m) => m.space === "home" && m.project === "@agent");
      expect(chat.find((m) => m.from === "me" && m.text === "배포 준비해 줘")?.discord).toEqual(discord);
      expect(chat[chat.length - 1].id).toBe(replyId);
    });
    expect(a.m.store.state.captain.some((m) => m.text === "배포 준비해 줘")).toBe(false);
    b.m.store.setState("captain", (m) => m.id === replyId, { pending: false, error: undefined, reply: "준비할게" });
    await wait(() => expect(told).toEqual([replyId]));
    b.m.store.setState("captain", (m) => m.id === replyId, { reply: "준비할게!" });
    await wait(() => expect(a.m.shared.chatIn(theirs, "@agent").find((m) => m.id === replyId)?.reply).toBe("준비할게!"));
    expect(told).toEqual([replyId]);
    off();
  });

  it("a question its chat on B asks is the agent's on A, and A's answer goes back", async () => {
    b.m.store.setState("decisions", (l) => [...l, { id: "q-ag", taskId: "main:home~@agent", at: 1, question: "어디에 배포?", options: [{ id: "x", label: "dev" }, { id: "y", label: "prod" }], context: [], kind: "ask" }]);
    await wait(() => expect(a.m.agentJobs.decisionById("q-ag")?.taskId).toBe(`main:${theirs}~@agent`));
    await a.m.tasks.decide("q-ag", "x");
    await wait(() => expect(b.m.store.state.decisions.some((d) => d.id === "q-ag")).toBe(false));
  });

  it("its small questions are asked on B", async () => {
    await expect(a.m.aside.oneShot(theirs, "~", "한 줄로")).rejects.toThrow("에이전트를 실행할 수 없어요");
  });

  it("the bot on A can only attach files fetched from B for its assigned chat", async () => {
    expect(await b.m.hands.discordHands("captain:home~@agent", { action: "nope" })).toMatchObject({ error: expect.stringContaining("unknown action nope") });
    await b.m.rpc.refreshEngine();
    expect(await a.m.hosts.askHost(B, "far.stat", ["/b/pomo/clip.mp4"])).toMatchObject({ size: 3 });
    const send = (files: string[], to = channel) => b.m.hands.discordHands("captain:home~@agent", { action: "send", channel: to, text: "x", files });
    expect(await send(["/b/secret.png"])).toMatchObject({ error: expect.stringContaining("Could not fetch") });
    expect(await send(["/b/pomo/clip.mp4", "/a/mine/private.mp4"])).toHaveProperty("error");
    expect(await send(["/b/pomo/clip.mp4"], "9999")).toHaveProperty("error");
    expect(posted).not.toHaveBeenCalled();
    expect(await send(["/b/pomo/clip.mp4"])).toMatchObject({ sent: ["posted"] });
    expect(posted).toHaveBeenCalledWith("POST", "/channels/111111/messages", expect.anything(), ["/cache/out.mp4"]);
  });

  it("once A lets the bot go, B takes no more words for it, and A keeps the talk itself", async () => {
    a.m.store.setState("settings", "agent", "on", false);
    await wait(() => expect(b.m.mirror.mirror.hosts[A].hub?.on).toBe(false));
    await expect(a.m.hosts.askHost(B, "agentSay", [{ space: "home", project: "@agent", text: "몰래" }])).rejects.toThrow("bad request");
    a.m.store.setState("settings", "agent", undefined!);
  });
});

describe("a workspace of B is worked on from A as if sitting at B", () => {
  const there = `r:${B}:`;
  beforeAll(async () => {
    a.m.store.setState("space", theirs);
    await wait(() => expect(a.m.shelf.hasApp(B)).toBe(true));
  });
  afterAll(() => a.m.store.setState("space", "home"));

  it("projects are added, renamed, reordered and removed there", async () => {
    const id = await a.m.shelf.onHost<string>(B, "addProject", theirs, "~/work");
    await wait(() => expect(a.m.store.projectsShown(theirs).map((p) => p.id)).toContain(there + id));
    a.m.projects.nameProject(there + id, "새 이름");
    await wait(() => expect(a.m.store.projectById(there + id)?.name).toBe("새 이름"));
    a.m.projects.orderProject(theirs, there + id, 0);
    await wait(() => expect(b.m.store.projectsShown("home").map((p) => p.id)).toEqual([id, "pomo"]));
    await wait(() => expect(a.m.store.projectsShown(theirs).map((p) => p.id)).toEqual([there + id, `${there}pomo`]));
    a.m.projects.dropProject(there + id);
    await wait(() => expect(b.m.store.projectById(id)).toBeUndefined());
    await wait(() => expect(a.m.store.projectsShown(theirs).map((p) => p.id)).toEqual([`${there}pomo`]));
    expect(a.m.store.projectsIn("home").map((p) => p.id)).toEqual(["mine"]);
  });

  it("its folders are listed for the folder picker", async () => {
    expect(await a.m.shelf.askApp(B, "dirs", ["~"])).toEqual({ path: "~", dirs: ["work"] });
  });

  it("results show, get pinned, removed and brought back", async () => {
    b.m.store.setState("results", [{ id: "res", taskId: "none", space: "home", project: "pomo", title: "결과", answers: [], at: 5 }]);
    await wait(() => expect(a.m.results.resultsIn(theirs).map((r) => [r.id, r.project])).toEqual([["res", `${there}pomo`]]));
    expect(a.m.results.resultsIn("home")).toEqual([]);
    a.m.results.pinResult("res", true);
    await wait(() => expect(b.m.store.state.results?.[0].pinned).toBe(true));
    const gone = a.m.results.removeResults(["res"]);
    await wait(() => expect(b.m.store.state.results).toEqual([]));
    a.m.results.restoreResults(gone);
    await wait(() => expect(b.m.store.state.results?.map((r) => [r.id, r.space, r.project])).toEqual([["res", "home", "pomo"]]));
  });

  it("a routine there is turned off, edited and deleted, the agent's too", async () => {
    const id = b.m.routines.addRoutine({ space: "home", title: "아침", prompt: "확인해", when: { kind: "daily", time: "09:00" }, mode: "fresh", agent: { channel: "c" } } as never);
    await wait(() => expect(a.m.routines.routineById(id)?.space).toBe(theirs));
    a.m.routines.saveRoutine(id, { enabled: false });
    await wait(() => expect(b.m.routines.routineById(id)?.enabled).toBe(false));
    a.m.routines.saveRoutine(id, { title: "저녁" });
    await wait(() => expect(b.m.routines.routineById(id)?.title).toBe("저녁"));
    a.m.routines.removeRoutine(id);
    await wait(() => expect(b.m.routines.routineById(id)).toBeUndefined());
  });

  it("memory there is read, added, changed and deleted, and A's own stays apart", async () => {
    a.m.store.setState("memory", []);
    b.m.store.setState("memory", []);
    a.m.book.openBook();
    await a.m.shelf.onHost(B, "addMemory", "테스트는 빠르게", "space", { space: "home", kind: "rule" });
    await wait(() => expect(a.m.book.bookMemory().map((m) => [m.text, m.space])).toEqual([["테스트는 빠르게", "home"]]));
    const id = a.m.book.bookMemory()[0].id;
    a.m.memory.updateMemory(id, "테스트는 꼼꼼하게");
    await wait(() => expect(b.m.store.state.memory[0].text).toBe("테스트는 꼼꼼하게"));
    a.m.memory.setMemory(id, { importance: 5 });
    await wait(() => expect(b.m.store.state.memory[0].importance).toBe(5));
    a.m.memory.setMemory(id, { by: "agent", paths: ["src/**"] });
    await wait(() => expect(b.m.store.state.memory[0]).toMatchObject({ by: "agent", paths: ["src/**"] }));
    a.m.memory.setMemory(id, { paths: [] });
    await wait(() => expect(b.m.store.state.memory[0].paths).toBeUndefined());
    a.m.memory.removeMemory(id);
    await wait(() => expect(a.m.book.bookMemory()).toEqual([]));
    expect(a.m.store.state.memory).toEqual([]);
  });

  it("a side chat beside its main is that device's", async () => {
    a.m.aside.continueInSide(`main:${theirs}`, "이거 뭐야?", "타이머예요");
    await wait(() => expect(a.m.aside.sideOf(`main:${theirs}`).map((m) => m.text)).toEqual(["이거 뭐야?", "타이머예요"]));
    expect(b.m.aside.sideOf("main:home")).toHaveLength(2);
    expect(a.m.store.state.side ?? []).toEqual([]);
    a.m.aside.clearSide(`main:${theirs}`);
    await wait(() => expect(a.m.aside.sideOf(`main:${theirs}`)).toEqual([]));
  });

  it("the account main uses is the one picked on either device", async () => {
    b.m.store.setState("accounts", [{ ...b.m.store.accountBase(), id: "acc", space: "home", label: "", providers: ["anthropic"] }]);
    await a.m.shelf.onHost(B, "pickAccount", theirs, "acc");
    await wait(() => expect(a.m.shelf.shelf(B, "picks")?.[theirs]).toMatchObject({ account: "acc" }));
    await expect(a.m.shelf.askApp(B, "pickAccount", [theirs, "nobody"])).rejects.toThrow("bad request");
  });

  it("a job there goes into a project there", async () => {
    b.m.store.setState("tasks", (l) => [...l, { ...b.m.store.state.tasks[0], id: "loose", space: "home", title: "일", status: "done", entries: [], plan: [], shells: [], createdAt: 1, ask: "", cwd: "/b" } as never]);
    await wait(() => expect(a.m.store.taskById("loose")?.host).toBe(B));
    expect(a.m.projects.canFile(a.m.store.taskById("loose")!, `${there}pomo`)).toBe(true);
    expect(a.m.projects.canFile(a.m.store.taskById("loose")!, "mine")).toBe(false);
    a.m.projects.fileJob(a.m.store.taskById("loose")!, `${there}pomo`);
    await wait(() => expect(b.m.store.taskById("loose")?.project).toBe("pomo"));
  });
});

describe("a workspace shared with a device kept to some workspaces", () => {
  const work = `h:${B}:work`;
  const res = (id: string, space: string) => ({ id, space, title: id, at: 1, answers: [] }) as never;
  beforeAll(async () => {
    b.m.store.setState("spaces", (l) => (l.some((x) => x.id === "work") ? l : [...l, { ...l[0], id: "work", label: "회사" } as never]));
    b.m.store.setState("projects", (l) => [...(l ?? []), { id: "secret", space: "work", name: "secret", folder: "/b/secret" }]);
    b.m.store.setState("results", [res("mine", "home"), res("theirs", "work")]);
    b.m.store.setState("memory", []);
    b.m.memory.addMemory("집에서는 조용히", "space", { space: "home", quiet: true });
    b.m.memory.addMemory("회사 비밀", "space", { space: "work", quiet: true });
    b.m.memory.addMemory("어디서나", "global", { quiet: true });
    b.m.captain.throwThought("회사 얘기", "work");
    a.m.shelf.openShelves(B, "memory", "journal", "now", "tidy");
    await wait(() => {
      expect(Object.keys(a.m.shelf.shelf(B, "results") ?? {})).toHaveLength(2);
      expect(a.m.shared.chatIn(work).some((m) => m.text === "회사 얘기")).toBe(true);
    });
    b.m.remote.shareSpace(A, "work", false);
    await wait(() => expect(a.m.mirror.mirror.hosts[B]?.info?.part).toBe(true));
  });
  afterAll(() => b.m.remote.setDeviceSpaces(A, undefined));

  it("leaves only that workspace there: its chat, results and memory", async () => {
    expect(b.m.store.state.settings.deviceSpaces?.[A]).toEqual(["home"]);
    await wait(() => {
      expect(a.m.mirror.mirror.hosts[B]?.info?.spaces.map((s) => s.id)).toEqual(["home"]);
      expect(Object.keys(a.m.shelf.shelf(B, "results") ?? {})).toEqual(["mine"]);
      expect((Object.values(a.m.shelf.shelf(B, "memory") ?? {}) as { text: string }[]).map((m) => m.text)).toEqual(["집에서는 조용히"]);
      expect(a.m.mirror.mirror.hosts[B]?.chat?.every((m) => m.space === theirs)).toBe(true);
      expect(Object.keys(a.m.shelf.shelf(B, "picks") ?? {})).toEqual([theirs]);
      expect(a.m.mirror.mirror.hosts[B]?.projects?.map((p) => p.id)).toEqual(["pomo"]);
    });
    expect(a.m.mirror.mirror.hosts[B]?.settings).toBeUndefined();
    expect(a.m.mirror.mirror.hosts[B]?.agent).toBeUndefined();
  });

  it("main, results, memory and projects work in it as before", async () => {
    a.m.captain.throwThought("같이 쓰는 메인", theirs);
    await wait(() => expect(b.m.store.state.captain.some((m) => m.text === "같이 쓰는 메인" && m.space === "home")).toBe(true));
    const id = b.m.store.state.memory.find((m) => m.text === "집에서는 조용히")!.id;
    a.m.memory.updateMemory(id, "집에서는 아주 조용히");
    await wait(() => expect(b.m.store.state.memory.find((m) => m.id === id)?.text).toBe("집에서는 아주 조용히"));
    await a.m.shelf.askApp(B, "renameProject", ["pomo", "포모"]);
    expect(b.m.store.projectById("pomo")?.name).toBe("포모");
    await a.m.shelf.askApp(B, "removeResults", [["mine"]]);
    await wait(() => expect(b.m.store.state.results?.map((r) => r.id)).toEqual(["theirs"]));
  });

  it("refuses everything outside it, whatever is asked", async () => {
    const no = "그 워크스페이스는 쓸 수 없어요";
    const app = (fn: string, ...args: unknown[]) => a.m.hosts.askHost(B, `app.${fn}`, args);
    const secret = b.m.store.state.memory.find((m) => m.text === "회사 비밀")!.id;
    const everywhere = b.m.store.state.memory.find((m) => m.text === "어디서나")!.id;
    await expect(app("removeResults", ["theirs"])).rejects.toThrow(no);
    await expect(app("updateMemory", secret, "x")).rejects.toThrow(no);
    await expect(app("updateMemory", everywhere, "x")).rejects.toThrow(no);
    await expect(app("addMemory", "x", "global", {})).rejects.toThrow(no);
    await expect(app("addMemory", "x", "project", { space: "home", project: "/b/secret" })).rejects.toThrow(no);
    await expect(app("renameProject", "secret", "x")).rejects.toThrow(no);
    await expect(app("addProject", "work", "/b/x")).rejects.toThrow(no);
    await expect(app("askBtw", "main:work", "?", [])).rejects.toThrow(no);
    await expect(app("context", "captain:work", "")).rejects.toThrow(no);
    await expect(app("memoryHistory")).rejects.toThrow(no);
    await expect(app("restoreMemoryAt", "abc", "home")).rejects.toThrow(no);
    await expect(app("run", "x")).rejects.toThrow(no);
    await expect(a.m.shelf.askApp(B, "memoryHistory", [])).rejects.toThrow("일부 워크스페이스만");
    await expect(a.m.hosts.viaHost(B, "say", [{ space: "work", text: "몰래", me: "x1", reply: "x2" }])).rejects.toThrow();
    await expect(a.m.hosts.viaHost(B, "ui", ["sp:work/fold", 1])).rejects.toThrow();
    await expect(a.m.hosts.viaHost(B, "setSetting", ["theme", "dark"])).rejects.toThrow();
    await expect(a.m.hosts.askHost(B, "settingsPage", ["routines", "ko"])).rejects.toThrow("bad request");
    await expect(a.m.hosts.askHost(B, "far.ptyOpen", ["p1", { space: "work" }, 80, 24])).rejects.toThrow();
    expect(b.m.store.state.captain.some((m) => m.text === "몰래")).toBe(false);
  });

  it("shared again, everything of it is back, and new workspaces come along", async () => {
    b.m.remote.shareSpace(A, "work", true);
    expect(b.m.store.state.settings.deviceSpaces?.[A]).toBeUndefined();
    await wait(() => {
      expect(a.m.mirror.mirror.hosts[B]?.info?.part).toBe(false);
      expect(a.m.mirror.mirror.hosts[B]?.settings).toBeDefined();
      expect(a.m.shared.chatIn(work).some((m) => m.text === "회사 얘기")).toBe(true);
      expect(Object.keys(a.m.shelf.shelf(B, "results") ?? {})).toEqual(["theirs"]);
    });
  });
});

describe("a device that doesn't share its chats (an older Ondra)", () => {
  it("what is typed in its workspace's main never becomes a job there as typed: main says why", async () => {
    await a.m.hosts.tellHost(B, { t: "watch", projects: [], sessions: true });
    await new Promise((f) => setTimeout(f, 50));
    a.m.mirror.setMirror("hosts", B, "chat", undefined);
    a.m.store.setState("settings", "hosts", (l) => (l ?? []).map((h) => ({ ...h, same: undefined })));
    await a.m.rpc.refreshEngine();
    expect(a.m.shared.farOf(theirs)).toBeUndefined();
    const jobs = b.m.store.state.tasks.length;
    const replyId = a.m.captain.throwThought("옮기기 화면 좀 바꿔 줘", theirs);
    await wait(() => expect(a.m.shared.chatIn(theirs).find((m) => m.id === replyId)?.error).toBe("맥북프로의 메인에 보낼 수 없어요 · 그 기기의 Ondra를 업데이트해 주세요"));
    expect(b.m.store.state.tasks.length).toBe(jobs);
    await a.m.hosts.tellHost(B, { t: "watch", projects: ["pomo"], sessions: true, same: true, agent: true });
  });
});

describe("settings of B, changed from A", () => {
  it("follows long work on B from A", async () => {
    const far = (d: Device) => d.m.runs;
    let finish!: (v: unknown) => void;
    const { run } = far(b).beginRun((say) => (say({ url: "https://sign.in" }), new Promise((f) => (finish = f))));
    const heard = new Set<unknown>();
    const end = far(a).followRun(B, run, (s) => (heard.add(s.url), finish({ ok: true })), { every: 5 });
    await expect(end).resolves.toEqual({ ok: true });
    expect([...heard]).toEqual(["https://sign.in"]);
  });
});
