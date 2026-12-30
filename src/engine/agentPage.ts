import { freshAgent } from "../lib/freshAgent";
import { state } from "../state/store";
import { mirror } from "../state/mirror";
import type { AgentSettings } from "../state/types";
import { inLang, t, type Lang } from "../i18n";
import { accountName } from "../ui/AccountPicker";
import { servicesOf } from "../state/autoPick";
import { agentStatus, discordStatus, type AgentStatus } from "./discord";
import { knownHub } from "./agentHub";
import { agentHome, deviceAccounts, placeChoices } from "./agentPlaces";
import { hostName } from "./hosts";
import type { AgentHub, PlaceChoice } from "../views/agentSource";
import { callModelPage, loadCallChoices, type CallModelPage } from "./callModel";
import { canRun, messengersPage, onMac, type MessengersPage } from "./messengers";

export interface FarAgentPage {
  a: AgentSettings;
  token: boolean;
  status: AgentStatus;
  hub?: AgentHub;
  choices: PlaceChoice[];
  homes: Record<string, string>;
  accounts: Record<string, { id: string; label: string; services?: string[] }[]>;
  farSpaces: string[];
  messengers?: MessengersPage;
  callModels?: CallModelPage;
}

export async function agentPage(l: Lang): Promise<FarAgentPage> {
  const messengers = await messengersPage(discordStatus);
  const token = canRun(messengers);
  if (onMac()) await loadCallChoices().catch(() => {});
  return inLang(l, () => {
    const cur = state.settings.agent ?? freshAgent();
    const { hub: _h, claimAt: _c, ...a } = cur as AgentSettings & { hub?: unknown; claimAt?: unknown };
    const h = knownHub();
    const s = agentStatus();
    const homes: Record<string, string> = { "": agentHome(cur) };
    for (const p of cur.places ?? []) homes[p.channel] = agentHome(cur, p.channel);
    const accounts: Record<string, { id: string; label: string; services?: string[] }[]> = {};
    for (const x of state.accounts) (accounts[x.space] ??= []).push({ id: x.id, label: accountName(x, true), services: servicesOf(x) });
    for (const sp of state.spaces.filter((x) => x.host)) accounts[sp.id] = deviceAccounts(sp.id);
    return {
      a: a as AgentSettings,
      token,
      status: { state: s.state, ...(s.why ? { why: s.why } : {}), ...(s.name ? { name: s.name } : {}) },
      ...(h ? { hub: { name: hostName(h), connected: mirror.hosts[h]?.status === "ok", on: !!mirror.hosts[h]?.hub?.on } } : {}),
      choices: placeChoices(state.settings.thisMac?.name || t("이 기기"), hostName).map((d) => ({ name: d.name, spaces: d.spaces.map((x) => ({ id: x.id, label: t(x.label) })) })),
      homes,
      accounts,
      farSpaces: state.spaces.filter((x) => x.host).map((x) => x.id),
      messengers,
      ...(onMac() && { callModels: callModelPage((a) => accountName(a, true)) }),
    };
  });
}
