import { afterEach, expect, test, vi } from "vitest";
import { dialogs, holdFaces, mountWindow, TITLE } from "./sentDiagramWindow";

/**
 * Intent: the viewer design, "The card leaving the stage closes its viewer with
 * it": through the real window, a diagram request waiting for its typefaces
 * opens nothing once the card was revised under the same id, even when the
 * revisions came back to the text it had at the press.
 */
afterEach(() => vi.restoreAllMocks());

test("a diagram waiting for its typefaces opens nothing after the card was revised and revised back", async () => {
  const { pressDiagram, bridge } = await mountWindow();
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const card = useShellStore.getState().cards.find((each) => each.title === TITLE);
  if (!card) throw new Error("The window shows no such card");
  const faces = holdFaces();
  await pressDiagram();
  await expect.poll(faces.count).toBeGreaterThan(0);
  bridge.push("inf:cards", [{ ...card, body: "<p>Another revision</p>" }]);
  await expect
    .poll(() => useShellStore.getState().cards.find((c) => c.id === card.id)?.body)
    .toBe("<p>Another revision</p>");
  bridge.push("inf:cards", [card]);
  await expect
    .poll(() => useShellStore.getState().cards.find((c) => c.id === card.id)?.body)
    .toBe(card.body);
  faces.release();
  await faces.settled();
  expect(dialogs()).toHaveLength(0);
});
