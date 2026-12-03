export function lastPage(targets: string[]): string | undefined {
  for (const t of [...targets].reverse()) {
    const url = t.match(/https?:\/\/[^\s'"`<>)]+/)?.[0];
    if (url) return url;
    const arg = t.match(/^(?:open|goto|navigate)\s+['"]?([\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?::\d+)?(?:\/[^\s'"]*)?)/i)?.[1];
    if (arg && !/\.(png|jpe?g|gif|webp|html?|json|txt|md|pdf)$/i.test(arg.split("/")[0])) return `https://${arg}`;
  }
  return undefined;
}
