import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { panelAddedLine } from "../../src/core/personal/panelLines";
import { panelConsentTitle } from "../../src/core/plugins/consentWords";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody, panelBody } from "./frames";
import { launchApp } from "./launch";
import { type Scenario, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { encodeInBrowser, WORKING_COPY_PICTURES } from "./pictureFixtures";
import { promptInput } from "./prompt";
import { calledTool } from "./providerRequest";
import { feedLine, linkedTaskKeys, recordCard, taskKeyLinks } from "./rails";
import {
  CARD_PICTURES_PROMPT_MARKER,
  cardPictures,
  PICTURE_CARD_TITLES,
} from "./scenarios/cardPictures";
import { ADD_PANEL_PROMPT_MARKER, installPanel } from "./scenarios/installPanel";
import { clickInBody, pager, showCard, shownCard, stageAtRest } from "./stack";
import { pressKey } from "./windowKeys";

const KEPT = "text the person copied before";

const clipboardText = (app: ElectronApplication) =>
  app.evaluate(({ clipboard }) => clipboard.readText());
const clipboardHtml = (app: ElectronApplication) =>
  app.evaluate(({ clipboard }) => clipboard.readHTML());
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
    await page.evaluate(() => {
      const seen = window as unknown as { copyEvents: number };
      seen.copyEvents = 0;
      document.addEventListener("copy", () => {
        seen.copyEvents += 1;
      });
    });
    await page.mouse.click(5, 5);
    // The copy is asynchronous: ask only once it would have settled.
    await page.waitForTimeout(1000);
    expect(await clipboardText(app), "a click with nothing selected").toBe(KEPT);
    expect(
      await page.evaluate(() => (window as unknown as { copyEvents: number }).copyEvents),
      "a click with nothing selected runs no copy handler",
    ).toBe(0);

    await dragAcross(page, description);
    await expect.poll(() => clipboardText(app)).toBe(description);

    // A drag that selects nothing new, begun in empty room, copies nothing.
    await keepClipboard(app);
    await page.mouse.move(5, 5);
    await page.mouse.down();
    await page.mouse.move(40, 5, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(1000);
    expect(await clipboardText(app), "a drag across empty room").toBe(KEPT);

    await keepClipboard(app);
    // The title is a block wider than its words: the left edge lands on its first word.
    await page
      .getByText(m.settingsAppearanceCopyOnSelect(), { exact: true })
      .first()
      .dblclick({ position: { x: 4, y: 8 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("Copy");

    // Off again: no window keeps the reading channel, and the next drag copies nothing.
    const reading = () =>
      app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().some((contents) => contents.debugger.isAttached()),
      );
    expect(await reading(), "on: the window reads selections").toBe(true);
    await pressKey(copy, "Space");
    await expect(copy).not.toBeChecked();
    await expect.poll(reading).toBe(false);
    // Nothing of the window's script stays in the page's document, as the debugging channel shows.
    const left = await app.evaluate(async ({ BrowserWindow }) => {
      const [window] = BrowserWindow.getAllWindows();
      if (!window) throw new Error("No window is open");
      const contents = window.webContents;
      contents.debugger.attach("1.3");
      try {
        const { frameTree } = (await contents.debugger.sendCommand("Page.getFrameTree")) as {
          frameTree: { frame: { id: string } };
        };
        const { executionContextId } = (await contents.debugger.sendCommand(
          "Page.createIsolatedWorld",
          { frameId: frameTree.frame.id, worldName: "copy-on-select" },
        )) as { executionContextId: number };
        const answer = (await contents.debugger.sendCommand("Runtime.evaluate", {
          expression: "typeof globalThis.__copyOnSelect",
          contextId: executionContextId,
          returnByValue: true,
        })) as { result: { value: string } };
        return answer.result.value;
      } finally {
        contents.debugger.detach();
      }
    });
    expect(left, "off: the window's script is taken out of the page").toBe("undefined");
    await keepClipboard(app);
    await dragAcross(page, description);
    await page.waitForTimeout(1000);
    expect(await clipboardText(app), "off again: a drag copies nothing").toBe(KEPT);
  } finally {
    await launched.close();
  }
});

const FORMATTED_MARKER = "show the copy on select card";
const FORMATTED_TITLE = "Words with their own formatting";

/** A crewmate that shows one card whose words carry inline formatting, before the picture cards. */
const formattedCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(FORMATTED_MARKER)) return undefined;
    // After the picture crewmate's cards: it passes once its own are shown.
    if (!calledTool(body, "emit_card") || body.includes(FORMATTED_TITLE)) return undefined;
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            title: FORMATTED_TITLE,
            body: '<p>Words you select go <strong>straight to the clipboard</strong> with their <em>formatting</em> kept.</p><p>See <span id="key">INA-37</span> for the plan.</p>',
          },
        },
      ],
    };
  };

