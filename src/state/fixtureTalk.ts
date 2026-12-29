import { createEffect } from "solid-js";
import { state, taskById, updateTask } from "./store";
import { setLive } from "./ui";
import type { Entry, Task, ToolCall } from "./types";

const born = Date.now();
let n = 0;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const add = (id: string, e: Record<string, unknown>) => {
  const key = `demo-${++n}`;
  updateTask(id, (t) => void t.entries.push({ id: key, at: Date.now(), ...e } as Entry));
  return key;
};
async function say(id: string, text: string) {
  for (let i = 0; i < text.length; i += 3) {
    setLive(id, text.slice(0, i + 3));
    await wait(24);
  }
  setLive(id, "");
  add(id, { kind: "text", text });
}
async function use(id: string, tool: Partial<ToolCall>, ms: number) {
  const key = add(id, { kind: "tool", tool });
  await wait(ms);
  updateTask(id, (t) => {
    const e = t.entries.find((x) => x.id === key);
    if (e?.kind === "tool") Object.assign(e.tool, { ok: true, endedAt: Date.now() });
  });
}
const running = new Set<string>();
async function answer(id: string, first: boolean) {
  running.add(id);
  updateTask(id, (t) => {
    t.status = "running";
    t.startedAt ??= Date.now();
    t.now = "";
    t.inbox = [];
  });
  await wait(900);
  if (first) {
    await say(id, "무슨 말인지 알겠어요. 어디서 정하는지부터 찾아볼게요.");
    await use(id, { name: "grep", kind: "search", target: "font-size" }, 1100);
    await use(id, { name: "read", kind: "read", target: "Settings.tsx", detail: "/x/src/Settings.tsx" }, 900);
    await say(id, "한 곳에서 정하고 있어서 거기만 바꾸면 돼요.");
    await use(id, { name: "edit", kind: "edit", target: "Settings.tsx", detail: "/x/src/Settings.tsx", add: 2, del: 2 }, 900);
    await say(id, "바꿨어요. 더 바꿀 게 있으면 여기서 이어서 말해 주세요. (화면만 보여 주는 데모 답이에요)");
  } else await say(id, "네, 이어서 할게요. (화면만 보여 주는 데모 답이에요)");
  const more = !!taskById(id)?.inbox.length;
  running.delete(id);
  if (more) return void answer(id, false);
  updateTask(id, (t) => {
    t.status = "done";
    t.finishedAt = Date.now();
  });
}

export function fixtureTalk() {
  createEffect(() => {
    for (const t of state.tasks as Task[])
      if (t.createdAt > born && t.status === "queued" && !running.has(t.id)) queueMicrotask(() => !running.has(t.id) && void answer(t.id, !t.startedAt));
  });
}
