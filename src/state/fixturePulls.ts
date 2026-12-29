import type { PrReview } from "../engine/pulls";

const HOUR = 3_600_000;
const at = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
const url = (n: number, repo = "acme/app") => `https://github.com/${repo}/pull/${n}`;
const PATCH = `diff --git a/src/auth/session.ts b/src/auth/session.ts
index 1a..2b 100644
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -12,9 +12,14 @@ export function createSession(store: Store) {
   const saved = store.get("session");
-  if (!saved) return null;
-  return JSON.parse(saved);
+  if (!saved) return { state: "guest" as const };
+  const session = JSON.parse(saved);
+  if (session.expiresAt < Date.now()) {
+    store.remove("session");
+    return { state: "expired" as const };
+  }
+  return { state: "member" as const, session };
 }
 
 export function clearSession(store: Store) {
   store.remove("session");
diff --git a/src/router.ts b/src/router.ts
index 3c..4d 100644
--- a/src/router.ts
+++ b/src/router.ts
@@ -31,8 +31,9 @@ router.beforeEach(async (to) => {
   const session = await restoreSession();
-  if (!session) {
+  if (session.state !== "member") {
     return { path: "/login", query: { next: to.fullPath } };
   }
+  if (to.path === "/login") return to.query.next ?? "/";
   return true;
 });
 
diff --git a/src/router.test.ts b/src/router.test.ts
new file mode 100644
--- /dev/null
+++ b/src/router.test.ts
@@ -0,0 +1,7 @@
+import { expect, it } from "vitest";
+import { go } from "./testing";
+
+it("returns to the page that asked for login", async () => {
+  await go("/billing", { session: "expired" });
+  expect(location.search).toBe("?next=/billing");
+});
`;
const small = (path: string, from: string, to: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-${from}\n+${to}\n`;

interface Demo { n: number; repo?: string; title: string; author: string; h: number; group: "review" | "mine" | "rest"; head: string; patch: string; checks: [string, string][]; decision?: string; draft?: boolean; state?: string; body?: string; reviews?: unknown[]; lines?: Record<string, unknown>[]; labels?: [string, string][]; commits?: [string, number][] }
const all: Demo[] = [
  {
    n: 214, title: "로그인이 풀리면 보던 화면으로 돌아오기", author: "minji", h: 2, group: "review", head: "fix/login-return", patch: PATCH, checks: [["build", "SUCCESS"], ["test", "SUCCESS"], ["lint", "SUCCESS"], ["preview", ""]], decision: "REVIEW_REQUIRED", labels: [["bug", "d73a4a"], ["login", "1d76db"]], commits: [["만료와 손님을 나누기", 5], ["로그인 뒤 보던 화면으로", 3], ["돌아오는지 검사 추가", 2.2]],
    body: "세션이 끝나면 늘 첫 화면으로 가던 문제예요.\n\n- 만료와 손님을 나눴어요\n- 로그인 뒤 `next`로 돌아가요",
    lines: [{ id: 9001, who: "jun", body: "`next`가 바깥 주소면 어떻게 돼요?", path: "src/router.ts", line: 35, side: "RIGHT", at: at(1) }],
  },
  { n: 209, title: "결제 실패 문구를 쉽게", author: "jun", h: 20, group: "review", head: "copy/payment-error", patch: small("src/copy.ts", 'export const FAILED = "PAYMENT_DECLINED";', 'export const FAILED = "카드가 거절됐어요. 다른 카드로 해 주세요.";'), checks: [["build", "SUCCESS"], ["test", "FAILURE"]], labels: [["copy", "a2eeef"]], commits: [["거절 문구 바꾸기", 21]] },
  { n: 211, title: "요금제 비교표 정리", author: "me", h: 5, group: "mine", head: "feat/pricing-table", patch: small("src/pricing.ts", "export const PLANS = 4;", "export const PLANS = 3;"), checks: [["build", "SUCCESS"], ["test", "SUCCESS"]], decision: "APPROVED", commits: [["요금제를 셋으로", 6]], reviews: [{ id: "r1", author: { login: "minji" }, body: "훨씬 읽기 좋아요", state: "APPROVED", submittedAt: at(3) }] },
  { n: 38, repo: "acme/blog", title: "4월 회고 글", author: "me", h: 30, group: "mine", head: "post/april", patch: small("posts/april.md", "# 초안", "# 4월에 한 일"), checks: [], draft: true },
  { n: 205, title: "이미지 늦게 불러오기", author: "sora", h: 50, group: "rest", labels: [["performance", "fbca04"]], head: "perf/lazy-images", patch: small("src/image.ts", "export const lazy = false;", "export const lazy = true;"), checks: [["build", "SUCCESS"]] },
  { n: 198, title: "로그인 화면 여백 맞추기", author: "me", h: 72, group: "mine", state: "MERGED", head: "fix/login-gap", patch: small("src/login.css", ".form { gap: 7px; }", ".form { gap: 8px; }"), checks: [["build", "SUCCESS"], ["test", "SUCCESS"]], decision: "APPROVED" },
  { n: 191, title: "옛 결제 창 되살리기", author: "jun", h: 120, group: "rest", state: "CLOSED", head: "try/old-checkout", patch: small("src/checkout.ts", "export const OLD = false;", "export const OLD = true;"), checks: [["build", "FAILURE"]] },
];
const count = (d: Demo, sign: string) => d.patch.split("\n").filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).length;
const find = (u: string) => all.find((d) => url(d.n, d.repo) === u);
const rollup = (d: Demo) => (!d.checks.length ? null : { state: d.checks.some(([, c]) => c === "FAILURE") ? "FAILURE" : d.checks.some(([, c]) => !c) ? "PENDING" : "SUCCESS" });

export const list = (which = "open") => {
  const nodes = (g: Demo["group"]) =>
    all.filter((d) => d.group === g && (which === "all" || (d.state ?? "OPEN").toLowerCase() === which)).map((d) => ({
      number: d.n, title: d.title, url: url(d.n, d.repo), state: d.state ?? "OPEN", isDraft: !!d.draft, createdAt: at(d.h + 4), updatedAt: at(d.h), additions: count(d, "+"), deletions: count(d, "-"), reviewDecision: d.decision ?? "", mergeable: "MERGEABLE", author: { login: d.author }, labels: { nodes: (d.labels ?? []).map(([name, color]) => ({ name, color })) },
      repository: { nameWithOwner: d.repo ?? "acme/app", viewerPermission: "WRITE", squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false },
      commits: { nodes: [{ commit: { statusCheckRollup: rollup(d) } }] },
    }));
  return JSON.stringify({ repos: {}, list: { data: { viewer: { login: "me" }, review: { nodes: nodes("review") }, mine: { nodes: nodes("mine") }, rest: { nodes: nodes("rest") } } } });
};

export const view = (u: string) => {
  const d = find(u);
  if (!d) return "";
  const files = d.patch.split(/^(?=diff --git )/m).map((s) => ({ path: s.match(/ b\/(.*)$/m)![1], additions: s.split("\n").filter((l) => /^\+(?!\+\+)/.test(l)).length, deletions: s.split("\n").filter((l) => /^-(?!--)/.test(l)).length }));
  return JSON.stringify({
    me: "me", diff: d.patch, cut: false, lines: d.lines ?? [],
    pr: {
      number: d.n, title: d.title, url: u, state: d.state ?? "OPEN", isDraft: !!d.draft, mergeable: "MERGEABLE", baseRefName: "main", headRefName: d.head, headRefOid: `${d.n}abcdef`, author: { login: d.author }, reviewDecision: d.decision ?? "",
      statusCheckRollup: d.checks.map(([name, c], i) => ({ name, detailsUrl: name === "preview" ? "https://preview.example.com" : `https://github.com/${d.repo ?? "acme/app"}/actions/runs/${d.n}/job/${d.n}${i}${c === "FAILURE" ? 1 : 0}`, status: c ? "COMPLETED" : "IN_PROGRESS", conclusion: c })), comments: [], body: d.body ?? "", reviews: d.reviews ?? [], labels: (d.labels ?? []).map(([name, color]) => ({ name, color })), commits: (d.commits ?? [["첫 커밋", d.h]]).map(([messageHeadline, h], i) => ({ oid: `${d.n}c${i}f3a9d1`, messageHeadline, committedDate: at(h), authors: [{ login: d.author }] })), reviewRequests: d.group === "review" && !d.reviews?.length ? [{ login: "me" }] : [], createdAt: at(d.h + 4), updatedAt: at(d.h), mergedAt: d.state === "MERGED" ? at(d.h) : "", files, additions: count(d, "+"), deletions: count(d, "-"),
    },
  });
};

