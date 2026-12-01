import { test } from "node:test";
import assert from "node:assert/strict";

test("Today skips a due word that is missing from the bank instead of throwing", async () => {
  const { createTodayView } = await import("../app/views/today.js");
  const ghost = {
    id: "ghost",
    state: "learning",
    card: { due: new Date(Date.now() - 864e5).toISOString() },
  };
  const view = createTodayView({
    bank: { words: [], byId: new Map() },
    progress: new Map([["ghost", ghost]]),
    meta: { recent: [] },
    saveProgress: async () => {},
    saveMeta: async () => {},
    isStandalone: true,
  });
  const el = { innerHTML: "" };
  assert.doesNotThrow(() => view.render(el));
  assert.match(el.innerHTML, /done-title/);
});
