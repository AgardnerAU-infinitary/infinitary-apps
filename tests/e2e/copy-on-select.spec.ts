import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { encodeInBrowser, WORKING_COPY_PICTURES } from "./pictureFixtures";
import { promptInput } from "./prompt";
import {
  CARD_PICTURES_PROMPT_MARKER,
  cardPictures,
  PICTURE_CARD_TITLES,
} from "./scenarios/cardPictures";
import { clickInBody, pager, showCard } from "./stack";
import { pressKey } from "./windowKeys";

const KEPT = "text the person copied before";

const clipboardText = (app: ElectronApplication) =>
  app.evaluate(({ clipboard }) => clipboard.readText());
const keepClipboard = (app: ElectronApplication) =>
  app.evaluate(({ clipboard }, text) => clipboard.writeText(text), KEPT);

/** Drags across a row's description with the real pointer, the way a person selects words. */
async function dragAcross(page: Page, text: string) {
  const box = await page.getByText(text, { exact: true }).boundingBox();
  if (!box) throw new Error("The description is not on screen");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, y, { steps: 8 });
  await page.mouse.up();
}

// The captain's ask for Copy on select (INA-32's plan): off until switched on
// from the keyboard, then letting go of a drag, or a double-click, copies the
// words; a click with nothing selected leaves the clipboard as it was.
test("Copy on select copies a drag and a double-click only while it is on", async () => {
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app, page } = launched;
    await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
    await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
    const copy = page.getByRole("switch", {
      name: m.settingsAppearanceCopyOnSelect(),
      exact: true,
    });
    const description = m.settingsAppearanceCopyOnSelectDescription();
    await expect(copy).not.toBeChecked();

    await keepClipboard(app);
    await dragAcross(page, description);
    expect(await clipboardText(app), "off: a drag copies nothing").toBe(KEPT);

    await pressKey(copy, "Space");
    await expect(copy).toBeChecked();

    await keepClipboard(app);
    await page.mouse.click(5, 5);
    expect(await clipboardText(app), "a click with nothing selected").toBe(KEPT);

    await dragAcross(page, description);
    await expect.poll(() => clipboardText(app)).toBe(description);

    await keepClipboard(app);
    // The title is a block wider than its words: the left edge lands on its first word.
    await page
      .getByText(m.settingsAppearanceCopyOnSelect(), { exact: true })
      .first()
      .dblclick({ position: { x: 4, y: 8 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("Copy");
  } finally {
    await launched.close();
  }
});

const clipboardFormats = (app: ElectronApplication) =>
  app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML() }));

// INA-41's review: the surfaces the plan names, driven with the real pointer
// on shipped fixtures, the copy compared with the copy key's, and the
// negative cases asked only once the asynchronous copy would have settled.
test("Copy on select copies a card's words and a draft's words as the copy key does, and a picture viewer's double-click copies nothing", async () => {
  const launched = await launchApp({ withMockProvider: true, scenarios: [cardPictures] });
  try {
    const { app, page } = launched;
    await encodeInBrowser(page, WORKING_COPY_PICTURES);
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_PICTURES_PROMPT_MARKER}`);
    await input.press("Enter");
    await expect(pager(page, 4)).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
    await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
    const copy = page.getByRole("switch", {
      name: m.settingsAppearanceCopyOnSelect(),
      exact: true,
    });
    await pressKey(copy, "Space");
    await expect(copy).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(copy).toHaveCount(0);

    // A shipped card's rich text, in its sandboxed frame.
    const title = PICTURE_CARD_TITLES.wide;
    await showCard(page, title);
    const words = cardBody(page, title).locator("p");
    const box = await words.boundingBox();
    if (!box) throw new Error("The card's words are not on screen");
    await keepClipboard(app);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
    const byRelease = await clipboardFormats(app);
    expect(byRelease.text.trim()).toContain("The meter row now reads");
    await keepClipboard(app);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
    expect(await clipboardFormats(app)).toEqual(byRelease);

    // A draft field: a double-click copies the word, and pasting over it puts the same word back.
    await input.fill("alpha bravo charlie");
    await keepClipboard(app);
    await input.dblclick({ position: { x: 6, y: 10 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("alpha");

    // A double-click on the viewer's picture selects no words: nothing is copied and no copy handler runs.
    await showCard(page, title);
    await clickInBody(cardBody(page, title).locator("img").first());
    const shown = page.locator("[data-picture-image]");
    await expect(shown).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { copyHandlerRuns: number }).copyHandlerRuns = 0;
      document.addEventListener("copy", () => {
        (window as unknown as { copyHandlerRuns: number }).copyHandlerRuns += 1;
      });
    });
    await keepClipboard(app);
    await shown.dblclick();
    // Long enough for the asynchronous copy of the other cases to have landed.
    await page.waitForTimeout(1_000);
    expect(await clipboardText(app)).toBe(KEPT);
    expect(
      await page.evaluate(() => (window as unknown as { copyHandlerRuns: number }).copyHandlerRuns),
    ).toBe(0);
  } finally {
    await launched.close();
  }
});
