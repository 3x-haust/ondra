import type { ShelfName } from "../state/mirror";
import { ctx, reuse } from "../state/ctx";
import { ownSpaces, projectById, state, taskById } from "../state/store";
import { absorbing, notesPending } from "./absorb";
import { parseNowKey } from "./journal";
import { placeOf } from "./memory";
import { engine } from "./rpc";
import { tidying } from "./tidy";

const FROM: Record<string, ShelfName[]> = {
  results: ["results"],
  routines: ["routines"],
  btws: ["btws"],
  side: ["side"],
  suggest: ["suggest"],
  accountPick: ["picks"],
  modelPick: ["picks"],
  memory: ["memory"],
  journal: ["journal"],
  memoryNow: ["now"],
  memoryTidy: ["tidy"],
};

export function shelvesOf(args: readonly unknown[]): ShelfName[] {
  if (args[0] === "settings") return args[1] === "projectOrder" || args.length < 3 ? ["order"] : [];
  return FROM[String(args[0])] ?? [];
}

const byId = <T extends { id: string }>(list: readonly T[] | undefined): [string, unknown][] => (list ?? []).map((x) => [x.id, x]);

export function shelfEntries(name: ShelfName, may?: ReadonlySet<string>): [string, unknown][] {
  const spaces = ownSpaces().filter((s) => !may || may.has(s.id));
  const own = (space?: string) => (space ? spaces.some((s) => s.id === space) : !may);
  const jobOwn = (id: string) => {
    const x = taskById(id);
    return !!x && !x.host && (!may || own(x.space));
  };
  const scopeOwn = (scope: string) => (scope.startsWith("main:") ? own(scope.slice(5).split("~")[0]) : !may || jobOwn(scope.slice(5)));
  switch (name) {
    case "results":
      return byId((state.results ?? []).filter((r) => own(r.space)));
    case "routines":
      return byId((state.routines ?? []).filter((r) => own(r.space)));
    case "btws":
      return byId((state.btws ?? []).filter((b) => scopeOwn(b.scope)));
    case "side":
      return byId((state.side ?? []).filter((m) => own(m.space)));
    case "suggest":
      return Object.entries(state.suggest ?? {}).filter(([k]) => own(k.split("~")[0]));
    case "picks":
      return spaces.map((s) => [s.id, { account: state.accountPick?.[s.id], model: state.modelPick?.[s.id] }]);
    case "order":
      return [["order", (state.settings.projectOrder ?? []).filter((id) => !may || own(projectById(id)?.space))]];
    case "ctx":
      return [...new Set([...Object.keys(ctx), ...Object.keys(reuse)])].filter((k) => k.startsWith("captain:") ? own(k.slice(8).split("~")[0]) : may ? jobOwn(k.slice(2)) : !!taskById(k.slice(2))).map((k) => [k, { ctx: ctx[k], reuse: reuse[k] }]);
    case "memory":
      return byId(may ? state.memory.filter((m) => m.scope !== "global" && own(placeOf(m))) : state.memory);
    case "journal":
      return byId(may ? state.journal?.filter((e) => own(e.space)) : state.journal);
    case "now":
      return Object.entries(state.memoryNow ?? {}).filter(([k]) => !may || own(parseNowKey(k).space));
    case "tidy":
      return [
        ["tidy", may ? null : (state.memoryTidy ?? null)],
        ["busy", { tidying: tidying(), absorbing: absorbing() }],
        ["home", engine.info.home],
        ["notes", notesPending().filter((n) => !may || own(n.space)).map((n) => ({ path: n.path, space: n.space, project: n.project }))],
      ];
  }
}
