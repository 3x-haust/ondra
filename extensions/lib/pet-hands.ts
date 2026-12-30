export interface JobSeat {
  show: boolean;
  color?: number;
  beside?: number[];
  busy?: string;
}

const jobKey = (app: string) => app.replace(/\/+$/, "").split("/").pop()!.replace(/\.app$/i, "").toLowerCase();

export class PetHands {
  private seated = false;
  private held = false;
  private last: Promise<unknown> = Promise.resolve();
  private readonly owner = `${process.env.APP_WORKER_ID ?? "job"}:${process.pid}`;

  private async send(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const url = process.env.ONDRA_BRIDGE;
    const token = process.env.ONDRA_BRIDGE_TOKEN;
    if (!url || !token) return undefined;
    const limit = AbortSignal.timeout(1_000);
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-token": token },
        body: JSON.stringify({ op: "pet-hands", args: { ...args, owner: this.owner } }),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      return await r.json() as Record<string, unknown>;
    } catch { return undefined; }
  }

  async take(signal?: AbortSignal): Promise<boolean> {
    this.held = (await this.send({ do: "take" }, signal))?.ok === true;
    return this.held;
  }

  async join(app: string, title: string, signal?: AbortSignal): Promise<JobSeat> {
    const r = await this.send({ do: "join", app: jobKey(app), title, pid: process.pid }, signal);
    if (typeof r?.busy === "string") return { show: false, busy: r.busy };
    this.seated = r?.show === true;
    return {
      show: this.seated,
      ...(typeof r?.color === "number" ? { color: r.color } : {}),
      ...(Array.isArray(r?.beside) ? { beside: r.beside.filter((n): n is number => typeof n === "number") } : {}),
    };
  }

  async opened(window: number): Promise<string | undefined> {
    if (!this.seated) return undefined;
    const r = await this.send({ do: "opened", window });
    return typeof r?.busy === "string" ? r.busy : undefined;
  }

  leave(): void {
    if (!this.seated) return;
    this.seated = false;
    this.last = this.last.then(() => this.send({ do: "leave" }));
  }

  move(hand: Record<string, unknown>): void {
    if (this.held) this.last = this.last.then(() => this.send({ do: "move", hand }));
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    this.last = this.last.then(() => this.send({ do: "release" }));
  }
}
