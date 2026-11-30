import { expect, it } from "vitest";
import { cardIdFromEmitResult } from "../scripts/dispatch-corpus/cards.ts";

// emit_card's answer may carry label-fit facts after the card's id
// (src/core/pi/cardFigureFit.ts); replay and corpus export still read the id.
it("reads the card id with and without label-fit facts, and from a title with brackets", () => {
  const facts =
    "\n\nLabel fit: SVG text does not wrap. Estimated with the default typeface's widths (Space Grotesk), not the font the label draws in: 1 of 1 flagged label runs past its box: \"Loosen the roots (if root-bound)\" ends an estimated 70 units past its box's right edge (360). Shorten the label, widen the box, then revise the card.";
  expect(cardIdFromEmitResult("Card shown: Repotting steps (card-fm-1-abc)")).toBe("card-fm-1-abc");
  expect(cardIdFromEmitResult(`Card shown: Repotting steps (card-fm-1-abc)${facts}`)).toBe(
    "card-fm-1-abc",
  );
  expect(cardIdFromEmitResult(`Card shown: Steps (new) (card-fm-2-xyz)${facts}`)).toBe(
    "card-fm-2-xyz",
  );
  expect(cardIdFromEmitResult("Card refused: no")).toBeNull();
});

const FACTS =
  '\n\nLabel fit: SVG text does not wrap. "A (b)" ends an estimated 4 units past its box\'s right edge (170). Shorten the label, widen the box, or draw the box as HTML, whose words wrap and whose height grows, then revise the card.';

it("reads a card whose title holds the label-fit words, from the id and not from the title", () => {
  // A title may hold a blank line, though the tool's receipt reader never matched across it.
  expect(
    cardIdFromEmitResult("Card shown: Plan (draft) Label fit: next steps (card-fm-1-abc)"),
  ).toBe("card-fm-1-abc");
  expect(
    cardIdFromEmitResult("Card shown: Plan (draft)\n\nLabel fit: next steps (card-fm-1-abc)"),
  ).toBeNull();
  expect(
    cardIdFromEmitResult(
      `Card shown: Plan (draft)\n\nLabel fit: next steps (card-fm-1-abc)${FACTS}`,
    ),
  ).toBeNull();
  expect(
    cardIdFromEmitResult(`Card shown: Plan (draft) Label fit: next (card-fm-1-abc)${FACTS}`),
  ).toBe("card-fm-1-abc");
});
