import { expect, test } from "vitest";
import { placePeek, plainLine } from "./peek";

test("the card sits beside the sidebar with its title level with the row", () => {
  expect(placePeek({ top: 100, height: 32, right: 230 }, 140, 800)).toEqual({ left: 234, top: 94 });
});

test("the card stays inside the window near the top and the bottom", () => {
  expect(placePeek({ top: 0, height: 32, right: 230 }, 140, 800).top).toBe(8);
  expect(placePeek({ top: 780, height: 32, right: 230 }, 140, 800).top).toBe(652);
});

test("an answer reads as one plain line", () => {
  expect(plainLine("## 끝\n\n- **로그인** 고침\n- `guard.ts` [보기](/a/b.ts)\n\n```ts\nconst a = 1\n```")).toBe("끝 로그인 고침 guard.ts 보기");
  expect(plainLine("snake_case_name 그대로")).toBe("snake_case_name 그대로");
});