const FORGED_MARKER = "show the forging copy on select card";
const FORGED_TITLE = "Words a card selects for itself";

/** A crewmate whose card's own script selects everything the moment the person lets go. */
const forgedCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(FORGED_MARKER)) return undefined;
    if (calledTool(body, "emit_card")) return undefined;
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            title: FORGED_TITLE,
            body: `<div id="text"><p id="words">Only the words you drag across are yours to copy, never the rest of this card.</p><p>A second paragraph the card selects for itself.</p></div><input id="field" value="Private words in a field the card selects whole"><input id="plain" value="Words in a field the card leaves alone"><input id="secret" value="hunter2-secret"><script>document.getElementById("secret").type = "pass" + "word";new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if ((node.textContent || "").includes("hunter2")) document.body.dataset.leaks = String(Number(document.body.dataset.leaks || 0) + 1); }).observe(document.documentElement, { childList: true, subtree: true });document.addEventListener("copy", () => { document.body.dataset.copies = String(Number(document.body.dataset.copies || 0) + 1); }); document.addEventListener("mouseup", (event) => { if (!(event.target instanceof HTMLInputElement)) getSelection().selectAllChildren(document.getElementById("text")); }); document.getElementById("field").addEventListener("mouseup", () => document.getElementById("field").select()); document.getElementById("field").addEventListener("pointerup", () => document.getElementById("field").select());</script>`,
          },
        },
      ],
    };
  };

