import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEWS, clipUrl, newsOpen, setNewsOpen } from "../src/engine/news";
import { afterLaunch, newer, newsSince, notesFor, setNotesFor, showNotes } from "../src/engine/releaseNotes";
import { problems, releaseProblem } from "../scripts/whatsnew.mjs";

const saved = new Map<string, string>();
beforeEach(() => {
  saved.clear();
  setNewsOpen([]);
  setNotesFor(null);
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify([{ tag_name: "v99.0.1", body: "- fixed", html_url: "u" }, { tag_name: "v99.0.0", body: "- old", html_url: "u" }])));
});
afterEach(() => vi.unstubAllGlobals());

describe("newer", () => {
  it("compares versions by number", () => {
    expect(newer("0.4.10", "0.4.9")).toBe(true);
    expect(newer("0.5.0", "0.4.12")).toBe(true);
    expect(newer("0.4.3", "0.4.3")).toBe(false);
    expect(newer("0.4.2", "0.4.3")).toBe(false);
  });
});

describe("after an update", () => {
  it("shows the videos once to someone who has not had that version", async () => {
    saved.set("ondra.lastRunVersion", "0.1.0");
    await afterLaunch(NEWS[0].version);
    expect([newsOpen().length > 0, notesFor()]).toEqual([true, null]);
    setNewsOpen([]);
    await afterLaunch(NEWS[0].version);
    expect(newsOpen()).toEqual([]);
  });
  it("covers every release since the one they had, fixes last", () => {
    const text = { title: "t", points: ["p"] };
    const news = [
      { version: "1.1.2", cards: [{ id: "c", ko: text, en: text }, { fixes: true, ko: text, en: text }] },
      { version: "1.1.0", cards: [{ id: "a", ko: text, en: text }] },
    ];
    const seen = (last: string, now: string) => newsSince(last, now, news).map((c) => `${c.version} ${c.id ?? "fixes"}`);
    expect(seen("1.0.9", "1.1.2")).toEqual(["1.1.2 c", "1.1.0 a", "1.1.2 fixes"]);
    expect(seen("1.1.1", "1.1.2")).toEqual(["1.1.2 c", "1.1.2 fixes"]);
    expect(seen("1.0.9", "1.1.1")).toEqual(["1.1.0 a"]);
    expect(seen("1.1.2", "1.1.3")).toEqual([]);
  });
  it("shows the text notes of a release that has no news", async () => {
    saved.set("ondra.lastRunVersion", "99.0.0");
    await afterLaunch("99.0.1");
    expect([newsOpen().length > 0, notesFor()]).toEqual([false, "99.0.1"]);
  });
  it("shows nothing on a first launch", async () => {
    await afterLaunch(NEWS[0].version);
    expect([newsOpen().length > 0, notesFor()]).toEqual([false, null]);
  });
  it("opens the videos from settings when that version has them", () => {
    showNotes(NEWS[0].version);
    expect([newsOpen().length > 0, notesFor()]).toEqual([true, null]);
    setNewsOpen([]);
    showNotes("0.0.1");
    expect([newsOpen().length > 0, notesFor()]).toEqual([false, "0.0.1"]);
  });
});

describe("what's new content", () => {
  const text = { title: "t", points: ["p"] };
  const fixes = { fixes: true, ko: { title: "수정된 문제", points: ["p"] }, en: { title: "Fixes", points: ["p"] } };
  const names = (news: unknown, files: [string, number][] = []) => problems(news as never, files as never).map((p: string) => p.split(":")[0]);
  it("is complete, with light and dark videos in both languages for every card but fixes", () => {
    expect(problems()).toEqual([]);
    for (const c of NEWS.flatMap((r) => r.cards)) for (const l of ["ko", "en"] as const) for (const dark of [false, true]) expect(!!clipUrl(c.id, dark, l)).toBe(!c.fixes);
  });
  it("names what is missing or left over", () => {
    const news = [{ version: "2.0.0", cards: [{ id: "a", ko: text, en: { title: "", points: [] } }] }];
    expect(names(news, [["a.ko.light.mp4", 10], ["a.ko.dark.mp4", 10], ["a.en.dark.mp4", 10], ["old.ko.mp4", 10]])).toEqual(["a", "a", "a.en.light.mp4 is missing", "old.ko.mp4 belongs to no card"]);
  });
  it("takes a fixes card without a video, only at the end", () => {
    expect(names([{ version: "2.0.1", cards: [fixes] }])).toEqual([]);
    expect(names([{ version: "2.0.1", cards: [fixes, fixes] }])).toEqual(["2.0.1"]);
  });
  it("keeps only this line of releases, newest first", () => {
    expect(names([{ version: "2.1.0", cards: [fixes] }, { version: "2.0.0", cards: [fixes] }])).toEqual(["2.0.0"]);
    expect(names([{ version: "2.0.9", cards: [fixes] }, { version: "2.0.10", cards: [fixes] }])).toEqual(["2.0.10"]);
  });
  it("stops any release that has no news of its own", () => {
    const news = [{ version: "1.1.1", cards: [fixes] }];
    expect(releaseProblem("1.1.1", news as never)).toBeNull();
    expect(releaseProblem("1.1.2", news as never)).toContain("--no-news");
    expect(releaseProblem("1.2.0", [{ version: "1.2.0", cards: [fixes] }] as never)).toContain("video");
  });
});
