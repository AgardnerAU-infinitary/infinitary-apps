import { expect, type Locator, test } from "@playwright/test";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import {
  CARD_BODIES,
  cardLabelFit,
  LABEL_FIT_CARDS,
  LABEL_FIT_CREW_MARKER,
  LABEL_FIT_FIRSTMATE_MARKER,
  type LabelFitKind,
  labelFitTitle,
} from "./scenarios/cardLabelFit";
import { pager, SHOWN_ENTRY, showCard } from "./stack";

/**
 * The receipts the model received for emit_card, read by role from each
 * request: a tool result only, never a line of anyone's words.
 */
function receiptsOf(bodies: string[]): string[] {
  return bodies.flatMap((body) =>
    providerMessages(body)
      .filter((message) => message.role === "tool")
      .map((message) => message.text),
  );
}

/**
 * The receipt line each label must carry: its words, its estimated distance
 * and the box edge it is measured from. The numbers are typed from the fixture
 * (the spill boxes end at 360 and 90, the band box at 101). A well-inside card
 * has no line, so its receipt is the id line alone.
 */
const EXPECTED_LINES: Record<LabelFitKind, string[]> = {
  spill: [
    `"2 Loosen the roots (if root-bound)" ends an estimated 70 units past its box's right edge (360)`,
    `"nnnnnnnnnn" ends an estimated 5 units past its box's right edge (90)`,
  ],
  band: [`"nnnnnnnnnn" ends an estimated 14 units inside its box's right edge (101)`],
  well: [],
};

const REPAIRS = ["Shorten the label", "widen the box", "draw the box as HTML"];

/** The margin in card units a label may sit inside its box before the card warns it. Typed from the product's rule, not read from it. */
const EDGE_MARGIN = 16;

/** The least room the band fixture draws, so that its inside-the-margin label is really inside the box. */
const BAND_ROOM_FLOOR = 8;

/**
 * Each drawn text's room to its own box's right edge, in the card's own
 * units, measured from the browser's boxes: positive is inside the box.
 */
async function drawnRightRooms(frame: Locator): Promise<Map<string, number>> {
  const pairs = await frame.locator("svg text").evaluateAll((texts: Element[]) =>
    texts.map((node) => {
      const text = node as SVGTextElement;
      const svg = text.ownerSVGElement as SVGSVGElement;
      const box = (text.previousElementSibling as SVGRectElement).getBoundingClientRect();
      const words = text.getBoundingClientRect();
      const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      // The frame collapses white space, so the drawn words do too.
      return {
        words: (text.textContent ?? "").replace(/\s+/g, " ").trim(),
        room: (box.right - words.right) / scale,
      };
    }),
  );
  return new Map(pairs.map((pair) => [pair.words, pair.room]));
}

let launched: LaunchedApp;

test.beforeAll(async () => {
  launched = await launchApp({ withMockProvider: true, scenarios: [cardLabelFit] });
});

test.afterAll(async () => {
  await launched.close();
});

test("a crewmate's and the first mate's label-fit cards, each receipt bound to its stored card", async () => {
  const { page, mockProvider } = launched;
  if (!mockProvider) throw new Error("the journey needs its stand-in");
  const input = promptInput(page);

  await test.step("the crewmate sends the three cards", async () => {
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${LABEL_FIT_CREW_MARKER}`);
    await input.press("Enter");
    await expect(pager(page, 3)).toBeVisible({ timeout: 60_000 });
  });

  await test.step("the first mate sends the three cards", async () => {
    await input.click();
    await input.fill(LABEL_FIT_FIRSTMATE_MARKER);
    await input.press("Enter");
    await expect
      .poll(
        () =>
          receiptsOf(mockProvider.requestBodies()).some((r) =>
            r.startsWith(`Card shown: ${labelFitTitle("fm", "well")} (`),
          ),
        {
          timeout: 60_000,
        },
      )
      .toBe(true);
  });

  for (const route of ["crew", "fm"] as const) {
    for (const kind of Object.keys(LABEL_FIT_CARDS) as LabelFitKind[]) {
      const title = labelFitTitle(route, kind);
      await test.step(`${route} route, ${kind}: receipt, stored body, shown entry and drawn room`, async () => {
        const receipt = receiptsOf(mockProvider.requestBodies()).find((r) =>
          r.startsWith(`Card shown: ${title} (`),
        );
        if (!receipt) throw new Error(`no receipt for ${title}`);
        const id = receipt.match(/^Card shown: .+? \((card-[^)]+)\)/)?.[1];
        if (!id) throw new Error(`no card id in the receipt for ${title}`);
        expect(id).toMatch(route === "crew" ? /^card-(?!fm-)/ : /^card-fm-/);

        const stored = (await page.evaluate(() => window.infinitary.cards.list())).find(
          (card) => card.id === id,
        );
        expect(stored?.title).toBe(title);
        expect(stored?.body).toBe(CARD_BODIES[kind]);

        for (const line of EXPECTED_LINES[kind]) expect(receipt).toContain(line);
        if (kind === "spill") for (const repair of REPAIRS) expect(receipt).toContain(repair);
        if (kind === "well") expect(receipt).toBe(`Card shown: ${title} (${id})`);

        await showCard(page, title);
        await expect(page.locator(SHOWN_ENTRY)).toHaveAttribute("data-stage-entry-id", id);

        // The frame draws after the shown entry does, so the read waits for each label's words.
        const body = cardBody(page, title).locator("body");
        let rooms = new Map<string, number>();
        await expect
          .poll(async () => {
            rooms = await drawnRightRooms(body);
            return LABEL_FIT_CARDS[kind].labels.every((label) => rooms.has(label));
          })
          .toBe(true);
        for (const label of LABEL_FIT_CARDS[kind].labels) {
          const room = rooms.get(label);
          expect(room, `${label} is drawn`).toBeDefined();
          const line = EXPECTED_LINES[kind].find((text) => text.startsWith(`"${label}"`));
          if (line?.includes("past")) expect(room ?? 0).toBeLessThan(0);
          else if (line) expect(room ?? 0).toBeGreaterThanOrEqual(BAND_ROOM_FLOOR);
          else expect(room ?? 0).toBeGreaterThanOrEqual(EDGE_MARGIN);
        }

        // Every drawn label, not only the fixture's, must be warned exactly when the browser
        // draws it inside the margin: the receipt's labels equal the drawn labels under the margin.
        const quoted = [...receipt.matchAll(/"([^"]+)" (?:ends|starts) an estimated/g)].map(
          (match) => match[1] ?? "",
        );
        const drawnInMargin = [...rooms]
          .filter(([, room]) => room < EDGE_MARGIN)
          .map(([words]) => words);
        expect([...drawnInMargin].sort()).toEqual([...quoted].sort());
      });
    }
  }
});
