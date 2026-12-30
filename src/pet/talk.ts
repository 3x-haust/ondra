import type { PetCallEvent } from "../lib/native";
import { t } from "../i18n";

type Call = Extract<PetCallEvent, { kind: "call" }>;
export type TalkCard = { title: string; text: string; bad?: boolean; on: boolean };

function trouble(error = "") {
  if (error === "model") return t("설정에서 AI 계정을 먼저 연결해 주세요");
  if (error === "permission") return t("시스템 설정 › 개인정보 보호에서 마이크를 허용해 주세요");
  if (error === "runtime") return t("목소리 파일이 아직 없어요");
  if (error === "busy") return t("다른 통화가 끝나면 다시 들을게요");
  return t("조금 뒤에 알아서 다시 해 볼게요");
}

export function labNote(c: Call | undefined, name: string): { text: string; bad?: boolean; ready?: boolean } {
  if (c?.phase === "failed") return { text: trouble(c.error), bad: true };
  if (!c?.ready || c.phase === "offline") return { text: t("준비하고 있어요") };
  return { text: t("{name}, 하고 부르면 대답해요", { name }), ready: true };
}

export function talkCard(c: Call | undefined, hint = ""): TalkCard | undefined {
  if (!c || c.phase === "offline") return undefined;
  if (c.phase === "failed") return { title: t("지금은 못 들어요"), text: trouble(c.error), bad: true, on: false };
  if (c.phase === "starting" || c.phase === "connecting" || !c.ready) return { title: t("준비하고 있어요"), text: t("금방 들을게요"), on: true };
  if (c.phase === "speaking") return { title: t("말하는 중"), text: c.said || c.heard || "", on: true };
  if (c.phase === "thinking") return { title: t("생각하는 중"), text: c.heard || "", on: true };
  if (c.awake === false) return hint ? { title: t("{name}, 하고 불러 주세요", { name: hint }), text: t("그때까지는 이 Mac 안에서만 들어요"), on: false } : undefined;
  if (c.step) return { title: t("일하면서 듣고 있어요"), text: c.heard || "", on: true };
  return { title: t("듣고 있어요"), text: c.heard || t("그냥 말하면 돼요. 누르면 그만 들어요"), on: true };
}
