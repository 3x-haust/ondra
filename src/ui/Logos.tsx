import { Show } from "solid-js";
import {
  siAndroid, siAnthropic, siApachekafka, siApple, siAmazondynamodb, siAmazons3, siAmazonsqs, siBun, siClaude, siCloudflare, siDeno, siDiscord, siDjango,
  siDocker, siDrizzle, siElasticsearch, siElectron, siExpo, siExpress, siFastapi, siFigma, siFirebase, siFlutter, siGithub, siGithubactions, siGithubcopilot,
  siGmail, siGo, siGooglecalendar, siGooglecloud, siGoogledrive, siGooglegemini, siGrafana, siGraphql, siHono, siHuggingface, siImessage, siJavascript, siKotlin, siKubernetes, siLinear, siMeta, siMongodb,
  siMysql, siNextdotjs, siNginx, siNodedotjs, siNotion, siOllama, siOpenai, siPlanetscale, siPostgresql, siPrisma, siPrometheus, siPython, siRabbitmq,
  siReact, siRedis, siRust, siSentry, siSlack, siSolid, siSqlite, siStripe, siSupabase, siSvelte, siSwift, siTailwindcss, siTauri, siTelegram, siTerraform, siTurso,
  siTypescript, siVercel, siVite, siVuedotjs, siAwslambda,
  type SimpleIcon,
} from "simple-icons";

const ALL: SimpleIcon[] = [
  siAndroid, siAnthropic, siApachekafka, siApple, siAmazondynamodb, siAmazons3, siAmazonsqs, siBun, siClaude, siCloudflare, siDeno, siDiscord, siDjango,
  siDocker, siDrizzle, siElasticsearch, siElectron, siExpo, siExpress, siFastapi, siFigma, siFirebase, siFlutter, siGithub, siGithubactions, siGithubcopilot,
  siGmail, siGo, siGooglecalendar, siGooglecloud, siGoogledrive, siGooglegemini, siGrafana, siGraphql, siHono, siHuggingface, siImessage, siJavascript, siKotlin, siKubernetes, siLinear, siMeta, siMongodb,
  siMysql, siNextdotjs, siNginx, siNodedotjs, siNotion, siOllama, siOpenai, siPlanetscale, siPostgresql, siPrisma, siPrometheus, siPython, siRabbitmq,
  siReact, siRedis, siRust, siSentry, siSlack, siSolid, siSqlite, siStripe, siSupabase, siSvelte, siSwift, siTailwindcss, siTauri, siTelegram, siTerraform, siTurso,
  siTypescript, siVercel, siVite, siVuedotjs, siAwslambda,
];
const BY_SLUG = new Map(ALL.map((i) => [i.slug, i]));

const ALIAS: Record<string, string> = {
  postgres: "postgresql", pg: "postgresql", psql: "postgresql",
  k8s: "kubernetes", kube: "kubernetes",
  next: "nextdotjs", nextjs: "nextdotjs", node: "nodedotjs", nodejs: "nodedotjs", vue: "vuedotjs", vuejs: "vuedotjs",
  ts: "typescript", js: "javascript", golang: "go", solidjs: "solid", tailwind: "tailwindcss",
  kafka: "apachekafka", s3: "amazons3", sqs: "amazonsqs", dynamodb: "amazondynamodb", dynamo: "amazondynamodb", lambda: "awslambda",
  "google-calendar": "googlecalendar", "google-drive": "googledrive",
  gcp: "googlecloud", gemini: "googlegemini", google: "googlegemini", copilot: "githubcopilot", "github-copilot": "githubcopilot",
  chatgpt: "openai", codex: "openai", "openai-codex": "openai", gpt: "openai",
  elastic: "elasticsearch", es: "elasticsearch", rabbit: "rabbitmq", mongo: "mongodb", gh: "github", actions: "githubactions",
};

export const aliasOf = (name: string): string | undefined => ALIAS[key(name)];

const key = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9-]+/g, "").trim();

export function logoFor(name?: string): SimpleIcon | undefined {
  if (!name) return undefined;
  const k = key(name);
  const direct = BY_SLUG.get(ALIAS[k] ?? k) ?? BY_SLUG.get(k.replace(/-/g, ""));
  if (direct) return direct;
  for (const w of name.toLowerCase().split(/[\s/·,()]+/)) {
    const kw = key(w);
    const hit = kw.length >= 2 && (BY_SLUG.get(ALIAS[kw] ?? kw) ?? undefined);
    if (hit) return hit;
  }
  return undefined;
}

const dark = (hex: string) => {
  const n = parseInt(hex, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 70;
};

export function Logo(props: { name?: string; icon?: SimpleIcon; size?: number; mono?: boolean; class?: string }) {
  const icon = () => props.icon ?? logoFor(props.name);
  return (
    <Show when={icon()}>
      {(i) => (
        <svg
          class={`logo ${props.class ?? ""}`}
          viewBox="0 0 24 24"
          width={props.size ?? 14}
          height={props.size ?? 14}
          role="img"
          aria-label={i().title}
          style={{ color: props.mono || dark(i().hex) ? "currentColor" : `#${i().hex}`, "flex-shrink": 0 }}
        >
          <path d={i().path} fill="currentColor" />
        </svg>
      )}
    </Show>
  );
}

export const glyphColor = (hex: string) => (dark(hex) ? "var(--ink)" : `#${hex}`);
