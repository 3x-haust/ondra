import { describe, expect, it } from "vitest";
import { matchFiles, pageOf } from "./findPlace";

describe("pageOf", () => {
  it("tells addresses from file names", () => {
    expect(pageOf("localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(pageOf("example.com")).toBe("https://example.com");
    expect(pageOf("https://a.b/c")).toBe("https://a.b/c");
    expect(pageOf("router.ts")).toBeUndefined();
    expect(pageOf("로그인 example.com")).toBeUndefined();
  });
});

describe("matchFiles", () => {
  it("puts names that start with the words first", () => {
    expect(matchFiles(["router/a.ts", "src/my-router.ts", "src/router.ts", "b.ts"], "router")).toEqual(["src/router.ts", "src/my-router.ts", "router/a.ts"]);
    expect(matchFiles(["a.ts"], "  ")).toEqual([]);
  });
});
