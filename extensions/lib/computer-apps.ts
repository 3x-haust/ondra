// Apps the computer tool won't drive, and a few lines about some it will.
//
// Refused at start: apps where a click or a few keys act on the whole Mac or on secrets,
// past every check Ondra keeps elsewhere: terminals and script runners (the shell tool has
// the permission checks), System Settings, Activity Monitor, the keychain and password
// managers, uninstallers, and Ondra itself (it can't answer its own cards).
// Noted once per job, on the first start of an app: what trips agents up in it.
import { bareApp, messengerApp } from "./computer-final";

type Refusal = { names: string[]; what: string; instead: string };
const SHELL = "commands go through the shell tool, where Ondra's permission checks apply";
const REFUSED: Refusal[] = [
  {
    what: "a terminal",
    names: ["terminal", "터미널", "com.apple.terminal", "iterm", "iterm2", "com.googlecode.iterm2", "warp", "dev.warp.warp-stable",
      "alacritty", "org.alacritty", "kitty", "net.kovidgoyal.kitty", "wezterm", "com.github.wez.wezterm", "ghostty", "com.mitchellh.ghostty",
      "hyper", "co.zeit.hyper", "tabby", "org.tabby", "termius", "com.termius-dmg.mac"],
    instead: SHELL,
  },
  {
    what: "a script runner",
    names: ["script editor", "스크립트 편집기", "com.apple.scripteditor2", "automator", "com.apple.automator", "shortcuts", "단축어", "com.apple.shortcuts"],
    instead: SHELL,
  },
  {
    what: "System Settings",
    names: ["system settings", "시스템 설정", "system preferences", "시스템 환경설정", "com.apple.systempreferences"],
    instead: "a setting changes the whole Mac: tell the user the exact place and step, and let them do it",
  },
  {
    what: "Activity Monitor",
    names: ["activity monitor", "활성 상태 보기", "com.apple.activitymonitor"],
    instead: "it quits the user's apps and processes; end only what this job started, from the shell by its PID",
  },
  {
    what: "where passwords are kept",
    names: ["keychain access", "키체인 접근", "com.apple.keychainaccess", "passwords", "암호", "com.apple.passwords",
      "1password", "1password 7", "com.1password.1password", "com.agilebits.onepassword7", "bitwarden", "com.bitwarden.desktop",
      "dashlane", "lastpass", "keepassxc", "org.keepassxc.keepassxc", "enpass", "proton pass", "nordpass", "keeper password manager"],
    instead: "fill a password field with fill-secret and a secret saved in Settings › Secrets, or ask the user",
  },
  {
    what: "an uninstaller",
    names: ["appcleaner", "net.freemacsoft.appcleaner"],
    instead: "removing apps is the user's to do: tell them what and why",
  },
  {
    what: "Ondra itself",
    names: ["ondra", "dev.3xhaust.ondra"],
    instead: "the app can't drive itself or answer its own cards",
  },
];

/** Why start refuses this app (any of the names it goes by), or undefined when it may be driven. */
export function refusedApp(...names: (string | undefined)[]): string | undefined {
  for (const n of names) {
    if (typeof n !== "string" || !n.trim()) continue;
    const b = bareApp(n);
    const hit = REFUSED.find((r) => r.names.includes(b)) ?? (/\buninstall/.test(b) ? REFUSED.find((r) => r.what === "an uninstaller") : undefined);
    if (hit) return `APP_REFUSED: ${n} is ${hit.what}, which computer use doesn't drive: ${hit.instead}`;
  }
  return undefined;
}

const SPREADSHEETS = ["numbers", "com.apple.iwork.numbers", "microsoft excel", "com.microsoft.excel", "libreoffice", "org.libreoffice.script"];
const NOTES: { names: string[]; note: string }[] = [
  {
    names: ["kakaotalk", "카카오톡", "com.kakao.kakaotalkmac"],
    note: "KakaoTalk: search the chat list for the room, take the row whose name is exact, open it by clicking the row once and pressing return (no double click). Write in that chat's message box and send with its 전송 button (Send in an English KakaoTalk), never Return. Words already in the box are the user's draft. Opening a chat marks it read for the others. After an update KakaoTalk can start with no main window: ask the user to open it.",
  },
  {
    names: SPREADSHEETS,
    note: "A spreadsheet: read the other sheets first (the rules for filling in often sit there); commit a cell with return or tab (tab along a row, return at its end); don't type over a formula; change sheets through the menu bar.",
  },
  {
    names: ["gnucash", "org.gnucash.gnucash"],
    note: "GnuCash draws its own controls: work from its menu bar commands (Actions › Reconcile…) rather than clicking columns, and close Tip of the Day first.",
  },
  {
    names: ["finder", "com.apple.finder"],
    note: "Finder: opening a file hands it to its default app, which comes to the front over the user's work; read, move or open files from the shell instead.",
  },
];
const CHAT_NOTE = "A chat app: send with its named send button, never Return; words already in the message box are the user's draft; opening a chat marks it read.";

/** A line about this app for the first start of it in a job (see NOTES), or undefined. */
export function appNote(...names: (string | undefined)[]): { key: string; note: string } | undefined {
  const bare = names.filter((n): n is string => typeof n === "string" && !!n.trim()).map(bareApp);
  const hit = NOTES.find((x) => bare.some((b) => x.names.includes(b)));
  if (hit) return { key: hit.names[0], note: hit.note };
  return messengerApp(...names) ? { key: `chat:${bare[bare.length - 1]}`, note: CHAT_NOTE } : undefined;
}
