import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { BROWSER_TASK, dialogs, holdFaces, mountWindow, TITLE } from "./sentDiagramWindow";
import { inCardBody, SHOWN_ENTRY } from "./stack";

/**
 * Intent: the viewer design, "The card leaving the stage closes its viewer with
 * it", and the captain's choice to test a replaced docked card: through the real
 * window, a diagram pressed in the card docked beside a task's browser opens
 * nothing once that docked card was revised and revised back, though the browser
 * entry and its frame never changed.
 */
afterEach(() => vi.restoreAllMocks());

const dockedFrame = () =>
  document.querySelector<HTMLIFrameElement>(
    `${SHOWN_ENTRY} iframe[title=${JSON.stringify(`${TITLE} body`)}]`,
  );

test("a diagram waiting for its typefaces in a docked card opens nothing after the card was revised and revised back", async () => {
  const { bridge } = await mountWindow(false, true);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const card = useShellStore.getState().cards.find((each) => each.title === TITLE);
  if (!card) throw new Error("The window shows no such card");
  useShellStore.getState().openBrowserView(BROWSER_TASK, { cardId: card.id });
  await expect.poll(() => dockedFrame()?.hasAttribute("data-frame-drawn")).toBe(true);
  const frame = dockedFrame() as HTMLIFrameElement;
  const faces = holdFaces();
  frame.focus();
  await inCardBody(TITLE, () => document.querySelector<SVGElement>("figure svg")?.focus());
  await userEvent.keyboard("{Enter}");
  await expect.poll(faces.count).toBeGreaterThan(0);
  const bodyOf = () => useShellStore.getState().cards.find((each) => each.id === card.id)?.body;
  bridge.push("inf:cards", [{ ...card, body: "<p>Another card's body</p>" }]);
  await expect.poll(bodyOf).toBe("<p>Another card's body</p>");
  bridge.push("inf:cards", [card]);
  await expect.poll(bodyOf).toBe(card.body);
  faces.release();
  await faces.settled();
  expect(dockedFrame()?.isConnected).toBe(true);
  expect(dialogs()).toHaveLength(0);
});
