import { expect, type Page, test } from "@playwright/test";
import { MAXIMIZE_LABEL } from "../../src/renderer/src/design/cards/cardSizeWords";
import seedMergeCard from "../helpers/browserHomes/settle-facts-seen";
import { scratchDir } from "../helpers/scratchDirs";
import { chooseSize } from "./captureMarkers";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { factsStrip, SHOWN_ENTRY, showCard, shownEntry, stageAtRest } from "./stack";

/**
 * A merge card's footer holds still while its facts share the buttons' row
 * (infinitary-apps issue #3165: the add field and the buttons shook without
 * end), maximized or at its usual width. The facts' frame reports the width
 * it needs and the window gives it that width, so a reading that follows the
 * frame's own width never settles. Only the app's own Size zoom, or a screen
 * scale, lays a frame out between two whole pixels, so a page test cannot see
 * it.
 */

const TITLE = "The meter test reads after the write";
/** The strip's width is moved over one whole pixel in these steps, as its words do when a count or an age changes. */
const STEPS = 20;
/** Sizes that draw a page pixel on a part of a device pixel, on a screen with two to each point. */
const SIZES = [80, 90, 110] as const;

/** Whether the footer comes to rest: the same reading for twelve frames running, within two hundred. */
function footerRest(page: Page) {
  return page.locator(SHOWN_ENTRY).evaluate(async (entry) => {
    const box = (selector: string) => {
      const found = entry.querySelector(selector);
      if (!found) throw new Error(`The card has no ${selector}`);
      return found.getBoundingClientRect();
    };
    let last = "";
    let same = 0;
    for (let frame = 0; frame < 200 && same < 12; frame++) {
      await new Promise((drawn) => requestAnimationFrame(drawn));
      const read = [
        box("[data-card-comment-row]").top,
        box("[data-card-action-default]").top,
        box("[data-card-facts]").width,
      ].join(" ");
      same = read === last ? same + 1 : 0;
      last = read;
    }
    return {
      still: same >= 12,
      beside: box("[data-card-facts]").right <= box("[data-card-action-default]").left,
    };
  });
}

/** Each width of the shown card's facts at which its footer moves, or its facts leave the buttons' row or their one line. */
async function unsettledWidths(page: Page): Promise<string[]> {
  const { strip } = factsStrip(cardBody(page, TITLE));
  const wrong: string[] = [];
  for (let step = 0; step < STEPS; step++) {
    const nudge = step / STEPS;
    await strip.evaluate((element, px) => {
      element.style.paddingInlineStart = `${px}px`;
    }, nudge);
    const { still, beside } = await footerRest(page);
    const lines = await strip.evaluate(
      (element) =>
        new Set(
          [...element.querySelectorAll("[data-fact]")].map((fact) => {
            const { top, height } = fact.getBoundingClientRect();
            return Math.round((top + height / 2) / 8);
          }),
        ).size,
    );
    if (!still) wrong.push(`${nudge}px wider: the footer keeps moving`);
    else if (!beside || lines !== 1)
      wrong.push(`${nudge}px wider: ${lines} lines, ${beside ? "beside" : "above"}`);
  }
  return wrong;
}

for (const maximized of [true, false])
  test(`a merge card's footer holds still whatever width its facts take, ${maximized ? "maximized" : "at its usual width"}`, async () => {
    const userDataDir = scratchDir("infinitary-footer-still-");
    seedMergeCard(userDataDir, {
      title: TITLE,
      merge: "Merge",
      // The facts fit beside the buttons at the usual width without the line counts, and with them once maximized.
      ...(maximized ? { lines: { added: 96, deleted: 14 } } : {}),
    });
    const launched = await launchApp({ userDataDir, withMockProvider: true, deviceScaleFactor: 2 });
    try {
      const { app, page } = launched;
      await resizeWindow(app, page, { width: 1440, height: 900 });
      await showCard(page, TITLE);
      for (const size of SIZES)
        await test.step(`Size ${size}%`, async () => {
          await chooseSize(app, page, size);
          // Leaving Settings gave the card its usual width back.
          if (maximized)
            await shownEntry(page)
              .getByRole("button", { name: MAXIMIZE_LABEL, exact: true })
              .click();
          await stageAtRest(page);
          expect.soft(await unsettledWidths(page), `Size ${size}%`).toEqual([]);
        });
    } finally {
      await launched.close();
    }
  });
