import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { BROWSER_TASK, dialogs, isDrawing, mountWindow, TITLE } from "./sentDiagramWindow";
import { inCardBody, SHOWN_ENTRY } from "./stack";

/**
 * Intent: the captain's choice to return focus only to the original card and document: through the
 * real window, a viewer opened from the card docked beside a task's browser stays open when the
 * card's document is rebuilt in the same frame (here by the window's color theme), and closing it
 * hands focus to no frame.
 */
afterEach(() => vi.restoreAllMocks());

const dockedFrame = () =>
  document.querySelector<HTMLIFrameElement>(
    `${SHOWN_ENTRY} iframe[title=${JSON.stringify(`${TITLE} body`)}]`,
  );

test("a viewer opened from a docked card closes without returning focus once the frame holds another document", async () => {
  await mountWindow(false, true);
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
  const before = frame.srcdoc;
  useShellStore.setState({ theme: "light" });
  await expect.poll(() => dockedFrame()?.srcdoc).not.toBe(before);
  expect(dockedFrame()).toBe(frame);
  expect(dialogs()).toHaveLength(1);
  dialogs()[0]?.focus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => dialogs()).toHaveLength(0);
  expect(document.activeElement).not.toBe(frame);
});
