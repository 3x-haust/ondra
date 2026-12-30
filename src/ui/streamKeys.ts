export interface StreamKey { key: string; code: string; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }

const CODES: Record<string, number> = {
  Enter: 13, Tab: 9, Backspace: 8, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32,
};
const PRIMARY: Record<string, [string, string?]> = {
  a: ["selectAll"],
  z: ["undo", "redo"],
  Backspace: ["deleteToBeginningOfLine"],
  ArrowLeft: ["moveToLeftEndOfLine", "moveToLeftEndOfLineAndModifySelection"],
  ArrowRight: ["moveToRightEndOfLine", "moveToRightEndOfLineAndModifySelection"],
  ArrowUp: ["moveToBeginningOfDocument", "moveToBeginningOfDocumentAndModifySelection"],
  ArrowDown: ["moveToEndOfDocument", "moveToEndOfDocumentAndModifySelection"],
};
const ALT: Record<string, [string, string?]> = {
  Backspace: ["deleteWordBackward"],
  Delete: ["deleteWordForward"],
  ArrowLeft: ["moveWordLeft", "moveWordLeftAndModifySelection"],
  ArrowRight: ["moveWordRight", "moveWordRightAndModifySelection"],
};

const keyCode = (key: string) => CODES[key] ?? (/^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);

export function keyMessages(e: StreamKey, primary: boolean): Record<string, unknown>[] | undefined {
  const name = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const held = primary ? PRIMARY[name] : e.altKey && !e.metaKey && !e.ctrlKey ? ALT[name] : undefined;
  const plain = !e.metaKey && !e.ctrlKey && (e.key.length === 1 || e.key in CODES);
  if (!held && !plain) return undefined;
  const base = { type: "input_keyboard", key: e.key, code: e.code, keyCode: keyCode(e.key), modifiers: e.shiftKey ? 8 : 0 };
  const text = held ? undefined : e.key.length === 1 ? e.key : e.key === "Enter" ? "\r" : undefined;
  const command = held && (e.shiftKey ? (held[1] ?? held[0]) : held[0]);
  return [
    { ...base, eventType: text ? "keyDown" : "rawKeyDown", ...(text ? { text } : {}), ...(command ? { commands: [command] } : {}) },
    { ...base, eventType: "keyUp" },
  ];
}

export const textMessages = (text: string): Record<string, unknown>[] =>
  [...text.replace(/\r\n?/g, "\n")].flatMap((c) =>
    c === "\n" ? keyMessages({ key: "Enter", code: "Enter", shiftKey: false, altKey: false, metaKey: false, ctrlKey: false }, false)! : [{ type: "input_keyboard", eventType: "char", key: c, text: c }],
  );
