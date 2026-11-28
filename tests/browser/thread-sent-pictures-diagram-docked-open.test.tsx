import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { BROWSER_TASK, dialogs, isDrawing, mountWindow, TITLE } from "./sentDiagramWindow";
import { inCardBody, SHOWN_ENTRY } from "./stack";

/**
 * Intent: the captain's choice to keep a viewer open when its card is replaced and to return focus
 * only to the original card: through the real window, a diagram viewer opened from the card
 * docked beside a task's browser stays open while that card is revised, and closing it hands
 * focus to no frame of the card that now occupies the place.
 */
afterEach(() => vi.restoreAllMocks());

const dockedFrame = () =>
  document.querySelector<HTMLIFrameElement>(
    `${SHOWN_ENTRY} iframe[title=${JSON.stringify(`${TITLE} body`)}]`,
  );

test("a viewer opened from a docked card stays open when the card is revised and closes without returning focus to the new card", async () => {
  const { bridge } = await mountWindow(false, true);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const card = useShellStore.getState().cards.find((each) => each.title === TITLE);
  if (!card) throw new Error("The window shows no such card");
  useShellStore.getState().openBrowserView(BROWSER_TASK, { cardId: card.id });
  await expect.poll(() => dockedFrame()?.hasAttribute("data-frame-drawn")).toBe(true);
  const frame = dockedFrame() as HTMLIFrameElement;
  frame.focus();
  await inCardBody(TITLE, () => document.querySelector<SVGElement>("figure svg")?.focus());
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => isDrawing(dialogs()[0])).toBe(true);
  const bodyOf = () => useShellStore.getState().cards.find((each) => each.id === card.id)?.body;
  bridge.push("inf:cards", [{ ...card, body: `${card.body}<p>Revised</p>` }]);
  await expect.poll(bodyOf).toContain("Revised");
  expect(dialogs()).toHaveLength(1);
  dialogs()[0]?.focus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => dialogs()).toHaveLength(0);
  expect(document.activeElement).not.toBe(dockedFrame());
});
