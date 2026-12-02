// What a codemode script did, under its result (main's chats: engine/captain.ts mainTools). The
// engine hands main only the script's own output; a script that swallowed a failed call, skipped
// something, or was cut short then reads as done. This adds one line per kind of call it made, the
// failed and cancelled ones with their error, so main sees where to look again before it answers.

type Call = { name?: string; status?: string; error?: string };

const MOST = 600;

/** "(Ondra) The script called read ×12, bash ×2 (1 failed: …)": none for a script that called nothing */
export function traceOf(calls: readonly Call[] | undefined): string {
  if (!calls?.length) return "";
  const kinds = new Map<string, { n: number; failed: string[]; cancelled: number }>();
  for (const c of calls) {
    const name = c.name || "?";
    const k = kinds.get(name) ?? { n: 0, failed: [], cancelled: 0 };
    k.n++;
    if (c.status === "error") k.failed.push((c.error ?? "").replace(/\s+/g, " ").trim().slice(0, 120));
    if (c.status === "cancelled" || c.status === "running") k.cancelled++;
    kinds.set(name, k);
  }
  const parts = [...kinds].map(([name, k]) => {
    const notes = [k.failed.length ? `${k.failed.length} failed${k.failed[0] ? `: ${k.failed[0]}` : ""}` : "", k.cancelled ? `${k.cancelled} cut short` : ""].filter(Boolean);
    return `${name} ×${k.n}${notes.length ? ` (${notes.join("; ")})` : ""}`;
  });
  const failed = [...kinds.values()].some((k) => k.failed.length || k.cancelled);
  const line = `(Ondra) The script called ${parts.join(", ")}.${failed ? " Check what those calls would have given before you answer as if the script did it all." : ""}`;
  return line.length > MOST ? `${line.slice(0, MOST - 1)}…` : line;
}

export default function (pi: any) {
  pi.on("tool_result", (ev: any) => {
    if (ev.toolName !== "codemode" || ev.parentToolCallId) return;
    const line = traceOf(ev.details?.calls);
    if (!line) return;
    return { content: [...(ev.content ?? []), { type: "text", text: line }] };
  });
}
