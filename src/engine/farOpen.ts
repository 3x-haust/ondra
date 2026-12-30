import { openExternal } from "../lib/native";
import { forwardForLogin } from "./farPorts";

export async function openFrom(host: string, url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  await forwardForLogin(host, url);
  await openExternal(url);
}
