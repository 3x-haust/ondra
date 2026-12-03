/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POSTHOG_KEY?: string;
  readonly VITE_POSTHOG_SURVEY?: string;
}

declare module "virtual:simple-icons-all" {
  export const icons: [string, string, string, string[], number][];
  export const shards: (() => Promise<{ default: Record<string, string> }>)[];
}
