export interface Shortcut {
  code: string;
  meta?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

const cmd = (code: string, shift = false): Shortcut => ({ code, meta: true, shift });
const ctrl = (code: string, shift = false): Shortcut => ({ code, ctrl: true, shift });

export const shortcuts = {
  search: cmd("KeyK"),
  commands: cmd("KeyP", true),
  main: cmd("Digit0"),
  new: cmd("KeyN"),
  settings: cmd("Comma"),
  sidebar: cmd("KeyB"),
  activity: { code: "KeyU", meta: true, alt: true },
  board: cmd("KeyB", true),
  memory: cmd("KeyM", true),
  results: cmd("KeyE", true),
  devices: cmd("KeyS", true),
  back: cmd("BracketLeft"),
  forward: cmd("BracketRight"),
  previousJob: cmd("BracketLeft", true),
  nextJob: cmd("BracketRight", true),
  waiting: cmd("Period"),
  panel: cmd("Backslash"),
  flow: cmd("KeyF", true),
  side: cmd("KeyJ"),
  artifacts: cmd("KeyO", true),
  changes: ctrl("KeyG", true),
  changesEditor: { code: "KeyG", meta: true, alt: true },
  nextChange: { code: "F7" },
  previousChange: { code: "F7", shift: true },
  nextFileChange: { code: "F5", alt: true },
  previousFileChange: { code: "F5", alt: true, shift: true },
  pr: cmd("KeyR", true),
  files: cmd("KeyP"),
  terminal: ctrl("Backquote"),
  browser: cmd("KeyL", true),
  overview: cmd("KeyI", true),
  newTab: cmd("KeyT"),
  reopenTab: cmd("KeyT", true),
  closeTab: ctrl("KeyW"),
  nextTab: ctrl("Tab"),
  previousTab: ctrl("Tab", true),
  focusInput: { code: "Escape", shift: true },
  zoomIn: cmd("Equal"),
  zoomOut: cmd("Minus"),
  splitRight: cmd("KeyD"),
  splitDown: cmd("KeyD", true),
  previousPane: { code: "BracketLeft", meta: true, alt: true },
  nextPane: { code: "BracketRight", meta: true, alt: true },
  focusPaneLeft: { code: "ArrowLeft", meta: true, alt: true },
  focusPaneRight: { code: "ArrowRight", meta: true, alt: true },
  focusPaneUp: { code: "ArrowUp", meta: true, alt: true },
  focusPaneDown: { code: "ArrowDown", meta: true, alt: true },
  zoomPane: cmd("Enter", true),
  resizePaneLeft: { code: "ArrowLeft", meta: true, ctrl: true },
  resizePaneRight: { code: "ArrowRight", meta: true, ctrl: true },
  resizePaneUp: { code: "ArrowUp", meta: true, ctrl: true },
  resizePaneDown: { code: "ArrowDown", meta: true, ctrl: true },
  swapPaneLeft: { code: "ArrowLeft", meta: true, alt: true, shift: true },
  swapPaneRight: { code: "ArrowRight", meta: true, alt: true, shift: true },
  swapPaneUp: { code: "ArrowUp", meta: true, alt: true, shift: true },
  swapPaneDown: { code: "ArrowDown", meta: true, alt: true, shift: true },
  equalizePanes: { code: "Equal", meta: true, ctrl: true },
  closePane: cmd("KeyW"),
  attentionPane: cmd("KeyU", true),
  ws1: cmd("Digit1"), ws2: cmd("Digit2"), ws3: cmd("Digit3"), ws4: cmd("Digit4"), ws5: cmd("Digit5"),
  ws6: cmd("Digit6"), ws7: cmd("Digit7"), ws8: cmd("Digit8"), ws9: cmd("Digit9"),
  mac1: ctrl("Digit1"), mac2: ctrl("Digit2"), mac3: ctrl("Digit3"), mac4: ctrl("Digit4"), mac5: ctrl("Digit5"),
  mac6: ctrl("Digit6"), mac7: ctrl("Digit7"), mac8: ctrl("Digit8"), mac9: ctrl("Digit9"),
  keys: { code: "Slash", shift: true },
  hints: { code: "", meta: true },
  capture: { code: "Space", alt: true },
  quit: cmd("KeyQ"),
} satisfies Record<string, Shortcut>;
export type ShortcutId = keyof typeof shortcuts;

let asWindows: boolean | undefined;
export const onWindows = () => asWindows ?? (typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent));
export function keysOn<T>(windows: boolean | undefined, f: () => T): T {
  const was = asWindows;
  asWindows = windows;
  try {
    return f();
  } finally {
    asWindows = was;
  }
}
const WINDOWS: Partial<Record<ShortcutId, Shortcut>> = {
  closeTab: { code: "F4", ctrl: true },
  mac1: { code: "Digit1", alt: true }, mac2: { code: "Digit2", alt: true }, mac3: { code: "Digit3", alt: true },
  mac4: { code: "Digit4", alt: true }, mac5: { code: "Digit5", alt: true }, mac6: { code: "Digit6", alt: true },
  mac7: { code: "Digit7", alt: true }, mac8: { code: "Digit8", alt: true }, mac9: { code: "Digit9", alt: true },
  capture: { code: "Space", ctrl: true, alt: true },
  swapPaneLeft: { code: "ArrowLeft", alt: true, shift: true }, swapPaneRight: { code: "ArrowRight", alt: true, shift: true },
  swapPaneUp: { code: "ArrowUp", alt: true, shift: true }, swapPaneDown: { code: "ArrowDown", alt: true, shift: true },
};
const ctrlFor = (s: Shortcut): Shortcut => {
  if (!s.meta) return s;
  const out: Shortcut = { code: s.code, ctrl: true };
  if (s.alt || s.ctrl) out.alt = true;
  if (s.shift || s.ctrl) out.shift = true;
  return out;
};
export function defaultChord(id: ShortcutId): Shortcut {
  const s = (shortcuts as Record<string, Shortcut>)[id];
  return onWindows() ? WINDOWS[id] ?? ctrlFor(s) : s;
}
export const primaryKey = (e: { metaKey?: boolean; ctrlKey?: boolean }) => (onWindows() ? !!e.ctrlKey : !!e.metaKey);
export const primaryChord = (code: string): Shortcut => (onWindows() ? { code, ctrl: true } : { code, meta: true });
export const HELD: readonly string[] = ["hints", "quit"];
export const modifierHold = (id: string) => id === "hints";
export const NATIVE = ["capture", "quit", "closePane"] as const satisfies readonly ShortcutId[];

