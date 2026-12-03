import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { win32 } from "node:path";

export type Verdict = "verified" | "denied" | "unavailable" | "failed";
export type LocalVerifier = (message: string, signal?: AbortSignal) => Promise<{ verdict: Verdict; detail?: string }>;

export const GRANT_IDLE_MS = 15 * 60_000;
export const GRANT_MAX_MS = 2 * 60 * 60_000;
export const DENY_COOLDOWN_MS = 2 * 60_000;
const VERIFY_TIMEOUT_MS = 120_000;

export class ConsentError extends Error {
  constructor(readonly code: "APPROVAL_DENIED" | "APPROVAL_UNAVAILABLE" | "APPROVAL_REQUIRED", message: string) {
    super(`${code}: ${message}`);
    this.name = "ConsentError";
  }
}

export function appKey(app: string): string {
  return app.trim().toLowerCase().replace(/\.exe$/, "");
}

type Grant = { app: string; session: string; at: number; used: number; pids: Set<number> };

export class WindowsConsentGate {
  private readonly grants = new Map<string, Grant>();
  private readonly denied = new Map<string, number>();
  private session = "";
  private asking?: Promise<unknown>;

  constructor(private readonly verify: LocalVerifier, private readonly now: () => number = Date.now) {}

  setSession(id: string): void {
    if (id !== this.session) this.revokeAll();
    this.session = id;
  }

  async ensure(app: string, signal?: AbortSignal): Promise<void> {
    const key = appKey(app);
    if (!key || !this.session) throw new ConsentError("APPROVAL_UNAVAILABLE", "no agent session to grant Windows app access to");
    if (this.valid(key)) return;
    const refused = this.denied.get(key);
    if (refused !== undefined && this.now() - refused < DENY_COOLDOWN_MS) {
      throw new ConsentError("APPROVAL_DENIED", `the person at this PC refused ${app} a moment ago; ask the user before trying again`);
    }
    while (this.asking) await this.asking.catch(() => undefined);
    if (this.valid(key)) return;
    const session = this.session;
    const ask = this.verify(promptFor(app), signal);
    this.asking = ask;
    let answer: { verdict: Verdict; detail?: string };
    try { answer = await ask; }
    finally { this.asking = undefined; }
    if (session !== this.session) throw new ConsentError("APPROVAL_DENIED", "the agent session changed while asking");
    if (answer?.verdict === "verified") {
      const t = this.now();
      this.grants.set(key, { app: key, session, at: t, used: t, pids: new Set() });
      this.denied.delete(key);
      return;
    }
    if (answer?.verdict === "unavailable") {
      throw new ConsentError("APPROVAL_UNAVAILABLE", `Windows Hello is not set up on this PC${answer.detail ? ` (${answer.detail})` : ""}, so the person at the PC cannot approve it. Ask the user to set up a Windows Hello PIN (Settings > Accounts > Sign-in options) or to do this step themselves`);
    }
    this.denied.set(key, this.now());
    throw new ConsentError("APPROVAL_DENIED", answer?.verdict === "denied"
      ? `the person at this PC did not approve ${app}; nothing was opened`
      : `the approval prompt on this PC failed${answer?.detail ? ` (${answer.detail})` : ""}; nothing was opened`);
  }

  bind(app: string, pid: number): void {
    const g = this.grants.get(appKey(app));
    if (!g || !this.valid(appKey(app))) throw new ConsentError("APPROVAL_REQUIRED", `${app} is not approved on this PC`);
    g.pids.add(pid);
  }

  check(app: string, pid: number): void {
    const key = appKey(app);
    const g = this.grants.get(key);
    if (!g || !this.valid(key)) throw new ConsentError("APPROVAL_REQUIRED", `the approval for ${app} has ended; start it again to ask the person at the PC`);
    if (!g.pids.has(pid)) throw new ConsentError("APPROVAL_REQUIRED", `process ${pid} is not the ${app} that was approved`);
    g.used = this.now();
  }

  has(app: string): boolean { return this.valid(appKey(app)); }

