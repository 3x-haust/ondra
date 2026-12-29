import { beforeEach, describe, expect, it } from "vitest";
import { reconcile } from "solid-js/store";
import { chatPermission, setChatPermission } from "./permission";
import { freshState, setState, state } from "./store";

describe("a chat's permission", () => {
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("settings", "permission", "auto");
    for (const p of [undefined, "shop"]) setChatPermission("work", p, "auto");
  });

  it("changes that chat only, not the default or the other chats", () => {
    setChatPermission("work", "shop", "full");
    expect(chatPermission("work", "shop")).toBe("full");
    expect(chatPermission("work")).toBe("auto");
    expect(chatPermission("home")).toBe("auto");
    expect(state.settings.permission).toBe("auto");
  });

  it("follows the default until one is picked", () => {
    setState("settings", "permission", "ask");
    expect(chatPermission("work")).toBe("ask");
  });
});
