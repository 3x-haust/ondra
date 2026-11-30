import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshState, setState, state } from "../state/store";
import type { FarPage } from "./farPages";

// the pages share their helpers with this device's own tabs, whose modules hook their clicks on a document
vi.hoisted(() => {
  const on = { addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { window: Object.assign(globalThis, on, { innerWidth: 1200, innerHeight: 800, matchMedia: () => ({ matches: false, ...on }) }), document: { ...on, documentElement: { style: {}, dataset: {} } } });
});
// this device's files and keychain, as the settings pages reach them
const disk = vi.hoisted(() => ({ hooks: "[]", secrets: { global: [] as string[], projects: {} as Record<string, string[]> }, set: [] as unknown[] }));
vi.mock("../lib/native", async (orig) => ({
  ...(await orig<object>()),
  hooksLoad: async () => disk.hooks,
  hooksSave: async (json: string) => void (disk.hooks = json),
  secretList: async () => disk.secrets,
  secretSet: async (o: { name: string }) => (disk.set.push(o), disk.secrets.global.push(o.name), disk.secrets),
  secretDelete: async (o: { name: string }) => ((disk.secrets.global = disk.secrets.global.filter((n) => n !== o.name)), disk.secrets),
}));
const { farChange, farPage } = await import("./farPages");

const rowsOf = (p: FarPage | string) => (p as FarPage).groups.flatMap((g) => g.rows);

beforeEach(() => {
  setState(reconcile(freshState()));
  setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
  disk.hooks = "[]";
  disk.secrets = { global: [], projects: {} };
  disk.set = [];
});

describe("a tab changed from another device", () => {
  it("makes a hook from its form, on with its command, then switches it and drops it", async () => {
    const page = await farChange("hooks", { add: "hook", values: { event: "stop", matcher: "x", command: "say done", space: "" } }, "en");
    const [hook] = JSON.parse(disk.hooks);
    expect(hook).toMatchObject({ event: "stop", matcher: "", command: "say done", enabled: true });
    expect(rowsOf(page)).toMatchObject([{ id: hook.id, title: "When a reply ends", control: { kind: "switch", on: true } }]);
    await farChange("hooks", { row: hook.id, set: false }, "ko");
    expect(JSON.parse(disk.hooks)[0].enabled).toBe(false);
    await farChange("hooks", { row: hook.id, do: "delete" }, "ko");
    expect(JSON.parse(disk.hooks)).toEqual([]);
  });

  it("refuses what this device doesn't have or doesn't take", async () => {
    await expect(farChange("hooks", { row: "nope", set: true }, "ko")).rejects.toThrow("bad request");
    await expect(farChange("hooks", { add: "hook", values: { event: "sometime", command: "x" } }, "ko")).rejects.toThrow("bad request");
    await expect(farChange("tools", { row: "x", set: true }, "ko")).rejects.toThrow("bad request");
    await expect(farChange("nope", { row: "x", set: true }, "ko")).rejects.toThrow("bad request");
    await expect(farChange("accounts", { row: "space:elsewhere", set: "x" }, "ko")).rejects.toThrow("bad request");
  });

  it("renames a workspace, keeping a default name stored as it is when typed in either language", async () => {
    await farChange("accounts", { row: "space:home", set: "Personal" }, "en");
    expect(state.spaces[0].label).toBe("개인");
    await farChange("accounts", { row: "space:home", set: "사이드" }, "ko");
    expect(state.spaces[0].label).toBe("사이드");
    await farChange("accounts", { row: "rules:home", set: "짧게 답해요" }, "ko");
    expect(state.spaces[0].rules).toBe("짧게 답해요");
  });

  it("makes a routine on weekdays, switches it and says it started one", async () => {
    await farChange("routines", { add: "home", values: { prompt: "PR 정리", days: "weekdays", time: "8:30" } }, "ko");
    const r = state.routines![0];
    expect(r).toMatchObject({ space: "home", prompt: "PR 정리", enabled: true, when: { kind: "daily", time: "08:30", days: [1, 2, 3, 4, 5] } });
    await farChange("routines", { row: r.id, set: false }, "ko");
    expect(state.routines![0].enabled).toBe(false);
    await expect(farChange("routines", { add: "home", values: { prompt: "x", days: "daily", time: "25:00" } }, "ko")).rejects.toThrow("bad request");
  });

  it("saves a secret it is given once, and lists only its name", async () => {
    const page = await farChange("secrets", { add: "secret", values: { name: "api key", value: "s3cr3t", scope: "" } }, "ko");
    expect(disk.set).toEqual([{ name: "API_KEY", value: "s3cr3t" }]);
    expect(JSON.stringify(page)).not.toContain("s3cr3t");
    expect(rowsOf(page).map((r) => r.title)).toEqual(["API_KEY"]);
    await farChange("secrets", { row: "\nAPI_KEY", do: "delete" }, "ko");
    expect(disk.secrets.global).toEqual([]);
  });

  it("switches 잠자기 방지", async () => {
    await farChange("remote", { row: "awake", set: true }, "ko");
    expect(state.settings.remoteAwake).toBe(true);
    expect(rowsOf(await farPage("remote", "ko")).find((r) => r.id === "awake")?.control).toEqual({ kind: "switch", on: true });
  });
});