export const UNBOUND = "none";
export type Overrides = Readonly<Record<string, string | undefined>>;

const MODS = [["ctrl", "ctrl"], ["alt", "alt"], ["shift", "shift"], ["cmd", "meta"]] as const;
export function chordText(s: Shortcut): string {
  return [...MODS.filter(([, k]) => s[k]).map(([name]) => name), s.code].filter(Boolean).join("+");
}
export function parseChord(text: string): Shortcut | undefined {
  const parts = text.split("+");
  const held = MODS.some(([name]) => name === parts[parts.length - 1]);
  const code = held ? "" : parts.pop()!;
  if (!held && !/^[A-Z][A-Za-z0-9]*$/.test(code)) return undefined;
  const s: Shortcut = { code };
  for (const p of parts) {
    const mod = MODS.find(([name]) => name === p);
    if (!mod || s[mod[1]]) return undefined;
    s[mod[1]] = true;
  }
  return s;
}
export const sameChord = (a: Shortcut, b: Shortcut) =>
  a.code === b.code && !!a.meta === !!b.meta && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.shift === !!b.shift;

let source: () => Overrides | undefined = () => undefined;
export function bindingSource(get: () => Overrides | undefined) {
  source = get;
}
export const overrides = (): Overrides => source() ?? {};
const table = shortcuts as Record<string, Shortcut>;
export const isShortcutId = (id: string): id is ShortcutId => Object.prototype.hasOwnProperty.call(shortcuts, id);
export function binding(id: string, o: Overrides = overrides()): Shortcut | undefined {
  if (!isShortcutId(id)) return undefined;
  const text = o[id];
  if (text === UNBOUND) return undefined;
  return (text !== undefined && parseChord(text)) || defaultChord(id);
}
const tableId = new Map<Shortcut, string>(Object.entries(table).map(([id, s]) => [s, id]));
const effective = (s: Shortcut | ShortcutId): Shortcut | undefined =>
  typeof s === "string" ? binding(s) : tableId.has(s) ? binding(tableId.get(s)!) : s;

