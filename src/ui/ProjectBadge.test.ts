import { describe, expect, it } from "vitest";
import { projectHue, projectLetter } from "./ProjectBadge";

describe("project badge", () => {
  it("picks letters from the name", () => {
    expect(projectLetter("ondra")).toBe("O");
    expect(projectLetter("acme web")).toBe("A");
    expect(projectLetter("3xhaustpi")).toBe("3");
    expect(projectLetter("blog2")).toBe("B");
    expect(projectLetter("블로그")).toBe("블");
    expect(projectLetter("x")).toBe("X");
  });

  it("keeps a name's tint", () => {
    expect(projectHue("ondra")).toBe(projectHue("ondra"));
    expect(new Set(["ondra", "acme", "blog", "docs", "api", "web"].map(projectHue)).size).toBeGreaterThan(2);
  });
});
