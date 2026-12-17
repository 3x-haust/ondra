import { finalKind } from "./computer-final";
import { setTimeout as sleep } from "node:timers/promises";

export type LiveRegion = { x: number; y: number; width: number; height: number };
export type LiveMeter = { cuts: number[]; unit?: string };
export type LiveOptions = {
  region?: LiveRegion;
  meter?: LiveMeter;
  row?: { match: string; others: string[] } | { highlight: "blue" | "green" | "red" | "yellow" };
  engine?: "local" | "codex" | "connected";
  buttons?: string[];
  cues?: string[];
  numbered?: { match: string; others: string[] };
  goal?: string;
  compare?: boolean;
  motion?: "follow" | "opposite";
  tiles?: number;
  arrows?: boolean;
  limit?: number;
};
export type LiveSample = { ticket: string; revision: number; data?: string; available: string[]; sourceWindow?: number; stale?: AbortSignal };
export type Decision = { frame: number; choice: number; score?: number; ms?: number };
export class VisionUnavailable extends Error {}

export type FrameModel = {
  readonly source?: "connected" | "local" | "rules";
  detail?(options: LiveOptions): "labels" | "dense" | "tiles" | "motion" | `grid:${number}` | undefined;
  acted?(frame: LiveSample): void;
  needsWarmup?(options: LiveOptions): boolean;
  open(options: LiveOptions, signal: AbortSignal): Promise<void>;
  predict(sample: LiveSample, before?: LiveSample): Promise<Decision>;
  close(): void;
};
export type LiveModel = {
  open(options: LiveOptions, signal: AbortSignal): Promise<void>;
  start(sample: LiveSample, count: number): Promise<void>;
  update(sample: LiveSample): Promise<boolean>;
  answer(): Decision | undefined;
  close(): void;
};
export type LiveHost = {
  warm?(signal: AbortSignal): Promise<void>;
  waitOnFrame?: boolean;
  sample(previous: string | undefined, pixels: boolean, signal: AbortSignal, wait?: boolean): Promise<LiveSample | undefined>;
  act(sample: LiveSample, choice: string, arrows: boolean, signal: AbortSignal): Promise<boolean>;
  end(): Promise<void>;
};
export const directions = ["left", "right", "up", "down"];

export function unsafeLiveLabel(label: string) {
  const text = label.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  return !!finalKind(text) || /\b(?:send|pay|buy|delete|erase|remove|allow|authorize|sign[ -]?in|log[ -]?in|transfer|purchase|submit|install|confirm|grant|unlock|publish|share|discard|uninstall|subscribe|checkout|overwrite)\b/i.test(text) ||
    /(?:전송|보내기|송금|이체|구매|주문|삭제|지우기|허용|승인|로그인|결제|설치|인증|공유|게시|덮어쓰기|送信|发送|發送|購入|支付|付款|削除|删除|刪除)/.test(text);
}