  revoke(app: string): void { this.grants.delete(appKey(app)); }
  revokeAll(): void { this.grants.clear(); }

  private valid(key: string): boolean {
    const g = this.grants.get(key);
    if (!g) return false;
    const t = this.now();
    if (g.session !== this.session || t - g.used > GRANT_IDLE_MS || t - g.at > GRANT_MAX_MS) {
      this.grants.delete(key);
      return false;
    }
    return true;
  }
}

export function promptFor(app: string): string {
  const name = app.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `Ondra 에이전트가 이 PC에서 「${name}」 앱을 보고 조작하도록 허용할까요? 이 작업이 멈출 때까지(최대 2시간)만 허용되고, 직접 시킨 일일 때만 허용하세요.`;
}

const HELLO_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$nonce = $env:ONDRA_CONSENT_NONCE
try {
  $null = [System.Reflection.Assembly]::Load('System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089')
  $null = [Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
  $asTask = $null
  foreach ($m in [System.WindowsRuntimeSystemExtensions].GetMethods()) {
    if ($m.Name -eq 'AsTask' -and $m.GetParameters().Count -eq 1 -and $m.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${"`"}1') { $asTask = $m; break }
  }
  function Wait-Op($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $task.Wait(-1); $task.Result }
  $availability = Wait-Op ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
  if ($availability -ne [Windows.Security.Credentials.UI.UserConsentVerifierAvailability]::Available) { [Console]::Out.WriteLine("ONDRA-CONSENT $nonce unavailable $availability"); exit 0 }
  $result = Wait-Op ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($env:ONDRA_CONSENT_MESSAGE)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
  [Console]::Out.WriteLine("ONDRA-CONSENT $nonce result $result")
} catch { [Console]::Out.WriteLine("ONDRA-CONSENT $nonce failed $($_.Exception.GetType().Name)") }
`;

export function systemPowerShell(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const root = [env.SystemRoot, env.windir].find((d): d is string => !!d && /^[A-Za-z]:\\[^"<>|?*]*$/.test(d)) ?? "C:\\Windows";
  return win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export function parseHelloOutput(stdout: string, nonce: string): { verdict: Verdict; detail?: string } {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("ONDRA-CONSENT "));
  if (lines.length !== 1) return { verdict: "failed", detail: "no answer from Windows Hello" };
  const [, got, kind, value = ""] = lines[0].split(" ");
  if (got !== nonce) return { verdict: "failed", detail: "answer for another request" };
  if (kind === "result") return value === "Verified" ? { verdict: "verified" } : { verdict: "denied", detail: value };
  if (kind === "unavailable") return { verdict: "unavailable", detail: value };
  return { verdict: "failed", detail: value || undefined };
}

export function helloEnv(env: Readonly<Record<string, string | undefined>>, nonce: string, message: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !/^(PSModulePath|ONDRA_CONSENT_.*)$/i.test(k)) out[k] = v;
  out.PSModulePath = win32.join(systemPowerShell(env), "..", "Modules");
  out.ONDRA_CONSENT_NONCE = nonce;
  out.ONDRA_CONSENT_MESSAGE = message;
  return out;
}

export const windowsHello: LocalVerifier = (message, signal) => new Promise((resolve) => {
  const nonce = randomBytes(16).toString("hex");
  const encoded = Buffer.from(HELLO_SCRIPT, "utf16le").toString("base64");
  let out = "";
  let done = false;
  const finish = (v: { verdict: Verdict; detail?: string }) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
  const child = spawn(systemPowerShell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    env: helloEnv(process.env, nonce, message),
    stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  });
  const timer = setTimeout(() => { child.kill(); finish({ verdict: "denied", detail: "nobody answered on this PC" }); }, VERIFY_TIMEOUT_MS);
  signal?.addEventListener("abort", () => { child.kill(); finish({ verdict: "denied", detail: "cancelled" }); }, { once: true });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (c: string) => { out += c; if (out.length > 4096) child.kill(); });
  child.on("error", (e) => finish({ verdict: "failed", detail: e.message }));
  child.on("close", () => finish(parseHelloOutput(out, nonce)));
});
