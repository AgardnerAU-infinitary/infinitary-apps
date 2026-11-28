import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";

/**
 * The label-fit cards: a spilling pair at two distances, one label in the
 * margin band and one well inside its box, sent by a crewmate and by the first
 * mate through the app's real emit_card tool, so the receipt and the stored
 * body are both the app's own (docs/card-authoring.md, "Type").
 *
 * The browser does not judge the left edge here: a label whose negative dx
 * crosses it is covered by the route and unit tests only. The journey's card
 * set has no left-edge card, because the estimate and the drawn glyphs
 * disagree for that fixture and a card would pass with misleading advice.
 */
export const LABEL_FIT_CREW_MARKER = "send label fit cards from a crewmate";
export const LABEL_FIT_FIRSTMATE_MARKER = "send label fit cards from the first mate";

/** The labels each kind's card holds, as the browser draws them with white space collapsed. "1 Water the plant" fits and must draw without a warning. */
export const LABEL_FIT_CARDS = {
  spill: { labels: ["2 Loosen the roots (if root-bound)", "nnnnnnnnnn", "1 Water the plant"] },
  band: { labels: ["nnnnnnnnnn"] },
  well: { labels: ["nnnnnnnnnn"] },
} as const;

export type LabelFitKind = keyof typeof LABEL_FIT_CARDS;

/** The title each route's card of this kind carries, so the two routes never share one. */
export const labelFitTitle = (route: "crew" | "fm", kind: LabelFitKind) =>
  `Label fit ${kind} ${route === "crew" ? "from a crewmate" : "from the first mate"}`;

const svg = (inner: string) =>
  `<figure aria-label="Probe"><svg viewBox="0 0 750 130" width="100%">${inner}</svg></figure>`;

export const CARD_BODIES: Record<LabelFitKind, string> = {
  spill: `<p>Repot the plant.</p>${svg(
    `<rect x="10" y="10" width="160" height="70" rx="8" fill="none"/><text x="22" y="36" font-size="13">1  Water the plant</text>` +
      `<rect x="200" y="10" width="160" height="70" rx="8" fill="none"/><text x="212" y="36" font-size="13">2  Loosen the roots (if root-bound)</text>` +
      `<rect x="10" y="90" width="80" height="30" fill="none" stroke="currentColor"/><text x="18" y="110">nnnnnnnnnn</text>`,
  )}`,
  band: `<p>A label 14 units inside its box.</p>${svg(
    `<rect x="0" y="0" width="101" height="60" fill="none" stroke="currentColor"/><text x="10" y="30">nnnnnnnnnn</text>`,
  )}`,
  well: `<p>A label well inside its box.</p>${svg(
    `<rect x="0" y="0" width="200" height="60" fill="none" stroke="currentColor"/><text x="10" y="30">nnnnnnnnnn</text>`,
  )}`,
};

const CARD_CALLS = (route: "crew" | "fm"): ScriptedCall[] =>
  (Object.keys(CARD_BODIES) as LabelFitKind[]).map(
    (kind) =>
      ({
        name: "emit_card",
        args: {
          id: `${route}-${kind}`,
          title: labelFitTitle(route, kind),
          body: CARD_BODIES[kind],
        },
      }) as ScriptedCall,
  );

/** The first leg sends the three cards; the default close-out answers after their receipts. */
export const cardLabelFit: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream || hasToolResults) return undefined;
    if (!isFirstmate && latestUserTail.includes(LABEL_FIT_CREW_MARKER))
      return { calls: CARD_CALLS("crew") };
    if (isFirstmate && latestUserTail.includes(LABEL_FIT_FIRSTMATE_MARKER))
      return { calls: CARD_CALLS("fm") };
    return undefined;
  };
