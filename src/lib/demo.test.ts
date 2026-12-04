import { describe, expect, it } from "vitest";
import { addStep, demoSkillBody, demoSkillName, type DemoStep } from "./demo";

describe("demo recording", () => {
  it("keeps the last value typed into one field and drops blank clicks", () => {
    let l: DemoStep[] = [];
    l = addStep(l, { t: "open", url: "https://a.test/" });
    l = addStep(l, { t: "open", url: "https://a.test/login" });
    l = addStep(l, { t: "type", label: "Email", value: "m" });
    l = addStep(l, { t: "type", label: "Email", value: "me@a.test" });
    l = addStep(l, { t: "click", label: " ", role: "button" });
    l = addStep(l, { t: "click", label: "Sign in", role: "button" });
    expect(l).toEqual([
      { t: "open", url: "https://a.test/login" },
      { t: "type", label: "Email", value: "me@a.test" },
      { t: "click", label: "Sign in", role: "button" },
    ]);
  });

  it("writes numbered steps and never a password", () => {
    const body = demoSkillBody("Daily report", [
      { t: "open", url: "https://a.test/" },
      { t: "type", label: "Password", value: "", secret: true },
      { t: "select", label: "Range", value: "Last 7 days" },
      { t: "key", key: "Enter", label: "Search" },
    ], new Date("2026-12-04T00:00:00Z"));
    expect(body).toContain("# Daily report");
    expect(body).toContain("on 2026-12-04");
    expect(body).toContain("1. Open https://a.test/");
    expect(body).toContain('2. Fill "Password" with a saved secret');
    expect(body).toContain('3. Choose "Last 7 days" in "Range"');
    expect(body).toContain('4. Press Enter in "Search"');
  });

  it("names the skill after the site", () => {
    expect(demoSkillName("https://www.example.com/x")).toBe("example-routine");
    expect(demoSkillName("about:blank")).toBe("browser-routine");
  });
});
