type LinkPlace = "inside" | "outside" | "file" | "none";
type LinkSetting = "inside" | "outside";

interface LinkContext {
  setting?: LinkSetting;
  outsideKey?: boolean;
  outside?: boolean;
  panel?: boolean;
}

export interface LinkRoute {
  to: LinkPlace;
  target: string;
  why: "web" | "setting" | "key" | "asked" | "no-panel" | "download" | "sign-in" | "scheme" | "file" | "bad";
}

const APP_SCHEMES = new Set(["mailto:", "tel:"]);
const DOWNLOAD = /\.(dmg|pkg|mpkg|zip|tar|tgz|gz|bz2|xz|7z|rar|exe|msi|deb|rpm|appimage|iso|apk|ipa|xip|crx|vsix)$/i;
const SIGN_IN_HOSTS = new Set(["accounts.google.com", "appleid.apple.com", "login.microsoftonline.com", "login.live.com"]);
const DEVICE_PAGES = /^(github\.com\/login\/(device|oauth)|microsoft\.com\/devicelogin|www\.microsoft\.com\/devicelogin)/i;

const isPath = (s: string) => /^(\/|~\/|~$|file:\/\/)/.test(s);
export const isWeb = (s: string) => /^https?:\/\/[^\s/]/i.test(s.trim());

function isSignIn(u: URL): boolean {
  if (SIGN_IN_HOSTS.has(u.hostname.toLowerCase())) return true;
  if (DEVICE_PAGES.test(`${u.hostname}${u.pathname}`)) return true;
  const q = u.searchParams;
  return q.has("client_id") && (q.has("redirect_uri") || q.has("response_type"));
}

export function routeLink(raw: string, cx: LinkContext = {}): LinkRoute {
  const s = raw.trim();
  if (!s) return { to: "none", target: s, why: "bad" };
  if (isPath(s)) return { to: "file", target: s, why: "file" };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { to: "none", target: s, why: "bad" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return APP_SCHEMES.has(u.protocol) ? { to: "outside", target: s, why: "scheme" } : { to: "none", target: s, why: "bad" };
  }
  const out = (why: LinkRoute["why"]): LinkRoute => ({ to: "outside", target: s, why });
  if (cx.outside) return out("asked");
  if (cx.outsideKey) return out("key");
  if (isSignIn(u)) return out("sign-in");
  if (DOWNLOAD.test(u.pathname) || /\/releases\/download\//.test(u.pathname)) return out("download");
  if (cx.setting === "outside") return out("setting");
  if (cx.panel === false) return out("no-panel");
  return { to: "inside", target: s, why: "web" };
}

export function linkTip(href: string, text: string): string | undefined {
  const bare = (x: string) => x.trim().replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  if (!href || bare(text) === bare(href)) return undefined;
  return isWeb(href) ? href.replace(/^https?:\/\/(www\.)?/i, "") : href;
}

export function shortUrl(url: string): { host: string; rest: string } {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const rest = decodeURI(u.pathname + u.search).replace(/\/$/, "");
    return { host, rest };
  } catch {
    return { host: url, rest: "" };
  }
}

export function urlsIn(text: string, max = 3): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
    let u = m[0].replace(/[.,;:!?…。、]+$/, "");
    while (/[)\]}>]$/.test(u) && (u.match(/[([{<]/g)?.length ?? 0) < (u.match(/[)\]}>]/g)?.length ?? 0)) u = u.slice(0, -1);
    if (!/^https?:\/\/[^/]+\.[^/]/.test(u) || out.includes(u)) continue;
    out.push(u);
    if (out.length >= max) break;
  }
  return out;
}
