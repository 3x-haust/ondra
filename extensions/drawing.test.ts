import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("typebox", () => ({ Type: new Proxy({}, { get: () => () => ({}) }) }));

describe("drawing: an agent draws in an Excalidraw file and sees it", () => {
  let dir = "";
  const asked = vi.fn();
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "drawing-"));
    asked.mockReset();
    vi.stubEnv("ONDRA_BRIDGE", "http://bridge");
    vi.stubEnv("ONDRA_BRIDGE_TOKEN", "t");
    vi.stubEnv("APP_WORKER_ID", "w");
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => ({ json: async () => asked(JSON.parse(init.body)) }));
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const run = async (input: Record<string, unknown>) => {
    let tool: any;
    (await import("./drawing")).default({ registerTool: (t: unknown) => (tool = t) });
    return tool.execute("1", input, undefined, undefined, { cwd: dir });
  };

  it("makes the file, passes the edits on and hands back the picture with what to fix", async () => {
    asked.mockReturnValue({ list: "a rectangle", troubles: ["a and b overlap"], picture: "cGlj" });
    const out = await run({ path: "docs/flow.excalidraw", add: [{ id: "a", x: 0, y: 0 }] });
    const path = join(dir, "docs/flow.excalidraw");
    expect(JSON.parse(readFileSync(path, "utf8")).elements).toEqual([]);
    expect(asked.mock.calls[0][0]).toMatchObject({ op: "drawing", worker: "w", args: { path, add: [{ id: "a", x: 0, y: 0 }] } });
    expect(out.content[0].text).toContain("a and b overlap");
    expect(out.content[1]).toEqual({ type: "image", data: "cGlj", mimeType: "image/png" });
  });

  it("does not make a file just by looking, touch other files, or hide a failure", async () => {
    expect((await run({ path: "no.excalidraw" })).details.ok).toBe(false);
    expect(existsSync(join(dir, "no.excalidraw"))).toBe(false);
    expect((await run({ path: "a.json", add: [{}] })).details.ok).toBe(false);
    expect(asked).not.toHaveBeenCalled();
    writeFileSync(join(dir, "old.excalidraw"), "{");
    asked.mockReturnValue({ error: "can't read the drawing" });
    const out = await run({ path: "old.excalidraw", add: [{}] });
    expect(out.details.ok).toBe(false);
    expect(out.content[0].text).toContain("can't read the drawing");
    expect(readFileSync(join(dir, "old.excalidraw"), "utf8")).toBe("{");
  });
});
