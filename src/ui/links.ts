import { openExternal, revealPath } from "../lib/native";
import { appName } from "../lib/brand";
import { isWeb, routeLink, type LinkRoute } from "../lib/links";
import { state } from "../state/store";
import { openBrowser, previewFile, toast, view } from "../state/ui";
import { expand } from "../engine/rpc";
import { openMenuAt, type MenuEntry } from "./taskMenu";
import { t } from "../i18n";
import { primaryKey } from "../lib/shortcuts";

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
  if (r.to === "inside") openBrowser(r.target);
  else if (r.to === "outside") void openExternal(r.target);
  else if (r.to === "file") {
    if (opts.event && (primaryKey(opts.event) || opts.event.altKey)) void revealPath(expand(r.target.replace(/^file:\/\//, "").replace(/:\d+(:\d+)?$/, "")));
    else previewFile(r.target);
  }
  return r;
}

const openOutside = (url: string) => void openExternal(url);

export function linkMenuItems(url: string): MenuEntry[] {
  const here = routeLink(url, { panel: panelHere() }).to === "inside";
  return [
    ...(here ? [{ id: "open-inside", label: t("{name}에서 열기", { name: appName() }), icon: "globe", run: () => void openBrowser(url) }] : []),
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
