export const nextRender = (doneAt: number, cost: number) => doneAt + Math.min(2000, Math.max(0, cost) * 2);
