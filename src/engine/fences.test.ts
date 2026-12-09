import { describe, expect, it } from "vitest";
import { draftAnswer, liftBlocks, prose, readFences } from "./fences";

describe("draftAnswer", () => {
  it("reads an answer's text as it is written, board and all", () => {
    const full = "```route\n" + JSON.stringify({ routes: [{ kind: "answer", text: "VPN은요 \"터널\"이에요.\n\n```board\ntitle VPN\nbox 1 2 3 4 \"내 기기\"\n```" }] }) + "\n```";
    const cut = full.indexOf("box") + 12;
    expect(draftAnswer(full.slice(0, cut))).toBe("VPN은요 \"터널\"이에요.\n\n```board\ntitle VPN\nbox 1 2 3 4 ");
    expect(draftAnswer(full)).toContain("\"내 기기\"\n```");
  });
  it("shows nothing for a fork, or before the text starts, or mid-escape", () => {
    expect(draftAnswer('```route\n{"routes":[{"kind":"new","text":"do it"}]}')).toBe("");
    expect(draftAnswer('```route\n{"routes":[{"kind":"answer","te')).toBe("");
    expect(draftAnswer('```route\n{"routes":[{"kind":"answer","text":"a\\')).toBe("a");
    expect(draftAnswer('```route\n{"routes":[{"kind":"answer","text":"\\uAC00\\uAC')).toBe("가");
  });
});

describe("fences", () => {
  it("keeps a route whole when its answer carries a board fence in the string", () => {
    const text = JSON.stringify({ routes: [{ kind: "answer", text: "설명이에요.\n\n```board\ntitle VPN\nbox 1 2 3 4 \"a\"\n```\n\n끝." }] });
    const raw = "```route\n" + text + "\n```";
    const { items, end } = readFences(raw, "route");
    expect(items[0].routes[0].text).toContain("```board\ntitle VPN");
    expect(end).toBe(raw.length);
    expect(prose(raw)).toBe("");
  });

  it("reads blocks fences in turn from a cursor, one object per line", () => {
    const raw = 'hi\n```blocks\n{"a":1}\n{"b":"x```y"}\n```\nmid\n```blocks\n{"c":3}\n```';
    const first = readFences(raw, "blocks");
    expect(first.items).toEqual([{ a: 1 }, { b: "x```y" }, { c: 3 }]);
    expect(readFences(raw, "blocks", first.end).items).toEqual([]);
  });

  it("reads a block put in a fence named for its type, and keeps code that only looks alike", () => {
    const list = '{"type":"checklist","label":"feat/x · 5/6","items":[{"label":"작업 폴더에 안 올린 변경 없음","done":true}]}';
    const raw = `끝났어요.\n\`\`\`checklist\n${list}\n\`\`\`\n알아 둘 점이 세 가지 있어요.`;
    expect(readFences(raw, "blocks").items).toEqual([JSON.parse(list)]);
    expect(prose(raw)).toBe("끝났어요.\n\n알아 둘 점이 세 가지 있어요.");
    for (const code of ['```json\n{"type":"checklist"}\n```', '```checklist\n- [x] a\n```', '```table\n{"type":"checklist","items":[]}\n```']) {
      expect(readFences(code, "blocks").items, code).toEqual([]);
      expect(prose(code), code).toBe(code);
    }
  });

  it("reads a picture block put in a json fence, and keeps it out of the words", () => {
    const list = '{"type":"checklist","label":"남은 것","items":[{"label":"로고","done":false}]}';
    const raw = `남은 건 이래요.\n\`\`\`json\n${list}\n\`\`\``;
    expect(readFences(raw, "blocks").items).toEqual([JSON.parse(list)]);
    expect(prose(raw)).toBe("남은 건 이래요.");
    expect(prose(`남은 건 이래요.\n\`\`\`json\n{"type":"checklist","ite`)).toBe("남은 건 이래요.");
    expect(liftBlocks(raw)).toEqual({ text: "남은 건 이래요.", blocks: [JSON.parse(list)] });
  });

  it("the answer shown while it streams leaves the blocks out", () => {
    const raw = '```route\n{"reply":"","routes":[{"kind":"answer","text":"두 개 남았어요.\\n```blocks\\n{\\"type\\":\\"checklist\\",\\"ite';
    expect(draftAnswer(raw)).toBe("두 개 남았어요.");
  });

  it("leaves a half-written fence for later", () => {
    expect(readFences('```route\n{"routes":[{"text":"```bo', "route").items).toEqual([]);
  });

  it("strips the app's fences but keeps boards and code for the reader", () => {
    const raw = "앞\n```board\ntitle x\n```\n```blocks\n{\"kind\":\"file\"}\n```\n```js\nlet a = 1\n```\n뒤\n```blo";
    expect(prose(raw)).toBe("앞\n```board\ntitle x\n```\n\n```js\nlet a = 1\n```\n뒤");
    expect(prose("말\n```route\n{\"reply\":\"a")).toBe("말");
  });

  it("reads a route however the fence is written, and never shows it", () => {
    const route = { reply: "", routes: [{ kind: "answer", text: "그렸어요.\n\n```board\ntitle x\n```\n\n끝." }] };
    const json = JSON.stringify(route);
    for (const raw of ["````route\n" + json + "\n````", "~~~route\n" + json + "\n~~~", "```Route\n" + json + "\n```", "``` route\n" + json + "\n```", "```json\n" + json + "\n```", "```\n" + json + "\n```", json, "앞말\n" + json, json + "\n"]) {
      expect(readFences(raw, "route").items, raw).toEqual([route]);
      expect(prose(raw), raw).toBe(raw.startsWith("앞말") ? "앞말" : "");
    }
  });

  it("keeps a board inside a longer fence whole", () => {
    const raw = "앞\n````md\n```board\ntitle x\n```\n````\n뒤";
    expect(prose(raw)).toBe(raw);
  });

  it("leaves json that is not a route as code", () => {
    for (const raw of ['```json\n{"reply":"a","x":1}\n```', '```json\n{"name":"a"}\n```', '설명 {"reply" 이라는 키']) {
      expect(readFences(raw, "route").items, raw).toEqual([]);
      expect(prose(raw), raw).toBe(raw);
    }
  });

  it("hides a bare route while it is still being written", () => {
    expect(prose('말\n{"reply":"","routes":[{"kind":"answer","text":"반')).toBe("말");
    expect(draftAnswer('{"reply":"","routes":[{"kind":"answer","text":"반')).toBe("반");
    expect(draftAnswer('````route\n{"routes":[{"kind":"answer","text":"가나')).toBe("가나");
  });
});
