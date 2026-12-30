import { createSignal } from "solid-js";
import { toast } from "./ui";

type Listing = { path: string; dirs: string[] };
interface Ways { list: (path: string) => Promise<Listing>; make?: (path: string, name: string) => Promise<Listing> }
export const [walking, setWalking] = createSignal<{ title: string; at: string; dirs: string[]; ways: Ways; done: (p: string | null) => void }>();

export function walkFolder(title: string, at: string, ways: Ways): Promise<string | null> {
  return new Promise((done) => {
    void ways
      .list(at)
      .catch(() => ways.list("~"))
      .then((r) => setWalking({ title, at: r.path, dirs: r.dirs, ways, done }))
      .catch((e) => (toast(e instanceof Error ? e.message : String(e), "bad"), done(null)));
  });
}
