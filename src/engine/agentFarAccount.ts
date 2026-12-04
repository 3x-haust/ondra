const byChannel = new Map<string, string>();

export function setFarAccount(channel: string, account?: string) {
  if (account) byChannel.set(channel, account);
  else byChannel.delete(channel);
}

export const farAccount = (channel?: string) => (channel ? (byChannel.get(channel) ?? byChannel.get(channel.split("~")[0])) : undefined);

export const chatChannel = (v: unknown): string | undefined => (typeof v === "string" && (/^\d{5,25}$/.test(v) || /^(tg|sl|im):[^\s]{1,200}$/.test(v)) ? v : undefined);
export const chatMessage = (v: unknown): string | undefined => (typeof v === "string" && /^[\w.:;+@-]{1,200}$/.test(v) ? v : undefined);
