import { afterEach, expect, test, vi } from "vitest";
import { dialogs, holdFaces, mountWindow } from "./sentDiagramWindow";

/**
 * Intent: the viewer design, "The card leaving the stage closes its viewer with
 * it": through the real window, a diagram request waiting for its typefaces
 * opens nothing once another card's document replaced the one pressed in the
 * same frame, as a docked card replaced under an unchanged stage entry does.
 */
afterEach(() => vi.restoreAllMocks());

test("a diagram waiting for its typefaces opens nothing once its frame shows another document", async () => {
  const { pressDiagram, frame } = await mountWindow();
  const faces = holdFaces();
  await pressDiagram();
  await expect.poll(faces.count).toBeGreaterThan(0);
  frame.srcdoc = "<p>Another card</p>";
  faces.release();
  await faces.settled();
  expect(dialogs()).toHaveLength(0);
});
