// A hung app must not hang the helper: every AX call of a read is bounded by the read's deadline
// (each element's messaging timeout is what is left of it), and a read past it shows what it got.
// Waits stop when the caller cancels the request or goes away, and answer at once.
import { describe, expect, it } from "vitest";
import { CUHOST, decl } from "./cuhost-swift";

describe("the helper never waits on a hung app or a caller that left", () => {
  it("bounds each element's AX calls by the read's deadline, and gives the element its timeout back after", () => {
    expect(decl("func readAttrs(")).toMatch(/^func readAttrs\(_ el: AXUIElement\) -> Attrs \{\n\s+bounded\(el\)/);
    expect(decl("func axMany(")).toContain("bounded(el)");
    expect(decl("func bounded(")).toContain("AXUIElementSetMessagingTimeout(el, Float(max(0.05, left)))");
    const observe = decl("func observeTree(");
    expect(observe).toContain("axDeadline = nowMs() + readBudgetMs");
    expect(observe).toContain("AXUIElementSetMessagingTimeout(el, 0)");
    const node = decl("func elementNode(");
    expect(node).toContain("let late = pastDeadline()");
    expect(node).toContain('if count >= limit || pastDeadline() { node["truncated"] = true; break }');
    // the global timeout still bounds every other call
    expect(CUHOST).toContain("AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.5)");
  });

  it("reads requests on their own thread, so a cancel or a closed stdin is seen while one runs", () => {
    const main = CUHOST.slice(CUHOST.indexOf("let reader = Thread {"), CUHOST.indexOf("worker.start()"));
    expect(main).toContain('o["op"] as? String == "cancel"');
    expect(main).toContain("callerClosed = true");
    expect(main).toContain("emit(handle(obj))");
    expect(main.indexOf("shutdown()")).toBeGreaterThan(main.indexOf("let worker = Thread {"));
    for (const fn of ["func settle(pid: pid_t, long: Bool = false)", "func awaitChange(", "func awaitTyped(", "func awaitChoice("]) {
      expect(decl(fn), fn).toContain("callerGone()");
    }
  });
});
