import { AGENT_NAME } from "../lib/freshAgent";
import { t } from "../i18n";
import { mirror, splitSpaceId } from "./mirror";
import { state } from "./store";

export const agentNameAt = (host?: string): string =>
  host ? mirror.hosts[host]?.agent?.name || t("에이전트") : state.settings.agent?.name || AGENT_NAME;
export const agentName = (): string => agentNameAt(splitSpaceId(state.space)?.host);
