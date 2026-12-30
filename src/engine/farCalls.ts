import type { AppCall } from "./farApp";
import { screenCalls } from "./farcalls/screens";
import { settingCalls } from "./farcalls/settings";
import { workspaceCalls } from "./farcalls/workspace";

export const CALLS: Record<string, AppCall> = { ...workspaceCalls, ...screenCalls, ...settingCalls };
