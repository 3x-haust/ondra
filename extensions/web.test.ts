import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("typebox", () => ({ Type: new Proxy({}, { get: () => () => ({}) }) }));
import web, { browserSearch, Cache, callSearch, onTopic, Pace, parseBrave, parseNaver, passages, voiceSources, type Run } from "./web";

const dir = () => mkdtempSync(join(tmpdir(), "web-test-"));

describe("call searches", () => {
  it("keeps results with their own anchor and handles Brave's linked destination pages", () => {
    const hits = parseBrave([
      '<div class="snippet abc" data-pos="1" data-type="web"><a href="/go/v1/Ab-c9_X"><cite>https://one.example <span>› home</span></cite><div class="title search-snippet-title" title="A > B">A &gt; B</div></a><div class="content txt">one <strong>result</strong></div><a href="https://wrong.example/">more</a>',
      '<div class="snippet def" data-pos="2" data-type="web"><a target="_self" href="https://two.example/?a=b&amp;c=d"><div class="title">Two</div></a><div class="content">second</div>',
      '<div class="snippet ghi" data-pos="3" data-type="web"><a href="/other"><div class="title">Three</div></a><a href="https://wrong.example/">footer</a>',
      '<div class="snippet xyz" data-pos="4" data-type="video"><a href="https://wrong.example/"><div class="title">Unrelated</div></a>',
    ].join(""));
    expect(hits).toEqual([
      { title: "A > B", site: "https://one.example", url: "https://search.brave.com/go/v1/Ab-c9_X", snippet: "one result" },
      { title: "Two", url: "https://two.example/?a=b&c=d", snippet: "second" },
    ]);
  });
  it("sends only the public query to search and bounds the context the model receives", async () => {
    const hits = Array.from({ length: 9 }, (_, i) => ({ title: "A".repeat(190), url: "https://host.example/" + i, snippet: "x".repeat(680) }));
    const search = vi.fn().mockResolvedValue({ hits, status: 200 });
    const result = await voiceSources(JSON.stringify({ query: "  public topic  ", question: "other words", personality: "style", sources: [1] }), search);
    expect(search.mock.calls).toEqual([["public topic"]]);
    const input = JSON.parse(result.text);
    expect(input.question).toBe("other words");
    expect(input.sources).toHaveLength(6);
    expect(input.sources[0]).toEqual({ title: "A".repeat(180), url: hits[0].url, snippet: "x".repeat(650) });
  });
  it("fails closed without retrying invalid input, links without snippets or search errors", async () => {
    const search = vi.fn();
    for (const text of ["", "null", "[]", "{", '{"query":false}', JSON.stringify({ query: "q".repeat(321) }), JSON.stringify({ query: "a\nb" })]) {
      expect(JSON.parse((await voiceSources(text, search)).text).sources).toEqual([]);
    }
    expect(search).not.toHaveBeenCalled();
    const request = JSON.stringify({ query: "test" });
    search.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ status: 200, hits: [
      { title: "empty", url: "https://empty.example/", snippet: "" },
      { title: "bad", url: "file:///tmp/bad", snippet: "skip" },
    ] });
    expect(JSON.parse((await voiceSources(request, search)).text).sources).toEqual([]);
    expect(JSON.parse((await voiceSources(request, search)).text).sources).toEqual([]);
    expect(search).toHaveBeenCalledTimes(2);
  });
  it("pairs a public title with the matching description, excluding ads and dates", () => {
    const link = (url: string, kind: string, body: string) =>
      '<a data-heatmap-target=".link" href="' + url + '"><span class="sds-comps-text-type-' + kind + '">' + body + '</span>새 창 열림</a>';
    const source = "https://public.example/1";
    expect(parseNaver([
      link(source, "body3", "2026.10.10"),
      link(source, "headline1", "공개 정보"),
      link("https://public.example/2", "body1", "다른 설명"),
      link(source, "body1", "공개 <strong>설명</strong>"),
      link("https://ader.naver.com/example", "headline1", "광고"),
      link("https://ader.naver.com/example", "body1", "광고 내용"),
    ].join(""))).toEqual([{ title: "공개 정보", url: source, snippet: "공개 설명" }]);
  });
  it("limits the call to a single short attempt per service and falls back only if needed", async () => {
    const item = { title: "Title", url: "https://public.example/", snippet: "Short answer" };
    const primary = vi.fn().mockResolvedValueOnce({ status: 429, hits: [] })
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ status: 200, hits: [{ ...item, snippet: "" }] })
      .mockResolvedValueOnce({ status: 200, hits: [item] });
    const fallback = vi.fn().mockResolvedValue({ hits: [item], status: 200 });
    for (let i = 0; i < 4; i++) expect((await callSearch("topic", primary, fallback)).hits).toEqual([item]);
    expect(primary).toHaveBeenCalledTimes(4);
    expect(primary).toHaveBeenCalledWith("topic", expect.any(AbortSignal), true);
    expect(fallback.mock.calls).toEqual([["topic"], ["topic"], ["topic"]]);
  });
  it("registers only a search input hook for the isolated call worker", () => {
    const api = { registerTool: vi.fn(), on: vi.fn() };
    vi.stubEnv("ONDRA_CALL_LOOKUP", "1");
    try {
      web(api);
      expect(api.registerTool).not.toHaveBeenCalled();
      expect(api.on.mock.calls.map(([kind]) => kind)).toEqual(["input"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("Pace", () => {
  it("spaces searches across processes sharing the folder", async () => {
    let now = 1_000_000;
    const sleep = async (ms: number) => void (now += ms);
    const d = dir();
    const a = new Pace(d, 2000, () => now, sleep);
    const b = new Pace(d, 2000, () => now, sleep);
    expect(await a.turn()).toBe(true);
    const before = now;
    expect(await b.turn()).toBe(true);
    expect(now - before).toBeGreaterThanOrEqual(2000);
  });
  it("holds everyone during a cool-down, and gives up past the wait limit", async () => {
    let now = 5_000_000;
    const sleep = async (ms: number) => void (now += ms);
    const d = dir();
    const a = new Pace(d, 2000, () => now, sleep);
    a.coolDown(20_000);
    const b = new Pace(d, 2000, () => now, sleep);
    expect(b.pausedUntil()).toBe(now + 20_000);
    expect(await b.turn(undefined, 5_000)).toBe(false);
    const t0 = now;
    expect(await b.turn(undefined, 60_000)).toBe(true);
    expect(now - t0).toBeGreaterThanOrEqual(20_000);
  });
});

describe("Cache", () => {
  it("returns the same search within its lifetime, ignoring case and spacing", () => {
    let now = 0;
    const c = new Cache(dir(), 600_000, () => now);
    c.set("Tauri  v2", [{ title: "t", url: "https://x", snippet: "" }]);
    expect(c.get("tauri v2")?.[0].url).toBe("https://x");
    now = 700_000;
    expect(c.get("tauri v2")).toBeUndefined();
  });
});

describe("passages", () => {
  it("gives the lines around a phrase, not the page", () => {
    const text = ["a", "b", "가격은 월 9,900원이에요", "c", "d", "e", "f", "g"].join("\n");
    const out = passages(text, "월 9,900원", 1);
    expect(out).toEqual(["b\n가격은 월 9,900원이에요\nc\nd"]);
    expect(passages(text, "없는 말")).toEqual([]);
  });
});

describe("browserSearch (the engine turned us away: the job's own tab)", () => {
  const page = (hits: { title: string; url: string; snippet: string }[], blocked = false) => JSON.stringify(JSON.stringify({ blocked, hits }));
  const run = (pages: Record<string, string>): Run & { opened: string[] } => {
    const opened: string[] = [];
    let at = "";
    const f = (async (args: string[]) => {
      if (args[0] === "open") {
        at = Object.keys(pages).find((k) => args[1].includes(k)) ?? "";
        opened.push(args[1]);
        return { code: 0, out: "" };
      }
      if (args[0] === "eval") return { code: 0, out: pages[at] ?? page([]) };
      return { code: 0, out: "" };
    }) as Run & { opened: string[] };
    f.opened = opened;
    return f;
  };

  it("skips an engine that shows a captcha or junk, and returns the next one's results on the topic", async () => {
    const r = run({
      "google.com": page([], true),
      "bing.com": page([
        { title: "CGEventTap confine cursor to a display", url: "https://example.com/a", snippet: "use CGWarpMouseCursorPosition" },
        { title: "Restricting the cursor with CGEventTap", url: "https://example.com/b", snippet: "" },
        { title: "피폐 역하렘 남주들의 막내 처제", url: "https://novel.example/x", snippet: "웹소설" },
      ]),
    });
    const got = await browserSearch("CGEventTap confine cursor", r, mkdtempSync(join(tmpdir(), "web-bench-")));
    expect(got.engine).toBe("bing");
    expect(got.hits.map((h) => h.url)).toEqual(["https://example.com/a", "https://example.com/b"]);
    expect(got.tried[0]).toContain("google: captcha");
  });

  it("no browser: stops at once and says why", async () => {
    const none: Run = async () => ({ code: 1, out: "spawn ondra-browser ENOENT" });
    const got = await browserSearch("맥 핫코너", none, mkdtempSync(join(tmpdir(), "web-bench-")));
    expect(got.hits).toEqual([]);
    expect(got.tried).toHaveLength(1);
  });

  it("a result is on the topic when it shares enough of the query's words", () => {
    expect(onTopic("macOS hot corner sleep", { title: "Hot corners on macOS", url: "https://x", snippet: "" })).toBe(true);
    expect(onTopic("macOS hot corner sleep", { title: "Minesweeper Online", url: "https://y", snippet: "" })).toBe(false);
  });
});

describe("web_lookup on a computer without ondra-browser", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.doUnmock("node:child_process");
    vi.resetModules();
  });
  it("doesn't try a browser tab when the engine refuses, nor point to one", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv("TMPDIR", dir());
    vi.stubEnv("PATH", dir());
    const ran: string[] = [];
    vi.doMock("node:child_process", () => ({
      execFile: (file: string, _args: string[], _o: unknown, done: (err: Error | null, out: string, errOut: string) => void) => {
        ran.push(file);
        if (file.endsWith("curl")) done(null, "\n@@ondra@@429 text/html", "");
        else done(Object.assign(new Error(`spawn ${file} ENOENT`), { code: "ENOENT" }), "", "");
        return { stdin: { end() {} }, kill() {} };
      },
    }));
    const { default: web } = await import("./web");
    const tools: Record<string, { execute: (id: string, p: { query: string }) => Promise<{ content: { text: string }[] }> }> = {};
    web({ registerTool: (t: { name: string }) => void (tools[t.name] = t as never) });

    const got = tools.web_lookup.execute("1", { query: "tauri clipboard image windows" });
    await vi.advanceTimersByTimeAsync(120_000);
    const said = (await got).content[0].text;

    expect(ran.filter((f) => !f.endsWith("curl"))).toEqual([]);
    expect(said).not.toMatch(/ondra-browser|browser tab/);
  });
});
