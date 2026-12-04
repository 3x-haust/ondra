export type DemoStep =
  | { t: "open"; url: string }
  | { t: "click"; label: string; role: string }
  | { t: "type"; label: string; value: string; secret?: boolean }
  | { t: "select"; label: string; value: string }
  | { t: "key"; key: string; label: string };

export function addStep(list: DemoStep[], s: DemoStep): DemoStep[] {
  const last = list[list.length - 1];
  if (s.t === "type" && last?.t === "type" && last.label === s.label) return [...list.slice(0, -1), s];
  if (s.t === "open" && last?.t === "open") return [...list.slice(0, -1), s];
  if (s.t === "click" && !s.label.trim()) return list;
  return [...list, s];
}

const quote = (s: string) => `"${s.replace(/\s+/g, " ").trim()}"`;

export function stepLine(s: DemoStep): string {
  switch (s.t) {
    case "open":
      return `Open ${s.url}`;
    case "click":
      return `Click the ${s.role} ${quote(s.label)}`;
    case "type":
      return s.secret
        ? `Fill ${quote(s.label)} with a saved secret (\`fill <field> --secret NAME\`; ask the user which secret if none fits)`
        : `Type ${quote(s.value)} into ${quote(s.label)}`;
    case "select":
      return `Choose ${quote(s.value)} in ${quote(s.label)}`;
    case "key":
      return `Press ${s.key} in ${quote(s.label)}`;
  }
}

export function demoSkillBody(title: string, steps: DemoStep[], when: Date = new Date()): string {
  const day = when.toISOString().slice(0, 10);
  const lines = steps.map((s, i) => `${i + 1}. ${stepLine(s)}`);
  return [
    `# ${title.trim() || "Browser routine"}`,
    "",
    `The user showed these steps in the app browser on ${day}. Do them again with the browser-use skill (\`ondra-browser\`).`,
    "",
    "- Take a fresh snapshot before each step and find elements by their label, not by position or old refs.",
    "- Typed values are what the user used in the demo: if the task gives different ones, use those.",
    "- If a step no longer matches the page, stop and tell the user what changed instead of guessing.",
    "",
    "## Steps",
    "",
    ...lines,
  ].join("\n");
}

export function demoSkillName(url: string): string {
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();
  return host ? `${host.split(".")[0]}-routine`.toLowerCase().replace(/[^a-z0-9-]+/g, "-") : "browser-routine";
}
