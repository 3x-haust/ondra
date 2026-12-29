import { describe, expect, it } from "vitest";
import { groupIssues, matchIssue, type IssueRow } from "./issues";

const row = (o: Partial<IssueRow>): IssueRow => ({ url: `https://github.com/a/b/issues/${o.number ?? 1}`, number: 1, title: "로그인", repo: "a/b", author: "mina", owners: [], at: 0, open: true, labels: [], ...o }) as IssueRow;

describe("groupIssues", () => {
  it("puts running work first, then mine, others and closed ones", () => {
    const rows = [row({ number: 1, open: false }), row({ number: 2 }), row({ number: 3, owners: ["me"] }), row({ number: 4, owners: ["me"] })];
    const out = groupIssues(rows, "me", (u) => u.endsWith("/4"));
    expect(out.map((g) => g.rows.map((r) => r.number))).toEqual([[4], [3], [2], [1]]);
  });

  it("claims nothing as mine while the signed-in name is unknown", () => {
    expect(groupIssues([row({ owners: ["me"] })], "", () => false).map((g) => g.label)).toEqual(["다른 이슈"]);
  });
});

describe("matchIssue", () => {
  it("finds by title, number and label", () => {
    const r = row({ number: 214, labels: [{ name: "Bug", color: "f00" }] });
    expect(["로그", "#214", "bug", ""].map((w) => matchIssue(r, w))).toEqual([true, true, true, true]);
    expect(matchIssue(r, "결제")).toBe(false);
  });
});
