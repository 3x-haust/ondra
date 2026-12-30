import { createContext, createEffect, createMemo, createSignal, Index, onCleanup, onMount, Show, untrack, useContext } from "solid-js";
import type { Task } from "../state/types";
import { ciTarget, jobLines, parseRun, runIds, runsOfChecks, settledRuns, typicalMs, type CiRun, type CiTarget, type JobLine } from "../engine/ciRun";
import { ghPrChecks, ghRunList, ghRunView } from "../lib/native";
import { askApp } from "../state/shelf";
import { gitEnv } from "../engine/tasks";
import { expand } from "../engine/rpc";
import { now, short } from "./bits";
import { t as tr } from "../i18n";

export const JobCtx = createContext<() => Task | undefined>(() => undefined);

const EVERY = 25_000;
const FIELDS = "jobs,status,conclusion,workflowName,createdAt";
const TRIES = 3;

interface Ask {
  checks: (pr: string, repo?: string) => Promise<string>;
  run: (id: string, repo: string | undefined, fields: string) => Promise<string>;
  runs: (workflow: string, repo?: string) => Promise<string>;
}
async function askFor(t: Task, cwd: string): Promise<Ask> {
  const host = t.host;
  if (host) {
    return {
      checks: (pr, repo) => askApp(host, "ciChecks", [t.id, pr, repo]),
      run: (id, repo, fields) => askApp(host, "ciRun", [t.id, id, repo, fields]),
      runs: (workflow, repo) => askApp(host, "ciRuns", [t.id, workflow, repo]),
    };
  }
  const env = await gitEnv(t);
  return {
    checks: (pr, repo) => ghPrChecks(cwd, pr, repo, env),
    run: (id, repo, fields) => ghRunView(cwd, id, repo, fields, env),
    runs: (workflow, repo) => ghRunList(cwd, workflow, repo, env),
  };
}

const usual = new Map<string, Promise<Map<string, number>>>();
function typicalOf(place: string, repo: string | undefined, workflow: string, ask: Ask): Promise<Map<string, number>> {
  const key = `${repo ?? place}\n${workflow}`;
  let p = usual.get(key);
  if (!p) {
    p = ask
      .runs(workflow, repo)
      .then((raw) => Promise.all(runIds(raw).map((id) => ask.run(id, repo, "jobs").then(parseRun, () => undefined))))
      .then((runs) => typicalMs(runs.filter((r): r is CiRun => !!r)))
      .catch(() => {
        usual.delete(key);
        return new Map<string, number>();
      });
    usual.set(key, p);
  }
  return p;
}

type Seen = { repo?: string; run: CiRun };

async function look(target: CiTarget, ask: Ask, kept: Map<string, Seen>): Promise<Seen[]> {
  const ids = target.run ? [{ run: target.run, repo: target.repo }] : runsOfChecks(await ask.checks(target.pr ?? "", target.repo));
  return Promise.all(
    ids.map(async ({ run, repo }) => {
      const had = kept.get(run);
      if (had && had.run.status === "completed") return had;
      const r = parseRun(await ask.run(run, repo, FIELDS));
      if (!r) throw new Error(`no run ${run}`);
      const seen = { repo, run: r };
      kept.set(run, seen);
      return seen;
    }),
  );
}

function timeText(l: JobLine): string {
  if (l.state === "queued") return tr("대기 중");
  if (l.state === "running") {
    return [l.ms !== undefined && tr("{d}째", { d: short(l.ms) }), l.typical && tr("보통 {d}", { d: short(l.typical) })].filter(Boolean).join(" / ");
  }
  const word = l.state === "done" ? tr("완료") : l.state === "failed" ? tr("실패") : l.state === "cancelled" ? tr("취소됨|ci") : tr("건너뜀");
  return l.ms !== undefined && l.state !== "skipped" ? `${word} · ${short(l.ms)}` : word;
}

export function CiProgress(props: { cmd: string }) {
  const job = useContext(JobCtx);
  const target = createMemo(() => ciTarget(props.cmd));
  const [runs, setRuns] = createSignal<Seen[]>([]);
  const [typical, setTypical] = createSignal(new Map<string, Map<string, number>>());
  const [onScreen, setOnScreen] = createSignal(false);
  const [awake, setAwake] = createSignal(typeof document === "undefined" || !document.hidden);
  let el: HTMLDivElement | undefined;
  onMount(() => {
    const wake = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", wake);
    const row = el?.parentElement;
    const io = row && typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((es) => setOnScreen(es.some((e) => e.isIntersecting))) : undefined;
    if (io && row) io.observe(row);
    else setOnScreen(true);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", wake);
      io?.disconnect();
    });
  });

  const kept = new Map<string, Seen>();
  let last = 0;
  let fails = 0;
  let over = false;
  createEffect(() => {
    const t = job();
    const tg = target();
    if (!t || !tg || !onScreen() || !awake() || over) return;
    const cwd = expand(t.worktree?.path ?? t.cwd ?? "");
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      last = Date.now();
      try {
        const ask = await askFor(t, cwd);
        const seen = await look(tg, ask, kept);
        fails = 0;
        setRuns(seen);
        for (const s of seen) {
          const w = s.run.workflow;
          if (!w || typical().has(w)) continue;
          void typicalOf(`${t.host ?? ""}:${cwd}`, s.repo, w, ask).then((m) => !stop && m.size && setTypical((prev) => new Map(prev).set(w, m)));
        }
        if (settledRuns(seen.map((s) => s.run))) over = true;
      } catch {
        if (++fails >= TRIES) over = true;
      }
      if (!stop && !over) timer = setTimeout(tick, EVERY);
    };
    const wait = Math.max(0, last + EVERY - Date.now());
    if (wait) timer = setTimeout(tick, wait);
    else untrack(() => void tick());
    onCleanup(() => {
      stop = true;
      clearTimeout(timer);
    });
  });

  const lines = createMemo(() => jobLines(runs().map((s) => s.run), (w, j) => typical().get(w)?.get(j), now()));
  return (
    <div class="ci-jobs" ref={el}>
      <Index each={lines()}>
        {(l) => (
          <div class={`ci-job ci-${l().state}`}>
            <span class="ci-what">
              <span class="ci-name">{l().name}</span>
              <Show when={l().step}>{(s) => <span class="ci-step"> · {s()}</span>}</Show>
            </span>
            <span class="ci-time">{timeText(l())}</span>
            <Show when={l().frac !== undefined}>
              <span class="ci-bar">
                <i style={{ width: `${Math.round((l().frac ?? 0) * 100)}%` }} />
              </span>
            </Show>
          </div>
        )}
      </Index>
    </div>
  );
}
