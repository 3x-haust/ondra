import { describe, expect, it } from "vitest";
import codemodeExt, { traceOf } from "./codemode";

function hook() {
  let handler: ((ev: any) => any) | undefined;
  codemodeExt({ on: (e: string, f: (ev: any) => any) => e === "tool_result" && (handler = f) });
  return handler!;
}

describe("codemode: what a script did, under its result", () => {
  it("says each kind of call once, with how many", () => {
    expect(traceOf([{ name: "read", status: "ok" }, { name: "read", status: "ok" }, { name: "bash", status: "ok" }])).toBe("(Ondra) The script called read ×2, bash ×1.");
    expect(traceOf([])).toBe("");
    expect(traceOf(undefined)).toBe("");
  });

  it("names a failed or cut-short call, so a script that swallowed it doesn't read as done", () => {
    const line = traceOf([{ name: "read", status: "ok" }, { name: "read", status: "error", error: "ENOENT:\n no such file" }, { name: "web_fetch", status: "cancelled" }]);
    expect(line).toBe("(Ondra) The script called read ×2 (1 failed: ENOENT: no such file), web_fetch ×1 (1 cut short). Check what those calls would have given before you answer as if the script did it all.");
  });

  it("stays short however many kinds it called", () => {
    const calls = Array.from({ length: 80 }, (_, i) => ({ name: `tool_${i}_with_a_long_name`, status: "error", error: "x".repeat(200) }));
    expect(traceOf(calls).length).toBeLessThanOrEqual(600);
  });

  it("adds the line to the codemode result only (not its nested calls, not other tools)", () => {
    const on = hook();
    const content = [{ type: "text", text: "Script completed" }];
    expect(on({ toolName: "codemode", content, details: { calls: [{ name: "read", status: "ok" }] } })).toEqual({ content: [...content, { type: "text", text: "(Ondra) The script called read ×1." }] });
    expect(on({ toolName: "read", content, details: {} })).toBeUndefined();
    expect(on({ toolName: "codemode", parentToolCallId: "x", content, details: { calls: [{ name: "read" }] } })).toBeUndefined();
    expect(on({ toolName: "codemode", content, details: { calls: [] } })).toBeUndefined();
  });
});
