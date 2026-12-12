import { expect, test } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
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

/** What the window's store holds of this Mac while it controls another. */
const viewOf = () => {
  const mac = useShellStore.getState().thisMac;
  return mac?.role === "view" ? mac : undefined;
};

test("the Settings window closes when this Mac's control of the shown first mate goes off, and not before", async () => {
  document.documentElement.setAttribute("data-settings-window", "");
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:settings-window:state", { open: true });
  bridge.answer("inf:settings-window:close", { ok: true });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => document.querySelector("[data-settings-tabs]") !== null).toBe(true);
  // The window reads this Mac's state once it is subscribed, so the push is repeated until the
  // store holds it rather than sent before its listener exists.
  await expect
    .poll(() => {
      bridge.push("inf:devices:this-mac", VIEW);
      return viewOf()?.contact;
    })
    .toBe("in-reach");
  expect(bridge.requests("inf:settings-window:close")).toHaveLength(0);

  // Losing contact alone is a dropped link, not a revoked control: the window stays.
  bridge.push("inf:devices:this-mac", { ...VIEW, contact: "lost" });
  // The store has taken the lost-contact state, and the window had every chance to react to it.
  await expect.poll(() => viewOf()?.contact).toBe("lost");
  expect(viewOf()?.controlOff).toBeFalsy();
  // Two frames: the render and its effects have run on the state the store now holds.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  expect(document.querySelector("[data-settings-tabs]")).not.toBeNull();
  expect(bridge.requests("inf:settings-window:close")).toHaveLength(0);

  bridge.push("inf:devices:this-mac", { ...VIEW, contact: "lost", controlOff: true });
  await expect.poll(() => bridge.requests("inf:settings-window:close").length).toBe(1);
});
