import { askApp, onHost } from "../state/shelf";
import { forwardPort } from "./farPorts";

export async function farStreamPort(host: string, id: string): Promise<number | null> {
  try {
    const port = await askApp<number | null>(host, "browserPort", [id]);
    return port ? await forwardPort(host, port, false, true) : null;
  } catch {
    return null;
  }
}
export const farBrowserHold = (host: string, id: string, on: boolean) => (on ? onHost<boolean>(host, "browserHold", id, true) : askApp<boolean>(host, "browserHold", [id, false]));
