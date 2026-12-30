import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEWS, clipUrl, newsOpen, setNewsOpen } from "../src/engine/news";
import { afterLaunch, newer, newsDue, notesFor, setNotesFor, showNotes } from "../src/engine/releaseNotes";
import { problems, releaseProblem } from "../scripts/whatsnew.mjs";

const saved = new Map<string, string>();
beforeEach(() => {
  saved.clear();
  setNewsOpen(false);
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
    await afterLaunch(NEWS.version);
    expect([newsOpen(), notesFor()]).toEqual([true, null]);
    setNewsOpen(false);
    await afterLaunch(NEWS.version);
    expect(newsOpen()).toBe(false);
  });
  it("still shows them when a fix release came in between", () => {
    expect(newsDue("1.0.9", "1.1.2", "1.1.0")).toBe(true);
    expect(newsDue("1.1.0", "1.1.2", "1.1.0")).toBe(false);
    expect(newsDue("1.0.9", "1.0.10", "1.1.0")).toBe(false);
  });
  it("shows only the installed version's notes after a fix release", async () => {
    saved.set("ondra.lastRunVersion", "99.0.0");
    await afterLaunch("99.0.1");
    expect([newsOpen(), notesFor()]).toEqual([false, "99.0.1"]);
  });
  it("shows nothing on a first launch", async () => {
    await afterLaunch(NEWS.version);
    expect([newsOpen(), notesFor()]).toEqual([false, null]);
  });
  it("opens the videos from settings when that version has them", () => {
    showNotes(NEWS.version);
    expect([newsOpen(), notesFor()]).toEqual([true, null]);
    setNewsOpen(false);
    showNotes("0.0.1");
    expect([newsOpen(), notesFor()]).toEqual([false, "0.0.1"]);
  });
});

describe("what's new content", () => {
  it("is complete, with a video in both languages for every card", () => {
    expect(problems()).toEqual([]);
    for (const c of NEWS.cards) for (const l of ["ko", "en"] as const) expect(clipUrl(c.id, l)).toBeTruthy();
  });
  it("names what is missing or left over", () => {
    const text = { title: "t", points: ["p"] };
    const news = { version: "2.0.0", cards: [{ id: "a", ko: text, en: { title: "", points: [] } }] };
    expect(problems(news, [["a.ko.mp4", 10], ["old.ko.mp4", 10]]).map((p: string) => p.split(":")[0])).toEqual(["a", "a", "a.en.mp4 is missing", "old.ko.mp4 belongs to no card"]);
  });
  it("stops a feature release that has no news of its own", () => {
    const news = { version: "1.1.0", cards: [] };
    expect(releaseProblem("1.1.0", news)).toBeNull();
    expect(releaseProblem("1.1.3", news)).toBeNull();
    expect(releaseProblem("1.2.0", news)).toContain("--no-news");
  });
});