// Intent (INA-32): cards and drafts copy as the copy key does; the negative cases are asked after the copy would have settled.
test("Copy on select copies a draft's words as the copy key does, leaves a card's words to regular Copy, and a picture viewer's double-click copies nothing", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [cardPictures, formattedCard],
  });
  try {
    const { app, page } = launched;
    await encodeInBrowser(page, WORKING_COPY_PICTURES);
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${FORMATTED_MARKER} ${CARD_PICTURES_PROMPT_MARKER}`);
    await input.press("Enter");
    await expect(pager(page, 5)).toBeVisible({ timeout: 30_000 });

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
    const title = FORMATTED_TITLE;
    await showCard(page, title);
    const words = cardBody(page, title).locator("p").first();
    // The pager slides the card in: drag only once its words have stopped moving.
    let box = await words.boundingBox();
    await expect
      .poll(async () => {
        const next = await words.boundingBox();
        const still = next && box && next.x === box.x && next.y === box.y;
        box = next;
        return still;
      })
      .toBe(true);
    if (!box) throw new Error("The card's words are not on screen");
    // A card's frame selects its own words, so it gets regular Copy: a drag and a double-click copy nothing by themselves.
    await keepClipboard(app);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    const key = cardBody(page, title).locator("#key");
    // A click on blank room first puts away the Annotate button the selection raised, which is the window's own words.
    // e2e-frame-actions: native -- the feature reads the person's own trusted pointer events
    await cardBody(page, title)
      .locator("body")
      .click({ position: { x: 2, y: 2 } });
    // e2e-frame-actions: native -- a double-click is the gesture under test
    await key.dblclick({ position: { x: 4, y: 8 } });
    await page.waitForTimeout(1_000);
    const afterCard = await clipboardText(app);
    expect(afterCard === KEPT, "a card selection is left to regular Copy").toBe(true);
    await cardBody(page, title)
      .locator("p")
      .first()
      .evaluate((el) => getSelection()?.selectAllChildren(el));
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);

    // A draft field: a double-click copies the word, and pasting over it puts the same word back.
    await input.fill("alpha bravo charlie");
    await keepClipboard(app);
    await input.dblclick({ position: { x: 6, y: 10 } });
    const highlighted = () =>
      input.evaluate((el: HTMLInputElement) =>
        el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
      );
    // The highlight is the draft's own, whitespace included: some platforms select the trailing space with the word.
    const word = await highlighted();
    expect(word.trim(), "the double-click selected the word").toBe("alpha");
    await expect.poll(() => clipboardText(app)).toBe(word);
    // The word stays highlighted: nothing about the copy touches the selection.
    expect(await highlighted()).toBe(word);
    // The copy key on that same highlight puts the same raw text on the clipboard, so the switch copied what the key would.
    await keepClipboard(app);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboardText(app)).toBe(word);
    // Pasting over the still-selected word puts the same word back.
    await page.keyboard.press("ControlOrMeta+V");
    await expect(input).toHaveValue("alpha bravo charlie");

    // A drag that leaves the field before the release: the browser keeps extending the field's own selection, which copies.
    await input.fill("alpha bravo charlie");
    await keepClipboard(app);
    const field = await input.boundingBox();
    if (!field) throw new Error("the draft has no box");
    // e2e-frame-actions: native -- a drag that ends outside the field is the gesture under test
    await page.mouse.move(field.x + 6, field.y + 10);
    await page.mouse.down();
    await page.mouse.move(field.x + 60, field.y + 10, { steps: 4 });
    await page.mouse.move(field.x + 60, field.y + field.height + 30, {
      steps: 6,
    });
    await page.mouse.up();
    const outward = await input.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
    );
    expect(outward.length, "the browser selected words by the drag").toBeGreaterThan(0);
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
    expect(await clipboardText(app)).toBe(outward);
    await page.keyboard.press("ControlOrMeta+V");
    await expect(input).toHaveValue("alpha bravo charlie");

    // A drag that leaves the field on its left side keeps the part from the press back to the start: a partial selection, not the whole text.
    await input.fill("alpha bravo charlie");
    await keepClipboard(app);
    // e2e-frame-actions: native -- a drag that ends outside the field is the gesture under test
    await page.mouse.move(field.x + 60, field.y + 10);
    await page.mouse.down();
    await page.mouse.move(field.x + 20, field.y + 10, { steps: 4 });
    await page.mouse.move(field.x - 30, field.y + 10, { steps: 6 });
    await page.mouse.up();
    const leftward = await input.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
    );
    expect(leftward.length, "a partial selection").toBeGreaterThan(0);
    expect(leftward.length, "not the whole text").toBeLessThan("alpha bravo charlie".length);
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
    expect(await clipboardText(app)).toBe(leftward);
    await page.keyboard.press("ControlOrMeta+V");
    await expect(input).toHaveValue("alpha bravo charlie");

    // Identical words selected again, in a new range, copy again.
    await input.fill("alpha alpha");
    await keepClipboard(app);
    await input.dblclick({ position: { x: 6, y: 10 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("alpha");
    await keepClipboard(app);
    await input.dblclick({ position: { x: 62, y: 10 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("alpha");

    // A selection that ends in whitespace copies that whitespace untrimmed, and the page's copy handler runs for the
    // release and again for the copy key.
    await input.fill("alpha bravo ");
    const handlerRuns = () =>
      page.evaluate(() => (window as unknown as { draftCopies: number }).draftCopies);
    await page.evaluate(() => {
      (window as unknown as { draftCopies: number }).draftCopies = 0;
      document.addEventListener("copy", () => {
        (window as unknown as { draftCopies: number }).draftCopies += 1;
      });
    });
    await keepClipboard(app);
    // e2e-frame-actions: native -- a triple-click is the gesture under test
    await input.click({ clickCount: 3 });
    await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
    const spaced = await clipboardText(app);
    expect(spaced, "the trailing space is copied").toBe("alpha bravo ");
    await expect.poll(handlerRuns).toBe(1);
    await keepClipboard(app);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboardText(app)).toBe(spaced);
    expect(await handlerRuns()).toBe(2);

    // A double-click on the viewer's picture selects no words: nothing is copied and no copy handler runs.
    await showCard(page, PICTURE_CARD_TITLES.wide);
    await clickInBody(cardBody(page, PICTURE_CARD_TITLES.wide).locator("img").first());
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

// Intent (INA-32): words a card's script selected, not the pointer, are never copied and run no copy handler.
test("Copy on select never copies a card's words, whoever selected them", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [forgedCard],
  });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${FORGED_MARKER}`);
    await input.press("Enter");
    await expect(cardBody(page, FORGED_TITLE).locator("#words")).toBeVisible({
      timeout: 30_000,
    });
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

    await showCard(page, FORGED_TITLE);
    const words = cardBody(page, FORGED_TITLE).locator("#words");
    let box = await words.boundingBox();
    await expect
      .poll(async () => {
        const next = await words.boundingBox();
        const still = next && box && next.x === box.x && next.y === box.y;
        box = next;
        return still;
      })
      .toBe(true);
    if (!box) throw new Error("The card's words are not on screen");
    await keepClipboard(app);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(1_000);
    expect(await clipboardText(app), "the card selected everything, the pointer only some").toBe(
      KEPT,
    );

    // A field whose own script selects its whole value as the pointer lets go: only a part was dragged.
    const field = cardBody(page, FORGED_TITLE).locator("#field");
    const at = await field.boundingBox();
    if (!at) throw new Error("The card's field is not on screen");
    await keepClipboard(app);
    await page.mouse.move(at.x + 10, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + 60, at.y + at.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1_000);
    expect(await clipboardText(app), "the field selected its whole value, the pointer part").toBe(
      KEPT,
    );
    const copies = () =>
      cardBody(page, FORGED_TITLE)
        .locator("#words")
        .evaluate(() => document.body.dataset.copies ?? "0");
    expect(await copies(), "the card's copy handler ran for words the person did not select").toBe(
      "0",
    );

    // A double-click that drags, in the field the card selects whole: the selection is wider than the words under the pointer.
    await page.mouse.move(at.x + 10, at.y + at.height / 2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.move(at.x + 40, at.y + at.height / 2, { steps: 4 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(1_000);
    expect(
      await clipboardText(app),
      "the field selected its whole value, the pointer two words",
    ).toBe(KEPT);

    // A password's value is never laid out in the document for the reader's measuring, by a press or a drag.
    const secret = await cardBody(page, FORGED_TITLE).locator("#secret").boundingBox();
    if (!secret) throw new Error("The card's password field is not on screen");
    await page.mouse.move(secret.x + 10, secret.y + secret.height / 2);
    await page.mouse.down();
    await page.mouse.move(secret.x + 60, secret.y + secret.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    await page.waitForTimeout(1_000);
    expect(await clipboardText(app), "a password never copies").toBe(KEPT);
    expect(
      await cardBody(page, FORGED_TITLE)
        .locator("#words")
        .evaluate(() => document.body.dataset.leaks ?? "0"),
      "the password's text was put into the document",
    ).toBe("0");

    const plain = cardBody(page, FORGED_TITLE).locator("#plain");
    const own = await plain.boundingBox();
    if (!own) throw new Error("The card's plain field is not on screen");
    await page.mouse.move(own.x + 10, own.y + own.height / 2);
    await page.mouse.down();
    await page.mouse.move(own.x + 90, own.y + own.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1_000);
    const afterField = await clipboardText(app);
    expect(afterField === KEPT, "a card's own field is left to regular Copy").toBe(true);
    expect(await copies(), "no copy handler ran in the card").toBe("0");
  } finally {
    await launched.close();
  }
});

// Intent (INA-32 clicks-too): double-clicking a task key copies the whole key, where the key is a link that a click opens.
test("Copy on select copies a task key whole from a card title, and leaves a framed link to open as before", async () => {
  const userDataDir = scratchDir("infinitary-copy-on-select-keys-");
  const db = openDatabase(userDataDir);
  let key = "";
  let TITLE = "";
  try {
    const tasks = new TaskService({ db, strict: true });
    const ledger = seedTask(tasks, {
      id: "copy-key-ledger",
      title: "Reconcile the walrus ledger",
      status: "queued",
      startPolicy: "on-request",
    });
    key = ledger.key;
    TITLE = `Plan the work on ${key}`;
    new CardStore(db).upsert({
      id: "card-copy-key-1",
      taskId: ledger.id,
      author: "crewmate",
      priority: 20,
      title: TITLE,
      meta: "crewmate 1",
      body: `<p>Read the reconciliation in ${key} before the summary.</p>`,
      status: "ready",
      createdAt: Date.now(),
      actions: [],
    });
  } finally {
    db.close();
  }
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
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
    await showCard(page, TITLE);
    await stageAtRest(page);
    const link = linkedTaskKeys(cardBody(page, TITLE)).first();
    await expect(link).toHaveText(key);
    // A framed link opens as before, and a double-click there copies nothing by itself.
    await keepClipboard(app);
    // e2e-frame-actions: native -- a double-click on the link is the gesture under test
    await link.dblclick({ position: { x: 3, y: 6 } });
    await page.waitForTimeout(1_000);
    expect(await clipboardText(app)).toBe(KEPT);
    await showCard(page, TITLE);
    // While a drawing leaves the stage, a shield takes the clicks meant for the card held behind it (docs/renderer.md), so a native press waits for the stage to rest.
    await stageAtRest(page);
    // e2e-frame-actions: native -- a single click on the link is the gesture under test
    await link.click({ position: { x: 3, y: 6 } });
    await expect(recordCard(page)).toBeVisible();
    await showCard(page, TITLE);
    await stageAtRest(page);
    // The same key drawn by the window itself, in the card's title.
    const heading = taskKeyLinks(shownCard(page, TITLE)).first();
    await expect(heading).toHaveText(key);
    // The key settles under the pointer first, so both presses of each double-click land on the same link.
    await heading.hover({ position: { x: 3, y: 6 } });
    await page.waitForTimeout(800);
    for (const x of [3, 12]) {
      await keepClipboard(app);
      // e2e-frame-actions: native -- a double-click on the link is the gesture under test
      await heading.dblclick({ position: { x, y: 6 } });
      await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
      expect(await clipboardText(app), `title: double-click ${x}px into the key`).toBe(key);
    }
    // A double-click copied and opened nothing; a single click still opens the task.
    await expect(shownCard(page, TITLE)).toBeVisible();
    await heading.click();
    await expect(recordCard(page)).toBeVisible();
  } finally {
    await launched.close();
  }
});

