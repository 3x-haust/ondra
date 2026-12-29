import { describe, expect, it } from "vitest";
import { bareLabel, whyOf } from "./decisionText";

describe("bareLabel", () => {
  it("drops a recommendation the label already carries", () => {
    expect(bareLabel("표지형 · 추천")).toBe("표지형");
    expect(bareLabel("편집형 (추천)")).toBe("편집형");
    expect(bareLabel("Cover - recommended")).toBe("Cover");
    expect(bareLabel("추천")).toBe("추천");
    expect(bareLabel("추천 받은 안")).toBe("추천 받은 안");
    expect(bareLabel("편집형")).toBe("편집형");
  });
});

describe("whyOf", () => {
  const say = (text: string) => ({ type: "text", text }) as never;
  it("keeps the last thing said, without markdown", () => {
    expect(whyOf([say("첫 문단이에요.\n\n**가입 보상**이 `200`으로 올라서 [상한](https://x.y)이 필요해요.")])).toBe("가입 보상이 200으로 올라서 상한이 필요해요.");
    expect(whyOf([say("## 제목\n\n- 하나\n- 둘")])).toBe("하나 둘");
  });
  it("skips code, tables and blocks that are not text", () => {
    expect(whyOf([say("이유예요."), say("```sh\nrm\n```"), { type: "table" } as never])).toBe("이유예요.");
    expect(whyOf([])).toBe("");
  });
});
