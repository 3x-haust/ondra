import { ownSpaces, projectsShown, state } from "../state/store";
import { mirror, splitSpaceId } from "../state/mirror";
import type { AgentSettings, SpaceId } from "../state/types";

export type WorkPlace =
  | { kind: "none"; account?: string }
  | { kind: "here"; space: SpaceId; account?: string }
  | { kind: "device"; host: string; space: SpaceId; label: string; account?: string };

export function deviceAccounts(space: string | undefined): { id: string; label: string; services?: string[] }[] {
  const s = space ? state.spaces.find((x) => x.id === space) : undefined;
  const raw = splitSpaceId(space)?.id;
  if (!s?.host || !raw) return [];
  return (mirror.hosts[s.host]?.info?.accounts ?? []).filter((a) => a.space === raw).map((a) => ({ id: a.id, label: a.name || a.email || a.id, services: a.services }));
}

export function placeOfSpace(space: string | undefined, account?: string): WorkPlace {
  const s = space ? state.spaces.find((x) => x.id === space) : undefined;
  if (!s) return { kind: "none", ...(account ? { account } : {}) };
  if (!s.host) return { kind: "here", space: s.id, ...(account ? { account } : {}) };
  return { kind: "device", host: s.host, space: s.id, label: s.label, ...(account ? { account } : {}) };
}

export function placeFor(a: AgentSettings, channel?: string): WorkPlace {
  const p = channel ? (a.places?.find((x) => x.channel === channel) ?? a.places?.find((x) => x.channel === channel.split("~")[0])) : undefined;
  return p ? placeOfSpace(p.space, p.account) : placeOfSpace(a.space, a.account);
}

export function talkHost(a: AgentSettings, channel?: string): string | undefined {
  const p = placeFor(a, channel);
  if (p.kind !== "device") return undefined;
  const h = mirror.hosts[p.host];
  const shares = !!h?.chat || !!state.settings.hosts?.some((x) => x.id === p.host && x.same);
  return h?.status === "ok" && h.info?.agentTalk && shares ? p.host : undefined;
}

export function agentHome(a: AgentSettings, channel?: string, far = true): SpaceId {
  const p = placeFor(a, channel);
  const own = ownSpaces();
  if (p.kind === "here") return p.space;
  if (far && p.kind === "device" && talkHost(a, channel)) return p.space;
  const same = p.kind === "device" ? own.find((s) => s.label === p.label) : undefined;
  return (same ?? own[0])?.id ?? state.space;
}

export function placeChoices(thisName: string, hostName: (id: string) => string): { host?: string; name: string; spaces: { id: SpaceId; label: string }[] }[] {
  const out: { host?: string; name: string; spaces: { id: SpaceId; label: string }[] }[] = [{ name: thisName, spaces: ownSpaces().map((s) => ({ id: s.id, label: s.label })) }];
  for (const h of state.settings.hosts ?? []) {
    const spaces = state.spaces.filter((s) => s.host === h.id).map((s) => ({ id: s.id, label: s.label }));
    if (spaces.length) out.push({ host: h.id, name: hostName(h.id), spaces });
  }
  return out;
}

export const placeName = (space: string | undefined, hostName: (id: string) => string): string => {
  const s = space ? state.spaces.find((x) => x.id === space) : undefined;
  if (!s) return "";
  return s.host ? `${hostName(s.host)} › ${s.label}` : s.label;
};

export function placeNote(a: AgentSettings, channel: string | undefined, hostName: (id: string) => string): string {
  const p = placeFor(a, channel);
  if (talkHost(a, channel)) return "";
  if (p.kind === "here") {
    const label = state.spaces.find((s) => s.id === p.space)?.label ?? p.space;
    const many = placeChoices("this device", hostName).flatMap((d) => d.spaces).length > 1;
    return many ? `Work asked here belongs in this device's workspace "${label}" (space id ${p.space}): new work from here stays there, even when a job like it ran in another workspace; give another "space" on the new route only when they name another place or a project that lives only there.` : "";
  }
  if (p.kind === "device") return `Work asked here runs on the device "${hostName(p.host)}", in its workspace "${p.label}" (space id ${p.space}): new work from here goes there on its own, even when a job like it ran in another workspace; give another "space" on the new route only when they name another place.`;
  const places = placeChoices("this device", hostName).flatMap((d) =>
    d.spaces.map((s) => {
      const projects = projectsShown(s.id).map((x) => x.name);
      return `- ${d.name} › ${s.label} (space id ${s.id})${projects.length ? `: ${projects.join(", ")}` : ""}`;
    }),
  );
  if (places.length < 2) return "";
  return [
    "No workspace is set for work asked here. Find where it belongs by the project they name (or the one it is plainly about) among these places, and put that place's space id as \"space\" on the new route:",
    ...places,
    "When it isn't clear which, ask them with an ask whose options are those places (they show as buttons), and start the work once they pick.",
  ].join("\n");
}
