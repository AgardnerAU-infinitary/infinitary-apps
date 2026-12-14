import type { DeviceView } from "@shared/devices";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { crewPlaneCounts, nearCrew } from "./crew";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INA-167's pace-and-batch part: an open summary follows its crewmate, and a
 * crewmate that keeps moving must not make the page measure the scene or its
 * name on every paint. Data and setup are crew-galaxy-hover.test.tsx's (96
 * idle crew on this computer, one a program part, one paired computer), left
 * in motion: a named crewmate, and then the program's mark, hold the summary
 * open by keyboard focus while the stage's clock eases to a stop under the
 * inspected crewmate, so the anchor keeps moving for the first paints.
 * Completion: the summary's seat moves with the crewmate and the reads the
 * ring made stay a fraction of its paints.
 */

const CREW = 96;
const PAINTS = 40;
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

let paints = 0;
const setTransform = CanvasRenderingContext2D.prototype.setTransform;
CanvasRenderingContext2D.prototype.setTransform = function (
  this: CanvasRenderingContext2D,
  ...args: unknown[]
) {
  if ((this.canvas as HTMLCanvasElement).dataset.crewLayer === "near") paints++;
  return Reflect.apply(setTransform, this, args);
} as typeof setTransform;

const glyphTarget = () =>
  document.querySelector<HTMLButtonElement>(".fm-computer-crew-target[data-crew-model-name]");
const programMark = () => document.querySelector<HTMLButtonElement>("button[data-crew-mark]");
const summary = () => document.querySelector<HTMLElement>("[data-crew-summary]");

/** Layout reads of the crewmates' name buttons and program marks, which the summary's label clearance reads, while `PAINTS` paints pass, and the seats the summary took. */
async function readsWhileOpen() {
  let reads = 0;
  const box = Element.prototype.getBoundingClientRect;
  const rects = Element.prototype.getClientRects;
  // The app's focus recovery also measures these buttons; only the crew scene's own reads are graded.
  const fromCrewOrbit = () => (new Error().stack ?? "").includes("/crew/CrewOrbit");
  const watched = (el: Element) =>
    el.hasAttribute("data-crew-model-name") || el.hasAttribute("data-crew-mark");
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (watched(this) && fromCrewOrbit()) reads++;
    return box.call(this);
  };
  Element.prototype.getClientRects = function (this: Element) {
    if (watched(this) && fromCrewOrbit()) reads++;
    return rects.call(this);
  };
  const seats = new Set<string>();
  const from = paints;
  try {
    while (paints - from < PAINTS) {
      await new Promise((done) => requestAnimationFrame(done));
      seats.add(document.querySelector<HTMLElement>("[data-crew-target]")?.style.transform ?? "");
    }
  } finally {
    Element.prototype.getBoundingClientRect = box;
    Element.prototype.getClientRects = rects;
  }
  return { reads, paints: paints - from, seats: seats.size };
}

test("an open summary on a moving named crewmate or program mark measures the scene and its name a fraction of the paints", async () => {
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
    .poll(() => nearCrew().getAttribute("data-large-fleet"), { timeout: 30_000 })
    .toBe("home");
  await expect.poll(() => glyphTarget() !== null && programMark() !== null).toBe(true);

  for (const [what, focus] of [
    ["a named crewmate", () => glyphTarget()],
    ["a program mark", () => programMark()],
  ] as const) {
    focus()?.focus({ preventScroll: true });
    await expect.poll(summary, { message: `${what}'s summary opens` }).not.toBeNull();
    const open = await readsWhileOpen();
    console.info(`${what}: ${open.reads} reads over ${open.paints} paints, ${open.seats} seats`);
    expect(open.seats, `${what}'s summary seats while it moves`).toBeGreaterThan(1);
    expect(open.reads, `layout reads under ${what}'s summary`).toBeLessThanOrEqual(open.paints / 5);
    if (what === "a program mark") {
      // The cached layout is dropped by a resize: the summary re-seats at once.
      const seat = () => document.querySelector<HTMLElement>("[data-crew-target]")?.style.transform;
      await expect
        .poll(async () => {
          const first = seat();
          await new Promise((done) => requestAnimationFrame(done));
          return seat() === first;
        })
        .toBe(true);
      const settled = seat();
      await page.viewport(900, 640);
      await expect.poll(seat, { message: "the summary re-seats after a resize" }).not.toBe(settled);
      await openSize();
    }
    (document.activeElement as HTMLElement | null)?.blur();
    await expect.poll(summary).toBeNull();
  }
}, 120_000);
