import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openWindow } from "./window";

function part(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return page.elementLocator(element);
}

// Issue #889 lists projects with waiting tasks first, so a crowded row holds wide counted pills
// with waiting projects still behind +N, and the focused project keeps its pill: neither a wide one
// nor the badge +N then draws may push +N or Fold under the bar's buttons.
test("a narrow row keeps a wide focused pill, +N and Fold inside the bar's room", async () => {
  const long = "harbour-authority-tide-table-archive";
  const names = [..."abcdefghijkl"].map((letter) => `site-${letter}`);
  const projects = [...names, long].map((name, at) => ({
    repoId: `repo-${String(at).padStart(2, "0")}`,
    name,
    key: `P${String.fromCharCode(65 + at)}`,
  }));
  // Every short project waits on the captain; the long one is quiet, so it starts behind +N.
  const work = names.map((name, at) => ({
    id: `${name}-1`,
    title: "Refresh the landing page",
    repoId: projects[at]?.repoId ?? "",
  }));
  const home = subscribed(
    await seededHome({ projects, work, waitsOn: work.map((task) => task.id) }),
  );
  const board = home["inf:tasks:board"];
  if (!board || typeof board === "function") throw new Error("The seeded home read no board");
  const bridge = fakeBridge(home);
  await page.viewport(990, 640);
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  bridge.push("inf:tasks", board);

  await userEvent.click(part("[data-project-focus-pill]"));
  await userEvent.click(part("[data-project-focus-more]"));
  await userEvent.click(page.getByRole("menuitemradio", { name: new RegExp(long) }));
  await expect
    .poll(() => document.querySelector("[data-project-focus]")?.getAttribute("data-project-focus"))
    .toBe("closed");
  await userEvent.click(part("[data-project-focus-pill]"));
  await expect
    .poll(() => document.querySelector("[data-project-focus]")?.getAttribute("data-project-focus"))
    .toBe("open");
  // The pills glide out of the folded pill, so their boxes read inside the room until they land.
  const row = part("[data-project-focus]").element();
  await Promise.all(row.getAnimations({ subtree: true }).map((animation) => animation.finished));

  const edge = (selector: string) => part(selector).element().getBoundingClientRect();
  const end = edge("[data-topbar-actions]").left;
  await expect
    .element(part("[data-project-focus-row] [aria-checked='true']"))
    .toHaveTextContent(long);
  await expect.element(part('[data-project-focus-more] [data-pf-count="waiting"]')).toBeVisible();
  expect(edge("[data-project-focus-fold]").right).toBeLessThanOrEqual(end);
  expect(edge("[data-project-focus-more]").right).toBeLessThanOrEqual(end);
  expect(edge("[data-project-focus-row] [aria-checked='true']").right).toBeLessThanOrEqual(end);
  expect(edge('[data-project-focus-option="all"]').left).toBeGreaterThanOrEqual(
    edge("[data-topbar-start]").right,
  );
});
