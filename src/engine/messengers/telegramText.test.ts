import { describe, expect, it } from "vitest";
import { parts, rich, type Rich } from "./telegramText";

const marks = (r: Rich) => r.entities.map((e) => [e.type, r.text.slice(e.offset, e.offset + e.length)]);

describe("Discord markup on Telegram", () => {
  it("shows bold, code, links and headings instead of their marks", () => {
    const r = rich("## 결과\n**결론:** `a  b`를 [문서](https://x.dev/a)에 😀 ~~옛것~~");
    expect(r.text).toBe("결과\n결론: a  b를 문서에 😀 옛것");
    expect(marks(r)).toEqual([["bold", "결과"], ["bold", "결론:"], ["code", "a  b"], ["text_link", "문서"], ["strikethrough", "옛것"]]);
    expect(r.entities[3].url).toBe("https://x.dev/a");
  });

  it("a code block keeps its lines and spaces and loses its fences", () => {
    const r = rich("본문\n```ts\nif (a) {\n    **b**\n}\n```\n끝");
    expect(r.text).toBe("본문\nif (a) {\n    **b**\n}\n끝");
    expect(r.entities).toEqual([{ type: "pre", offset: 3, length: 20, language: "ts" }]);
    expect(rich("```\n열림").entities).toEqual([{ type: "pre", offset: 0, length: 2 }]);
  });

  it("leaves addresses, sums and lists as written", () => {
    const text = "- 3*4*5\n  - https://x.dev/__a__/b*c*\n* 하나\n* 둘";
    expect(rich(text)).toEqual({ text, entities: [] });
  });

  it("quoted lines are one quote", () => {
    expect(marks(rich("> 하나\n> 둘\n셋"))).toEqual([["blockquote", "하나\n둘"]]);
  });

  it("tags someone without a username so they are told", () => {
    const r = rich("<@tg:5> 봐 주세요 <@tg:6> <@9>", (id) => (id === "tg:5" ? { text: "하담", id: 5 } : id === "tg:6" ? { text: "@lyu" } : undefined));
    expect(r).toEqual({ text: "하담 봐 주세요 @lyu", entities: [{ type: "text_mention", offset: 0, length: 2, user: { id: 5 } }] });
  });

  it("long words are split at a line, marks and all", () => {
    const [a, b] = parts(rich(`**${"가".repeat(60)}\n${"나".repeat(60)}**`.replace("\n", "**\n**")), 100);
    expect([a.text, b.text]).toEqual(["가".repeat(60), "나".repeat(60)]);
    expect([a.entities, b.entities]).toEqual([[{ type: "bold", offset: 0, length: 60 }], [{ type: "bold", offset: 0, length: 60 }]]);
    expect(parts(rich("가".repeat(250)), 100).map((p) => p.text.length)).toEqual([100, 100, 50]);
  });
});