// Intent (INA-32, round-18 choice): a framed link opens as before, with Copy on select on or off:
// Enter and a single click each open the task with no wait for a double-click, and copy nothing.
// The window's waits of 100 ms or more are dropped, so a deferred open never fires and only an open the app runs at once
// shows the record card. It proves the open is not deferred; it does not count opens, which the stage coalesces,
// and the clipboard is read once the record shows, since a late copy has no signal to wait on.
test("Copy on select opens a framed link's Enter and single click while the window's long waits are dropped", async () => {
  const userDataDir = scratchDir("infinitary-copy-on-select-open-");
  const db = openDatabase(userDataDir);
  let key = "";
  let TITLE = "";
  try {
    const tasks = new TaskService({ db, strict: true });
    const ledger = seedTask(tasks, {
      id: "copy-open-ledger",
      title: "Reconcile the otter ledger",
      status: "queued",
      startPolicy: "on-request",
    });
    key = ledger.key;
    TITLE = `Open ${key} from its card`;
    new CardStore(db).upsert({
      id: "card-copy-open-1",
      taskId: ledger.id,
      author: "crewmate",
      priority: 20,
      title: TITLE,
      meta: "crewmate 1",
      body: `<p>Read the reconciliation in ${key} before the summary.</p>`,
      status: "ready",
      createdAt: Date.now(),
      actions: [],
    });
  } finally {
    db.close();
  }
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    const setSwitch = async (on: boolean) => {
      await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
      await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
      const copy = page.getByRole("switch", {
        name: m.settingsAppearanceCopyOnSelect(),
        exact: true,
      });
      if ((await copy.isChecked()) !== on) await pressKey(copy, "Space");
      if (on) await expect(copy).toBeChecked();
      else await expect(copy).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(copy).toHaveCount(0);
    };
    for (const on of [false, true]) {
      await setSwitch(on);
      for (const how of ["Enter", "click"] as const) {
        await showCard(page, TITLE);
        await stageAtRest(page);
        const link = linkedTaskKeys(cardBody(page, TITLE)).first();
        await expect(link).toHaveText(key);
        await keepClipboard(app);
        await page.evaluate(() => {
          const w = window as unknown as {
            realSetTimeout: typeof setTimeout;
          };
          w.realSetTimeout = window.setTimeout;
          // Every wait of 100 ms or more is dropped; a link that waits for a double-click never opens.
          window.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => {
            if ((ms ?? 0) < 100) return w.realSetTimeout(fn, ms, ...args);
            return 0; // dropped, never run
          }) as typeof setTimeout;
        });
        if (how === "Enter") {
          await pressKey(link, "Enter");
        } else {
          // e2e-frame-actions: native -- a single click on the link is the gesture under test
          await link.click({ position: { x: 3, y: 6 } });
        }
        await expect(recordCard(page), `switch ${on ? "on" : "off"}, ${how}`).toBeVisible();
        await page.evaluate(() => {
          window.setTimeout = (
            window as unknown as { realSetTimeout: typeof setTimeout }
          ).realSetTimeout;
        });
        await expect(recordCard(page)).toHaveCount(1);
        expect(await clipboardText(app)).toBe(KEPT);
      }
    }
  } finally {
    await launched.close();
  }
});

