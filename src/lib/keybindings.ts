import { binding, chordText, defaultChord, isShortcutId, modifierHold, onWindows, parseChord, sameChord, shortcuts, UNBOUND, type Overrides, type Shortcut, type ShortcutId } from "./shortcuts";

const MODIFIER_CODES = /^(Meta|Control|Alt|Shift|OS|CapsLock|Fn)(Left|Right)?$/;
export const modifierOnly = (code: string) => MODIFIER_CODES.test(code) || code === "" || code === "Unidentified";

export const chordOf = (e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): Shortcut => {
  const s: Shortcut = { code: e.code };
  if (e.metaKey) s.meta = true;
  if (e.ctrlKey) s.ctrl = true;
  if (e.altKey) s.alt = true;
  if (e.shiftKey) s.shift = true;
  return s;
};

const c = (text: string) => parseChord(text)!;
const SYSTEM = [
  "cmd+KeyH", "alt+cmd+KeyH", "cmd+KeyM", "alt+cmd+KeyM", "cmd+Tab", "shift+cmd+Tab", "cmd+Backquote", "shift+cmd+Backquote",
  "cmd+Space", "alt+cmd+Space", "ctrl+Space", "ctrl+alt+Space", "shift+cmd+KeyQ", "alt+shift+cmd+KeyQ", "ctrl+cmd+KeyQ", "ctrl+cmd+KeyF",
  "alt+cmd+Escape", "alt+cmd+KeyD", "shift+cmd+Digit3", "shift+cmd+Digit4", "shift+cmd+Digit5", "shift+cmd+Digit6",
  "ctrl+shift+cmd+Digit3", "ctrl+shift+cmd+Digit4", "ctrl+ArrowLeft", "ctrl+ArrowRight", "ctrl+ArrowUp", "ctrl+ArrowDown",
].map(c);
const EDITING = [
  "cmd+KeyA", "cmd+KeyC", "cmd+KeyV", "cmd+KeyX", "cmd+KeyZ", "shift+cmd+KeyZ", "alt+shift+cmd+KeyV",
  "cmd+Backspace", "alt+Backspace", "cmd+Delete", "alt+Delete",
  ...["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].flatMap((k) => [`cmd+${k}`, `alt+${k}`, `shift+cmd+${k}`, `alt+shift+${k}`]),
].map(c);
const WINDOWS_SYSTEM = ["alt+Tab", "alt+shift+Tab", "alt+F4", "alt+Space", "ctrl+Escape", "ctrl+shift+Escape", "ctrl+alt+Delete"].map(c);
const WINDOWS_EDITING = [
  "ctrl+KeyA", "ctrl+KeyC", "ctrl+KeyV", "ctrl+KeyX", "ctrl+KeyZ", "ctrl+KeyY", "ctrl+shift+KeyZ", "ctrl+shift+KeyV",
  "ctrl+Backspace", "ctrl+Delete", "ctrl+Home", "ctrl+End",
  ...["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].flatMap((k) => [`ctrl+${k}`, `ctrl+shift+${k}`]),
].map(c);
const FUNCTION_KEY = /^F([1-9]|1[0-9]|20)$/;

export function refusal(s: Shortcut, id?: string): string | undefined {
  const win = onWindows();
  const withOne = win ? "Ctrl, Alt 중 하나와 함께 눌러 주세요" : "⌘, ⌃, ⌥ 중 하나와 함께 눌러 주세요";
  if (id && modifierHold(id)) {
    if (!modifierOnly(s.code)) return win ? "Ctrl, Alt만 길게 눌러 주세요" : "⌘, ⌃, ⌥만 길게 눌러 주세요";
    return s.meta || s.ctrl || s.alt ? undefined : withOne;
  }
  if (modifierOnly(s.code)) return "키를 함께 눌러 주세요";
  if (id && isShortcutId(id) && sameChord(defaultChord(id), s)) return undefined;
  if (!s.meta && !s.ctrl && !s.alt && !FUNCTION_KEY.test(s.code)) return withOne;
  if ((win ? WINDOWS_SYSTEM : SYSTEM).some((x) => sameChord(x, s))) return win ? "Windows가 쓰는 단축키예요" : "macOS가 쓰는 단축키예요";
  if ((win ? WINDOWS_EDITING : EDITING).some((x) => sameChord(x, s))) return "글을 고칠 때 쓰는 단축키예요";
  return undefined;
}

export function conflictOf(s: Shortcut, id: string, o: Overrides): ShortcutId | undefined {
  return (Object.keys(shortcuts) as ShortcutId[]).find((other) => {
    if (other === id) return false;
    const b = binding(other, o);
    return !!b && sameChord(b, s);
  });
}

export function assign(o: Overrides, id: string, s: Shortcut | null): Record<string, string> {
  const next = clean(o);
  if (!isShortcutId(id)) return next;
  if (s && sameChord(s, defaultChord(id))) delete next[id];
  else next[id] = s ? chordText(s) : UNBOUND;
  return next;
}
export function moveTo(o: Overrides, id: string, s: Shortcut): Record<string, string> {
  const other = conflictOf(s, id, o);
  const next = assign(o, id, s);
  return other ? assign(next, other, null) : next;
}
export function reset(o: Overrides, id: string): Record<string, string> {
  const next = clean(o);
  delete next[id];
  return next;
}
export const changed = (o: Overrides, id: string) => isShortcutId(id) && o[id] !== undefined;

function clean(o: Overrides): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, text] of Object.entries(o)) if (isShortcutId(id) && text !== undefined && (text === UNBOUND || parseChord(text))) out[id] = text;
  return out;
}
