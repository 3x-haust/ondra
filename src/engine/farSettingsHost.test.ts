import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState } from "../state/store";
import { settingsRead, settingsWrite } from "./farSettingsHost";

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
      // turned on with no command: off, as here
      { id: "hk2", event: "before_tool", matcher: "edit", command: "", enabled: false, space: "home" },
    ]);
    const was = hooks;
    await expect(settingsWrite("hooks", [{ id: "x", event: "boom", matcher: "", command: "", enabled: false }])).rejects.toThrow();
    // a workspace that isn't this device's, new to a hook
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
});
