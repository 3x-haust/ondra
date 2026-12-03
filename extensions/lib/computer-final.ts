// Final actions: a press that sends something to other people or spends money, and the
// keys that do the same in a chat app. computer-host.ts holds such an action for the
// user's yes on a card (the one secure fields already use) unless the job has full access.
//
// Precision matters more than reach here: a card on every "Send to Back" or chat row would
// teach the user to press yes without reading. So only the element's own name is matched,
// as a whole (a short label that is a send or pay command), never a word inside a longer text.
// Pure functions; the session decides when to ask.

/** A label that opens more input first ("Send File…") is not the final step. */
const MORE_INPUT = /(…|\.\.\.)$/;
/** amounts on a pay button: "Pay $12.00", "12,000원 결제하기", "₩12,000" */
const AMOUNT = /(?:[₩$€£¥]\s?\d[\d,.]*|\d[\d,.]*\s?(?:원|won|krw|usd|eur|dollars?|달러))/gi;
/** a count or shortcut in brackets: "Send (3)", "전송 (Enter)" */
const BRACKETS = /\s*[([][^)\]]{0,20}[)\]]\s*/g;

// Latin-script labels: the command word leads ("Send", "Pay now", "Buy with Apple Pay").
const LEADS: [RegExp, "send" | "pay"][] = [
  [/^send\b/, "send"],
  [/^transfer\b/, "pay"],
  [/^(?:pay|buy|purchase)\b/, "pay"],
  [/^(?:place|confirm|complete|submit)(?: your)? (?:order|purchase|payment)\b/, "pay"],
  [/^confirm (?:and|&) pay$/, "pay"],
  [/^(?:order|donate) now$/, "pay"],
];
// "Send Backward", "Send to Back": arranging shapes, not sending
const ARRANGE = /^send (?:backwards?|to (?:the )?back|behind)\b/;
// a page about the money, not the payment: "Purchase History", "Pay Later", "Order Details"
const ABOUT = /\b(?:history|details|settings|options|methods?|info|information|summary|later|receipts?)$/;
// CJK labels: the command word ends the label ("메시지 보내기", "12,000원 결제하기", "바로 구매")
const KOREAN: [RegExp, "send" | "pay"][] = [
  [/^(?:전송|보내기|송신)(?:하기)?$/, "send"],
  [/^(?:송금|이체|결제|구매|주문)(?:하기)?$/, "pay"],
];
const CJK: [RegExp, "send" | "pay"][] = [
  [/^(?:送信|送信する|送る|发送|發送)$/, "send"],
  [/^(?:購入|購入する|支払う|支払い|支付|付款|购买|購買)$/, "pay"],
];

/** "send" or "pay" when a control with this name sends or pays; undefined otherwise. */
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

// Chat apps, by the names start may be given (app name, localized name, bundle ID) or the
// name of the bundle it opened. In these, Return in the message box sends.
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

/** An app's name as given to start, its bundle ID, a bundle path or a Windows .exe path, compared bare: "kakaotalk". */
export const bareApp = (name: string) => name.normalize("NFC").trim().toLowerCase().replace(/[\\/]+$/, "").split(/[\\/]/).pop()!.replace(/\.(app|exe)$/, "");

/** Whether one of these names (as start was given it, or the bundle it opened) is a chat app. */
export function messengerApp(...names: (string | undefined)[]): boolean {
  return names.some((n) => typeof n === "string" && MESSENGERS.includes(bareApp(n)));
}

/** A field that searches or filters rather than holds a message (Return there opens, it doesn't send). */
export function searchLike(node: { role?: unknown; subrole?: unknown; title?: unknown; desc?: unknown; placeholder?: unknown }): boolean {
  if (node.role === "AXSearchField" || node.subrole === "AXSearchField") return true;
  return [node.title, node.desc, node.placeholder].some((v) => typeof v === "string" && /search|find|filter|검색|찾기|필터|搜索|検索/i.test(v));
}

/** Keys that send what is in a chat app's message box: Return or Enter, alone or with cmd/ctrl
 *  (shift or option+Return makes a new line in most of them). */
export function sendKey(key: unknown, modifiers: unknown): boolean {
  const k = String(key ?? "").toLowerCase();
  if (k !== "return" && k !== "enter") return false;
  const mods = Array.isArray(modifiers) ? modifiers.map(String) : [];
  return !mods.includes("shift") && !mods.includes("alt");
}