export function checkLive(o: LiveOptions) {
  if (o.region !== undefined) {
    const r = o.region;
    if ((!o.goal && !o.cues && !o.meter && !o.row && !o.numbered && !o.motion && !o.tiles) || !r || typeof r !== "object" || Array.isArray(r) ||
        ![r.x, r.y, r.width, r.height].every(Number.isFinite) || Object.keys(r).length !== 4 ||
        r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0 || r.x + r.width > 1 || r.y + r.height > 1) {
      throw new Error("live region requires a visual decision and a rectangle within 0..1");
    }
  }
  if (o.compare !== undefined && (typeof o.compare !== "boolean" || !o.goal || o.arrows || o.engine === "codex")) {
    throw new Error("live compare needs a visual goal with buttons");
  }
  if (o.tiles !== undefined && (!Number.isInteger(o.tiles) || o.tiles < 3 || o.tiles > 6 || !o.arrows || !o.region ||
      o.engine === "codex" || [o.motion, o.goal, o.cues, o.meter, o.row, o.compare].some(x => x !== undefined))) {
    throw new Error("live tiles requires local arrows, a square region and a side of 3 to 6 cells");
  }
  if (o.motion !== undefined && (!["follow", "opposite"].includes(o.motion) || !o.arrows || !o.region ||
      o.engine === "codex" || o.goal !== undefined || o.cues !== undefined || o.meter !== undefined)) {
    throw new Error("live motion needs a local region, arrows and follow or opposite");
  }
  if (o.engine !== undefined && ((!o.goal && !o.motion && !o.tiles) || !["codex", "connected", "local"].includes(o.engine) ||
      (o.engine === "connected" && !o.goal))) throw new Error("live engine requires a goal and local, connected or codex");
  if (o.goal !== undefined && (typeof o.goal !== "string" || !o.goal.trim() || o.goal.length > 500)) throw new Error("live goal must be short");
  if (o.arrows !== undefined && typeof o.arrows !== "boolean") throw new Error("invalid live arrows");
  if (o.arrows) {
    if ((!o.goal && !o.cues && !o.meter && !o.motion && !o.tiles) || o.buttons !== undefined) throw new Error("live arrows require one visual rule and no buttons");
  } else if (!Array.isArray(o.buttons) || !o.buttons.length || o.buttons.length > 24 ||
    new Set(o.buttons).size !== o.buttons.length || o.buttons.some(b => typeof b !== "string" || !b || b !== b.trim() || b.length > 80 || /[\x00-\x1f]/.test(b))) {
    throw new Error("live needs 1–24 distinct exact button labels");
  }
  if (o.buttons?.some(unsafeLiveLabel)) throw new Error("Live control cannot send or pay or handle sensitive actions. Use a confirmed action.");
  if (o.cues !== undefined && (o.goal !== undefined || !Array.isArray(o.cues) || o.cues.length !== (o.arrows ? 4 : o.buttons!.length) ||
    new Set(o.cues).size !== o.cues.length || o.cues.some(c => typeof c !== "string" || !c.trim() || c.trim() !== c || c.length > 80))) {
    throw new Error("live cues need one distinct exact line per choice and no goal");
  }
  if (o.numbered !== undefined) {
    const rule = o.numbered;
    const words = Array.isArray(rule?.others) ? [rule.match, ...rule.others] : [];
    if (!o.buttons || o.buttons.length < 2 || o.buttons.some(n => !/^[0-9]{1,6}$/.test(n)) ||
      [o.cues, o.meter, o.motion, o.tiles, o.row, o.goal, o.engine, o.compare].some(x => x !== undefined) ||
      words.length < 2 || words.length > 12 || Object.keys(rule).length !== 2 || new Set(words).size !== words.length ||
      words.some(w => typeof w !== "string" || !/^[a-zA-Z]{1,24}$/.test(w) || unsafeLiveLabel(w))) {
      throw new Error("live numbered needs numeric button labels and distinct safe status words only");
    }
  }
  if (o.row !== undefined) {
    const row = o.row;
    if (!row || typeof row !== "object" || Array.isArray(row) || !o.region || o.arrows || !o.buttons || o.buttons.length < 2 ||
      o.goal !== undefined || o.cues !== undefined || o.meter !== undefined || o.motion !== undefined) {
      throw new Error("live row requires exact button labels and the table region only");
    }
    if ("highlight" in row) {
      if (Object.keys(row).length !== 1 || !["blue", "green", "red", "yellow"].includes(row.highlight)) throw new Error("invalid row highlight");
    } else {
      const states = Array.isArray(row.others) ? [row.match, ...row.others] : [];
      if (Object.keys(row).length !== 2 || states.length < 2 || states.length > 12 || new Set(states).size !== states.length ||
          states.some(s => typeof s !== "string" || !s || s !== s.trim() || s.length > 80 || /[\x00-\x1f]/.test(s) || o.buttons!.includes(s))) {
        throw new Error("live row needs one status to match and the other distinct possible statuses");
      }
    }
  }
  if (o.meter !== undefined) {
    const m = o.meter;
    if (!m || typeof m !== "object" || o.goal !== undefined || o.cues !== undefined || !o.region ||
        Object.keys(m).some(k => k !== "cuts" && k !== "unit") ||
        !Array.isArray(m.cuts) || m.cuts.length < 1 || m.cuts.length + 1 !== (o.arrows ? directions.length : o.buttons!.length) ||
        m.cuts.some((x, i) => !Number.isFinite(x) || (i > 0 && x <= m.cuts[i - 1])) ||
        (m.unit !== undefined && (typeof m.unit !== "string" || !/^[\p{L}%°]{1,10}$/u.test(m.unit)))) {
      throw new Error("live meter requires a region, ascending numeric cuts between choices and an optional unit");
    }
  }
  if (o.limit !== undefined && (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > (o.engine === "codex" || o.engine === "connected" ? 3 : 8))) throw new Error("invalid live action limit");
}

