const MORE_INPUT = /(…|\.\.\.)$/;
const AMOUNT = /(?:[₩$€£¥]\s?\d[\d,.]*|\d[\d,.]*\s?(?:원|won|krw|usd|eur|dollars?|달러))/gi;
const BRACKETS = /\s*[([][^)\]]{0,20}[)\]]\s*/g;

const LEADS: [RegExp, "send" | "pay"][] = [
  [/^send\b/, "send"],
  [/^transfer\b/, "pay"],
  [/^(?:pay|buy|purchase)\b/, "pay"],
  [/^(?:place|confirm|complete|submit)(?: your)? (?:order|purchase|payment)\b/, "pay"],
  [/^confirm (?:and|&) pay$/, "pay"],
  [/^(?:order|donate) now$/, "pay"],
];
const ARRANGE = /^send (?:backwards?|to (?:the )?back|behind)\b/;
const ABOUT = /\b(?:history|details|settings|options|methods?|info|information|summary|later|receipts?)$/;
const KOREAN: [RegExp, "send" | "pay"][] = [
  [/^(?:전송|보내기|송신)(?:하기)?$/, "send"],
  [/^(?:송금|이체|결제|구매|주문)(?:하기)?$/, "pay"],
];
const CJK: [RegExp, "send" | "pay"][] = [
  [/^(?:送信|送信する|送る|发送|發送)$/, "send"],
  [/^(?:購入|購入する|支払う|支払い|支付|付款|购买|購買)$/, "pay"],
];

export function finalKind(label: string | undefined): "send" | "pay" | undefined {
  if (!label) return undefined;
  let s = label.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!s || s.length > 60 || MORE_INPUT.test(s)) return undefined;
  s = s.toLowerCase().replace(BRACKETS, " ").replace(AMOUNT, " ").replace(/[!.:]+$/, "").replace(/\s+/g, " ").trim();
  if (!s) return undefined;
  const words = s.split(" ");
  if (/^[a-z]/.test(s)) {
    if (words.length > 5 || ARRANGE.test(s) || ABOUT.test(s)) return undefined;
    return LEADS.find(([re]) => re.test(s))?.[1];
  }
  if (words.length > 4) return undefined;
  const last = words[words.length - 1];
  return KOREAN.find(([re]) => re.test(last))?.[1] ?? CJK.find(([re]) => re.test(s.replace(/ /g, "")))?.[1];
}

const MESSENGERS = [
  "kakaotalk", "카카오톡", "com.kakao.kakaotalkmac",
  "messages", "메시지", "com.apple.mobilesms", "com.apple.ichat",
  "slack", "com.tinyspeck.slackmacgap",
  "discord", "com.hnc.discord",
  "telegram", "telegram desktop", "ru.keepcoder.telegram", "org.telegram.desktop",
  "whatsapp", "net.whatsapp.whatsapp", "desktop.whatsapp",
  "line", "jp.naver.line.mac",
  "signal", "org.whispersystems.signal-desktop",
  "microsoft teams", "microsoft teams (work or school)", "com.microsoft.teams", "com.microsoft.teams2",
  "wechat", "위챗", "com.tencent.xinwechat",
  "messenger", "com.facebook.archon",
  "jandi", "잔디", "naver works", "네이버웍스", "line works", "dooray!", "dooray", "mattermost", "element", "skype", "viber",
  "channel talk", "채널톡",
];

export const bareApp = (name: string) => name.normalize("NFC").trim().toLowerCase().replace(/[\\/]+$/, "").split(/[\\/]/).pop()!.replace(/\.(app|exe)$/, "");

export function messengerApp(...names: (string | undefined)[]): boolean {
  return names.some((n) => typeof n === "string" && MESSENGERS.includes(bareApp(n)));
}

export function searchLike(node: { role?: unknown; subrole?: unknown; title?: unknown; desc?: unknown; placeholder?: unknown }): boolean {
  if (node.role === "AXSearchField" || node.subrole === "AXSearchField") return true;
  return [node.title, node.desc, node.placeholder].some((v) => typeof v === "string" && /search|find|filter|검색|찾기|필터|搜索|検索/i.test(v));
}

export function sendKey(key: unknown, modifiers: unknown): boolean {
  const k = String(key ?? "").toLowerCase();
  if (k !== "return" && k !== "enter") return false;
  const mods = Array.isArray(modifiers) ? modifiers.map(String) : [];
  return !mods.includes("shift") && !mods.includes("alt");
}
