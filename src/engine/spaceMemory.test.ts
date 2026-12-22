import { describe, expect, it } from "vitest";
import { handle } from "./bridge";
import { addMemory, applying, inSpace, placeAll, placeOf, skillsIn } from "./memory";
import { setState, state } from "../state/store";
import type { Memory, Skill } from "../state/types";

const id = (x: string) => (p: string) => p.replace(/^~/, x);
const ex = id("/Users/u");
const piece = (o: Partial<Memory>): Memory => ({ id: o.id ?? Math.random().toString(36), text: o.text ?? "x", scope: "space", createdAt: 1, updatedAt: 1, uses: 0, ...o }) as Memory;

function reset(memory: Memory[] = [], skills: Skill[] = []) {
  setState("spaces", [
    { id: "work", label: "회사", folder: "/Users/u/Work" },
    { id: "home", label: "개인", folder: "~/p" },
  ] as never);
  setState("projects", [{ id: "a", name: "a", folder: "~/p/a", space: "home" }] as never);
  setState("tasks", [{ id: "t1", space: "work", title: "", status: "done" }] as never);
  setState("memory", memory);
  setState("skills", skills);
  setState("space", "home");
}

describe("memory belongs to one space", () => {
  it("places older project pieces by job, project, then space folder", () => {
    reset();
    expect(placeOf(piece({ scope: "project", project: "~/p/a", taskId: "t1" }))).toBe("work");
    expect(placeOf(piece({ scope: "project", project: "~/p/a" }))).toBe("home");
    expect(placeOf(piece({ scope: "project", project: "/Users/u/Work/x" }))).toBe("work");
    expect(placeOf(piece({ scope: "project", project: "/elsewhere" }))).toBeUndefined();
    expect(placeOf(piece({ scope: "global" }))).toBeUndefined();
  });

  it("writes the space into older pieces once", () => {
    reset([piece({ id: "p", scope: "project", project: "/Users/u/Work/x" }), piece({ id: "g", scope: "global" })]);
    expect(placeAll()).toBe(1);
    expect(state.memory.find((m) => m.id === "p")?.space).toBe("work");
    expect(state.memory.find((m) => m.id === "g")?.space).toBeUndefined();
  });

  it("never hands one space's project pieces to the other", () => {
    reset([
      piece({ id: "w", scope: "project", project: "~/p/a", space: "work" }),
      piece({ id: "h", scope: "project", project: "~/p/a", space: "home" }),
      piece({ id: "g", scope: "global" }),
    ]);
    const here = applying("home", ex("~/p/a"), ex).map((m) => m.id);
    expect(here.sort()).toEqual(["g", "h"]);
    expect(inSpace(state.memory[0], "home")).toBe(false);
    expect(inSpace(state.memory[0], "home", ["work"])).toBe(true);
  });

  it("lets main search live memories in its chat without changing them", async () => {
    reset([
      piece({ id: "global", scope: "global", text: "calendar defaults" }),
      piece({ id: "space", space: "home", text: "calendar reminder" }),
      piece({ id: "project", scope: "project", project: "~/p/a", text: "calendar deadline" }),
      piece({ id: "other", scope: "project", space: "home", project: "~/p/b", text: "calendar invite" }),
      piece({ id: "work", scope: "project", space: "work", project: "~/p/a", text: "calendar template" }),
      piece({ id: "retired", scope: "global", text: "calendar note", invalidAt: 2 }),
    ]);
    const search = async (worker: string) => {
      const r = await handle({ op: "memory_search", worker, args: { query: "calendar" } }) as { results: { id: string }[] };
      return r.results.map((m) => m.id).sort();
    };
    expect(await search("captain:home~a")).toEqual(["global", "project", "space"]);
    expect(await search("captain:home")).toEqual(["global", "other", "project", "space"]);
    expect(await search("captain:home~missing")).toEqual([]);
    expect(await search("captain:sim1:home")).toEqual([]);
    expect(await search("missing")).toEqual([]);
    expect(state.memory.every((m) => !m.lastUsed && m.uses === 0)).toBe(true);
  });

  it("returns full dated passages across conversations within the requested limit", async () => {
    const passages = Array.from({ length: 10 }, (_, i) =>
      piece({ id: `entry-${i}`, space: "home", text: `[2026-04-${10 + i}] user: The kiln log has ${i + 1} readings. ${"Firing notes. ".repeat(35)}` }),
    );
    reset(passages);
    const search = async (limit: number) => {
      const r = await handle({ op: "memory_search", worker: "captain:home", args: { query: "kiln log", limit } }) as { results: { text: string }[] };
      return r.results.map((m) => m.text);
    };
    expect((await search(20)).sort()).toEqual(passages.map((m) => m.text).sort());
    expect(await search(3)).toHaveLength(3);
  });

  it("fills a later search with notes not shown yet, and repeats them only when nothing new matches", async () => {
    const all = Array.from({ length: 6 }, (_, i) => piece({ id: `trip-${i}`, space: "home", text: `Ferry trip ${i} to the island.` }));
    reset(all);
    const search = async (seen: string[]) => {
      const r = await handle({ op: "memory_search", worker: "captain:home", args: { query: "ferry trip", limit: 3, seen } }) as { results: { id: string }[] };
      return r.results.map((m) => m.id);
    };
    const first = await search([]);
    const next = await search(first);
    expect([...first, ...next].sort()).toEqual(all.map((m) => m.id));
    expect(await search(all.map((m) => m.id))).toHaveLength(3);
  });

  it("lets main find an old note as easily as a new one about the same thing", async () => {
    const day = 86_400_000;
    const at = (days: number) => Date.now() - days * day;
    reset([
      piece({ id: "old", space: "home", text: "Running goal: finish the harbor half marathon.", createdAt: at(400), updatedAt: at(400) }),
      ...Array.from({ length: 5 }, (_, i) => piece({ id: `new-${i}`, space: "home", text: `Running shoes note ${i}.`, createdAt: at(1), updatedAt: at(1) })),
    ]);
    const r = await handle({ op: "memory_search", worker: "captain:home", args: { query: "running goal", limit: 1 } }) as { results: { id: string }[] };
    expect(r.results.map((m) => m.id)).toEqual(["old"]);
  });

  it("lets main require wording in a note and rank the matches by the rest of its query", async () => {
    reset([
      piece({ id: "brochure", space: "home", text: "The Blue Room brochure needs a cover." }),
      piece({ id: "invoice", space: "home", text: "Paid invoice #7 for the BLUE\nROOM." }),
      piece({ id: "similar", space: "home", text: "Paid the invoice for the Blue Studio.", keys: ["Blue Room"] }),
      piece({ id: "elsewhere", space: "work", text: "Blue Room invoice overdue." }),
    ]);
    const search = async (query: string) => {
      const r = await handle({ op: "memory_search", worker: "captain:home", args: { query } }) as { results: { id: string }[] };
      return r.results.map((m) => m.id);
    };
    expect(await search('"Blue Room" invoice')).toEqual(["invoice", "brochure"]);
    expect(await search('“blue room” "paid"')).toEqual(["invoice"]);
    expect(await search('"#7"')).toEqual(["invoice"]);
    expect(await search('"red room" invoice')).toEqual([]);
    expect(await search("invoice")).toContain("similar");
  });

  it("can look for other examples after a familiar name fills the first result", async () => {
    reset([
      piece({ id: "repair", space: "home", text: "Roof repair invoice from East Works." }),
      piece({ id: "paint", space: "home", text: "Paint invoice from WEST\nWORKS." }),
      piece({ id: "glass", space: "home", text: "Glass invoice from Elm.", keys: ["East Works"] }),
      piece({ id: "idea", space: "home", text: "Ask Elm about the window." }),
    ]);
    const search = async (query: string) => {
      const r = await handle({ op: "memory_search", worker: "captain:home", args: { query, limit: 1 } }) as { results: { id: string }[] };
      return r.results.map((m) => m.id);
    };
    expect(await search('"invoice" roof repair')).toEqual(["repair"]);
    expect(await search('"invoice" roof repair -"East Works" -“west works”')).toEqual(["glass"]);
    expect(await search('Elm -"invoice"')).toEqual(["idea"]);
    expect(await search('"East Works" -"East Works"')).toEqual([]);
    expect(await handle({ op: "memory_search", worker: "captain:home", args: { query: '-"East Works"' } })).toHaveProperty("error");
  });

  it("keeps what a job saves for everywhere in its own space, and links only within it", () => {
    reset([piece({ id: "w", text: "배포는 금요일 오후에 하지 않아요 규칙", space: "work" })]);
    const got = addMemory("배포는 금요일 오후에 하지 않아요 원칙", "global", { space: "home", taskId: "nope", by: "agent", quiet: true });
    const m = state.memory.find((x) => x.id === got)!;
    expect(m.scope).toBe("space");
    expect(m.space).toBe("home");
    expect(m.links ?? []).not.toContain("w");
  });

  it("gives a grown skill only to its own space", () => {
    reset([piece({ id: "w", space: "work", skill: "deploy-flow" })], [
      { name: "deploy-flow", path: "/s/deploy", description: "", source: "ondra", enabled: true },
      { name: "shared", path: "/s/shared", description: "", source: "claude", enabled: true },
      { name: "mine", path: "/s/mine", description: "", source: "ondra", enabled: true, space: "home" },
    ] as Skill[]);
    expect(skillsIn("home").map((s) => s.name)).toEqual(["shared", "mine"]);
    expect(skillsIn("work").map((s) => s.name)).toEqual(["deploy-flow", "shared"]);
  });
});
