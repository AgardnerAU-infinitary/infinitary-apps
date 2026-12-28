import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import type { ProjectView } from "@shared/tasks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { speak } from "./languageSweep";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

/**
 * The ask in https://github.com/infinitary-labs/infinitary-apps/issues/3175,
 * for a person whose only project is inactive (docs/project-focus.md,
 * "Inactive projects"): the desktop still shows where to restore it, a
 * refused Restore says why in the window's own language, and the phone's
 * Filter and Group crew animation offer no choice the person does not have.
 * A Restore that succeeds is tests/e2e/project-inactive.spec.ts's.
 */

const QUIZ: ProjectView = {
  id: "project-quiz",
  key: "QUI",
  name: "quiz-night",
  repo: {
    id: "repo-quiz",
    name: "quiz-night",
    delivery: "local-only",
    autonomy: false,
    kind: "project",
  },
  archived: false,
  counts: { needsYou: 0, waitingOnYou: 0, open: 0, active: 0, doneRecent: 0 },
};
const THESIS: ProjectView = {
  ...QUIZ,
  id: "project-thesis",
  key: "THN",
  name: "thesis-notes",
  inactive: true,
};
/** The project with no repository, which has a pill only while it has a task. */
const SCRATCH: ProjectView = {
  ...QUIZ,
  id: "project-scratch",
  key: "TASK",
  name: "Scratch",
  repo: null,
  inactive: true,
};

const drawn = (selector: string) => document.querySelector<HTMLElement>(selector);
const press = (selector: string) => {
  const element = drawn(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return userEvent.click(page.elementLocator(element));
};
const alertWords = () => drawn("[data-project-focus-refusal]")?.textContent ?? null;

test("one inactive project alone shows its Restore in the desktop's row, a refused Restore says why in the window's language, and nothing else gains a choice", {
  timeout: 60_000,
}, async () => {
  // A window in a browser draws the desktop when wide and the phone when narrow.
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const home = subscribed(freshHome());
  const bridge = fakeBridge(home);
  const board = home["inf:tasks:board"];
  if (!board || typeof board === "function") throw new Error("The fresh home read no board");
  let seq = board.seq;
  const show = (projects: ProjectView[]) => {
    seq += 1;
    bridge.push("inf:tasks", { ...board, seq, projects, tasks: [] });
  };
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);

  const { windowCommandRefusal } = await import("../../src/renderer/src/app/shellCommands");

  // Section: with nothing to choose, the pill still opens the row to the one project to restore.
  show([THESIS]);
  await expect.poll(() => drawn("[data-project-focus-pill]")).not.toBeNull();
  expect(windowCommandRefusal("project-focus.open")).toBeNull();
  await press("[data-project-focus-pill]");
  await expect.poll(() => drawn("[data-project-focus=open]")).not.toBeNull();
  await press("[data-project-focus-inactive]");
  const restore = `[data-project-restore="${THESIS.id}"]`;
  await expect.poll(() => document.activeElement).toBe(drawn(restore));
  // No focus can hold on the only project, so its name is not a press.
  expect(drawn("[data-project-focus-inactive-list]")?.querySelectorAll("button")).toHaveLength(1);
  expect(drawn("[data-project-focus-inactive-list]")?.textContent).toContain("thesis-notes");

  // Section: a reason from the first mate's computer is shown as it was given.
  bridge.answer("inf:projects:inactive", () => {
    throw new Error(
      "Error invoking remote method 'inf:projects:inactive': Error: That project is not here. It may have been removed.",
    );
  });
  await userEvent.keyboard("{Enter}");
  await expect.poll(alertWords).toBe("That project is not here. It may have been removed.");

  // Section: a failure with no reason is worded in the language the window speaks now.
  speak("es");
  // The window is drawn again in the new language, with the row open and its list folded.
  const group = () => drawn("[data-project-focus-inactive]")?.textContent;
  await expect.poll(group).toBe("Inactivos (1)");
  bridge.answer("inf:projects:inactive", () => {
    throw new Error("Error invoking remote method 'inf:projects:inactive': Error");
  });
  await press("[data-project-focus-inactive]");
  await expect.poll(() => document.activeElement).toBe(drawn(restore));
  await userEvent.keyboard("{Enter}");
  await expect.poll(alertWords).toBe("No se pudo mover este proyecto. Inténtalo de nuevo.");
  speak("en");
  await expect.poll(group).toBe("Inactive (1)");

  // Section: Appearance offers Group crew animation for two projects, never for one or for an inactive Scratch.
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Appearance", exact: true }));
  await expect.poll(() => drawn('[name="crew-labels"]')).not.toBeNull();
  const grouping = () => drawn('[name="crew-grouping"]');
  show([QUIZ, THESIS]);
  await expect.poll(grouping).not.toBeNull();
  show([QUIZ, SCRATCH]);
  await expect.poll(grouping).toBeNull();
  show([QUIZ, THESIS]);
  await expect.poll(grouping).not.toBeNull();
  show([THESIS]);
  await expect.poll(grouping).toBeNull();

  // Section: the phone's Filter keeps to the same rule, and lists an inactive project among the others.
  await userEvent.keyboard("{Escape}");
  await page.viewport(393, 852);
  await expect.poll(() => drawn("[data-phone-tab]")).not.toBeNull();
  const filter = () => drawn("[data-phone-filter]");
  expect(filter()).toBeNull();
  expect(windowCommandRefusal("project-focus.open")).toBe(m.refuseThereIsOnlyOneProject());
  show([QUIZ, THESIS]);
  await expect.poll(filter).not.toBeNull();
  await press("[data-phone-filter]");
  await expect
    .poll(() =>
      [...document.querySelectorAll("[data-phone-project]")].map((row) =>
        row.getAttribute("data-phone-project"),
      ),
    )
    .toEqual(["all", QUIZ.id, THESIS.id]);
  show([QUIZ, SCRATCH]);
  await expect.poll(filter).toBeNull();
});
