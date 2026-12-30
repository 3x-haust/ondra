import { openExternal } from "../lib/native";
import { appName } from "../lib/brand";
import { isWeb, routeLink, type LinkRoute } from "../lib/links";
import { state } from "../state/store";
import { openBrowser, previewFile, toast, view } from "../state/ui";
import { hostOfSpace } from "../state/shelf";
import { hostOfTask } from "../state/mirror";
import { revealOn } from "../engine/far";
import { forwardError, loopbackPort, throughHost } from "../engine/farPorts";
import { expand } from "../engine/rpc";
import { openMenuAt, type MenuEntry } from "./taskMenu";
import { t } from "../i18n";
import { primaryKey } from "../lib/shortcuts";

export function hostHere(): string | undefined {
  const v = view();
  return (v.name === "task" ? hostOfTask(v.id) : undefined) ?? hostOfSpace(state.space);
}
export function reached(url: string, open: (url: string) => unknown, host = hostHere()) {
  if (!host || !loopbackPort(url)) return void open(url);
  void throughHost(host, url).then(open, (e) => toast(forwardError(e), "bad"));
}
export const openInside = (url: string) => reached(url, openBrowser);
export const openOutside = (url: string, host?: string) => reached(url, (u) => void openExternal(u), host);

interface OpenLinkOpts {
  event?: { metaKey?: boolean; altKey?: boolean };
  outside?: boolean;
}

const panelHere = () => view().name === "main" || view().name === "task";

const linkRoute = (url: string, opts: OpenLinkOpts = {}): LinkRoute =>
  routeLink(url, {
    setting: state.settings.links,
    outsideKey: !!opts.event && (primaryKey(opts.event) || !!opts.event.altKey),
    outside: opts.outside,
    panel: panelHere(),
  });

export function openLink(url: string, opts: OpenLinkOpts = {}): LinkRoute {
  const r = linkRoute(url, opts);
  if (r.to === "inside") openInside(r.target);
  else if (r.to === "outside") openOutside(r.target);
  else if (r.to === "file") {
    if (opts.event && (primaryKey(opts.event) || opts.event.altKey)) reveal(r.target.replace(/^file:\/\//, "").replace(/:\d+(:\d+)?$/, ""));
    else previewFile(r.target);
  }
  return r;
}

function reveal(path: string) {
  const host = hostHere();
  void revealOn(host, host ? path : expand(path));
}

export function linkMenuItems(url: string): MenuEntry[] {
  const here = routeLink(url, { panel: panelHere() }).to === "inside";
  return [
    ...(here ? [{ id: "open-inside", label: t("{name}에서 열기", { name: appName() }), icon: "globe", run: () => openInside(url) }] : []),
    { id: "open-outside", label: t("기본 브라우저에서 열기"), icon: "external", run: () => openOutside(url) },
    "sep",
    { id: "copy-link", label: t("링크 복사"), icon: "copy", run: () => void navigator.clipboard.writeText(url).then(() => toast(t("복사했어요"))) },
  ];
}

export const linkMenu = (url: string | undefined) => (e: MouseEvent) => {
  if (!url || !isWeb(url)) return;
  e.preventDefault();
  e.stopPropagation();
  openMenuAt(`link:${url}`, () => linkMenuItems(url), e);
};
