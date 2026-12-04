import { type RefObject, useEffect, useState } from "react";

/**
 * What the main message's foot stands on (docs/renderer.md, "Collapsed
 * headers under the input"). The input is pinned by its bottom above the
 * window's floor (`--prompt-floor`, design/styles.css), and two things hang
 * there: its own notices, and the collapsed side panels at a rail's foot.
 * A collapsed panel keeps its header on its rail and takes no card room, so
 * in a window narrow enough that the input shares columns with that header,
 * the input would be drawn over it once its foot came down to the header's
 * top: in a short window, or over a stack of collapsed headers.
 *
 * An expanded panel stands on its rail's floor, and the input is centred on
 * the window, so on a page narrow enough that the input shares a rail's
 * columns the panel would run under it. That rail ends above the input
 * instead (`data-rail-lifted`, docs/renderer.md "Expanded panels beside the
 * input"), and its foot holds no header the input could stand on.
 */

/** A box's edges, as `getBoundingClientRect()` gives them. */
type Edges = { left: number; right: number; top: number };

/** Sub-pixel rounding between two boxes laid out by the same engine is no overlap. */
const ROUNDING = 0.5;

/**
 * How high above the floor the highest of `headers` that shares columns
 * with `input` reaches, in px; 0 when none does. A header is drawn only
 * inside its rail, which folds to nothing while a wide card takes the room.
 */
export function headersReach(
  input: Edges,
  headers: readonly { header: Edges; rail: Edges }[],
  floor: number,
): number {
  let top = floor;
  for (const { header, rail } of headers) {
    const left = Math.max(input.left, header.left, rail.left);
    const right = Math.min(input.right, header.right, rail.right);
    if (right - left > ROUNDING) top = Math.min(top, header.top);
  }
  return Math.max(0, floor - top);
}

/** The air the input keeps from a rail's columns before that rail ends above it (`--space-4`). */
const RAIL_AIR = 16;

/**
 * Whether `input` shares `rail`'s columns, with `RAIL_AIR` to spare on
 * either side. A folded rail is drawn nowhere, so it shares nothing.
 */
function sharesColumns(
  input: Pick<Edges, "left" | "right">,
  rail: Pick<Edges, "left" | "right">,
): boolean {
  return (
    rail.right - rail.left > ROUNDING &&
    input.left < rail.right + RAIL_AIR &&
    input.right > rail.left - RAIL_AIR
  );
}

/**
 * A rail's expanded panels: what ends above the input when it shares their
 * columns. One folded or gathered into More only because the rail ends there
 * still counts (`data-side-panel-held`): dropping the mark for that fold
 * would bring the panel back, and the two would take turns. One that would
 * not fit even down to the window's bottom, or that left its rail, does not.
 */
const EXPANDED_PANEL =
  ":scope > [data-side-panel]:not([data-side-panel-off-rail]):is(:not([data-side-panel-collapsed], [hidden]), [data-side-panel-held])";

/**
 * The panels a person collapsed at a rail's foot: not the ladder's folds,
 * which the other rail's mark changes.
 */
const STACKED_HEADERS =
  ':scope > [data-side-panel][data-side-panel-collapsed][data-side-panel-placement-y="bottom"]:not([data-side-panel-folded], [data-side-panel-off-rail])';

/**
 * Whether `rail`, ended above a one-line input, could still show a header for
 * each of its panels. Lifting one that could not would send panels into More
 * with no room to bring any back.
 *
 * Read only from what no lift decides: the row, the panels there, and the
 * headers a person stacked at another rail's foot (`standsOn`). The typed
 * draft and the ladder's folds would let the answer undo itself.
 */
function liftedRoomShowsHeaders(
  rail: HTMLElement,
  others: readonly HTMLElement[],
  cardUp: boolean,
): boolean {
  const probe = document.createElement("div");
  const gap = Number.parseFloat(getComputedStyle(rail).rowGap) || 0;
  // Outside the rail, whose children these observers watch.
  document.body.append(probe);
  const px = (value: string) => {
    probe.style.cssText = `position:absolute;visibility:hidden;height:${value}`;
    return probe.getBoundingClientRect().height;
  };
  const header = px("var(--rail-header-height)");
  const stack = (count: number) => Math.max(0, count * (header + gap) - gap);
  const stacked = Math.max(
    0,
    ...others.map((other) => other.querySelectorAll(STACKED_HEADERS).length),
  );
  const standsOn = cardUp || stacked === 0 ? 0 : stack(stacked) + px("var(--space-4)");
  const taken = px(
    `calc(var(--space-8) + max(var(--prompt-floor-base), ${standsOn}px) + var(--prompt-height) + 108px + var(--space-4))`,
  );
  probe.remove();
  const slot = rail.querySelector<HTMLElement>("[data-create-panel-slot]:not([hidden])");
  const panels = rail.querySelectorAll(
    ":scope > [data-side-panel]:not([data-side-panel-off-rail])",
  ).length;
  const need = stack(panels) + (slot ? slot.offsetHeight + gap : 0);
  return (rail.parentElement?.clientHeight ?? 0) - taken >= need;
}

