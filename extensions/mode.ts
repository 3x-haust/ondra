import { applyMode, deadlineAt, splitMode, type ModelRef } from "./lib/modes.ts";

const refOf = (m: any): ModelRef | undefined => (m?.id ? { provider: String(m.provider ?? ""), id: String(m.id), baseUrl: m.baseUrl, hub: String(m.provider ?? "").startsWith("direct-") } : undefined);

export default function (pi: any) {
  let mode = splitMode(process.env.ONDRA_MODE);
  let deadline = 0;

  pi.registerCommand("ondra-mode", {
    description: "Ondra 추론 강도 · 속도 바꾸기",
    handler: async (args: string) => {
      mode = splitMode(args);
      deadline = 0;
    },
  });

  pi.on("before_provider_request", (event: any, ctx: any) => {
    const model = refOf(ctx?.model);
    if (!model || (!mode.speed && mode.effort !== "persistent")) return undefined;
    deadline = deadlineAt(Date.now(), deadline);
    return applyMode(event.payload, model, mode, deadline);
  });
}
