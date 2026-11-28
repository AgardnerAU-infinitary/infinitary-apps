import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { BROWSER_TASK, dialogs, holdFaces, mountWindow, TITLE } from "./sentDiagramWindow";
import { inCardBody, SHOWN_ENTRY } from "./stack";

/**
 * Intent: the viewer design, "The card leaving the stage closes its viewer with it", and the
 * captain's choice to test a replaced docked card: through the real window, a diagram pressed in the
 * card docked beside a task's browser opens nothing once another card of that task, with the same
 * body, took its place in the column.
 */
afterEach(() => vi.restoreAllMocks());

const REPLACEMENT_TITLE = "Which login screen, once more?";
const frameTitled = (title: string) =>
  document.querySelector<HTMLIFrameElement>(
    `${SHOWN_ENTRY} iframe[title=${JSON.stringify(`${title} body`)}]`,
  );

test("a diagram waiting for its typefaces in a docked card opens nothing once another card with the same body took its place", async () => {
  const { bridge } = await mountWindow(false, true);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const card = useShellStore.getState().cards.find((each) => each.title === TITLE);
  if (!card) throw new Error("The window shows no such card");
  useShellStore.getState().openBrowserView(BROWSER_TASK, { cardId: card.id });
  await expect.poll(() => frameTitled(TITLE)?.hasAttribute("data-frame-drawn")).toBe(true);
  const frame = frameTitled(TITLE) as HTMLIFrameElement;
  const faces = holdFaces();
  frame.focus();
  await inCardBody(TITLE, () => document.querySelector<SVGElement>("figure svg")?.focus());
  await userEvent.keyboard("{Enter}");
  await expect.poll(faces.count).toBeGreaterThan(0);
  // A newer card the task raises while its view is shown docks in the same column, over the same frame.
  const { attachment: _door, actions: _actions, ...words } = card;
  bridge.push("inf:cards", [
    card,
    {
      ...words,
      id: "replacement-card",
      title: REPLACEMENT_TITLE,
      author: "crewmate",
      taskId: BROWSER_TASK,
      createdAt: card.createdAt + 1000,
      actions: [],
    },
  ]);
  await expect.poll(() => frameTitled(REPLACEMENT_TITLE)).not.toBeNull();
  // The column draws the new card in a frame of its own: the pressed one is gone.
  expect(frame.isConnected).toBe(false);
  faces.release();
  await faces.settled();
  expect(dialogs()).toHaveLength(0);
});
