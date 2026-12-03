export function short(label: string): string {
  const name = label.split(/\s+[—–-]\s+|:\s|\(/)[0].trim();
  return name.length > 18 ? name.slice(0, 17) + "…" : name;
}
