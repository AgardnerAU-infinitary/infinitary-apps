import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * A Mac that controls another and loses Can control shows none of its settings
 * (docs/view.md, "A computer that cannot control"), so the Settings window of
 * that first mate closes when control goes off and does not close while it is on
 * (docs/settings-window.md). The page here is the window's own, as its preload marks it.
 */

const VIEW = {
  role: "view",
  name: "Mac Studio",
  address: "192.168.1.30",
  joinedAt: 0,
  contact: "in-reach",
  readOnly: null,
  heardAt: null,
  caughtUp: 1,
} as const;

test("the Settings window closes when this Mac's control of the shown first mate goes off, and not before", async () => {
  document.documentElement.setAttribute("data-settings-window", "");
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:settings-window:state", { open: true });
  bridge.answer("inf:settings-window:close", { ok: true });
  await openSize();
  await openWindow(bridge);
  bridge.push("inf:devices:this-mac", VIEW);
  await expect.poll(() => document.querySelector("[data-settings-tabs]") !== null).toBe(true);
  expect(bridge.requests("inf:settings-window:close")).toHaveLength(0);

  // Losing contact alone is a dropped link, not a revoked control: the window stays.
  bridge.push("inf:devices:this-mac", { ...VIEW, contact: "lost" });
  await new Promise((done) => setTimeout(done, 300));
  expect(document.querySelector("[data-settings-tabs]")).not.toBeNull();
  expect(bridge.requests("inf:settings-window:close")).toHaveLength(0);

  bridge.push("inf:devices:this-mac", { ...VIEW, contact: "lost", controlOff: true });
  await expect.poll(() => bridge.requests("inf:settings-window:close").length).toBe(1);
});
