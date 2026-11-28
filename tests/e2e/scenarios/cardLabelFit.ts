import type { Scenario } from "../mockProvider";

/**
 * The label-fit cards: a spilling pair at two distances, one label in the
 * margin band, one well inside its box, and one that crosses its box's left
 * edge, sent by a crewmate and by the first mate through the app's real
 * emit_card tool, so the receipt and the stored body are both the app's own
 * (docs/card-authoring.md, "Type").
 */
export const LABEL_FIT_CREW_MARKER = "send label fit cards from a crewmate";
export const LABEL_FIT_FIRSTMATE_MARKER = "send label fit cards from the first mate";

/** The labels each kind's card holds, as the receipt quotes them. */
export const LABEL_FIT_CARDS = {
  spill: { labels: ["2 Loosen the roots (if root-bound)", "nnnnnnnnnn"] },
  band: { labels: ["nnnnnnnnnn"] },
  well: { labels: ["nnnnnnnnnn"] },
  left: { labels: ["nnnnnnnnnnnn"] },
} as const;

export type LabelFitKind = keyof typeof LABEL_FIT_CARDS;

/** The title each route's card of this kind carries, so the two routes never share one. */
export const labelFitTitle = (route: "crew" | "fm", kind: LabelFitKind) =>
  `Label fit ${kind} ${route === "crew" ? "from a crewmate" : "from the first mate"}`;

const svg = (inner: string) =>
  `<figure aria-label="Probe"><svg viewBox="0 0 750 130" width="100%">${inner}</svg></figure>`;

const SPILL_BODY = `<p>Repot the plant.</p>${svg(
  `<rect x="10" y="10" width="160" height="70" rx="8" fill="none"/><text x="22" y="36" font-size="13">1  Water the plant</text>` +
    `<rect x="200" y="10" width="160" height="70" rx="8" fill="none"/><text x="212" y="36" font-size="13">2  Loosen the roots (if root-bound)</text>` +
    `<rect x="10" y="90" width="80" height="30" fill="none" stroke="currentColor"/><text x="18" y="110">nnnnnnnnnn</text>`,
)}`;
const BAND_BODY = `<p>A label 14 units inside its box.</p>${svg(
  `<rect x="0" y="0" width="101" height="60" fill="none" stroke="currentColor"/><text x="10" y="30">nnnnnnnnnn</text>`,
)}`;
const WELL_BODY = `<p>A label well inside its box.</p>${svg(
  `<rect x="0" y="0" width="200" height="60" fill="none" stroke="currentColor"/><text x="10" y="30">nnnnnnnnnn</text>`,
)}`;
/** The first glyphs start 25 units left of the box's left edge, the second run crosses it. */
const LEFT_BODY = `<p>A label that crosses its box's left edge.</p>${svg(
  `<rect x="20" y="10" width="180" height="60" fill="none" stroke="currentColor"/><text x="30" y="30">nn<tspan dx="-40">nnnnnnnnnn</tspan></text>`,
)}`;

const CARD_BODIES: Record<LabelFitKind, string> = {
  spill: SPILL_BODY,
  band: BAND_BODY,
  well: WELL_BODY,
  left: LEFT_BODY,
};

const CARD_CALLS = (route: "crew" | "fm") =>
  (Object.keys(CARD_BODIES) as LabelFitKind[]).map((kind) => ({
    name: "emit_card",
    args: { id: `${route}-${kind}`, title: labelFitTitle(route, kind), body: CARD_BODIES[kind] },
  }));

/** The first leg sends the four cards; the default close-out answers after their receipts. */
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
