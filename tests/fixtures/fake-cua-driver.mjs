// A stand-in for `cua-driver mcp` (Windows): newline-delimited JSON-RPC 2.0 on stdio, with one
// Notepad-like window. Every tools/call is appended to FAKE_CUA_LOG as a JSON line.
//   FAKE_CUA_TOOLS   comma-separated tools to offer (default: all below)
//   FAKE_CUA_SHOTS   picture sizes for successive screenshots, e.g. "1280x960,640x480"
//   FAKE_CUA_REFUSE  a tool that answers background_unavailable
//   FAKE_CUA_NAME    the name launch_app reports
//   FAKE_CUA_RAISE   "1": the launched window ends up above the user's
import { appendFileSync } from "node:fs";

const ALL = {
  launch_app: ["name", "path", "aumid", "bundle_id"], list_windows: ["pid", "on_screen_only", "app"],
  get_window_state: ["pid", "window_id", "include_screenshot", "include_accessibility_tree", "tree_format", "max_elements", "timeout_ms", "max_image_dimension"],
  click: ["pid", "window_id", "element_token", "x", "y", "count", "button", "action", "capture_id", "delivery_mode"],
  set_value: ["element_token", "value", "delivery_mode"], type_text: ["pid", "window_id", "element_token", "text", "delivery_mode"],
  press_key: ["pid", "window_id", "key", "delivery_mode"], hotkey: ["pid", "window_id", "keys", "delivery_mode"],
  scroll: ["pid", "window_id", "element_token", "x", "y", "direction", "amount", "delivery_mode"],
  drag: ["pid", "window_id", "from_x", "from_y", "to_x", "to_y", "delivery_mode"], invoke_menu: ["pid", "window_id", "path"], end_session: ["session"],
};
const offered = process.env.FAKE_CUA_TOOLS ? process.env.FAKE_CUA_TOOLS.split(",") : Object.keys(ALL);
const shots = (process.env.FAKE_CUA_SHOTS || "800x600").split(",").map((s) => s.split("x").map(Number));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
const PID = 4242, WIN = 101;
let text = "", snap = 0, shot = 0, launched = false;

const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const ok = (structuredContent, msg = "ok", extra = []) => ({ content: [{ type: "text", text: msg }, ...extra], structuredContent, isError: false });
const fail = (code, msg) => ({ content: [{ type: "text", text: msg }], structuredContent: { code }, isError: true });
const own = () => ({ window_id: WIN, pid: PID, app_name: "notepad.exe", title: "Untitled - Notepad", bounds: { x: 100, y: 100, width: 800, height: 600 }, z_index: process.env.FAKE_CUA_RAISE === "1" ? 10 : 3, is_on_screen: true, minimized: false });
const user = () => ({ window_id: 7, pid: 7, app_name: "code.exe", title: "editor", bounds: { x: 0, y: 0, width: 1920, height: 1080 }, z_index: 9, is_on_screen: true, minimized: false });

function tool(name, a) {
  if (process.env.FAKE_CUA_LOG) appendFileSync(process.env.FAKE_CUA_LOG, JSON.stringify({ name, args: a }) + "\n");
  if (process.env.FAKE_CUA_REFUSE === name) return fail("background_unavailable", "would need the foreground");
  switch (name) {
    case "launch_app": launched = true; return ok({ pid: PID, name: process.env.FAKE_CUA_NAME || "Notepad", active: false, windows: [own()] });
    case "list_windows": return ok({ windows: a.pid === PID ? (launched ? [own()] : []) : a.pid === undefined ? [user(), ...(launched ? [own()] : [])] : [] });
    case "get_window_state": {
      if (a.window_id !== WIN) return fail("", "No window with that id");
      if (a.include_accessibility_tree === false) {
        const [w, h] = shots[Math.min(shot++, shots.length - 1)];
        return ok({ window_id: WIN, pid: PID, screenshot_width: w, screenshot_height: h, window_bounds: own().bounds, capture_id: `cap${shot}` }, "shot", [{ type: "image", data: PNG, mimeType: "image/png" }]);
      }
      const sid = `s${String(++snap).padStart(8, "0")}`;
      return ok({ window_id: WIN, pid: PID, snapshot_id: sid, window_title: "Untitled - Notepad", elements: [
        { element_index: 1, role: "Edit", depth: 1, ...(text ? { label: text, value: text } : {}), actions: ["set_value", "text"], element_token: `${sid}:1`, frame: { x: 110, y: 160, w: 780, h: 400 } },
        { element_index: 2, role: "Button", depth: 1, label: "Save", actions: ["invoke"], element_token: `${sid}:2`, frame: { x: 110, y: 120, w: 60, h: 24 } },
        { element_index: 3, role: "Edit", depth: 1, label: "PIN", is_password: true, actions: ["set_value"], element_token: `${sid}:3`, frame: { x: 200, y: 120, w: 100, h: 24 } },
      ], observations: [{ role: "Text", depth: 1, label: "Ln 1, Col 1", frame: { x: 110, y: 570, w: 100, h: 20 } }] });
    }
    case "set_value": text = a.value; return ok({ effect: "confirmed", route: "accessibility" });
    case "type_text": text += a.text; return ok({ effect: "unverifiable", route: "accessibility" });
    case "end_session": return ok({});
    default: return ok({ effect: "unverifiable", route: "accessibility" });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === "initialize") out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-cua", version: "0" } } });
    else if (m.method === "tools/list") out({ jsonrpc: "2.0", id: m.id, result: { tools: offered.map((n) => ({ name: n, inputSchema: { type: "object", properties: Object.fromEntries(ALL[n].map((p) => [p, {}])) } })) } });
    else if (m.method === "tools/call") out({ jsonrpc: "2.0", id: m.id, result: tool(m.params.name, m.params.arguments ?? {}) });
    else out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no such method" } });
  }
});