/** Set on a rail that ends above the input (design/styles.css). */
const LIFTED = "data-rail-lifted";

/**
 * Set instead on a rail that should end above the input and has no room there
 * for its headers: it keeps the window's height with its panels folded to
 * their headers (plugins/Rail.tsx), which the input stands on.
 */
export const HEADERS_ONLY = "data-rail-headers-only";

/**
 * The headers an input can come down onto: collapsed panels at the foot of
 * a rail that does not already end above it.
 */
const FOOT_HEADERS = `[data-rail]:not([${LIFTED}]) > :is([data-side-panel][data-side-panel-collapsed][data-side-panel-placement-y="bottom"], [data-rail-more]):not([hidden])`;

/** Set on the document while the input's foot would stand on those headers. */
const ON_PANELS = "data-prompt-on-panels";

function readPx(styles: CSSStyleDeclaration, name: string): number {
  const value = Number.parseFloat(styles.getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

/**
 * Publishes what the input's foot stands on: the notices' height under it
 * as `--prompt-notices`, how high the collapsed headers it shares columns
 * with reach as `--prompt-panels`, and whether that is above where the
 * window and the notices put the foot (`data-prompt-on-panels`). Returns how
 * far the headers lift the foot now, which the composer's growth gives up
 * so its top stays clear of the Firstmate's frame. It also marks each rail
 * with an expanded or lift-held panel whose columns the input shares and room
 * above it for its headers (`data-rail-lifted`), or without that room
 * `data-rail-headers-only`.
 *
 * A header that steps aside while a card is up keeps its box, so what this
 * reads never depends on what it decided, and the two cannot take turns.
 * A rail's mark reads columns, which ending above the input leaves alone,
 * and which panels fit down to the window's bottom, which the room it takes
 * does not change; a marked rail's headers lift nothing, so neither can a rail.
 */
export function usePromptFoot(
  dockRef: RefObject<HTMLElement | null>,
  noticesRef: RefObject<HTMLElement | null>,
): number {
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const dock = dockRef.current;
    const notices = noticesRef.current;
    if (!dock || !notices) return;
    const root = document.documentElement;
    const rails = [...document.querySelectorAll<HTMLElement>("[data-rail]")];
    const publish = () => {
      const height = notices.childElementCount > 0 ? notices.getBoundingClientRect().height : 0;
      root.style.setProperty("--prompt-notices", `${height}px`);
      const input = dock.getBoundingClientRect();
      for (const rail of rails) {
        const shares = sharesColumns(input, rail.getBoundingClientRect());
        const others = rails.filter((other) => other !== rail);
        const wanted = shares && rail.querySelector(EXPANDED_PANEL) !== null;
        const fits =
          wanted && liftedRoomShowsHeaders(rail, others, root.hasAttribute("data-card-stack-open"));
        rail.toggleAttribute(LIFTED, fits);
        rail.toggleAttribute(HEADERS_ONLY, wanted && !fits);
      }
      const headers = [...document.querySelectorAll<HTMLElement>(FOOT_HEADERS)].flatMap((header) =>
        header.parentElement
          ? [
              {
                header: header.getBoundingClientRect(),
                rail: header.parentElement.getBoundingClientRect(),
              },
            ]
          : [],
      );
      const reach = headersReach(input, headers, window.innerHeight);
      root.style.setProperty("--prompt-panels", `${reach}px`);
      const styles = getComputedStyle(root);
      const base = readPx(styles, "--prompt-floor-base");
      root.toggleAttribute(ON_PANELS, reach > base + ROUNDING);
      const next = Math.max(0, readPx(styles, "--prompt-floor") - base);
      setLift((held) => (Math.abs(held - next) < ROUNDING ? held : next));
    };
    // A rail folding, a panel collapsing or the window changing changes a
    // box's size; a panel coming or going, or moving on its rail, changes
    // the rail's children or the panel's own attributes; a card coming up
    // or the last one going changes where the foot stands. A window only
    // narrowed moves the input across the rails without resizing either.
    const sizes = new ResizeObserver(publish);
    const changes = new MutationObserver(() => {
      watch();
      publish();
    });
    const watch = () => {
      for (const rail of rails) changes.observe(rail, { childList: true });
      for (const panel of document.querySelectorAll("[data-rail] > *")) {
        sizes.observe(panel);
        changes.observe(panel, {
          attributeFilter: [
            "hidden",
            "data-side-panel-collapsed",
            "data-side-panel-folded",
            "data-side-panel-held",
            "data-side-panel-off-rail",
            "data-side-panel-placement-y",
          ],
        });
      }
    };
    for (const box of [dock, notices, ...rails]) sizes.observe(box);
    changes.observe(root, { attributeFilter: ["data-card-stack-open"] });
    watch();
    window.addEventListener("resize", publish);
    return () => {
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", publish);
      root.style.removeProperty("--prompt-notices");
      root.style.removeProperty("--prompt-panels");
      root.removeAttribute(ON_PANELS);
      for (const rail of rails) {
        rail.removeAttribute(LIFTED);
        rail.removeAttribute(HEADERS_ONLY);
      }
    };
  }, [dockRef, noticesRef]);
  return lift;
}
