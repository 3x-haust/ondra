import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState, state } from "../state/store";
import { settingsRead, settingsWrite } from "./farSettingsHost";

const saved = vi.hoisted(() => [] as { folder: string }[]);
vi.mock("../ui/AccountPicker", () => ({ accountName: (a: { id: string }) => a.id, service: (p: string) => p }));
vi.mock("../views/AccountsPage", () => ({ saveSpace: async (v: { folder: string }) => void saved.push(v) }));

describe("this device's settings pages, read and written from a connected device", () => {
  let hooks = "[]";
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
    setState("projects", [{ id: "p-app", space: "home", name: "app", folder: "/repo/app" }] as never);
    hooks = JSON.stringify([{ id: "hk1", event: "stop", matcher: "", command: "say done", enabled: true, space: "gone" }]);
    vi.spyOn(native, "hooksLoad").mockImplementation(async () => hooks);
    vi.spyOn(native, "hooksSave").mockImplementation(async (v: string) => void (hooks = v));
  });

  it("reads hooks with this device's workspaces, in that device's language", async () => {
    expect(await settingsRead("hooks", "en")).toMatchObject({ list: [{ id: "hk1" }], spaces: [{ id: "home", label: "Personal" }] });
    await expect(settingsRead("nothing", "ko")).rejects.toThrow("bad request");
  });

  it("writes hooks as the page here makes them, and nothing else", async () => {
    await settingsWrite("hooks", [{ id: "hk1", event: "stop", matcher: "", command: "say done", enabled: false, space: "gone" }, { id: "hk2", event: "before_tool", matcher: " edit ", command: "", enabled: true, space: "home" }]);
    expect(JSON.parse(hooks)).toEqual([
      { id: "hk1", event: "stop", matcher: "", command: "say done", enabled: false, space: "gone" },
      { id: "hk2", event: "before_tool", matcher: "edit", command: "", enabled: false, space: "home" },
    ]);
    const was = hooks;
    await expect(settingsWrite("hooks", [{ id: "x", event: "boom", matcher: "", command: "", enabled: false }])).rejects.toThrow();
    await expect(settingsWrite("hooks", [{ id: "hk2", event: "stop", matcher: "", command: "", enabled: false, space: "elsewhere" }])).rejects.toThrow();
    await expect(settingsWrite("hooks", [{ id: "a", event: "stop", matcher: "", command: "", enabled: false }, { id: "a", event: "stop", matcher: "", command: "", enabled: false }])).rejects.toThrow();
    expect(hooks).toBe(was);
  });

  it("takes a secret's value in, never gives one back, and only for its own projects", async () => {
    const set = vi.spyOn(native, "secretSet").mockResolvedValue({ global: ["KEY"], projects: {} });
    vi.spyOn(native, "secretList").mockResolvedValue({ global: ["KEY"], projects: {} });
    vi.spyOn(native, "secretOverview").mockResolvedValue([{ names: ["KEY"], places: [{ item: "KEY" }] }]);
    const read = await settingsRead("secrets", "ko");
    expect(read).toMatchObject({ saved: { global: ["KEY"] }, projects: { home: [{ id: "p-app", name: "app" }] } });
    expect(JSON.stringify(read)).not.toMatch(/folder|repo/);
    await settingsWrite("secrets", { op: "set", name: "KEY", value: "v", project: "p-app", writeDotenv: true });
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ name: "KEY", value: "v", project: "p-app", folder: "/repo/app", writeDotenv: true }));
    await expect(settingsWrite("secrets", { op: "set", name: "bad name", value: "v" })).rejects.toThrow();
    await expect(settingsWrite("secrets", { op: "set", name: "KEY", value: "v", project: "elsewhere" })).rejects.toThrow();
  });

  it("answers a restart or an install before the app goes away", async () => {
    vi.useFakeTimers();
    const restart = vi.spyOn(native, "restartApp").mockResolvedValue();
    try {
      await settingsWrite("general", { op: "update", do: "restart" });
      expect(restart).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(restart).toHaveBeenCalledOnce();
      await expect(settingsWrite("general", { op: "update", do: "explode" })).rejects.toThrow("bad request");
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes this device's own look and a device's look here", async () => {
    setState("settings", "hosts", [{ id: "h1", name: "집", icon: "house" }]);
    await settingsWrite("remote", { op: "look", id: "", patch: { name: "작업실", emoji: "🐙" } });
    expect(state.settings.thisMac).toMatchObject({ name: "작업실", emoji: "🐙" });
    await settingsWrite("remote", { op: "look", id: "h1", patch: { icon: null, theme: 40 } });
    expect(state.settings.hosts![0]).toMatchObject({ id: "h1", name: "집", theme: 40 });
    expect(state.settings.hosts![0].icon).toBeUndefined();
    await expect(settingsWrite("remote", { op: "look", id: "h1", patch: { off: true } })).rejects.toThrow();
    await expect(settingsWrite("remote", { op: "look", id: "nowhere", patch: { theme: 1 } })).rejects.toThrow();
  });

  it("takes a workspace folder as Windows writes it", async () => {
    const save = (folder: string) => settingsWrite("accounts", { op: "saveSpace", save: { id: "home", label: "개인", folder, rules: "", command: "" } });
    for (const folder of ["C:\\Users\\me\\Work", "D:/code", "~\\Work", "~/Work", "/srv"]) {
      await save(folder);
      expect(saved[saved.length - 1]?.folder).toBe(folder);
    }
    await expect(save("Work")).rejects.toThrow();
  });

  it("passes a third device's project secrets on to that device", async () => {
    const third = "c".repeat(64);
    const id = `r:${third}:app`;
    const hosts = await import("./hosts");
    const ask = vi.spyOn(hosts, "askHost").mockResolvedValue({ items: ["KEY"] });
    const store = await import("../state/store");
    vi.spyOn(store, "projectsShown").mockReturnValue([{ id, name: "app", folder: "/x", space: "home", host: third, hostName: "서버" }] as never);
    await expect(settingsWrite("secrets", { op: "far", project: id, fn: "secretSet", arg: { name: "KEY", value: "v" } })).resolves.toEqual({ items: ["KEY"] });
    expect(ask).toHaveBeenCalledWith(third, "secretSet", [{ name: "KEY", value: "v", project: "app" }], 60_000);
    await expect(settingsWrite("secrets", { op: "far", project: id, fn: "removeDevice", arg: {} })).rejects.toThrow("bad request");
    await expect(settingsWrite("secrets", { op: "far", project: "p-app", fn: "secretSync", arg: null })).rejects.toThrow("bad request");
    vi.restoreAllMocks();
  });
});
