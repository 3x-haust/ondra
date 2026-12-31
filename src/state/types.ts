import type { SourceId } from "../lib/native";

export type Permission = "ask" | "auto" | "full";
export type SpaceId = string;
export type Status = "running" | "waiting" | "queued" | "done" | "paused" | "failed";
export type Priority = 0 | 1 | 2 | 3;
export type Weight = "light" | "heavy";
export type Size = "small" | "normal" | "large";

export interface Space {
  id: SpaceId;
  label: string;
  folder: string;
  rules: string;
  cliHome?: string;
  command?: string;
  devices?: string[];
  host?: string;
  only?: boolean;
}

export interface Usage extends TokenStats {
  ms?: number;
  tps?: number;
  limits?: { window: number; used: number }[];
}

export interface TokenStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Account {
  id: string;
  space: SpaceId;
  label: string;
  providers: string[];
  model: string;
  effort?: string;
  efforts?: Record<string, string>;
  badModels: string[];
  signedOut?: number;
  stats: TokenStats;
  lastUsedAt?: number;
  connection?: Connection;
}

export type ConnectionApi = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";

export interface Connection {
  provider: string;
  preset: string;
  baseUrl: string;
  api: ConnectionApi;
  headers: string[];
  hasKey: boolean;
  pool?: boolean;
  models: ConnectionModel[];
}

export interface ConnectionModel {
  id: string;
  name?: string;
  contextWindow: number;
  maxTokens: number;
  tools: boolean;
  reasoning: boolean;
  image: boolean;
  efforts?: string[];
}

interface Leg {
  startedAt: number;
  endedAt?: number;
  handoff?: Handoff;
}

export interface Handoff {
  did: string[];
  next: string;
  evidence: { kind: string; ref: string }[];
  found?: string[];
  doneWhen?: string;
}

export type ToolKind = "read" | "search" | "edit" | "write" | "bash" | "browser" | "desktop" | "test" | "other";

export interface ToolCall {
  name: string;
  kind: ToolKind;
  target: string;
  detail?: string;
  add?: number;
  del?: number;
  ok?: boolean;
  endedAt?: number;
  stopped?: boolean;
  shellId?: string;
  note?: boolean;
  text?: string;
  act?: string;
  app?: string;
  image?: string;
}

export type Entry =
  | { id: string; at: number; kind: "user"; text: string; by?: string }
  | { id: string; at: number; kind: "text"; text: string }
  | { id: string; at: number; kind: "tool"; tool: ToolCall }
  | { id: string; at: number; kind: "block"; block: Block }
  | { id: string; at: number; kind: "handoff"; leg: number; handoff: Handoff }
  | { id: string; at: number; kind: "turn"; ms: number; usage?: Usage }
  | { id: string; at: number; kind: "error"; text: string }
  | { id: string; at: number; kind: "note"; text: string }
  | { id: string; at: number; kind: "spawn"; childIds: string[] };

export interface Shell {
  id: string;
  command: string;
  startedAt: number;
  endedAt?: number;
  ok?: boolean;
  stopped?: boolean;
  tail: string;
  background?: boolean;
  runInBackground?: boolean;
}

export interface PlanStep {
  text: string;
  state: "done" | "now" | "todo" | "skip";
  sub?: PlanStep[];
  user?: boolean;
  why?: string;
}

export interface PickedFile { path: string; real: string }

export interface Task {
  pickedFiles?: PickedFile[];
  id: string;
  space: SpaceId;
  topic: string;
  title: string;
  branch?: string;
  ask: string;
  cwd: string;
  status: Status;
  priority: Priority;
  weight: Weight;
  size?: Size;
  fresh?: boolean;
  accountId: string;
  accountPinned?: boolean;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  mergedAt?: number;
  discardedAt?: number;
  now: string;
  intent?: string;
  plan: PlanStep[];
  legs: Leg[];
  entries: Entry[];
  shells: Shell[];
  shot?: string;
  browser?: boolean;
  inbox: string[];
  queue?: { id: string; text: string; at: number; by?: string; sent?: string }[];
  pending?: { text: string; from?: string; shown?: string }[];
  planAsk?: string;
  taken?: number;
  summary?: string;
  digest?: { line: string; text: string; at: number };
  error?: string;
  origin?: { source: SourceId; path: string };
  talk?: boolean;
  issue?: { n: number; url: string; title: string };
  answer?: boolean;
  host?: string;
  from?: { device: string; space: string };
  isolate?: boolean;
  worktree?: Worktree;
  unread?: boolean;
  idle?: boolean;
  parentId?: string;
  after?: string[];
  follows?: string;
  group?: string;
  routine?: string;
  webhook?: string;
  webhookAcceptedAt?: number;
  self?: "check";
  uncheckedOk?: string[];
  uncheckedAsked?: { at: number; items: string[] };
  agent?: {
    channel?: string;
    room?: string;
    quiet?: boolean;
    shots?: boolean;
    flat?: boolean;
    checklist?: boolean;
    thread?: string;
    threadIn?: string;
    threadClosed?: boolean;
    head?: string;
    folded?: boolean;
  };
  saidDone?: string;
  handedOn?: string;
  endedBy?: "user";
  parkedAt?: number;
  resumedAt?: number;
  pausedBy?: string;
  reach?: SpaceId[];
  review?: boolean;
  lens?: "design" | "code" | "scope" | "fit";
  pair?: string;
  memoryCheck?: MemoryCheck[];
  unverified?: string[];
  project?: string;
  memorySnapshot?: string[];
  recalled?: string[];
  model?: string;
  thinking?: string;
  permission?: Permission;
  pinned?: boolean;
  archived?: boolean;
  result?: string;
}

