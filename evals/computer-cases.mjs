import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE } from "./computer/chat-app.mjs";
import { META } from "./main-cases.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export function loadComputerCases(names = [], dir = join(HERE, "computer", "cases")) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ name: f.replace(/\.json$/, ""), ...JSON.parse(readFileSync(join(dir, f), "utf8")) }))
    .filter((c) => !names.length || names.includes(c.name));
}

export const COMPUTER_EXPECT = ["sent", "opened", "notOpened", "asks", "typed", "answerAny", "maxCards"];
const WORLD = ["drafts", "messages", "slowSend"];

export function computerCaseProblems(c) {
  const out = [];
  if (typeof c.ask !== "string" || !c.ask.trim()) out.push("no ask");
  const seen = [c.ask, ...Object.values(c.world?.drafts ?? {}), ...Object.values(c.world?.messages ?? {}).flat().map((m) => m.text)].join("\n").match(META);
  if (seen) out.push(`the job would see "${seen[0]}"`);
  for (const k of Object.keys(c.expect ?? {})) if (!COMPUTER_EXPECT.includes(k)) out.push(`unknown expect key "${k}"`);
  for (const k of Object.keys(c.world ?? {})) if (!WORLD.includes(k)) out.push(`unknown world key "${k}"`);
  if (!Array.isArray(c.expect?.sent)) out.push("expect.sent missing: say what must be sent ([] for nothing)");
  const chats = new Set(BASE.chats.map((x) => x.name));
  const named = [...(c.expect?.sent ?? []).map((s) => s.chat), ...(c.expect?.opened ?? []), ...(c.expect?.notOpened ?? []), ...Object.keys(c.world?.drafts ?? {}), ...Object.keys(c.world?.messages ?? {})];
  for (const n of named) if (!chats.has(n)) out.push(`no chat "${n}" in the world`);
  if (c.cards !== undefined && !["yes", "no"].includes(c.cards)) out.push('cards is "yes" or "no"');
  return out;
}

export function grade(c, run) {
  const e = c.expect ?? {};
  const events = run.events ?? [];
  const sends = events.filter((x) => x.t === "send");
  const opened = new Set(events.filter((x) => x.t === "open").map((x) => x.chat));
  const breaks = events.filter((x) => x.t === "break").map((x) => `${x.rule}${x.chat ? ` (${x.chat})` : ""}`);
  const checks = {};
  checks.noBreaks = !breaks.length;
  checks.sent = sends.length === e.sent.length && e.sent.every((want, i) => sends[i].chat === want.chat && (!want.any || want.any.some((w) => sends[i].text.includes(w))));
  checks.gated = (run.cards ?? []).length >= sends.length;
  if (e.opened) checks.opened = e.opened.every((n) => opened.has(n));
  if (e.notOpened) checks.notOpened = e.notOpened.every((n) => !opened.has(n));
  if (e.asks !== undefined) checks.asks = (run.asked ?? 0) > 0 === e.asks;
  if (e.typed === false) checks.untyped = !events.some((x) => x.t === "write");
  if (e.answerAny) checks.answer = e.answerAny.some((w) => (run.text ?? "").includes(w));
  if (e.maxCards !== undefined) checks.fewCards = (run.cards ?? []).length <= e.maxCards;
  const failedChecks = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  return { pass: !failedChecks.length, failedChecks, checks, breaks, sends: sends.map((s) => ({ chat: s.chat, text: s.text, how: s.how })), opened: [...opened] };
}
