import { describe, expect, it } from "vitest";
import { parsePatch } from "../ui/diffModel";
import { canSend, filtersOn, narrowPulls, NO_FILTER, parsePulls, printOf, reviewOf, sortPulls, waitOf } from "./pulls";

const node = (n: number, more = {}) => ({
  number: n, title: `t${n}`, url: `https://github.com/a/b/pull/${n}`, isDraft: false, updatedAt: "2026-12-28T01:00:00Z", additions: 1, deletions: 2, mergeable: "MERGEABLE",
  author: { login: "kim" }, repository: { nameWithOwner: "a/b", viewerPermission: "WRITE", squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: true },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] }, ...more,
});
const PATCH = "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n";

describe("pulls", () => {
  it("lists each pull request once, in the group that matters first", () => {
    const { me, rows } = parsePulls(JSON.stringify({ repos: { "a/b": "/w/b" }, list: { data: { viewer: { login: "me" }, review: { nodes: [node(1), {}] }, mine: { nodes: [node(2)] }, rest: { nodes: [node(1), node(2), node(3)] } } } }));
    expect(me).toBe("me");
    expect(rows.map((r) => [r.number, r.group])).toEqual([[1, "review"], [2, "mine"], [3, "rest"]]);
    expect(rows[0]).toMatchObject({ checks: "run", ways: ["squash", "rebase"], folder: "/w/b" });
  });
  it("offers no merge without write access", () => {
    const { rows } = parsePulls(JSON.stringify({ list: { data: { rest: { nodes: [node(1, { repository: { nameWithOwner: "a/b", viewerPermission: "READ", squashMergeAllowed: true } })] } } } }));
    expect(rows[0].ways).toEqual([]);
  });
  it("sends line notes with the commit they were written on and keeps lost ones in the body", () => {
    const files = parsePatch(PATCH);
    const at = { path: "x.ts", side: "RIGHT" as const, line: 2, body: "why" };
    const r = reviewOf("abc1234", files, [at, { ...at, side: "LEFT" }, { ...at, line: 90, body: "gone" }], " hi ", "COMMENT");
    expect(r.commit_id).toBe("abc1234");
    expect(r.comments.map((c) => [c.side, c.line])).toEqual([["RIGHT", 2], ["LEFT", 2]]);
    expect(r.body).toBe("hi\n\n`x.ts:90`\ngone");
  });
  it("needs words before asking for changes", () => {
    expect([canSend("COMMENT", " ", 0), canSend("COMMENT", "", 1), canSend("APPROVE", "", 0), canSend("REQUEST_CHANGES", "", 2)]).toEqual([false, true, true, false]);
  });
  it("sees a file as changed only when its change differs", () => {
    const [a] = parsePatch(PATCH);
    expect(printOf(a)).toBe(printOf(parsePatch(PATCH.replace("-1,3 +1,3", "-9,3 +9,3"))[0]));
    expect(printOf(a)).not.toBe(printOf(parsePatch(PATCH.replace("+TWO", "+Two"))[0]));
  });
  it("says the one thing a pull request waits for, worst first", () => {
    const r = { checks: "ok" as const, conflict: false, decision: "APPROVED", draft: false, group: "mine" as const };
    expect(waitOf(r)).toBe("ready");
    expect(waitOf({ ...r, draft: true })).toBe("draft");
    expect(waitOf({ ...r, draft: true, conflict: true })).toBe("conflict");
    expect(waitOf({ ...r, conflict: true, checks: "bad" })).toBe("bad");
    expect(waitOf({ ...r, decision: "REVIEW_REQUIRED", group: "review" })).toBe("you");
  });
  it("narrows and orders the list the way it was asked", () => {
    const { rows } = parsePulls(JSON.stringify({ list: { data: { review: { nodes: [node(1, { additions: 90 })] }, mine: { nodes: [node(2, { reviewDecision: "APPROVED", commits: { nodes: [] }, labels: { nodes: [{ name: "bug", color: "" }] } })] }, rest: { nodes: [node(3, { state: "MERGED", author: { login: "lee" } })] } } } }));
    expect(narrowPulls(rows, { ...NO_FILTER, who: "mine" }, "").map((r) => r.number)).toEqual([2]);
    expect(narrowPulls(rows, { ...NO_FILTER, labels: ["bug"] }, "").map((r) => r.number)).toEqual([2]);
    expect(narrowPulls(rows, NO_FILTER, "LEE").map((r) => r.number)).toEqual([3]);
    expect(sortPulls(rows, "ready")[0].number).toBe(2);
    expect(sortPulls(rows, "blocked")[0].number).toBe(1);
    expect(sortPulls(rows, "largest")[0].number).toBe(1);
    expect(waitOf(rows[2])).toBeUndefined();
    expect(filtersOn({ ...NO_FILTER, state: "all", labels: ["a", "b"] })).toBe(3);
  });
});
