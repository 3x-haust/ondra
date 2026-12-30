export const PART_CALLS = [
  "dirs", "makeDir", "addProject", "renameProject", "removeProject", "orderProjects", "fileJob",
  "pickAccount", "pickModel",
  "removeResults", "restoreResults", "pinResult",
  "addMemory", "removeMemory", "updateMemory", "setMemory", "retireMemory", "restoreMemory", "tidyMemory", "absorbNotes", "memoryFiles",
  "saveRoutine", "removeRoutine", "runRoutine", "snoozeAlarm",
  "askBtw", "sendSide", "stopSide", "clearSide", "continueInSide", "suggest", "sessions", "continueSession", "context",
  "ciChecks", "ciRun", "ciRuns", "notes",
  "prList", "prView", "prReview", "prReply", "prMerge", "runView", "runLog",
  "portOpen", "browserPort", "browserHold", "browserShare",
  "devices", "device", "deviceRecording", "deviceStream", "deviceStreamStop", "deviceStreamPoke", "deviceReveal", "androidSdk",
] as const;
export type PartCall = (typeof PART_CALLS)[number];
export const isPartCall = (fn: string): fn is PartCall => (PART_CALLS as readonly string[]).includes(fn);
