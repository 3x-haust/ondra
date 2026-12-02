// This device's Settings › 에이전트 for a connected device's Settings (engine/remote.ts agentPage):
// what its page reads here, put as this device has it (workspace and account ids as here), in that
// device's language, so it draws the same page (views/FarAgentSettings.tsx). The token never: only
// whether one is kept.
import { discordTokenHas } from "../lib/native";
import { state } from "../state/store";
import { mirror } from "../state/mirror";
import type { AgentSettings } from "../state/types";
import { inLang, t, type Lang } from "../i18n";
import { accountName } from "../ui/AccountPicker";
import { agentStatus, type AgentStatus } from "./discord";
import { knownHub } from "./agentHub";
import { agentHome, placeChoices } from "./agentPlaces";
import { hostName } from "./hosts";
import type { AgentHub, PlaceChoice } from "../views/agentSource";

export interface FarAgentPage {
  a: AgentSettings;
  token: boolean;
  status: AgentStatus;
  hub?: AgentHub;
  choices: PlaceChoice[];
  /** the workspace the chat of every channel ("") and of each channel set apart lives in */
  homes: Record<string, string>;
  /** the AI accounts of each workspace of this device's */
  accounts: Record<string, { id: string; label: string }[]>;
  /** the workspaces that are another device's: their place takes no account here */
  farSpaces: string[];
}

export async function agentPage(l: Lang): Promise<FarAgentPage> {
  const token = await discordTokenHas().catch(() => false);
  return inLang(l, () => {
    const cur = state.settings.agent ?? { on: false, name: "메타몽" };
    // the bookkeeping of who holds it stays here
    const { hub: _h, claimAt: _c, ...a } = cur as AgentSettings & { hub?: unknown; claimAt?: unknown };
    const h = knownHub();
    const s = agentStatus();
    const homes: Record<string, string> = { "": agentHome(cur) };
    for (const p of cur.places ?? []) homes[p.channel] = agentHome(cur, p.channel);
    const accounts: Record<string, { id: string; label: string }[]> = {};
    for (const x of state.accounts) (accounts[x.space] ??= []).push({ id: x.id, label: accountName(x, true) });
    return {
      a: a as AgentSettings,
      token,
      status: { state: s.state, ...(s.why ? { why: s.why } : {}), ...(s.name ? { name: s.name } : {}) },
      ...(h ? { hub: { name: hostName(h), connected: mirror.hosts[h]?.status === "ok", on: !!mirror.hosts[h]?.hub?.on } } : {}),
      choices: placeChoices(state.settings.thisMac?.name || t("이 기기"), hostName).map((d) => ({ name: d.name, spaces: d.spaces.map((x) => ({ id: x.id, label: t(x.label) })) })),
      homes,
      accounts,
      farSpaces: state.spaces.filter((x) => x.host).map((x) => x.id),
    };
  });
}
