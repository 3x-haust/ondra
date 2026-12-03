export function hostedToolEvents(ev: any, open: Set<string>): any[] {
  if (ev?.type === "message_update" && ev.assistantMessageEvent?.type === "servertool_end") {
    const st = ev.assistantMessageEvent.serverTool;
    if (!st?.id || st.name !== "web_search") return [];
    const toolCallId = `srv:${st.id}`;
    if (st.phase === "call" && !open.has(toolCallId)) {
      open.add(toolCallId);
      return [{ type: "tool_execution_start", toolName: "web_search", toolCallId, args: { query: String(st.input?.query ?? "") } }];
    }
    if (st.phase === "result" && open.delete(toolCallId)) return [{ type: "tool_execution_end", toolCallId, isError: !!st.errorCode }];
    return [];
  }
  if (ev?.type === "message_end" && open.size) {
    const out = [...open].map((toolCallId) => ({ type: "tool_execution_end", toolCallId, isError: false }));
    open.clear();
    return out;
  }
  return [];
}
