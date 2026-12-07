import { beforeEach, describe, expect, it } from "vitest";
import { reconcile } from "solid-js/store";
import { agentPlacesNone, freshState, setState } from "../state/store";
import { agentHome, deviceAccounts, placeChoices, placeFor, placeNote, talkHost } from "./agentPlaces";
import { setMirror } from "../state/mirror";
import type { AgentSettings } from "../state/types";

const MB = "b".repeat(64);
const name = (id: string) => (id === MB ? "MacBook" : "Mac");

beforeEach(() => {
  setState(reconcile(freshState()));
  setMirror("hosts", reconcile({}));
  setState("spaces", [
    { id: "home", label: "개인", folder: "~", rules: "" },
    { id: "side", label: "사이드", folder: "~", rules: "" },
    { id: `h:${MB}:work`, label: "회사", folder: "~", rules: "", host: MB },
    { id: `h:${MB}:home`, label: "개인", folder: "~", rules: "", host: MB },
  ]);
  setState("settings", "hosts", [{ id: MB, name: "MacBook" }]);
  setState("projects", [{ id: "orbit", space: "home", name: "orbit", folder: "/o" }]);
  setState("settings", "hostProjects", [{ host: MB, id: "crm", space: `h:${MB}:work`, name: "crm", folder: "/c" }]);
});

const agent = (a: Partial<AgentSettings>): AgentSettings => ({ on: true, name: "메타몽", ...a });

describe("where the agent's work goes", () => {
  it("is none for every channel unless set, and a channel's own row wins (left on 없음, it is none)", () => {
    const a = agent({ places: [{ channel: "c-work", space: `h:${MB}:work` }, { channel: "c-none" }, { channel: "c-side", space: "side", account: "x" }] });
    expect(placeFor(a)).toEqual({ kind: "none" });
    expect(placeFor(a, "c-work")).toEqual({ kind: "device", host: MB, space: `h:${MB}:work`, label: "회사" });
    expect(placeFor(a, "c-none")).toEqual({ kind: "none" });
    expect(placeFor(a, "c-side")).toEqual({ kind: "here", space: "side", account: "x" });
    expect(placeFor(agent({ space: "side" }), "c-else")).toEqual({ kind: "here", space: "side" });
    expect(placeFor(agent({ space: `h:${"c".repeat(64)}:x` }))).toEqual({ kind: "none" });
  });

  it("keeps its chat in this device's workspace: the place's own, the same name as another device's, else the first", () => {
    const a = agent({ places: [{ channel: "c-mb-home", space: `h:${MB}:home` }, { channel: "c-work", space: `h:${MB}:work` }, { channel: "c-side", space: "side" }] });
    expect(agentHome(a, "c-side")).toBe("side");
    expect(agentHome(a, "c-mb-home")).toBe("home");
    expect(agentHome(a, "c-work")).toBe("home");
    expect(agentHome(a)).toBe("home");
  });

  it("lists the places by device, this one first", () => {
    expect(placeChoices("이 기기", name)).toEqual([
      { name: "이 기기", spaces: [{ id: "home", label: "개인" }, { id: "side", label: "사이드" }] },
      { host: MB, name: "MacBook", spaces: [{ id: `h:${MB}:work`, label: "회사" }, { id: `h:${MB}:home`, label: "개인" }] },
    ]);
  });

  it("tells main: this device's workspace for its place, the device for another's, every place with its projects for none", () => {
    const a = agent({ places: [{ channel: "c-side", space: "side" }, { channel: "c-work", space: `h:${MB}:work` }] });
    expect(placeNote(a, "c-side", name)).toContain(`this device's workspace "사이드" (space id side): new work from here stays there`);
    expect(placeNote(a, "c-work", name)).toContain(`"MacBook", in its workspace "회사" (space id h:${MB}:work)`);
    const none = placeNote(a, "c-else", name);
    expect(none).toContain("- this device › 개인 (space id home): orbit");
    expect(none).toContain(`- MacBook › 회사 (space id h:${MB}:work): crm`);
    expect(none).toContain("ask them with an ask whose options are those places");
  });

  it("with one place only, says nothing: that place is where it goes", () => {
    setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
    setState("settings", "hosts", []);
    expect(placeNote(agent({}), "c", name)).toBe("");
  });
});

describe("a device that talks for a channel placed there", () => {
  const a = () => agent({ places: [{ channel: "c-work", space: `h:${MB}:work` }, { channel: "c-side", space: "side" }] });
  const talks = (o: { ok?: boolean; can?: boolean; same?: boolean } = {}) => {
    setMirror("hosts", MB, { status: o.ok === false ? "off" : "ok", projects: [], tasks: [], info: { spaces: [], accounts: [], pick: {}, ...(o.can === false ? {} : { agentTalk: true }) } } as never);
    setState("settings", "hosts", [{ id: MB, name: "MacBook", ...(o.same === false ? {} : { same: true }) }]);
  };

  it("keeps the chat there: its main answers on its own accounts, and main is told nothing about where", () => {
    talks();
    expect(talkHost(a(), "c-work")).toBe(MB);
    expect(agentHome(a(), "c-work")).toBe(`h:${MB}:work`);
    expect(placeNote(a(), "c-work", name)).toBe("");
    expect(agentHome(a(), "c-work", false)).toBe("home");
    expect(talkHost(a(), "c-side")).toBeUndefined();
    expect(agentHome(a(), "c-side")).toBe("side");
    expect(talkHost(a(), "c-else")).toBeUndefined();
  });

  it("is none while that device is away, doesn't share its chats or is too old: the talk stays here", () => {
    for (const o of [{ ok: false }, { same: false }, { can: false }]) {
      talks(o);
      expect(talkHost(a(), "c-work")).toBeUndefined();
      expect(agentHome(a(), "c-work")).toBe("home");
      expect(placeNote(a(), "c-work", name)).toContain(`"MacBook", in its workspace "회사"`);
    }
  });
});

describe("an older agent's work place for every channel", () => {
  it("becomes none once, and keeps the chat's account; one set after stays", () => {
    const s = freshState();
    s.settings.agent = { on: true, name: "메타몽", space: "home", account: "a1", places: [{ channel: "c", space: "home" }] };
    const once = agentPlacesNone(s).settings.agent!;
    expect(once).toEqual({ on: true, name: "메타몽", account: "a1", places: [{ channel: "c", space: "home" }], v: 2 });
    const later = { ...s, settings: { ...s.settings, agent: { ...once, space: "home" } } };
    expect(agentPlacesNone(later).settings.agent!.space).toBe("home");
  });
});

describe("an account on another device's workspace", () => {
  it("lists that device's accounts for its workspace and keeps the pick on the place", () => {
    setMirror("hosts", MB, { status: "ok", projects: [], tasks: [], info: { pick: {}, spaces: [], accounts: [{ id: "acc-w", space: "work", name: "회사 Claude", services: [], limits: [], models: [] }, { id: "acc-h", space: "home", name: "개인", services: [], limits: [], models: [] }] } } as never);
    expect(deviceAccounts(`h:${MB}:work`)).toEqual([{ id: "acc-w", label: "회사 Claude", services: [] }]);
    expect(deviceAccounts("side")).toEqual([]);
    const a = agent({ places: [{ channel: "tg:-100", space: `h:${MB}:work`, account: "acc-w" }] });
    expect(placeFor(a, "tg:-100~3")).toEqual({ kind: "device", host: MB, space: `h:${MB}:work`, label: "회사", account: "acc-w" });
  });
});
