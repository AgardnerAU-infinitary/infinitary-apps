import { expect, it } from "vitest";
import { oneEmoji, projectMarkSchema } from "./projectMarks";

/**
 * A project's mark (docs/project-marks.md), from the ask in
 * https://github.com/infinitary-labs/infinitary-apps/issues/3160: a person
 * sets a color or an emoji on a project.
 */
it("takes one emoji however it is built, and nothing else", () => {
  // A plain one, a flag, a skin tone, a joined family and a keycap are one emoji each.
  for (const emoji of ["🚢", "🇦🇺", "👍🏽", "👩‍👩‍👧", "1️⃣"]) expect(oneEmoji(emoji)).toBe(emoji);
  expect(oneEmoji(" 📖 ")).toBe("📖");
  // A heart typed in its text form is kept in its emoji form.
  expect(oneEmoji("\u2764")).toBe("\u2764\uFE0F");
  for (const text of ["", "ship", "1", "🚢🚢", "🚢 TES"]) expect(oneEmoji(text)).toBeNull();
});

it("reads a color or a side a newer version added as none, and keeps the rest of the mark", () => {
  expect(projectMarkSchema.parse({ color: "silver", emoji: "🚢", side: "above" })).toEqual({
    emoji: "🚢",
  });
});
