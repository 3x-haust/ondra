import { motion, useInView } from "motion/react";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import styled from "styled-components";

import { ease } from "@axolotl/kit";

import { Icon, type GlyphName } from "./graphics";

export type NodeState = "run" | "ask" | "done" | "wait" | "host";

export function Status({ s }: { s: NodeState }) {
  if (s === "done")
    return (
      <svg className="st st-done" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7" />
        <path d="m5 8.2 2 2 4-4.2" />
      </svg>
    );
  if (s === "ask")
    return (
      <svg className="st st-ask" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" />
        <circle cx="8" cy="8" r="2.6" />
      </svg>
    );
  if (s === "wait")
    return (
      <svg className="st st-wait" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" />
      </svg>
    );
  return (
    <svg className={s === "host" ? "st st-run st-host" : "st st-run"} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 2.2a5.8 5.8 0 0 1 0 11.6z" />
    </svg>
  );
}

export const statusCss = `
  .st { width: 15px; height: 15px; flex: none; }
  .st-run circle { fill: none; stroke: var(--live); stroke-width: 1.6; }
  .st-run path { fill: var(--live); }
  .st-host circle { stroke: var(--host); }
  .st-host path { fill: var(--host); }
  .st-ask circle:first-child { fill: none; stroke: var(--amber); stroke-width: 1.6; }
  .st-ask circle:last-child { fill: var(--amber); }
  .st-done circle { fill: var(--ok); }
  .st-done path { fill: none; stroke: #fff; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .st-wait circle { fill: none; stroke: var(--ink-3); stroke-width: 1.6; stroke-dasharray: 2.4 2.2; }
  .st-run { animation: st-spin 2.4s linear infinite; }
  @keyframes st-spin { to { transform: rotate(360deg); } }
`;

const StageContext = createContext<(i: number) => void>(() => {});
export const StageProvider = StageContext.Provider;

export function useStage(index: number) {
  const set = useContext(StageContext);
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { margin: "-42% 0px -42% 0px" });
  useEffect(() => {
    if (inView) set(index);
  }, [inView, index, set]);
  return ref;
}

const tone: Record<NodeState, string> = { run: "var(--live)", ask: "var(--amber)", done: "var(--ok)", wait: "var(--wire)", host: "var(--host)" };

export function Node({ state, title, meta, children, className = "", icon }: { state?: NodeState; title: ReactNode; meta?: ReactNode; children?: ReactNode; className?: string; icon?: GlyphName }) {
  return (
    <div className={`node ${state ? `node-${state}` : ""} ${className}`.trim()}>
      <div className="node-head">
        {icon ? <Icon name={icon} className="ico node-ico" /> : state ? <Status s={state} /> : null}
        <span className="node-title">{title}</span>
        {meta && <span className="node-meta">{meta}</span>}
      </div>
      {children && <div className="node-body">{children}</div>}
    </div>
  );
}

export const nodeCss = `
  .node { position: relative; border-radius: 12px; background: var(--win); box-shadow: 0 0 0 1px var(--line), var(--node-shadow); }
  .node-ask { box-shadow: 0 0 0 1.5px var(--amber), var(--node-shadow); }
  .node-head { display: flex; align-items: center; gap: 9px; min-height: 48px; padding: 0 16px; font-size: 14.5px; }
  .node-body { border-top: 1px solid var(--line); }
  .node-ico { width: 16px; height: 16px; color: var(--ink-2); }
  .node-title { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .node-meta { flex: none; color: var(--ink-3); font-size: 12.5px; white-space: nowrap; }
  .node-run .node-meta b { color: var(--live); }
  .node-ask .node-meta b { color: var(--amber); }
  .node-done .node-meta b { color: var(--ok); }
  .node-host .node-meta b { color: var(--host); }
  .node-meta b { font-weight: 600; }
`;

function Wire({ state, className }: { state: NodeState; className: string }) {
  return (
    <motion.svg
      className={className}
      viewBox="0 0 100 12"
      preserveAspectRatio="none"
      aria-hidden="true"
      initial={{ clipPath: "inset(0 100% 0 0)" }}
      whileInView={{ clipPath: "inset(0 0% 0 0)" }}
      viewport={{ once: true, margin: "-20% 0px -20% 0px" }}
      transition={{ duration: 0.7, ease }}
      style={{ color: tone[state] }}
    >
      <path d="M0 6 H96" />
      <path d="M92 2.5 L97 6 L92 9.5" className="head" />
    </motion.svg>
  );
}

