export type Speed = "" | "fast" | "ultrafast";
export interface ModelRef { provider: string; id: string; baseUrl?: string; hub?: boolean }
export interface Mode { effort: string; speed: Speed }

export const PERSISTENT = "persistent";
const HOUR = 3_600_000;

export function splitMode(value: string | undefined): Mode {
  const [effort = "", speed = ""] = (value ?? "").trim().split("+");
  return { effort, speed: speed === "fast" || speed === "ultrafast" ? speed : "" };
}
export const joinMode = (effort: string, speed: Speed): string => (speed ? `${effort}+${speed}` : effort);

export type Service = "codex" | "openai" | "claude" | "";
const host = (url: string | undefined) => {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
};
export function serviceOf(m: ModelRef): Service {
  if (m.provider === "openai-codex") return "codex";
  if (m.provider === "openai" || host(m.baseUrl) === "api.openai.com") return "openai";
  if (m.provider === "anthropic" || host(m.baseUrl) === "api.anthropic.com") return "claude";
  if (m.hub) return /^claude-/i.test(m.id) ? "claude" : /^gpt-/i.test(m.id) ? "codex" : "";
  return "";
}

const CLAUDE_FAST = new Set(["claude-fable-5-2", "claude-mythos-5-2", "claude-opus-5-5"]);
const OPENAI_ULTRA = new Set(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-sol"]);
const plainId = (id: string) => id.toLowerCase().replace(/\[1m\]$/, "").replace(/-\d{8}$/, "");
const gptVersion = (id: string): number => {
  const m = /^gpt-(\d+)(?:\.(\d+))?-(?:astra|sol|terra|luna)$/.exec(id);
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : 0;
};

export function speedsOf(m: ModelRef): Exclude<Speed, "">[] {
  const id = plainId(m.id);
  const service = serviceOf(m);
  if (service === "claude") return CLAUDE_FAST.has(id) ? ["fast"] : [];
  if (!service || gptVersion(id) < 5.06) return [];
  const ultra = service === "openai" ? OPENAI_ULTRA.has(id) : id === "gpt-6.2-sol";
  return ultra ? ["fast", "ultrafast"] : ["fast"];
}
export const canPersist = (m: ModelRef): boolean => serviceOf(m) === "codex" && plainId(m.id) === "gpt-6.3-astra";

export const engineLevel = (value: string | undefined): string => {
  const { effort } = splitMode(value);
  return effort === PERSISTENT ? "max" : effort || "high";
};

export function deadlineAt(now: number, last: number): number {
  return last && last - now > 12 * HOUR ? last : now + 24 * HOUR;
}
export const persistentText = (deadline: number): string =>
  [
    "<persistent_mode>",
    "The user turned on persistent mode for this work: they want it carried all the way to a finished, checked result, however long that takes.",
    "Keep improving and verifying before you answer. Before ending, ask what you would do if the user only said \"keep going\"; if that would complete, improve or verify what was asked and is within its scope, do it now.",
    "Stay inside what was asked, keep to any time limit or approval the user set, and stop when more work would not make the result better.",
    `The deadline is ${new Date(deadline).toISOString().replace(/\.\d+Z$/, "Z")} (UTC); it is renewed while you work, so don't rush because it is near. Check the time with a command when you need it.`,
    "</persistent_mode>",
  ].join("\n");

type Payload = Record<string, any>;
function withInstructions(payload: Payload, text: string): Payload {
  if (typeof payload.instructions === "string") return { ...payload, instructions: `${payload.instructions}\n\n${text}` };
  const input = Array.isArray(payload.input) ? payload.input : [];
  const note = { type: "message", role: "developer", content: [{ type: "input_text", text }] };
  const at = input.findIndex((x: any) => x?.role !== "developer" && x?.role !== "system");
  const i = at < 0 ? input.length : at;
  return { ...payload, input: [...input.slice(0, i), note, ...input.slice(i)] };
}

export function applyMode(payload: Payload, model: ModelRef, mode: Mode, deadline: number): Payload {
  if (!payload || typeof payload !== "object" || payload.model !== model.id) return payload;
  const service = serviceOf(model);
  let next = payload;
  if (mode.speed && speedsOf(model).includes(mode.speed)) {
    if (service === "claude") next = { ...next, speed: "fast" };
    else next = { ...next, service_tier: mode.speed === "fast" ? "priority" : "ultrafast" };
  }
  if (mode.effort === PERSISTENT && canPersist(model)) next = withInstructions({ ...next, reasoning: { ...next.reasoning, effort: "disabled" } }, persistentText(deadline));
  return next;
}
