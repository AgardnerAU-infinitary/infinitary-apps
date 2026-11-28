import { expect, test } from "@playwright/test";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import {
  cardLabelFit,
  LABEL_FIT_CARDS,
  LABEL_FIT_CREW_MARKER,
  LABEL_FIT_FIRSTMATE_MARKER,
  type LabelFitKind,
  labelFitTitle,
} from "./scenarios/cardLabelFit";
import { pager, showCard } from "./stack";

/** Every string in a request body, however deeply the JSON nests it. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) strings(item, out);
  return out;
}

/** The receipt the app's emit_card handed the model for a title, read from the requests it sent back. */
function receiptOf(bodies: string[], title: string): string | undefined {
  for (const body of bodies) {
    for (const text of strings(JSON.parse(body))) {
      if (text.includes(`Card shown: ${title} (`)) return text;
    }
  }
  return undefined;
}

/**
 * Where the drawn glyphs of each text sit in the running card, in the SVG's
 * own user units, beside the left edge of the rectangle the text starts in.
 * The browser answers the glyph starts, so the drawn room does not rest on
 * the estimate.
 */
async function drawnLeftEdges(page: Parameters<typeof cardBody>[0], title: string) {
  const frame = cardBody(page, title);
  return frame.locator("svg text").evaluateAll((texts) =>
    texts.map((text) => {
      const svg = text.ownerSVGElement;
      const rects = Array.from(svg?.querySelectorAll("rect") ?? []).map((rect) =>
        Number(rect.getAttribute("x")),
      );
      const starts = Array.from(
        { length: text.getNumberOfChars() },
        (_, i) => text.getStartPositionOfChar(i).x,
      );
      return { text: text.textContent ?? "", rectXs: rects, glyphStarts: starts };
    }),
  );
}

let launched: LaunchedApp;

test.beforeAll(async () => {
  launched = await launchApp({ withMockProvider: true, scenarios: [cardLabelFit] });
});

test.afterAll(async () => {
  await launched.close();
});

test("a crewmate's and the first mate's label-fit cards, each receipt checked against the stored card", async () => {
  const { page, mockProvider } = launched;
  if (!mockProvider) throw new Error("the journey needs its stand-in");
  const input = promptInput(page);

  await test.step("the crewmate sends the four cards", async () => {
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${LABEL_FIT_CREW_MARKER}`);
    await input.press("Enter");
    await expect(pager(page, 4)).toBeVisible({ timeout: 60_000 });
  });

  await test.step("the first mate sends the four cards", async () => {
    await input.click();
    await input.fill(LABEL_FIT_FIRSTMATE_MARKER);
    await input.press("Enter");
    await expect
      .poll(
        () => receiptOf(mockProvider.requestBodies(), labelFitTitle("fm", "left")) !== undefined,
        {
          timeout: 60_000,
        },
      )
      .toBe(true);
  });

  for (const route of ["crew", "fm"] as const) {
    for (const kind of Object.keys(LABEL_FIT_CARDS) as LabelFitKind[]) {
      const title = labelFitTitle(route, kind);
      const { labels } = LABEL_FIT_CARDS[kind];
      await test.step(`${route} route, ${kind}: receipt and stored body`, async () => {
        const receipt = receiptOf(mockProvider.requestBodies(), title) ?? "";
        const id = receipt.match(/\((card-[^)]+)\)/)?.[1] ?? "";
        expect(id).toMatch(route === "crew" ? /^card-(?!fm-)/ : /^card-fm-/);
        if (kind === "well") {
          expect(receipt).toBe(`Card shown: ${title} (${id})`);
        } else {
          for (const label of labels) expect(receipt).toContain(`"${label}"`);
          expect(receipt).toContain(kind === "band" ? "within 16 units" : "past its box");
        }
        await showCard(page, title);
        for (const label of labels)
          await expect(cardBody(page, title).locator("body")).toContainText(label);
        const edges = await drawnLeftEdges(page, title);
        const picture = test.info().outputPath(`${route}-${kind}-svg.png`);
        await cardBody(page, title).locator("svg").screenshot({ path: picture });
        await test
          .info()
          .attach(`${route}-${kind}-svg.png`, { path: picture, contentType: "image/png" });
        await test.info().attach(`${route}-${kind}-drawn-glyphs.json`, {
          body: JSON.stringify({ receipt, edges }, null, 2),
          contentType: "application/json",
        });
      });
    }
  }
});
