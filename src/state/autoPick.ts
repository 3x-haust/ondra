export const service = (p: string) => (/anthropic|claude/.test(p) ? "Claude" : /codex|chatgpt|openai/.test(p) ? "ChatGPT" : /gemini|google/.test(p) ? "Gemini" : /copilot/.test(p) ? "Copilot" : p);
export const servicesOf = (a: { providers: string[] }) => [...new Set(a.providers.map(service))];

const SERVICES = ["Claude", "ChatGPT", "Gemini", "Copilot"];

export const AUTO_PICKS = SERVICES.map((s) => `auto:${s}`);

export const autoOf = (pick?: string) => {
  const s = pick?.startsWith("auto:") ? pick.slice(5) : undefined;
  return s && SERVICES.includes(s) ? s : undefined;
};
export const isAutoPick = (pick?: string) => !pick || pick === "auto" || !!autoOf(pick);
export const fitsPick = (services: string[], pick?: string) => {
  const only = autoOf(pick);
  return !only || services.includes(only);
};

export function autoServices(accounts: string[][]): string[] {
  return SERVICES.filter((s) => {
    const n = accounts.filter((x) => x.includes(s)).length;
    return n >= 2 && n < accounts.length;
  });
}