let next = 9100;
export const review = (u: string, r: PrReview) => {
  const d = find(u)!;
  if (r.body || r.event !== "COMMENT") d.reviews = [...(d.reviews ?? []), { id: `r${next++}`, author: { login: "me" }, body: r.body, state: { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" }[r.event], submittedAt: at(0) }];
  d.lines = [...(d.lines ?? []), ...r.comments.map((c) => ({ id: next++, who: "me", at: at(0), ...c }))];
  if (r.event !== "COMMENT") d.decision = r.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED";
  return u;
};
export const reply = (u: string, id: number, body: string) => {
  const d = find(u)!;
  const to = d.lines!.find((l) => l.id === id)!;
  d.lines = [...d.lines!, { ...to, id: next++, who: "me", body, reply: id, at: at(0) }];
  return u;
};
export const merge = (u: string) => {
  Object.assign(find(u)!, { state: "MERGED", h: 0 });
  return u;
};

export const ciRun = (run: string) => {
  const steps = (bad: boolean) =>
    ([["Set up job", 2], ["Run actions/checkout@v5", 3], ["Install", 21], ["Test", 34], ["Post Run actions/checkout@v5", 0]] as const).map(([name, s], i) => ({ name, status: "completed", conclusion: bad && i === 3 ? "failure" : bad && i > 3 ? "skipped" : "success", startedAt: at(1), completedAt: new Date(Date.parse(at(1)) + s * 1000).toISOString() }));
  return JSON.stringify({ jobs: [0, 1, 2].flatMap((i) => [0, 1].map((bad) => ({ databaseId: `${run}${i}${bad}`, name: "test", status: "completed", conclusion: bad ? "failure" : "success", steps: steps(!!bad) }))) });
};
export const ciLog = () =>
  [" RUN  v4.1.0", "", " ✓ src/cart.test.ts (8)", " ✗ src/copy.test.ts (3)", "   ✓ keeps the title", "   ✗ says it in plain words", "AssertionError: expected 'PAYMENT_DECLINED' to be '카드가 거절됐어요'", "  at src/copy.test.ts:14:22", "", " Tests  1 failed | 10 passed (11)", "##[error]Process completed with exit code 1."].map((l) => `test\tTest\t2026-12-29T01:02:03.0000000Z ${l}`).join("\n");
