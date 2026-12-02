// Settings › 에이전트 reads and changes the Discord agent's settings through one of these: this
// device's own (views/AgentSettings.tsx localAgent), or a connected device's (views/FarAgentSettings.tsx),
// so the tab is the same page for both.
import type { Accessor } from "solid-js";
import type { AgentSettings } from "../state/types";
import type { AgentStatus } from "../engine/discord";

/** a channel the bot can be in: the user's DM with it, or a text channel of a server */
export type Room = { id: string; name: string; server: string; dm?: boolean };

/** another device holding the agent's connection, as the device whose settings these are sees it */
export interface AgentHub { name: string; connected: boolean; on: boolean }

/** the workspaces a place can be, by device (engine/agentPlaces.ts placeChoices) */
export type PlaceChoice = { name: string; spaces: { id: string; label: string }[] };

export interface AgentSource {
  a: () => AgentSettings;
  hasToken: () => boolean;
  status: () => AgentStatus;
  hub: () => AgentHub | undefined;
  /** the channels its bot is in (none while it is off) */
  rooms: Accessor<Room[]>;
  choices: () => PlaceChoice[];
  /** the workspace the chat for a channel (none: every channel) lives in */
  home: (channel?: string) => string;
  /** the AI accounts of a workspace there */
  accounts: (space: string) => { id: string; label: string }[];
  /** a place's account is picked: not when the place is another device's (its own accounts run it) */
  pickAccount: (space?: string) => boolean;
  set: (patch: Partial<AgentSettings>) => void;
  saveToken: (token: string) => Promise<void>;
  /** turned on: taken from the device holding it, if one does */
  take: () => Promise<void>;
  turnOff: () => void;
}
