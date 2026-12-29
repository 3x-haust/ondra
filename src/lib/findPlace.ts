export function pageOf(text: string): string | undefined {
  const s = text.trim();
  if (!s || /\s/.test(s)) return undefined;
  if (/^https?:\/\/\S+$/i.test(s)) return s;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(s)) return `http://${s}`;
  return /^([a-z0-9-]+\.)+(com|net|org|dev|app|io|ai|kr|co|me|zip|so|sh|xyz|site|gg|tv|us|jp|uk|de)(:\d+)?(\/\S*)?$/i.test(s) ? `https://${s}` : undefined;
}

export function matchFiles(files: string[], text: string, most = 8): string[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const rank = (f: string) => {
    const path = f.toLowerCase();
    const name = path.split("/").pop()!;
    return name.startsWith(q) ? 0 : name.includes(q) ? 1 : path.includes(q) ? 2 : 9;
  };
  return files.map((f) => [rank(f), f] as const).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1].length - b[1].length).slice(0, most).map(([, f]) => f);
}