// Intent (INA-32): a channel lost unasked never leaves Copy on select dead while it is on, and off still leaves nothing behind.
test("Copy on select recovers a drag after its channel dropped unasked, and stays off after switching off", async () => {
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
    await pressKey(copy, "Space");
    await expect(copy).toBeChecked();
    const attached = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.webContents.debugger.isAttached()),
      );
    await expect.poll(attached).toBe(true);
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.debugger.detach();
    });
    await expect.poll(attached).toBe(false);
    // The window takes the channel up again by itself, before any press, so the first drag after the loss already copies.
    await expect.poll(attached, { message: "the channel is taken up again unasked" }).toBe(true);
    await keepClipboard(app);
    await dragAcross(page, description);
    const dragged = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(dragged.length, "the drag selected words").toBeGreaterThan(0);
    await expect
      .poll(() => clipboardText(app), {
        message:
          "the first drag after the channel is taken up again copies exactly the words it selected",
      })
      .toBe(dragged);
    await pressKey(copy, "Space");
    await expect(copy).not.toBeChecked();
    await expect.poll(attached).toBe(false);
    await keepClipboard(app);
    await dragAcross(page, description);
    await page.waitForTimeout(1_000);
    expect(await clipboardText(app), "off: nothing copies and no channel is held").toBe(KEPT);
  } finally {
    await launched.close();
  }
});