export function Branch({ stage, project, projectIcon = "folder", projectState, projectMeta, state, title, meta, id, children }: { stage: number; project: string; projectIcon?: GlyphName; projectState?: NodeState; projectMeta: ReactNode; state: NodeState; title: ReactNode; meta: ReactNode; id?: string; children: ReactNode }) {
  const ref = useStage(stage);
  return (
    <BranchBox ref={ref as React.RefObject<HTMLElement>} id={id}>
      <div className="b-spine">
        <svg className="b-elbow" viewBox="0 0 40 40" aria-hidden="true">
          <path d="M0.75 0 V26 Q0.75 30 4.75 30 H34" />
          <path d="M30 26.5 L35 30 L30 33.5" className="head" />
        </svg>
        <motion.div className="node b-project" initial={{ opacity: 0, y: 8 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-15% 0px" }} transition={{ duration: 0.5, ease }}>
          <div className="node-head">
            <Icon name={projectIcon} className="ico node-ico" />
            <span className="node-title">{project}</span>
          </div>
          <p className={`b-project-meta tone-${projectState ?? state}`}>{projectMeta}</p>
        </motion.div>
      </div>
      <Wire state={state} className="b-wire" />
      <motion.div className="b-task" initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-12% 0px" }} transition={{ duration: 0.6, ease, delay: 0.15 }}>
        <Node state={state} title={title} meta={meta} className="b-node">
          {children}
        </Node>
      </motion.div>
    </BranchBox>
  );
}

const BranchBox = styled.section`
  position: relative;
  display: grid;
  grid-template-columns: 196px 56px minmax(0, 1fr);
  align-items: start;
  --pad: clamp(56px, 7vw, 104px);
  padding-top: var(--pad);
  scroll-margin-top: 72px;
  &::before { content: ""; position: absolute; left: 11.25px; top: 0; bottom: 0; border-left: 1.5px dashed var(--wire); }
  &:last-child::before { bottom: auto; height: calc(var(--pad) + 26px); }
  .b-spine { position: relative; display: flex; align-items: flex-start; padding-left: 44px; }
  .b-elbow { position: absolute; left: 11.25px; top: -2px; width: 40px; height: 40px; overflow: visible; color: var(--wire); }
  .b-elbow path, .b-wire path { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-dasharray: 4 4; vector-effect: non-scaling-stroke; }
  .b-elbow .head, .b-wire .head { stroke-dasharray: none; stroke-linecap: round; stroke-linejoin: round; }
  .b-project { width: 150px; }
  .b-project .node-head { min-height: 40px; padding: 0 12px; font-size: 13.5px; }
  .b-project-meta { padding: 0 12px 10px 37px; margin-top: -6px; font-size: 12px; }
  .tone-run { color: var(--live); }
  .tone-ask { color: var(--amber); }
  .tone-done { color: var(--ok); }
  .tone-host { color: var(--host); }
  .tone-wait { color: var(--ink-3); }
  .b-wire { width: 100%; height: 12px; margin-top: 22px; overflow: visible; }
  .b-node .node-head { min-height: 56px; padding: 0 20px; font-size: 15.5px; }
  .b-node .node-head .st { width: 17px; height: 17px; }
  @media (max-width: 960px) {
    grid-template-columns: minmax(0, 1fr);
    padding-left: 30px;
    .b-spine { padding-left: 0; margin-bottom: 14px; }
    .b-elbow { left: -18.75px; top: 0; width: 20px; }
    .b-wire { display: none; }
    .b-project { width: auto; display: inline-flex; align-items: center; gap: 0; border-radius: 10px; }
    .b-project .node-head { min-height: 34px; }
    .b-project-meta { margin: 0; padding: 0 12px 0 0; }
  }
  @media (max-width: 640px) {
    .b-node > .node-head { flex-wrap: wrap; align-items: flex-start; row-gap: 4px; padding: 15px 16px; line-height: 1.4; }
    .b-node > .node-head .st { margin-top: 2px; }
    .b-node > .node-head .node-title { flex: 1 1 55%; white-space: normal; }
    .b-node > .node-head .node-meta { margin: 1px 0 0 auto; }
  }
`;
