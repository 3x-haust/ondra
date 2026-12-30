import type { FileText } from "../lib/native";

const files = new Map<string, { text: string; modified: number }>();
const blank = '{"type":"excalidraw","version":2,"source":"https://excalidraw.com","elements":[],"appState":{},"files":{}}';
const at = (path: string) => files.get(path) ?? { text: blank, modified: 1 };

export const drawingFile = (path: string): FileText => ({ ...at(path), size: at(path).text.length, binary: false });
export const drawingStat = (path: string) => ({ size: at(path).text.length, modified: at(path).modified, dir: false, sensitive: false });
export const keepDrawing = (path: string, text: string, expect?: number) => {
  const { modified } = at(path);
  if (expect !== undefined && expect !== modified) throw new Error("CHANGED");
  files.set(path, { text, modified: modified + 1 });
  return modified + 1;
};
