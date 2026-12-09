import { describe, expect, it } from "vitest";
import { addTo, bucketOf, burnOf, fromSnapshots, poolsOf, project, recorded, snapshotsOf, type Pool } from "./usageTrail";

const H = 3_600_000;
const WEEK = 10_080;
const claude = (used: number, resetsAt?: number) => ({ provider: "anthropic", window: WEEK, used, ...(resetsAt ? { resetsAt } : {}) });

describe("usage trail", () => {
  it("keeps a point only when usage moves or a new window starts", () => {
    const now = 1_000 * H;
    let t = addTo(undefined, claude(10, now + 50 * H), now);
    t = addTo(t, claude(10.2, now + 50 * H + 4000), now + 0.1 * H);
    expect(t.points).toEqual([[now, 10]]);
    t = addTo(t, claude(12, now + 50 * H), now + 0.2 * H);
    t = addTo(t, claude(12, now + 218 * H), now + 0.3 * H);
    expect(t.points.map((p) => p[1])).toEqual([10, 12, 12]);
    expect(t.since).toBe(now);
  });

  it("drops points older than two windows but keeps the one at the edge", () => {
    const now = 1_000 * H;
    let t = addTo(undefined, { provider: "anthropic", window: 300, used: 1 }, now);
    t = addTo(t, { provider: "anthropic", window: 300, used: 2 }, now + 1 * H);
    t = addTo(t, { provider: "anthropic", window: 300, used: 3 }, now + 12 * H);
    expect(t.points.map((p) => p[1])).toEqual([2, 3]);
    expect(t.since).toBe(now + 1 * H);
  });

  it("puts Codex window lengths near a week in the weekly bucket", () => {
    expect(bucketOf(10_079)).toBe(10_080);
    expect(bucketOf(299)).toBe(300);
  });

  it("builds a trail from the usage snapshots jobs already saved", () => {
    const now = 1_000 * H;
    const tasks = [
      { accountId: "a", entries: [{ id: "1", at: now, kind: "turn" as const, ms: 0, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, limits: [{ window: WEEK, used: 20 }] } }] },
      { accountId: "a", entries: [{ id: "2", at: now + H, kind: "turn" as const, ms: 0, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, limits: [{ window: WEEK, used: 25 }] } }] },
      { accountId: "b", entries: [] },
    ];
    const snaps = snapshotsOf({ id: "a", providers: ["anthropic"] }, tasks);
    expect(fromSnapshots(snaps)[`Claude|${WEEK}`].points).toEqual([[now, 20], [now + H, 25]]);
    expect(snapshotsOf({ id: "a", providers: ["anthropic", "openai-codex"] }, tasks)).toEqual([]);
  });
});

describe("usage pools", () => {
  it("groups windows by the provider's service and counts one account per email", () => {
    const pools = poolsOf(
      [
        { id: "a", email: "x@y", windows: [claude(10, 5), { provider: "openai-codex", window: WEEK - 1, used: 40 }] },
        { id: "b", email: "x@y", windows: [claude(10, 5)] },
        { id: "c", email: "z@y", windows: [claude(30, 3), { provider: "anthropic", window: 300, used: 99 }] },
      ],
      WEEK,
    );
    expect(pools.map((p) => [p.service, p.accounts.length, p.left, p.cap, p.nextReset])).toEqual([
      ["Claude", 2, 160, 200, 3],
      ["ChatGPT", 1, 60, 100, undefined],
    ]);
  });

  it("measures burn from rises only, over the time it has been watching", () => {
    const now = 1_000 * H;
    const pool: Pool = {
      service: "Claude",
      cap: 200,
      left: 0,
      accounts: [
        { id: "a", used: 0, trail: { since: now - 10 * H, points: [[now - 4 * H, 10], [now - 2 * H, 13], [now - H, 0], [now - 0.5 * H, 3]] } },
        { id: "b", used: 0, trail: { since: now - 10 * H, points: [[now - 5 * H, 40]] } },
      ],
    };
    expect(burnOf(pool, now)).toBeCloseTo(2);
    expect(burnOf({ ...pool, accounts: [{ id: "a", used: 0, trail: { since: now - 0.1 * H, points: [] } }] }, now)).toBeUndefined();
    expect(burnOf({ ...pool, accounts: [{ id: "a", used: 5, trail: { since: now - 6 * H, points: [[now - 6 * H, 5]] } }] }, now)).toBe(0);
  });

  it("projects the pool down to where Ondra stops using accounts, with resets giving it back", () => {
    const now = 1_000 * H;
    const pool: Pool = { service: "Claude", cap: 200, left: 30, accounts: [{ id: "a", used: 90, resetsAt: now + 100 * H }, { id: "b", used: 80 }] };
    const p = project(pool, 1, now, WEEK);
    expect((p.empty! - now) / H).toBeGreaterThanOrEqual(19.9);
    expect((p.empty! - now) / H).toBeLessThanOrEqual(21);
    expect(p.marks.length).toBe(1);
    expect(p.marks[0][0]).toBe(now + 100 * H);
    expect(p.marks[0][1]).toBeCloseTo(95);
    const after = p.points.filter((x) => x[0] === now + 100 * H).map((x) => x[1]);
    expect(after[1] - after[0]).toBeCloseTo(95);
    expect(project(pool, 0, now, WEEK).empty).toBeUndefined();
  });

  it("draws recorded pool remaining as steps ending at the current value", () => {
    const now = 1_000 * H;
    const pool: Pool = { service: "Claude", cap: 100, left: 70, accounts: [{ id: "a", used: 30, trail: { since: now - 3 * H, points: [[now - 3 * H, 10], [now - H, 30]] } }] };
    expect(recorded(pool, now - 10 * H, now)).toEqual([
      [now - 3 * H, 90],
      [now - H, 90],
      [now - H, 70],
      [now, 70],
      [now, 70],
    ]);
  });
});