const KEY_GLYPHS: Record<string, string> = {
  Comma: ",", Period: ".", Slash: "/", Backslash: "\\", Backquote: "`", BracketLeft: "[", BracketRight: "]",
  Semicolon: ";", Quote: "'", Equal: "=", Minus: "−", Tab: "⇥", Enter: "↵", NumpadEnter: "↵", Space: "Space",
  Backspace: "⌫", Delete: "⌦", Escape: "⎋", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓",
  PageUp: "⇞", PageDown: "⇟", Home: "↖", End: "↘", IntlBackslash: "§", IntlYen: "¥", IntlRo: "\\",
  NumpadAdd: "+", NumpadSubtract: "−", NumpadMultiply: "×", NumpadDivide: "÷", NumpadDecimal: ".", NumpadEqual: "=",
};
function keyGlyph(code: string): string {
  return KEY_GLYPHS[code] ?? code.replace(/^(Key|Digit|Numpad)/, "");
}
const WINDOWS_KEYS: Record<string, string> = {
  Enter: "Enter", NumpadEnter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Del", Escape: "Esc",
  PageUp: "PgUp", PageDown: "PgDn", Home: "Home", End: "End", Minus: "-",
};
export function chordLabel(s: Shortcut): string {
  if (s.code === "Slash" && s.shift && !s.meta && !s.ctrl && !s.alt) return "?";
  if (onWindows()) {
    const key = s.code && (WINDOWS_KEYS[s.code] ?? keyGlyph(s.code));
    return [s.ctrl && "Ctrl", s.alt && "Alt", s.shift && "Shift", s.meta && "Win", key].filter(Boolean).join("+");
  }
  return `${s.ctrl ? "⌃" : ""}${s.alt ? "⌥" : ""}${s.shift ? "⇧" : ""}${s.meta ? "⌘" : ""}${keyGlyph(s.code)}`;
}
export function shortcutLabel(s: Shortcut | ShortcutId): string {
  const e = effective(s);
  return e ? chordLabel(e) : "";
}
export const shortcutHint = (id: ShortcutId) => shortcutLabel(id);
export const withHint = (label: string, id: ShortcutId) => {
  const keys = shortcutHint(id);
  return keys ? `${label} (${keys})` : label;
};

export const ignoredKey = (e: KeyboardEvent) => e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat;
export const noModifiers = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
export function matchesShortcut(e: KeyboardEvent, chord: Shortcut | ShortcutId): boolean {
  const s = effective(chord);
  return !!s && !!s.code && !ignoredKey(e) && e.code === s.code && e.metaKey === !!s.meta && e.ctrlKey === !!s.ctrl && e.shiftKey === !!s.shift && e.altKey === !!s.alt;
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
const OWN_KEYS = '.xterm, .dev-frame, [contenteditable]:not([contenteditable="false"]), [data-shortcuts="local"]';
const OVERLAY = '[role="dialog"], [aria-modal="true"], .backdrop, .lightbox, .vv, .pop, [role="menu"], .menu, .cpick';
export function editableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(EDITABLE);
}
export function localKeysTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(OWN_KEYS);
}
export function shortcutOverlay(): boolean {
  return !!document.querySelector(OVERLAY);
}

export interface ShortcutCommand {
  id: string;
  label: string;
  section: string;
  icon: string;
  shortcut?: Shortcut;
  inInput?: boolean;
  enabled?: () => boolean;
  run: () => void;
}
export interface ShortcutContext { overlay: boolean; editing: boolean; local: boolean }
export function shortcutContext(e: KeyboardEvent): ShortcutContext {
  return {
    overlay: shortcutOverlay(),
    editing: editableTarget(e.target) || editableTarget(document.activeElement),
    local: localKeysTarget(e.target) || localKeysTarget(document.activeElement),
  };
}
export function dispatchShortcut(e: KeyboardEvent, commands: ShortcutCommand[], context: ShortcutContext): boolean {
  if (ignoredKey(e) || context.overlay || context.local) return false;
  const command = commands.find((c) => c.shortcut && matchesShortcut(e, c.shortcut));
  if (!command || (context.editing && !command.inInput) || command.enabled?.() === false) return false;
  e.preventDefault();
  command.run();
  return true;
}

export function viewKey(e: KeyboardEvent): boolean {
  const c = shortcutContext(e);
  return !ignoredKey(e) && !c.overlay && !c.editing && !c.local;
}
