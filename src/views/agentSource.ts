import type { Accessor } from "solid-js";
import type { AgentSettings, Messenger } from "../state/types";
import type { AgentStatus } from "../engine/discord";

export type Room = { id: string; name: string; server: string; dm?: boolean; app?: Exclude<Messenger, "discord"> };

export interface AgentHub { name: string; connected: boolean; on: boolean }

export type PlaceChoice = { name: string; spaces: { id: string; label: string }[] };

export interface AgentSource {
  a: () => AgentSettings;
  hasToken: () => boolean;
  status: () => AgentStatus;
  hub: () => AgentHub | undefined;
  rooms: Accessor<Room[]>;
  choices: () => PlaceChoice[];
  home: (channel?: string) => string;
  accounts: (space: string) => { id: string; label: string; services?: string[] }[];
  pickAccount: (space?: string) => boolean;
  set: (patch: Partial<AgentSettings>) => void;
  saveToken: (token: string) => Promise<void>;
  take: () => Promise<void>;
  turnOff: () => void;
}
