import { createBashToolDefinition, createReadToolDefinition } from "@earendil-works/pi-coding-agent";

export default function (pi: any) {
  if (process.env.ONDRA_MAIN !== "1") return;
  const cwd = process.cwd();
  for (const def of [createReadToolDefinition(cwd), createBashToolDefinition(cwd)]) pi.registerTool({ ...def, exposure: "deferred" });
}