export function meterFromGoal(input?: LiveOptions) {
  if (!input?.goal || !input.region || input.compare || input.arrows || input.engine === "codex" || input.engine === "connected" || !input.buttons ||
      input.buttons.length < 2 || input.buttons.length > 3) return;
  checkLive(input);
  const labels = new Map(input.buttons.map(label => [label.toLowerCase(), label]));
  const clauses = input.goal.trim().replace(/\.$/, "").split(/\s*[,;\n]\s*/);
  if (labels.size !== input.buttons.length || clauses.length !== labels.size) return;
  type Bound = { label: string; value: number; unit: string; equalBelow: boolean };
  let low: Bound | undefined, high: Bound | undefined, other: string | undefined;
  for (const clause of clauses) {
    const part = clause.replace(/^(?:choose|select|pick|press)\s+/i, "");
    const fallback = /^(.+?)\s+(?:otherwise|by default)$/i.exec(part)?.[1] ??
      /^(?:otherwise|else|그 외에는|그 외|나머지(?:는)?)\s+(.+)$/i.exec(part)?.[1];
    if (fallback) {
      if (other || !labels.has(fallback.toLowerCase())) return;
      other = labels.get(fallback.toLowerCase());
      continue;
    }
    const en = /^(.+?)\s+(?:if |when )?(below|under|above|over|at most|at least|<=?|>=?|≤|≥)\s*(-?\d{1,12}(?:\.\d{1,6})?)\s*([\p{L}%°]{1,10})$/iu.exec(part);
    const ko = /^(-?\d{1,12}(?:\.\d{1,6})?)\s*([\p{L}%°]{1,10}?)\s*(이상|이하|미만|초과)(?:이면|면|일 때|은|는)?\s+(.+)$/u.exec(part);
    if (!en && !ko) return;
    const [name, comparison, value, unit] = en ? en.slice(1) : [ko![4], ko![3], ko![1], ko![2]];
    const label = labels.get(name.toLowerCase());
    if (!label) return;
    const equalBelow = /^(?:at most|above|over|<=|>|≤|이하|초과)$/i.test(comparison);
    const bound = { label, value: Number(value), unit, equalBelow };
    if (/^(?:below|under|at most|<=?|≤|미만|이하)$/i.test(comparison)) {
      if (low) return;
      low = bound;
    } else {
      if (high) return;
      high = bound;
    }
  }
  if (!other || (!low && !high) || (low && high && (low.value >= high.value || low.unit !== high.unit))) return;
  const bounds = [low, high].filter((b): b is Bound => !!b);
  const buttons = [low?.label, other, high?.label].filter((label): label is string => !!label);
  if (new Set(buttons).size !== labels.size) return;
  const meter = { cuts: bounds.map(b => b.value), unit: bounds[0].unit };
  const options: LiveOptions = { region: input.region, buttons, limit: input.limit, meter };
  return { options, equalBelow: bounds.map(b => b.equalBelow) };
}

function sameInput(first: LiveSample, next: LiveSample) {
  return first.sourceWindow !== undefined && first.sourceWindow === next.sourceWindow && !!first.data && first.data === next.data &&
    first.available.length === next.available.length && first.available.every((label, index) => label === next.available[index]);
}

async function whileCurrent(model: FrameModel, submitted: LiveSample, reference: LiveSample | undefined,
  read: () => Promise<LiveSample | undefined>): Promise<Decision | undefined> {
  if (model.source !== "connected" || !submitted.stale || !submitted.sourceWindow || reference) {
    try { return await model.predict(submitted, reference); }
    catch (error) {
      if (model.source === "connected" && submitted.stale?.aborted) return;
      throw error;
    }
  }
  const invalid = new AbortController();
  const prediction = model.predict({ ...submitted, stale: invalid.signal });
  let latest = submitted;
  try {
    while (latest.stale) {
      const change = latest.stale;
      let wake!: () => void;
      const changed = new Promise<undefined>(resolve => {
        wake = () => resolve(undefined);
        if (change.aborted) wake();
        else change.addEventListener("abort", wake, { once: true });
      });
      const answer = await Promise.race([prediction, changed]).finally(() => change.removeEventListener("abort", wake));
      if (answer) return answer;
      const next = await read();
      if (!next || next.ticket === latest.ticket || !sameInput(submitted, next)) {
        invalid.abort();
        return;
      }
      latest = next;
    }
    return await prediction;
  } catch (error) {
    invalid.abort();
    throw error;
  }
}

