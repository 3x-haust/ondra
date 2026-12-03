import { describe, expect, it, vi } from "vitest";
import {
  DENY_COOLDOWN_MS, GRANT_IDLE_MS, GRANT_MAX_MS, helloEnv, parseHelloOutput, promptFor, systemPowerShell, WindowsConsentGate, type LocalVerifier,
} from "../../extensions/lib/windows-consent";

function gateWith(answer: Awaited<ReturnType<LocalVerifier>> | (() => Promise<Awaited<ReturnType<LocalVerifier>>>)) {
  let t = 1_000_000;
  const verify = vi.fn<LocalVerifier>(typeof answer === "function" ? answer : async () => answer);
  const gate = new WindowsConsentGate(verify, () => t);
  gate.setSession("job:one");
  return { gate, verify, advance: (ms: number) => { t += ms; } };
}

describe("Windows consent gate", () => {
  it("grants only on the local verifier's exact yes, for that app, and only for the process it opened", async () => {
    const { gate, verify } = gateWith({ verdict: "verified" });
    await gate.ensure("Notepad.exe");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(gate.has("notepad")).toBe(true);
    expect(gate.has("Calculator")).toBe(false);
    expect(() => gate.check("Notepad", 10)).toThrow(/APPROVAL_REQUIRED.*process 10/);
    gate.bind("Notepad", 10);
    expect(() => gate.check("Notepad", 10)).not.toThrow();
    expect(() => gate.check("Notepad", 11)).toThrow(/APPROVAL_REQUIRED/);
    // asked once: the grant is reused within the session
    await gate.ensure("notepad");
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("treats anything but the verifier's exact verdict as no", async () => {
    for (const answer of [{ verdict: "Verified" }, { verdict: "yes" }, { verdict: true }, null, undefined, "verified", { approved: true }]) {
      const { gate } = gateWith(answer as never);
      await expect(gate.ensure("Notepad")).rejects.toThrow(/APPROVAL_DENIED/);
      expect(gate.has("Notepad")).toBe(false);
    }
  });

  it("says what to do when Windows Hello is not set up, and grants nothing", async () => {
    const { gate } = gateWith({ verdict: "unavailable", detail: "NotConfiguredForUser" });
    await expect(gate.ensure("Notepad")).rejects.toThrow(/APPROVAL_UNAVAILABLE.*Windows Hello.*NotConfiguredForUser/);
    expect(gate.has("Notepad")).toBe(false);
  });

  it("does not ask again about a refused app for a while, so a remote job cannot keep a prompt up", async () => {
    const { gate, verify, advance } = gateWith({ verdict: "denied" });
    await expect(gate.ensure("Notepad")).rejects.toThrow(/APPROVAL_DENIED/);
    await expect(gate.ensure("Notepad")).rejects.toThrow(/a moment ago/);
    expect(verify).toHaveBeenCalledTimes(1);
    advance(DENY_COOLDOWN_MS + 1);
    await expect(gate.ensure("Notepad")).rejects.toThrow(/APPROVAL_DENIED/);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it("ends a grant after idle time and at its maximum age, and on revoke", async () => {
    const { gate, advance } = gateWith({ verdict: "verified" });
    await gate.ensure("Notepad");
    gate.bind("Notepad", 1);
    advance(GRANT_IDLE_MS - 1000);
    gate.check("Notepad", 1);
    advance(GRANT_IDLE_MS + 1);
    expect(() => gate.check("Notepad", 1)).toThrow(/has ended/);

    await gate.ensure("Notepad");
    gate.bind("Notepad", 1);
    // in use all along, it still ends at its maximum age
    const step = GRANT_IDLE_MS / 2;
    for (let elapsed = step; elapsed <= GRANT_MAX_MS; elapsed += step) { advance(step); gate.check("Notepad", 1); }
    advance(1);
    expect(() => gate.check("Notepad", 1)).toThrow(/has ended/);

    await gate.ensure("Notepad");
    gate.revoke("notepad.exe");
    expect(gate.has("Notepad")).toBe(false);
  });

  it("forgets every grant when the agent session changes, and refuses one that arrives after", async () => {
    const { gate } = gateWith({ verdict: "verified" });
    await gate.ensure("Notepad");
    gate.setSession("job:two");
    expect(gate.has("Notepad")).toBe(false);

    let answer!: (v: { verdict: "verified" }) => void;
    const slow = gateWith(() => new Promise((r) => { answer = r; }));
    const pending = slow.gate.ensure("Notepad");
    await Promise.resolve();
    slow.gate.setSession("job:other");
    answer({ verdict: "verified" });
    await expect(pending).rejects.toThrow(/session changed/);
    expect(slow.gate.has("Notepad")).toBe(false);
  });

  it("refuses without a session and asks one prompt at a time", async () => {
    const lone = new WindowsConsentGate(async () => ({ verdict: "verified" }));
    await expect(lone.ensure("Notepad")).rejects.toThrow(/APPROVAL_UNAVAILABLE/);
    let release!: () => void;
    const { gate, verify } = gateWith(() => new Promise((r) => { release = () => r({ verdict: "verified" }); }));
    const a = gate.ensure("Notepad");
    const b = gate.ensure("Notepad");
    await Promise.resolve();
    release();
    await Promise.all([a, b]);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});

describe("Windows Hello verifier", () => {
  it("reads only its own nonce's single answer line", () => {
    expect(parseHelloOutput("ONDRA-CONSENT abc result Verified\r\n", "abc")).toEqual({ verdict: "verified" });
    expect(parseHelloOutput("ONDRA-CONSENT abc result Canceled\n", "abc")).toEqual({ verdict: "denied", detail: "Canceled" });
    expect(parseHelloOutput("ONDRA-CONSENT abc unavailable DeviceNotPresent\n", "abc")).toEqual({ verdict: "unavailable", detail: "DeviceNotPresent" });
    expect(parseHelloOutput("ONDRA-CONSENT xyz result Verified\n", "abc").verdict).toBe("failed");
    expect(parseHelloOutput("ONDRA-CONSENT abc result Verified\nONDRA-CONSENT abc result Verified\n", "abc").verdict).toBe("failed");
    expect(parseHelloOutput("Verified\n", "abc").verdict).toBe("failed");
    expect(parseHelloOutput("", "abc").verdict).toBe("failed");
  });

  it("shows the app name as plain, short text", () => {
    const p = promptFor("Evil\nApp\u2028" + "x".repeat(200));
    expect(p).not.toMatch(/[\n\u2028]/);
    expect(p).toContain("「Evil App x");
    expect(p.length).toBeLessThan(220);
  });

  it("runs System32's PowerShell with only Windows' own modules, whatever the environment says", () => {
    expect(systemPowerShell({ SystemRoot: "D:\\Windows" })).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(systemPowerShell({ SystemRoot: "\\\\evil\\share", windir: "relative" })).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const env = helloEnv({ SystemRoot: "C:\\Windows", PSModulePath: "C:\\Users\\me\\Documents\\WindowsPowerShell\\Modules", ONDRA_CONSENT_NONCE: "forged", PATH: "x" }, "n1", "msg");
    expect(env.PSModulePath).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules");
    expect(env.ONDRA_CONSENT_NONCE).toBe("n1");
    expect(env.ONDRA_CONSENT_MESSAGE).toBe("msg");
    expect(env.PATH).toBe("x");
  });
});