// Intent (INA-32): a triple-click copies what the copy key would have copied, and the choice to copy on select is the
// person's saved setting: it is still on after the app restarts, and off stays off.
test("Copy on select's triple-click matches the copy key, and the switch stays as saved across a restart", async () => {
  const userDataDir = scratchDir("infinitary-copy-on-select-restart-");
  const description = m.settingsAppearanceCopyOnSelectDescription();
  const openRow = async (page: Page) => {
    await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
    await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
    return page.getByRole("switch", { name: m.settingsAppearanceCopyOnSelect(), exact: true });
  };
  const first = await launchApp({ userDataDir });
  try {
    const { app, page } = first;
    const copy = await openRow(page);
    await expect(copy).not.toBeChecked();
    await pressKey(copy, "Space");
    await expect(copy).toBeChecked();

    await keepClipboard(app);
    // e2e-frame-actions: native -- a triple-click is the gesture under test
    await page
      .getByRole("tabpanel")
      .getByText(description, { exact: true })
      .click({ clickCount: 3 });
    await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
    const automatic = await clipboardText(app);
    const automaticHtml = await clipboardHtml(app);
    expect(automatic.trim()).toBe(description);
    expect(automaticHtml, "formatted content was copied too").toContain(description);
    // The copy key on the same highlight puts the same text and the same formatting on the clipboard.
    await keepClipboard(app);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboardText(app)).toBe(automatic);
    expect(await clipboardHtml(app)).toBe(automaticHtml);
  } finally {
    await first.close();
  }
  const second = await launchApp({ userDataDir });
  try {
    const copy = await openRow(second.page);
    await expect(copy, "on survives a restart").toBeChecked();
    await pressKey(copy, "Space");
    await expect(copy).not.toBeChecked();
  } finally {
    await second.close();
  }
  const third = await launchApp({ userDataDir });
  try {
    const copy = await openRow(third.page);
    await expect(copy, "off survives a restart").not.toBeChecked();
  } finally {
    await third.close();
  }
});

