import { engineLevel, joinMode, PERSISTENT, splitMode } from "../../extensions/lib/modes";
import { modeShown } from "./connections";
import { isUsageLimit } from "./rpc";

export function runMode(accountId: string, model: string | undefined, value: string | undefined): string {
  const { effort } = splitMode(value);
  if (effort === "off" || effort === "minimal") return effort;
  return modeShown(accountId, model, value || "high") || effort || "high";
}
export const levelOf = engineLevel;

export const persists = (value: string | undefined): boolean => splitMode(value).effort === PERSISTENT;
export function withoutPersist(value: string | undefined): string | undefined {
  const { effort, speed } = splitMode(value);
  return effort === PERSISTENT ? joinMode("xhigh", speed) : value;
}

export function easier(value: string, error: string): string | undefined {
  const { effort, speed } = splitMode(value);
  if (speed && (/fast mode|\bspeed\b|service.?tier|priority processing|usage credits|extra usage|\b529\b|overloaded/i.test(error) || isUsageLimit(error))) return effort;
  if (effort === PERSISTENT && /persistent|reasoning.{0,3}effort|thinking level|'disabled'|"disabled"/i.test(error)) return joinMode("xhigh", speed);
  return undefined;
}