export async function runLive(options: LiveOptions, host: LiveHost, selector?: LiveModel | FrameModel, cancel?: AbortSignal) {
  checkLive(options);
  const frameModel = selector && "predict" in selector ? selector : undefined;
  const model = selector && "start" in selector ? selector : undefined;
  const connected = frameModel?.source === "connected";
  if (options.engine === "connected" && !connected) throw new Error("Missing connected vision model");
  if (options.engine === "local" && connected) throw new Error("Local vision cannot use a connected model");
  if (model && (options.limit ?? 1) > 3) throw new Error("invalid live action limit");
  if (!!(options.goal || options.motion || options.tiles) !== !!selector || ((options.engine === "local" || options.compare || options.motion || options.tiles) && !frameModel) || (options.engine === "codex" && !model)) throw new Error("live visual decisions require a model");
  const operation = new AbortController();
  const signal = cancel ? AbortSignal.any([operation.signal, cancel]) : operation.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const began = performance.now();
  let startupMs: number | undefined, firstFrameMs: number | undefined;
  const inferenceMs: number[] = [];
  const actions: string[] = [];
  const choices = options.arrows ? directions : options.buttons!;
  const paired = options.compare || !!options.motion;
  let current: LiveSample | undefined, reference: LiveSample | undefined;
  let referenceAt = 0;
  let sent = 0, updates = 0, discarded = 0, cancelled = 0, turns = 0, frames = 0, lastSend = 0;
  let reconfirmed = 0;
  let sending = false, failed: unknown;
  function send(promise: Promise<unknown>) {
    sending = true;
    promise.catch(e => { failed = e; }).finally(() => { sending = false; });
  }
  let previous = "", lastButton = "", blocked = false;
  const report = (reason: string) => ({ actions, reason, frames, updates, discarded, turns,
    elapsedMs: Math.round(performance.now() - began),
    ...(startupMs !== undefined ? { startupMs } : {}), ...(firstFrameMs !== undefined ? { firstFrameMs } : {}),
    ...(connected && { cancelled, reconfirmed }),
    ...(frameModel ? { engine: frameModel.source ?? "local", inferenceMs } : model ? { engine: "codex" } : {}) });
  let wait = false;
  async function waitForFrame(ms: number) {
    if (host.waitOnFrame && current) wait = true;
    else await sleep(ms, undefined, { signal });
  }
  async function read() {
    const sample = await host.sample(current?.ticket, !!selector, signal, wait);
    wait = false;
    signal.throwIfAborted();
    if (sample) {
      if (current && (sample.revision < current.revision || (sample.ticket === current.ticket) !== (sample.revision === current.revision))) {
        throw new Error("Inconsistent live frame identity");
      }
      firstFrameMs ??= Math.round(performance.now() - began);
      if (sample.ticket !== current?.ticket) frames++;
      current = sample.ticket === current?.ticket && !sample.data
        ? { ...sample, data: current.data, stale: current.stale, sourceWindow: current.sourceWindow } : sample;
    }
    return current;
  }
  try {
    signal.throwIfAborted();
    if (model) timer = setTimeout(() => operation.abort(), 12000);
    await host.warm?.(signal);
    if (frameModel?.needsWarmup?.(options)) {
      const opening = frameModel.open(options, signal).then(() => { startupMs = Math.round(performance.now() - began); });
      const [initial] = await Promise.all([read(), opening]);
      signal.throwIfAborted();
      if (performance.now() - began > 2500) {
        await host.end();
        current = undefined;
      } else if (initial?.data && paired) {
        reference = initial;
        referenceAt = began + firstFrameMs!;
      }
    } else {
      await selector?.open(options, signal);
      if (host.warm || frameModel) startupMs = Math.round(performance.now() - began);
    }
    if (!timer) timer = setTimeout(() => operation.abort(), 12000);
    for (;;) {
      signal.throwIfAborted();
      if (failed) throw failed;
      current = await read();
      if (!current || previous === current.ticket) { await waitForFrame(frameModel ? 8 : 20); continue; }
      let choice: string | undefined;
      if (frameModel) {
        if (options.tiles) {
          const sampled = current.ticket;
          await waitForFrame(60);
          current = await read();
          if (!current || current.ticket !== sampled) { discarded++; continue; }
        }
        if (paired && (!reference || performance.now() - referenceAt > (options.motion ? 600 : 2500) ||
          (options.motion && current.revision > reference.revision + 1))) {
          if (!current.data) throw new Error("Missing verified reference frame");
          reference = current;
          referenceAt = performance.now();
        }
        if (paired && reference?.ticket === current.ticket) { await waitForFrame(8); continue; }
        if (!options.arrows && !current.available.length) { await waitForFrame(25); continue; }
        if (!current.data) throw new Error("Missing verified live image");
        if (turns >= (connected ? 3 : 32)) return report("decision limit");
        const submitted = current;
        if (connected && submitted.stale?.aborted) {
          discarded++;
          await waitForFrame(8);
          continue;
        }
        turns++;
        const answer = await whileCurrent(frameModel, submitted, reference, read);
        signal.throwIfAborted();
        if (!answer) {
          discarded++;
          cancelled++;
          if (paired) {
            reference = submitted;
            referenceAt = performance.now();
          }
          if (turns >= 3) return report("decision limit");
          continue;
        }
        if (paired) {
          reference = submitted;
          referenceAt = performance.now();
        }
        if (answer.ms !== undefined) inferenceMs.push(answer.ms);
        current = await read();
        const changed = submitted.stale?.aborted || current?.ticket !== submitted.ticket;
        if (!current || answer.frame !== submitted.revision || current.stale?.aborted ||
          (changed && (!connected || paired || !sameInput(submitted, current)))) {
          discarded++;
          continue;
        }
        if (changed) reconfirmed++;
        if (answer.choice === 0 || (!connected && (answer.score === undefined || !Number.isFinite(answer.score) || answer.score < 0.92 || answer.score > 1))) {
          return report("no confident choice");
        }
        choice = choices[answer.choice - 1];
        if (!choice || (!options.arrows && !current.available.includes(choice))) return report("target unavailable");
        if (!options.arrows && choice === lastButton) return report("same target");
      } else if (!model) {
        if (current.available.length > 1) return report("ambiguous");
        choice = current.available[0];
        if (choice !== lastButton) blocked = false;
        if (!choice || blocked) { await waitForFrame(20); continue; }
      } else {
        if (!current.data) throw new Error("Missing verified live image");
        if (!sent) {
          if (turns >= 3) return report("decision limit");
          send(model.start(current, actions.length));
          turns++;
          sent = current.revision;
          lastSend = performance.now();
        }
        const answer = sending ? undefined : model.answer();
        if (!answer) {
          if (!sending && current.revision !== sent && updates < 4 && performance.now() - lastSend >= 280) {
            const next = current;
            lastSend = performance.now();
            send(model.update(next).then(accepted => {
              if (accepted) { sent = next.revision; updates++; }
            }));
          }
          await sleep(45, undefined, { signal });
          continue;
        }
        const requested = sent;
        sent = 0;
        if (answer.frame !== requested || answer.frame !== current.revision) { discarded++; continue; }
        if (answer.choice === 0) return report("model stopped");
        choice = choices[answer.choice - 1];
        if (!choice || (!options.arrows && !current.available.includes(choice))) return report("target unavailable");
      }
      signal.throwIfAborted();
      if (!choices.includes(choice)) return report("invalid choice");
      try {
        const stop = await host.act(current, choice, !!options.arrows, signal);
        actions.push(choice);
        if (options.tiles) frameModel?.acted?.(current);
        previous = current.ticket;
        reference = undefined;
        lastButton = choice;
        blocked = true;
        if (stop || actions.length >= (options.limit ?? 1)) return report(stop ? "window changed" : "limit reached");
      } catch (error) {
        if ((error as { code?: string }).code !== "LIVE_CHANGED") throw error;
        discarded++;
        current = reference = undefined;
        if (discarded >= 6) return report("screen still changing");
      }
    }
  } catch (error) {
    if (cancel?.aborted) throw error;
    if (signal.aborted) return report("time limit, observe before retrying");
    if (actions.length) return report("interrupted, observe before retrying: " + (error as Error).message);
    throw error;
  } finally {
    clearTimeout(timer);
    selector?.close();
    operation.abort();
    await host.end();
  }
}
