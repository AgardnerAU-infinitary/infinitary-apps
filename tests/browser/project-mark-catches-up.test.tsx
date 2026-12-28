import type { ProjectMark, ProjectMarkChangeResult } from "@shared/projectMarks";
import type { TaskBoard } from "@shared/tasks";
import { beforeAll, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type FakeBridge, fakeBridge } from "./bridge";
import { afterNextFrame, held, shown } from "./devicesTab";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A project's mark is the project's, so every window shows the one mark kept
 * (https://github.com/infinitary-labs/infinitary-apps/issues/3160: marks let
 * a person tell "which project the card relates to"). Three readings once
 * showed an old one: Settings, when another window changed the mark while a
 * choice was on its way, or when a board built before a choice was saved came
 * after its answer; and a past card, once its task had closed.
 */

const CARD = { cardId: "closed-task-card", title: "Keep which field?" };

let bridge: FakeBridge;
let board: TaskBoard;
beforeAll(async () => {
  const home = subscribed(await seededHome(CARD));
  board = home["inf:tasks:board"] as TaskBoard;
  bridge = fakeBridge(home);
  await openSize();
  await openWindow(bridge);
});

/** Another window's change reaches this one: the board, once the project's mark is `mark`. */
function boardPushed(mark: ProjectMark): void {
  board = {
    ...board,
    seq: board.seq + 1,
    projects: board.projects.map((each) => (each.key === "CAP" ? { ...each, mark } : each)),
  };
  bridge.push("inf:tasks", board);
}

test("a past card's key keeps its project's mark once its task has closed", async () => {
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openPastCard(CARD.cardId);
  const card = page.getByRole("region", { name: CARD.title, exact: true });
  await expect.element(card).toBeVisible();
  await stageAtRest();
  const mark = () => card.element().querySelector<HTMLElement>("[data-project-mark]");
  await expect.poll(() => mark()?.textContent).toBe("😄CAP-839😄");
  expect(mark()?.querySelector("[data-project-color]")?.textContent).toBe("CAP");
});

test("a color chosen while another window changes the mark leaves Settings on the mark that was kept", async () => {
  const answer = held<ProjectMarkChangeResult>();
  bridge.answer("inf:projects:mark", () => answer.promise);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Projects", exact: true }));
  await userEvent.click(await shown('[data-project-line="repo-capmap"]'));
  const marks = await shown("[data-project-marks]");
  const chosen = () =>
    [...marks.querySelectorAll<HTMLInputElement>("input:checked")].map((each) => each.value);
  const heading = () =>
    document
      .querySelector("[data-project-heading-words] [data-project-color]")
      ?.getAttribute("data-project-color");
  const emoji = () => marks.querySelector("[data-project-emoji-glyph]")?.textContent;
  await expect.poll(chosen).toEqual(["teal", "both"]);

  const pill = marks.querySelector<HTMLInputElement>('input[value="purple"]');
  await userEvent.click(pill?.closest("label") as HTMLElement);
  await expect.poll(() => bridge.requests("inf:projects:mark").length).toBe(1);
  // The other window's emoji shows at once, beside the color still on its way.
  boardPushed({ color: "teal", emoji: "🚀", side: "left" });
  await expect.poll(emoji).toBe("🚀");
  expect(chosen()).toEqual(["purple", "left"]);

  // The home answers that it kept the choice, in the second board from here.
  const projectId = marks.dataset.projectMarks as string;
  answer.resolve({
    projectId,
    name: "capacity-map",
    was: { color: "teal", emoji: "🚀", side: "left" },
    mark: { color: "purple", emoji: "🚀", side: "left" },
    seq: board.seq + 2,
  });
  await afterNextFrame();
  expect(chosen()).toEqual(["purple", "left"]);
  // The first was built before the choice was saved: it brings its own change and undoes no choice.
  boardPushed({ color: "teal", emoji: "🌊", side: "left" });
  await expect.poll(emoji).toBe("🌊");
  expect(chosen()).toEqual(["purple", "left"]);
  boardPushed({ color: "purple", emoji: "🌊", side: "left" });
  await expect.poll(heading).toBe("purple");
  expect(chosen()).toEqual(["purple", "left"]);

  // A later change from the other window is drawn too: nothing chosen here lingers over it.
  boardPushed({ color: "green", emoji: "🚀", side: "right" });
  await expect.poll(chosen).toEqual(["green", "right"]);
});