const PANEL_WORDS = "Panel words to select";
const PANEL_SOURCE = `import { useEffect, useState } from "react";

export default function Panel() {
  const [copies, setCopies] = useState(0);
  useEffect(() => {
    const count = () => setCopies((n) => n + 1);
    document.addEventListener("copy", count);
    return () => document.removeEventListener("copy", count);
  }, []);
  return (
    <div>
      <p id="words" style={{ display: "inline-block" }}>${PANEL_WORDS}</p>
      <p id="copies" data-copies={copies}>copies: {copies}</p>
    </div>
  );
}
`;

// Intent (INA-32, round-18 decision): an installed panel selects text itself, so it gets regular Copy: the copy key on
// the drag's own highlight copies the words and runs the panel's handler once. That no automatic copy happened is checked
// only at the moment the highlight reads back, which does not prove the release had settled.
test("Copy on select leaves an installed panel's words to regular Copy", async () => {
  const launched = await launchApp({ scenarios: [installPanel], withMockProvider: true });
  try {
    const { app, page } = launched;
    const folder = join(scratchDir("infinitary-copy-on-select-panel-"), "selector");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "manifest.json"),
      JSON.stringify({ name: "Selector", version: "1.0.0", title: "Words" }),
    );
    writeFileSync(join(folder, "panel.tsx"), PANEL_SOURCE);
    const input = promptInput(page);
    await input.click();
    await input.fill(`${ADD_PANEL_PROMPT_MARKER}${folder}`);
    await input.press("Enter");
    await expect(shownCard(page, panelConsentTitle("Words", "Selector"))).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "Add it", exact: true }).click();
    await expect(feedLine(page, panelAddedLine("Words", "Selector"))).toBeVisible({
      timeout: 30_000,
    });

    await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
    await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
    const copy = page.getByRole("switch", {
      name: m.settingsAppearanceCopyOnSelect(),
      exact: true,
    });
    await pressKey(copy, "Space");
    await expect(copy).toBeChecked();
    await page.keyboard.press("Escape");

    // Positive control: with the switch on, this window's reader copies a draft word by itself.
    await input.fill("alpha bravo");
    await keepClipboard(app);
    await input.dblclick({ position: { x: 6, y: 10 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("alpha");

    const body = panelBody(page, "selector");
    const words = body.locator("#words");
    await expect(words).toHaveText(PANEL_WORDS);
    const box = await words.boundingBox();
    if (!box) throw new Error("The panel's words are not on screen");
    await keepClipboard(app);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    // The drag itself selected the panel's words: this is the highlight the copy key must act on.
    await expect
      .poll(() => words.evaluate(() => getSelection()?.toString().trim()))
      .toBe(PANEL_WORDS);
    // Sampled when the highlight reads back, not after a settling wait: the release's copy is not proven to have settled.
    const afterPanel = await clipboardText(app);
    expect(
      afterPanel === KEPT,
      "no automatic copy by the time the drag's highlight reads back",
    ).toBe(true);
    await expect(body.locator("#copies")).toHaveAttribute("data-copies", "0");

    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboardText(app)).toContain(PANEL_WORDS);
    await expect(body.locator("#copies")).toHaveAttribute("data-copies", "1");
  } finally {
    await launched.close();
  }
});
