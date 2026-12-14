import type { DeviceView } from "@shared/devices";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { crewPlaneCounts } from "./crew";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

const CREW = 6;
const PEER: DeviceView = {
  id: "mini",
  kind: "mac",
  name: "Mac mini",
  pairedAt: 1_700_000_000_000,
  onThisMac: false,
  inReach: true,
  seenAt: 1_700_000_100_000,
  tasks: 0,
  runs: [],
};

/**
 * INA-167 keeps the scene's looks while it stops reading layout on every
 * paint: an open summary clears its crewmate's name, so when the name changes
 * kind under a mark that does not move, the summary has to be seated again
 * (`summaryPlacedKey`, crew/hover.ts). Six idle crew with a model each, beside
 * one paired computer in reach, name themselves in text; with the captain's
 * "show model names" setting off the same buttons are 24 px glyph targets.
 * Reduced motion holds every mark still, so only the name changes.
 * Completion: the summary's seat before and after, and its clearance of the
 * name's box as drawn.
 */

const summary = () => document.querySelector<HTMLElement>("[data-crew-summary]");
const names = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button[data-crew-model-name]")].filter(
    (b) => !b.hidden,
  );
const clear = (a: DOMRect, b: DOMRect) =>
  a.right <= b.left + 0.5 ||
  a.left >= b.right - 0.5 ||
  a.bottom <= b.top + 0.5 ||
  a.top >= b.bottom - 0.5;

test("an open summary is seated again, clear of the name, when its crewmate's name changes kind under a mark that stays still", async () => {
  await commands.emulateReducedMotion("reduce");
  const bridge = fakeBridge(subscribed(await seededHome({ crew: CREW })));
  bridge.answer("inf:devices:list", () => [PEER]);
  await openSize();
  await openWindow(bridge);
  await expect
    .poll(async () => (await crewPlaneCounts()).reduce((sum, n) => sum + n, 0), {
      timeout: 30_000,
    })
    .toBe(CREW);
  await expect
    .poll(() => names().filter((b) => !b.classList.contains("fm-computer-crew-target")).length, {
      timeout: 30_000,
    })
    .toBe(CREW);
  const target = names()[0] as HTMLButtonElement;
  target.focus({ preventScroll: true });
  await expect.poll(summary, { message: "the summary opens" }).not.toBeNull();
  await new Promise((done) => setTimeout(done, 500));
  const before = (summary() as HTMLElement).getBoundingClientRect();
  expect(clear(before, target.getBoundingClientRect()), "clear of the text name").toBe(true);
  const textWidth = target.getBoundingClientRect().width;

  useShellStore.setState({ showCrewModelNames: false });
  await expect
    .poll(() => target.classList.contains("fm-computer-crew-target"), {
      message: "the name becomes a glyph target",
    })
    .toBe(true);
  expect(target.getBoundingClientRect().width).toBeLessThan(textWidth / 2);
  await expect
    .poll(
      () => {
        const now = (summary() as HTMLElement).getBoundingClientRect();
        return Math.abs(now.left - before.left) + Math.abs(now.top - before.top);
      },
      { message: "the summary is seated again for the smaller name" },
    )
    .toBeGreaterThan(1);
  const after = (summary() as HTMLElement).getBoundingClientRect();
  expect(clear(after, target.getBoundingClientRect()), "clear of the glyph target").toBe(true);
  useShellStore.setState({ showCrewModelNames: true });
}, 120_000);
