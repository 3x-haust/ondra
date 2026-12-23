import { describe, expect, it } from "vitest";
import { explain, isRefusal, isSignedOut, isUsageLimit, providerSays } from "./rpc";

describe("provider errors", () => {
  it("reads the provider's own message out of the status and JSON", () => {
    const raw = `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit. Please try again later."}}`;
    expect(providerSays(raw)).toBe("This request would exceed your account's rate limit. Please try again later.");
    expect(explain(raw)).toBe("사용 한도 도달 · This request would exceed your account's rate limit. Please try again later.");
  });
  it("says the limit for every refusal the router counts as one, not a sign-in", () => {
    for (const raw of [
      `{"type":"error","error":{"type":"rate_limit_error","message":"Error"},"request_id":"req_011CVb4031xLogin"}`,
      "Too many requests · try logging in again later",
      "This request would exceed your account's limit (403 tier)",
    ]) {
      expect(isUsageLimit(raw)).toBe(true);
      expect(explain(raw)).toMatch(/^사용 한도 도달/);
    }
  });
  it("cuts a long message at a word", () => {
    const raw = `429 ${"limit reached ".repeat(20)}`;
    const said = explain(raw);
    expect(said.endsWith("…")).toBe(true);
    expect(said).not.toMatch(/\s…$/);
    expect(said).not.toContain("429");
  });
});

describe("a request the provider's policy check turned down", () => {
  it("is told apart from other errors, and said plainly", () => {
    const blocked = "This request was blocked as it seems to violate Anthropic's Terms of Service restrictions. To learn more, visit https://www.anthropic.com/legal/commercial-terms.";
    expect(isRefusal(blocked)).toBe(true);
    expect(isRefusal("429 rate limit")).toBe(false);
    expect(explain(blocked)).toContain("정책 검사");
  });
});

describe("an expired sign-in", () => {
  it("is told apart from a refused request", () => {
    const raw = 'OAuth refresh failed for anthropic: Anthropic token refresh request failed. status=400; body={"error": "invalid_grant", "error_description": "Refresh token expired"}';
    expect(isSignedOut(raw)).toBe(true);
    expect(isSignedOut("401 Unauthorized")).toBe(false);
    expect(isSignedOut("fetch failed")).toBe(false);
    expect(isSignedOut("OAuth refresh failed for anthropic: fetch failed")).toBe(false);
    expect(isSignedOut("OAuth refresh failed for anthropic: status=503")).toBe(false);
  });

  it("covers a Codex session that ended", () => {
    const raw = 'OAuth refresh failed for openai-codex: OpenAI Codex token refresh failed (401): { "error": { "message": "Your session has ended. Please log in again.", "type": "invalid_request_error" } }';
    expect(isSignedOut(raw)).toBe(true);
    expect(isSignedOut("429 rate limit exceeded")).toBe(false);
  });
});
