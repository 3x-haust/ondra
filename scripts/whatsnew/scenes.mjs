export const words = {};

export const scenes = {
  labs: async (s) => {
    if (s.lang === "en") await s.run(`window.__ui.store.setState("settings", "pet", { on: false, ids: ["default"], size: 88, names: { default: "Ondi" } })`);
    await s.open({ name: "settings", tab: "lab" });
    await s.camera(".lab-card", { pad: 28 });
    await s.wait(0.5);
    await s.click(".lab-card .set-row [role='switch']");
    await s.wait(10.4);
  },
};
