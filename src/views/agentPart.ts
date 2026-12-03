import { state } from "../state/store";
import { inSpace, kept } from "../state/viewState";

export type AgentPart = "talk" | "work" | "routines" | "memory";
export const [agentPart, setAgentPart] = kept<AgentPart>(() => inSpace(state.space, "agent.part"), "talk");
