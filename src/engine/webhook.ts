import { webhookAck, webhookStop, webhookStream, type WebhookRoute } from "../lib/native";

const actions: Record<string, string[]> = {
  issues: ["opened", "reopened", "edited"],
  pull_request: ["opened", "reopened", "edited", "synchronize", "review_requested", "ready_for_review"],
  issue_comment: ["created", "edited"],
  pull_request_review: ["submitted", "edited"],
  pull_request_review_comment: ["created", "edited"],
};
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
const matches = (s: unknown, pattern: RegExp) => typeof s === "string" && pattern.test(s);

export function delivery(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const { id, source, event, action, number, object, sender, repo, project, uuid } = raw as Record<string, unknown>;
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) || typeof event !== "string") return;
  if (source === "github" && Object.prototype.hasOwnProperty.call(actions, event) && typeof action === "string" && actions[event].includes(action) &&
    matches(repo, /^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/) && [number, object, sender].every(positive)) {
    return { webhook: id, happened: JSON.stringify({ source, event, repo, action, number, object, sender }) };
  }
  if (source === "posthog" && ["$exception", "survey sent", "feedback"].includes(event) && matches(project, /^\d{1,18}$/) &&
    matches(uuid, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i)) {
    return { webhook: id, happened: JSON.stringify({ source, event, project, uuid }) };
  }
}

export type Delivery = NonNullable<ReturnType<typeof delivery>>;

export function subscribe(route: WebhookRoute, receive: (d: Delivery, started: (task: string) => void) => void, disconnected: (lost: boolean) => void) {
  let stopped = false;
  let retry: ReturnType<typeof setTimeout>;
  let pending: Delivery | undefined;
  const listen = async () => {
    try {
      await webhookStream(route, (raw) => {
        if (stopped || pending) return;
        if (raw === null) return disconnected(false);
        const current = delivery(raw);
        if (!current) return;
        pending = current;
        disconnected(false);
        receive(current, (task) => {
          if (stopped || pending !== current) return;
          pending = undefined;
          void webhookAck(route, current.webhook, task).catch(() => {
            if (!stopped) void webhookStop(route.name);
          });
        });
      });
    } catch {
      if (stopped) return;
    } finally {
      pending = undefined;
      if (!stopped) {
        disconnected(true);
        retry = setTimeout(connect, 5000);
      }
    }
  };
  const connect = () => void listen();
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    return webhookStop(route.name);
  };
}
