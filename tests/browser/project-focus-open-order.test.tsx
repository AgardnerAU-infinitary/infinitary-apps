import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

// Issue #889 orders the project row by what is waiting or working, so a board push can now move a
// project while the row is open. The open row keeps the order it opened in: the pills must not be
// reordered under the pointer or the keys.

const PROJECTS = [
  { repoId: "repo-inf", name: "infinitary", key: "INF" },
  { repoId: "repo-web", name: "website", key: "WEB" },
  { repoId: "repo-lab", name: "quota-lab", key: "LAB" },
];

/** One finished crewmate, so infinitary alone has something under Working. */
const WORK = [{ id: "inf-1", title: "Fix the Linux window buttons", repoId: "repo-inf" }];

function part(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`The window drew no ${selector}`);
  return page.elementLocator(element);
}

const rowKeys = () =>
  [...document.querySelectorAll("[data-project-focus-row] [data-project-focus-option]")].map(
    (pill) => pill.getAttribute("data-project-focus-option"),
  );

const focused = () => document.activeElement?.getAttribute("data-project-focus-option");

test("an open row keeps its order and the keys' place as a project gets work, and the next open shows the new order", async () => {
  const home = subscribed(await seededHome({ projects: PROJECTS, work: WORK, waitsOn: [] }));
  const read = home["inf:tasks:board"];
  if (!read || typeof read === "function") throw new Error("The seeded home read no board");
  // The seed adds projects by the wall clock, so their board order and which quiet one is newer
  // are both chance.
  const keys = PROJECTS.map((project) => project.key);
  const board = {
    ...read,
    projects: [...read.projects]
      .sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key))
      .map((project) => ({ ...project, lastActivityAt: project.key === "WEB" ? 2 : 1 })),
  };
  const bridge = fakeBridge({ ...home, "inf:tasks:board": board });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);
  bridge.push("inf:tasks", board);

  await userEvent.click(part("[data-project-focus-pill]"));
  await expect.poll(rowKeys).toEqual(["all", "INF", "WEB", "LAB"]);
  part('[data-project-focus-option="WEB"]').element().focus();

  const lab = board.projects.find((project) => project.key === "LAB");
  const [row] = board.tasks;
  if (!lab || !row) throw new Error("The seeded home has no quota-lab or no task");
  bridge.push("inf:tasks", {
    ...board,
    seq: board.seq + 1,
    tasks: [...board.tasks, { ...row, id: "lab-1", key: "LAB-1", projectId: lab.id }],
  });
  await expect
    .poll(() => part('[data-project-focus-option="LAB"]').element().getAttribute("data-pf-quiet"))
    .toBeNull();
  expect(rowKeys()).toEqual(["all", "INF", "WEB", "LAB"]);
  expect(focused()).toBe("WEB");
  await userEvent.keyboard("{ArrowRight}");
  expect(focused()).toBe("LAB");

  await userEvent.keyboard("{Escape}");
  await expect
    .poll(() => document.querySelector("[data-project-focus]")?.getAttribute("data-project-focus"))
    .toBe("closed");
  await userEvent.click(part("[data-project-focus-pill]"));
  await expect.poll(rowKeys).toEqual(["all", "INF", "LAB", "WEB"]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