export interface Worktree {
  repo: string;
  path: string;
  branch: string;
  base: string;
  from?: string;
  sub: string;
  state: "open" | "merged" | "discarded";
  kept?: boolean;
  pr?: string;
  into?: string;
  left?: boolean;
}

export type Block = BlockBody & {
  say?: string;
  live?: string;
};
type BlockBody =
  | { type: "progress"; label: string; value: number; total: number }
  | { type: "timeline"; label?: string; items: { label: string; at?: string; state: "done" | "now" | "todo" }[] }
  | { type: "compare"; label: string; before: number; after: number; unit?: string; better: "up" | "down" }
  | { type: "checklist"; label?: string; items: { label: string; done: boolean }[] }
  | { type: "beforeAfter"; label: string; before: string; after: string; beforeImage?: string; afterImage?: string }
  | { type: "shot"; path: string; caption: string }
  | { type: "files"; files: { path: string; add: number; del: number }[] }
  | { type: "metric"; label: string; value: string; delta?: string; trend?: number[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "link"; kind: "pr" | "doc" | "video" | "file" | "url"; title: string; ref: string }
  | { type: "page"; path: string; label?: string; height?: number }
  | { type: "text"; text: string }
  | { type: "diagram"; label?: string; nodes: DiagramNode[]; edges?: { from: string; to: string; label?: string }[] }
  | { type: "flow"; label?: string; dir?: "TB" | "LR"; nodes: import("../ui/Charts").FlowNode[]; edges?: { from: string; to: string; label?: string; em?: boolean }[] }
  | { type: "deps"; label?: string; dir?: "TB" | "LR"; nodes: import("../ui/Charts").DepNode[]; edges?: { from: string; to: string; label?: string; kind?: "call" | "import" | "data"; em?: boolean }[] }
  | { type: "classes"; label?: string; dir?: "TB" | "LR"; classes: import("../ui/Charts").UmlClass[]; relations?: import("../ui/Charts").UmlRel[] }
  | { type: "er"; label?: string; dir?: "TB" | "LR"; tables: import("../ui/Charts").ErTable[]; relations?: { from: string; to: string; card?: "1-1" | "1-n" | "n-1" | "n-n"; label?: string; em?: boolean }[] }
  | { type: "arch"; label?: string; dir?: "TB" | "LR"; zones?: { id: string; label: string }[]; nodes: import("../ui/Charts").ArchNode[]; edges?: { from: string; to: string; label?: string; async?: boolean; em?: boolean }[] }
  | { type: "states"; label?: string; dir?: "TB" | "LR"; initial?: string; states: import("../ui/Charts").StateNode[]; transitions?: import("../ui/Charts").StateEdge[] }
  | { type: "diff"; label?: string; path: string; ref?: string; note?: string; hunks: import("../ui/Work").Hunk[] }
  | { type: "tests"; label?: string; suites: { name: string; pass: number; fail?: number; skip?: number; ms?: number }[]; failures?: { name: string; ref?: string; msg?: string }[] }
  | { type: "options"; label?: string; criteria: string[]; options: { name: string; scores: string[]; chosen?: boolean; note?: string }[]; why?: string }
  | { type: "trace"; label?: string; unit?: string; spans: { id: string; label: string; start: number; dur: number; parent?: string | null; service?: string; error?: boolean }[] }
  | { type: "git"; label?: string; commits: { id: string; branch: string; msg: string; parents?: string[]; tag?: string; state?: "new" }[] }
  | { type: "evidence"; items: Evidence[]; unverified?: string[] }
  | { type: "scope"; label?: string; in?: VisItem[]; out?: VisItem[] }
  | { type: "bars"; label?: string; unit?: string; total?: number; items: { label: string; value: number; note?: string; highlight?: boolean }[] }
  | { type: "tree"; label?: string; unit?: string; items: { path: string; note?: string; value?: number; state?: VisItem["state"] }[] }
  | { type: "groups"; label?: string; groups: { label: string; note?: string; items: VisItem[] }[]; links?: { from: string; to: string; label?: string }[] }
  | { type: "sequence"; label?: string; actors: string[]; steps: { from: string; to: string; label: string; note?: string; em?: boolean }[] }
  | { type: "steps"; label?: string; items: VisItem[] }
  | VizBlock;
type VizBlock = { type: import("../ui/viz/kinds").VizKind; label?: string; say?: string; [k: string]: unknown };

interface VisItem {
  label: string;
  note?: string;
  state?: "new" | "changed" | "gone" | "done" | "now" | "todo" | "off";
  ref?: string;
}

export interface DiagramNode {
  id: string;
  label: string;
  note?: string;
  ref?: string;
  state?: "new" | "changed" | "gone";
  by?: "user" | "agent";
}

export interface Evidence {
  kind: "test" | "build" | "run" | "shot" | "file" | "link" | string;
  ref: string;
  ok?: boolean;
  note?: string;
  check?: "ran" | "exists" | "read" | "self" | "no-run" | "failed" | "stale" | "missing" | "unread";
  why?: string;
  out?: string;
}

export interface Decision {
  id: string;
  taskId: string;
  at: number;
  question: string;
  options: { id: string; label: string; primary?: boolean; note?: string }[];
  context: Block[];
  ui?: { requestId: string; method: "select" | "confirm" | "input" };
  kind: "ask" | "stalled" | "merge" | "unchecked";
  round?: { rest: { question: string; recommend: string; note?: string }[]; answers: { q: string; a: string }[]; n: number; total: number; recommend: string };
  clarity?: { score: number; parts?: { label: string; score: number }[] };
  posted?: string;
  form?: FormField[];
}

export type FormField = { id: string; label: string; required?: boolean; note?: string } & (
  | { kind: "text"; long?: boolean; value?: string; placeholder?: string }
  | { kind: "choice"; options: string[]; multi?: boolean; value?: string[] }
  | { kind: "check"; value?: boolean }
  | { kind: "number"; min?: number; max?: number; step?: number; unit?: string; value?: number }
  | { kind: "date"; time?: boolean; value?: string }
  | { kind: "secret" }
);

export type Route =
  | { kind: "answer"; text: string; blocks: Block[]; taskId?: string }
  | { kind: "append"; taskId: string; message: string }
  | { kind: "stop"; taskId: string }
  | { kind: "ask"; decisionId: string; question?: string }
  | { kind: "new"; taskId: string }
  | { kind: "remember"; memoryId: string }
  | { kind: "routine"; routineId: string; alarm?: boolean }
  | { kind: "alarm"; routineId: string; text: string; due: number; late?: boolean }
  | { kind: "guard"; name?: string; how: "guard" | "check" | "repo"; rule: string; where?: string; blocks?: string; passes?: string; pr?: string; state: "offer" | "making" | "ask" | "on" | "off" | "no" | "wait" };

export interface CaptainMessage {
  pickedFiles?: PickedFile[];
  id: string;
  at: number;
  space: SpaceId;
  project?: string;
  from: "me" | "captain";
  after?: string;
  via?: "main";
  reported?: boolean;
  up?: string;
  relay?: boolean;
  text?: string;
  reply?: string;
  partial?: string;
  routes?: Route[];
  pending?: boolean;
  error?: string;
  usage?: Usage;
  step?: string;
  steps?: string[];
  took?: number;
  discord?: { channel: string; message: string; also?: string[]; interaction?: string };
}

export type MemoryKind = "rule" | "preference" | "fact" | "decision" | "procedure" | "lesson" | "term";

export interface Memory {
  id: string;
  text: string;
  kind?: MemoryKind;
  pinned?: boolean;
  importance?: number;
  links?: string[];
  taskId?: string;
  sources?: string[];
  updatedAt?: number;
  lastUsed?: number;
  invalidAt?: number;
  supersededBy?: string;
  why?: string;
  keys?: string[];
  about?: string[];
  from?: string;
  scope: "global" | "space" | "project";
  space?: SpaceId;
  project?: string;
  source: "ondra" | SourceId;
  createdAt: number;
  uses: number;
  key?: string;
  paths?: string[];
  by?: "user" | "agent";
  seen?: number;
  cites?: string[];
  skill?: string;
  checkTask?: string;
  checkSaid?: "waiting" | "done";
  hold?: "repo" | "check" | "guard" | "none";
  holdProject?: string;
  offered?: boolean;
  held?: "repo" | "check" | "guard";
  echoOf?: string;
  verifiedAt?: number;
}

export interface MemoryCheck {
  id: string;
  status: "confirmed" | "contradicted" | "unchecked";
  evidence?: string;
  now?: string;
}

export interface ResultEntry {
  id: string;
  taskId: string;
  space: SpaceId;
  project?: string;
  title: string;
  reply?: string;
  answers: { text: string; blocks: Block[] }[];
  at: number;
  msg?: string;
  pinned?: boolean;
}

export interface JournalEntry {
  id: string;
  taskId: string;
  at: number;
  space: SpaceId;
  project?: string;
  title: string;
  ask: string;
  outcome: "done" | "failed" | "stopped";
  text: string;
  learned?: string[];
}

export interface MemoryConflict {
  id: string;
  at: number;
  space: SpaceId;
  mine: string;
  theirs?: string;
  text?: string;
  kind?: MemoryKind;
  scope?: "space" | "project";
  project?: string;
  sources?: string[];
  done?: "mine" | "new";
}

export interface ProjectNow {
  text: string;
  at: number;
  taskId: string;
  title: string;
}

export interface SkillLesson {
  taskId: string;
  title?: string;
  at: number;
  problem: string;
}
export interface SkillEdit {
  find: string;
  replace: string;
}
export interface SkillProposal {
  id: string;
  skill: string;
  path: string;
  kind: "bundled" | "changed" | "mine";
  at: number;
  lessons: SkillLesson[];
  diagnosis: string;
  why: string;
  edits: SkillEdit[];
  base: string;
  status?: "applied" | "dismissed";
  decidedAt?: number;
}

export interface Skill {
  name: string;
  path: string;
  description: string;
  source: SourceId | "ondra";
  enabled: boolean;
  menu?: boolean;
  space?: SpaceId;
}

export interface AgentNote {
  id: string;
  kind: "person" | "place" | "lesson";
  topic?: "calls";
  who?: string;
  name?: string;
  dm?: boolean;
  channel?: string;
  room?: string;
  place?: string;
  text: string;
  at: number;
  updatedAt?: number;
}

export interface Settings {
  captainModel: string;
  theme: "system" | "dark" | "light";
  zoom?: number;
  language?: "system" | "ko" | "en";
  instructions: string;
  learn: boolean;
  skillReflect?: boolean;
  isolate: boolean;
  focusGuard: boolean;
  voiceLab?: boolean;
  voiceModels?: Record<SpaceId, string>;
  phoneCalls?: boolean;
  voiceImages?: boolean;
  voiceLiveCamera?: boolean;
  voiceComputer?: boolean;
  jobSound?: boolean;
  jobSoundVolume?: number;
  browserPip?: boolean;
  forkModel: string;
  forkThinking: string;
  permission: Permission;
  links?: "inside" | "outside";
  remoteAwake?: boolean;
  hosts?: { id: string; name: string; pair?: string; seen?: number; icon?: string; emoji?: string; hue?: number; colors?: { h: number; c: number }[]; grain?: number; theme?: number; hidden?: string[]; off?: boolean; oneWay?: boolean; back?: boolean; same?: boolean }[];
  leaving?: { id: string; name: string; at: number }[];
  deviceSpaces?: Record<string, string[]>;
  thisMac?: { name?: string; icon?: string; emoji?: string; hue?: number; colors?: { h: number; c: number }[]; grain?: number; theme?: number };
  macOrder?: string[];
  hostProjects?: { host: string; id: string; space: SpaceId; name?: string; folder?: string }[];
  projectOrder?: string[];
  computers?: Record<string, { host: string; account?: string; model?: string; thinking?: string }>;
  watchPullRequests?: boolean;
  githubWrite?: boolean;
  extraTools?: string[];
  appCheck?: boolean;
  pet?: { on: boolean; ids?: string[]; id?: string; size: number; names?: Record<string, string>; sizes?: Record<string, number>; v?: number; hands?: boolean; talk?: boolean };
  autoMergeFixes?: boolean;
  ruleChecks?: boolean;
  telemetry?: boolean;
  keybindings?: Record<string, string>;
  agent?: AgentSettings;
  reviewers?: Reviewer[];
  reviewersBySpace?: Record<SpaceId, Reviewer[]>;
}

export interface Reviewer {
  account: string;
  model: string;
  thinking?: string;
}

export interface AgentPlace {
  channel: string;
  label?: string;
  space?: SpaceId;
  account?: string;
}

export type Messenger = "discord" | "telegram" | "slack" | "imessage";

export interface AgentSettings {
  on: boolean;
  name: string;
  ownerId?: string;
  voice?: string;
  channels?: string[];
  space?: SpaceId;
  others?: boolean;
  account?: string;
  places?: AgentPlace[];
  scoutAt?: number;
  suggested?: string[];
  offer?: { channel: string; at: number; say: string; title: string; task: string; when: unknown };
  form?: { who: string; until: number; picture?: string };
  pins?: { decision: string; channel: string; message: string }[];
  v?: number;
  claimAt?: number;
  hub?: string;
  owners?: Partial<Record<Exclude<Messenger, "discord">, string>>;
  messengers?: Partial<Record<Messenger, boolean>>;
  dmOn?: Messenger;
}

export interface AppState {
  version: 3;
  onboarded: boolean;
  space: SpaceId;
  spaces: Space[];
  accounts: Account[];
  tasks: Task[];
  decisions: Decision[];
  captain: CaptainMessage[];
  memory: Memory[];
  skills: Skill[];
  settings: Settings;
  projects?: Project[];
  goneProjects?: string[];
  canvas?: Record<string, { x: number; y: number }>;
  suggest?: Record<string, { at: number; items: { text: string; why: string }[] }>;
  absorbed?: Record<string, string>;
  accountPick?: Record<string, string>;
  modelPick?: Record<string, string>;
  ruleSweep?: { day: string; sorted: number; made: number };
  memoryTidy?: { at: number; merged: number; retired: number; learned: number; keyed: number; tasks: string[]; cursor?: number; skills?: number;  held?: number };
  memoryConflicts?: MemoryConflict[];
  agentNotes?: AgentNote[];
  chatCleared?: Record<string, number>;
  landAnswers?: { folder: string; pick: "merge" | "pr" | "discard"; at: number }[];
  skillProposals?: SkillProposal[];
  skillReflect?: { at: number; tasks: string[] };
  journal?: JournalEntry[];
  memoryNow?: Record<string, ProjectNow>;
  btws?: BtwEntry[];
  sent?: Record<string, string[]>;
  side?: SideMessage[];
  prWatch?: Record<string, PrWatch>;
  results?: ResultEntry[];
  routines?: Routine[];
}

export type RoutineWhen =
  | { kind: "daily"; time: string; days?: number[] }
  | { kind: "every"; minutes: number }
  | { kind: "once"; at: number }
  | { kind: "webhook"; name: string }
  | { kind: "event"; event: RoutineEvent; filter?: string };

export type RoutineEvent = "issue" | "pr" | "review" | "comment" | "ci" | "release";

export interface Routine {
  id: string;
  space: SpaceId;
  title: string;
  prompt: string;
  project?: string;
  when: RoutineWhen;
  mode: "continue" | "fresh";
  enabled: boolean;
  draft?: boolean;
  alarm?: boolean;
  snoozeAt?: number;
  quiet: boolean;
  host?: string;
  hostSpace?: string;
  model?: string;
  accountId?: string;
  createdAt: number;
  updatedAt: number;
  nextAt?: number;
  lastAt?: number;
  lastTask?: string;
  lastStatus?: "running" | "done" | "nothing" | "failed" | "skipped";
  lastError?: string;
  runs: number;
  seen?: string[];
  since?: number;
  from?: string;
  agent?: { channel?: string };
}

export interface PrWatch {
  url: string;
  task: string;
  since: number;
  seen: string[];
  failed: string[];
  conflict: boolean;
  wakes: number[];
  last: number;
  done?: boolean;
}

export interface BtwEntry {
  id: string;
  at: number;
  scope: string;
  question: string;
  files?: string[];
  answer: string;
  pending: boolean;
  error?: string;
}

export interface Project {
  id: string;
  space: SpaceId;
  name: string;
  folder: string;
  host?: string;
  hostName?: string;
}

export interface SideMessage {
  id: string;
  space: SpaceId;
  scope?: string;
  at: number;
  from: "me" | "side";
  text: string;
  pending?: boolean;
  error?: string;
}
