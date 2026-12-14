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

const seat = () => document.querySelector<HTMLElement>("[data-crew-target]");
const panel = () => seat()?.parentElement?.lastElementChild as HTMLElement;
/** The panel sits inside the window clear of the brackets round its crewmate. */
const aligned = () => {
  const p = panel().getBoundingClientRect();
  const t = seat()?.getBoundingClientRect() as DOMRect;
  const apart = p.right <= t.left || p.left >= t.right || p.bottom <= t.top || p.top >= t.bottom;
  return apart && p.left >= -0.5 && p.right <= window.innerWidth + 0.5;
};
const settled = async () => {
  let last = "";
  await expect
    .poll(async () => {
      await new Promise((done) => requestAnimationFrame(done));
      const now = panel().style.transform + seat()?.style.transform;
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
};

/**
 * The summary's cached layout is dropped by each cause on its own: the panel's
 * own size, the room's top bar and the window; the checks read where the
 * panel really stands against the brackets, the window and the bar.
 */
async function checkGeometryChanges() {
  await settled();
  expect(aligned(), "aligned before any change").toBe(true);
  // A panel too wide for the seat it had: the seat's size is the panel's own.
  panel().style.width = `${window.innerWidth - 40}px`;
  await expect.poll(aligned, { message: "re-seated for the panel's new size" }).toBe(true);
  panel().style.removeProperty("width");
  await settled();
  // A panel the rail gains where the summary stands: the room's own observer
  // hears it, the scene's size and box do not change.
  const rail = document.querySelector<HTMLElement>("[data-rail]");
  expect(rail, "the window's rail").not.toBeNull();
  const at = panel().getBoundingClientRect();
  const added = document.createElement("div");
  added.setAttribute("data-side-panel", "");
  added.style.cssText = `position:fixed;left:${at.left - 8}px;top:${at.top - 8}px;width:${at.width + 16}px;height:${at.height + 16}px`;
  rail?.append(added);
  await expect
    .poll(
      () => {
        const p = panel().getBoundingClientRect();
        const r = added.getBoundingClientRect();
        return p.right <= r.left || p.left >= r.right || p.bottom <= r.top || p.top >= r.bottom;
      },
      { message: "re-seated clear of the rail's new panel" },
    )
    .toBe(true);
  added.remove();
  await settled();
  // A rail panel that glides in over the seat while the pointer rests and the
  // summary stays open: the summary keeps clear of it at an intermediate width,
  // long before the page is read anew by the one-second fallback.
  const gliding = document.createElement("div");
  gliding.setAttribute("data-side-panel", "");
  const full = at.width + 16;
  gliding.style.cssText = `position:fixed;left:${at.left - 8}px;top:${at.top - 8}px;width:0;height:${at.height + 16}px !important;min-height:${at.height + 16}px;transition:width 400ms linear`;
  rail?.append(gliding);
  const started = performance.now();
  await new Promise((done) => requestAnimationFrame(done));
  gliding.style.width = `${full}px`;
  const seen = await new Promise<{ width: number; clear: boolean; after: number } | null>(
    (resolve) => {
      const look = () => {
        const g = gliding.getBoundingClientRect();
        if (g.width > full * 0.3 && g.width < full * 0.6) {
          const p = panel().getBoundingClientRect();
          const clear =
            p.right <= g.left || p.left >= g.right || p.bottom <= g.top || p.top >= g.bottom;
          resolve({ width: g.width, clear, after: performance.now() - started });
        } else if (performance.now() - started > 700) resolve(null);
        else requestAnimationFrame(look);
      };
      look();
    },
  );
  expect(seen, "the rail panel passed an intermediate width").not.toBeNull();
  expect(
    seen?.clear,
    `the summary is clear of the rail panel at ${seen?.width}px of ${full}px`,
  ).toBe(true);
  gliding.remove();
  await settled();
  // A top bar that grows over the seat: the room moves, nothing else does.
  const bar = document.querySelector<HTMLElement>("[data-topbar]");
  const before = panel().getBoundingClientRect();
  if (bar) bar.style.height = `${before.top + 30}px`;
  await expect
    .poll(
      () => panel().getBoundingClientRect().top >= (bar?.getBoundingClientRect().bottom ?? 0) - 0.5,
      {
        message: "re-seated below the grown top bar",
      },
    )
    .toBe(true);
  bar?.style.removeProperty("height");
  await settled();
  // A narrower window.
  await page.viewport(900, 640);
  await expect.poll(aligned, { message: "re-seated in the narrower window" }).toBe(true);
  await openSize();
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
      await checkGeometryChanges();
    }
    (document.activeElement as HTMLElement | null)?.blur();
    await expect.poll(summary).toBeNull();
  }
}, 120_000);
