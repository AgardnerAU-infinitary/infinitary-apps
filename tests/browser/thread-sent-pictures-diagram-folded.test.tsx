import { afterEach, expect, test, vi } from "vitest";
import { dialogs, holdFaces, mountWindow } from "./sentDiagramWindow";

/**
 * Intent: the viewer design, "The card leaving the stage closes its viewer with
 * it": through the real window, a diagram request still waiting for its
 * typefaces opens nothing once the frame that was pressed has gone, as a
 * folded or replaced docked card takes its frame away without the entry changing.
 */
afterEach(() => vi.restoreAllMocks());

test("a diagram waiting for its typefaces opens nothing once its frame is gone", async () => {
  const { pressDiagram, frame } = await mountWindow();
  const faces = holdFaces();
  await pressDiagram();
  await expect.poll(faces.count).toBeGreaterThan(0);
  frame.remove();
  faces.release();
  await faces.settled();
  expect(dialogs()).toHaveLength(0);
});
