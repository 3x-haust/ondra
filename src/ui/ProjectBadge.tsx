const HUES = 8;

export function projectLetter(name: string): string {
  const first = name.normalize("NFKC").match(/[\p{L}\p{N}]/u)?.[0];
  return first ? first.toUpperCase() : "·";
}

export function projectHue(name: string): number {
  let n = 0;
  for (const g of name.normalize("NFKC").trim().toLowerCase()) n = (n * 31 + (g.codePointAt(0) ?? 0)) % 9973;
  return n % HUES;
}

export function ProjectBadge(props: { name: string; class?: string }) {
  return (
    <span class={`pbadge ${props.class ?? ""}`} data-hue={projectHue(props.name)} aria-hidden="true">
      {projectLetter(props.name)}
    </span>
  );
}
