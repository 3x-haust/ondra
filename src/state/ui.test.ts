import { createRoot } from "solid-js";
import { beforeEach, describe, expect, it } from "vitest";
import { closePanelTab, turnPanelTab, hoverOn, hoverTask, setHoverTask, activeTab, newPanelTab, panelOpen, panelTab, ptabs, setActiveTab, setPanelOpen, setPanelTab, setPtabs, setRoomy, setSidebarHidden, setTabFits, sidebarAway, sidebarHidden, toggleSidebar, togglePanel } from "./ui";

beforeEach(() => {
  setRoomy(true);
  setSidebarHidden(false);
  setPanelOpen(false);
  setPtabs([{ id: 1, kind: "flow" }]);
  setActiveTab(1);
});

describe("sidebar toggle", () => {
  it("folds and unfolds the sidebar in a wide window", () => {
    toggleSidebar();
    expect(sidebarHidden()).toBe(true);
    expect(sidebarAway()).toBe(true);
    toggleSidebar();
    expect(sidebarHidden()).toBe(false);
    expect(sidebarAway()).toBe(false);
  });

  it("brings an automatically hidden sidebar back by closing the narrow panel", () => {
    setRoomy(false);
    setPanelOpen(true);
    expect(sidebarHidden()).toBe(false);
    expect(sidebarAway()).toBe(true);
    toggleSidebar();
    expect(panelOpen()).toBe(false);
    expect(sidebarAway()).toBe(false);
  });

  it("does not close the panel when there is room for both", () => {
    setPanelOpen(true);
    setSidebarHidden(true);
    toggleSidebar();
    expect(panelOpen()).toBe(true);
    expect(sidebarAway()).toBe(false);
  });
});

describe("panel tools", () => {
  it("reuses a tool tab instead of opening duplicate tabs", () => {
    setPanelTab("side");
    const id = activeTab();
    setPanelTab("flow");
    setPanelTab("side");
    expect(activeTab()).toBe(id);
    expect(ptabs().map((t) => t.kind)).toEqual(["flow", "side"]);
  });

  it("opens on the new tab when nothing was open, not the flow", () => {
    setPtabs([]);
    togglePanel();
    expect(panelOpen()).toBe(true);
    expect(panelTab()).toBe("new");
  });

  it("opens on the tab that was open", () => {
    setPtabs([{ id: 1, kind: "flow" }, { id: 2, kind: "files" }]);
    setActiveTab(2);
    togglePanel();
    expect(panelTab()).toBe("files");
  });

  it("opens an empty tab and replaces it when a tool is chosen", () => {
    newPanelTab();
    const id = activeTab();
    expect(panelOpen()).toBe(true);
    expect(panelTab()).toBe("new");
    setPanelTab("files");
    expect(activeTab()).toBe(id);
    expect(panelTab()).toBe("files");
    expect(ptabs()).toHaveLength(2);
  });
});

describe("job hover", () => {
  it("lets go when the row is removed under the pointer, as a click that opens the job does", () => {
    setHoverTask(null);
    createRoot((dispose) => {
      const h = hoverOn(() => "a");
      h.onMouseEnter();
      expect(hoverTask()).toBe("a");
      dispose();
    });
    expect(hoverTask()).toBeNull();
  });

  it("keeps another row's hover when a row it already left goes away", () => {
    setHoverTask(null);
    createRoot((dispose) => {
      const h = hoverOn(() => "a");
      h.onMouseEnter();
      h.onMouseLeave();
      setHoverTask("b");
      dispose();
    });
    expect(hoverTask()).toBe("b");
  });
});

describe("panel tabs", () => {
  it("turns a new tab into another terminal instead of jumping to the first one", () => {
    setPanelTab("terminal");
    newPanelTab();
    const id = activeTab();
    turnPanelTab("terminal");
    expect(activeTab()).toBe(id);
    expect(ptabs().filter((t) => t.kind === "terminal")).toHaveLength(2);
  });

  it("closes the panel when the last tab closes", async () => {
    setPanelOpen(true);
    closePanelTab(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(panelOpen()).toBe(false);
    expect(ptabs().map((t) => t.kind)).toEqual(["new"]);
    expect(activeTab()).toBe(ptabs()[0].id);
  });

  it("closes the panel when only tabs hidden here are left, and keeps those", async () => {
    setTabFits((_, kind) => (kind === "files" ? "keep" : "use"));
    setPtabs([{ id: 1, kind: "browser" }, { id: 2, kind: "files" }]);
    setPanelOpen(true);
    closePanelTab(1);
    await Promise.resolve();
    await Promise.resolve();
    setTabFits(() => "use");
    expect(panelOpen()).toBe(false);
    expect(ptabs().map((t) => t.kind)).toEqual(["files", "new"]);
  });

  it("moves to the tab beside it while others are left", () => {
    setPtabs([{ id: 1, kind: "flow" }, { id: 2, kind: "browser" }, { id: 3, kind: "side" }]);
    setActiveTab(2);
    setPanelOpen(true);
    closePanelTab(2);
    expect(activeTab()).toBe(3);
    closePanelTab(3);
    expect(activeTab()).toBe(1);
    expect(panelOpen()).toBe(true);
  });
});
