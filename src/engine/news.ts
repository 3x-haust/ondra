import { createSignal } from "solid-js";
import { lang, type Lang } from "../i18n";
import news from "../whatsnew/news.json";

interface NewsText { title: string; points: string[] }
interface NewsCard { id?: string; fixes?: boolean; ko: NewsText; en: NewsText }
export interface News { version: string; cards: NewsCard[] }
export interface Shown extends NewsCard { version: string }

export const NEWS: News[] = news.releases;
export const cardsOf = (list: News[]): Shown[] => {
  const all = [...list].reverse().flatMap((r) => r.cards.map((c) => ({ ...c, version: r.version })));
  return [...all.filter((c) => !c.fixes), ...all.filter((c) => c.fixes)];
};
const FILES = import.meta.glob<string>("../whatsnew/media/*.mp4", { query: "?url", import: "default", eager: true });

const [newsOpen, setNewsOpen] = createSignal<Shown[]>([]);
export { newsOpen, setNewsOpen };

export const clipUrl = (id: string | undefined, dark: boolean, l: Lang = lang()): string | undefined => FILES[`../whatsnew/media/${id}.${l}.${dark ? "dark" : "light"}.mp4`];

const clips = new Map<string, Promise<string>>();
export function clip(url: string): Promise<string> {
  const had = clips.get(url);
  if (had) return had;
  const made = fetch(url).then(async (r) => {
    if (!r.ok) throw new Error(String(r.status));
    return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: "video/mp4" }));
  });
  clips.set(url, made);
  made.catch(() => clips.delete(url));
  return made;
}
