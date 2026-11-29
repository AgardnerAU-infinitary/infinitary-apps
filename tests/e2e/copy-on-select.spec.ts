import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { type Scenario, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { encodeInBrowser, WORKING_COPY_PICTURES } from "./pictureFixtures";
import { promptInput } from "./prompt";
import { calledTool } from "./providerRequest";
import { linkedTaskKeys, recordCard, taskKeyLinks } from "./rails";
import {
  CARD_PICTURES_PROMPT_MARKER,
  cardPictures,
  PICTURE_CARD_TITLES,
} from "./scenarios/cardPictures";
import { clickInBody, pager, showCard, shownCard } from "./stack";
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

const clipboardFormats = (app: ElectronApplication) =>
  app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML() }));

// Intent (INA-32): cards and drafts copy as the copy key does; the negative cases are asked after the copy would have settled.
test("Copy on select copies a card's words and a draft's words as the copy key does, and a picture viewer's double-click copies nothing", async () => {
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
    await keepClipboard(app);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
    const byRelease = await clipboardFormats(app);
    expect(byRelease.text.trim()).toContain("straight to the clipboard");
    expect(byRelease.html).toMatch(/<(strong|b)\b[^>]*>[^<]*straight to the clipboard/);
    expect(byRelease.html).toMatch(/<(em|i)\b[^>]*>[^<]*formatting/);
    await keepClipboard(app);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
    expect(await clipboardFormats(app)).toEqual(byRelease);

    // A task key is one word to a person: a double-click on either side of its hyphen copies the whole key.
    const key = cardBody(page, title).locator("#key");
    for (const x of [4, 36]) {
      // A click on blank room first puts away the Annotate button the last selection raised.
      // e2e-frame-actions: native -- the feature reads the person's own trusted pointer events
      await cardBody(page, title)
        .locator("body")
        .click({ position: { x: 2, y: 2 } });
      await keepClipboard(app);
      // e2e-frame-actions: native -- a double-click is the gesture under test
      await key.dblclick({ position: { x, y: 8 } });
      await expect.poll(async () => (await clipboardText(app)) !== KEPT).toBe(true);
      expect(await clipboardText(app), `double-click ${x}px into the key`).toBe("INA-37");
    }

    // A draft field: a double-click copies the word, and pasting over it puts the same word back.
    await input.fill("alpha bravo charlie");
    await keepClipboard(app);
    await input.dblclick({ position: { x: 6, y: 10 } });
    await expect.poll(async () => (await clipboardText(app)).trim()).toBe("alpha");
    // The word stays highlighted: nothing about the copy touches the selection.
    expect(
      await input.evaluate((el: HTMLInputElement) =>
        el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
      ),
    ).toBe("alpha");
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
    await page.mouse.move(field.x + 60, field.y + field.height + 30, { steps: 6 });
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

const SCROLLED_MARKER = "show the scrolling copy on select card";
const SCROLLED_TITLE = "Words that scroll under a drag";

/** A crewmate whose card holds a short scrolling list: a drag from its first line scrolls it. */
const scrolledCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(SCROLLED_MARKER)) return undefined;
    if (calledTool(body, "emit_card")) return undefined;
    const lines = Array.from({ length: 30 }, (_, n) => `<p>Line ${n + 1} of the list</p>`).join("");
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            title: SCROLLED_TITLE,
            body: `<div id="list" style="height:90px;overflow:auto">${lines}</div>`,
          },
        },
      ],
    };
  };

// Intent (INA-32): a drag that scrolls the document under the pointer copies from where the person pressed.
test("Copy on select copies a drag that scrolls the words from where the pointer went down", async () => {
  const launched = await launchApp({ withMockProvider: true, scenarios: [scrolledCard] });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${SCROLLED_MARKER}`);
    await input.press("Enter");
    await expect(cardBody(page, SCROLLED_TITLE).locator("#list")).toBeVisible({ timeout: 30_000 });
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

    await showCard(page, SCROLLED_TITLE);
    const list = cardBody(page, SCROLLED_TITLE).locator("#list");
    let box = await list.boundingBox();
    await expect
      .poll(async () => {
        const next = await list.boundingBox();
        const still = next && box && next.x === box.x && next.y === box.y;
        box = next;
        return still;
      })
      .toBe(true);
    if (!box) throw new Error("The card's list is not on screen");
    await keepClipboard(app);
    await page.mouse.move(box.x + 1, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 30, { steps: 4 });
    await page.mouse.wheel(0, 120);
    await page.mouse.move(box.x + 90, box.y + 40, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
    const copied = await clipboardText(app);
    expect(copied.startsWith("Line 1 of the list"), "from where the pointer went down").toBe(true);
    expect(copied).toBe(await list.evaluate(() => String(getSelection())));
  } finally {
    await launched.close();
  }
});

// Intent (INA-32): words a card's script selected, not the pointer, are never copied and run no copy handler.
test("Copy on select never copies words a card's own script selected", async () => {
  const launched = await launchApp({ withMockProvider: true, scenarios: [forgedCard] });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${FORGED_MARKER}`);
    await input.press("Enter");
    await expect(cardBody(page, FORGED_TITLE).locator("#words")).toBeVisible({ timeout: 30_000 });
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
    await page.mouse.move(secret.x + 60, secret.y + secret.height / 2, { steps: 4 });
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
    await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
    const dragged = await clipboardText(app);
    const selected = await plain.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
    );
    expect(dragged, "exactly the words the pointer selected in the field").toBe(selected);
    expect(selected.length).toBeGreaterThan(2);
    expect(selected.length).toBeLessThan("Words in a field the card leaves alone".length);
    expect(await copies()).toBe("1");
  } finally {
    await launched.close();
  }
});

const SUPPRESSED_MARKER = "show the suppressed copy on select card";
const SUPPRESSED_TITLE = "Words the browser was not let select";

/** A crewmate whose card stops the browser selecting, then selects the dragged words itself. */
const suppressedCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(SUPPRESSED_MARKER)) return undefined;
    if (calledTool(body, "emit_card")) return undefined;
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            title: SUPPRESSED_TITLE,
            body: `<p id="stopped">Words whose press the page cancels and selects for itself.</p><p id="plain">Words the browser selects as usual.</p><script>const own = (id) => { const el = document.getElementById(id); document.addEventListener("mousemove", (event) => { if (event.buttons === 1 && event.target === el) getSelection().selectAllChildren(el); }); }; own("stopped"); document.getElementById("stopped").addEventListener("mousedown", (event) => event.preventDefault());</script>`,
          },
        },
      ],
    };
  };

// Intent (INA-32): words the page selected after stopping the browser from selecting are not the person's selection.
test("Copy on select copies nothing where the page stopped the browser selecting and selected for itself", async () => {
  const launched = await launchApp({ withMockProvider: true, scenarios: [suppressedCard] });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${SUPPRESSED_MARKER}`);
    await input.press("Enter");
    await expect(cardBody(page, SUPPRESSED_TITLE).locator("#plain")).toBeVisible({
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
    await showCard(page, SUPPRESSED_TITLE);
    const dragAcrossWords = async (id: string) => {
      const words = cardBody(page, SUPPRESSED_TITLE).locator(id);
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
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(1_000);
    };
    // The card holds focus before the drags, so only the cancelled press, not lost focus, can stop a copy.
    // e2e-frame-actions: native -- the frame must hold real focus for the reader's own focus check
    await cardBody(page, SUPPRESSED_TITLE)
      .locator("body")
      .click({ position: { x: 2, y: 2 } });
    for (const id of ["#stopped"]) {
      await keepClipboard(app);
      await dragAcrossWords(id);
      expect(await clipboardText(app), `${id}: the page, not the browser, selected`).toBe(KEPT);
    }
    // The cancelled presses took no focus into the card: put it back, as a person's click would.
    // e2e-frame-actions: native -- the frame must hold real focus for the reader's own focus check
    await cardBody(page, SUPPRESSED_TITLE)
      .locator("body")
      .click({ position: { x: 2, y: 2 } });
    await keepClipboard(app);
    await dragAcrossWords("#plain");
    await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
    // The positive control made a native selection, and the clipboard holds exactly it.
    const selected = await cardBody(page, SUPPRESSED_TITLE)
      .locator("body")
      .evaluate(() => String(getSelection()));
    expect(selected).toContain("Words the browser selects");
    expect((await clipboardText(app)).trim()).toBe(selected.trim());
  } finally {
    await launched.close();
  }
});

// Intent (INA-32 clicks-too): double-clicking a task key copies the whole key, where the key is a link that a click opens.
test("Copy on select copies a linked task key whole from a card body and from a card title", async () => {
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
    const link = linkedTaskKeys(cardBody(page, TITLE)).first();
    await expect(link).toHaveText(key);
    for (const x of [3, 12]) {
      await keepClipboard(app);
      // e2e-frame-actions: native -- a double-click on the link is the gesture under test
      await link.dblclick({ position: { x, y: 6 } });
      await expect.poll(() => clipboardText(app)).not.toBe(KEPT);
      expect(await clipboardText(app), `double-click ${x}px into the key`).toBe(key);
      await showCard(page, TITLE);
    }
    // Control: a single click on the same framed link, left alone, opens the task after the wait.
    // e2e-frame-actions: native -- a single click on the link is the gesture under test
    await link.click({ position: { x: 3, y: 6 } });
    await expect(recordCard(page)).toBeVisible();
    await showCard(page, TITLE);
    // A link replaced by another carrying the same key during the wait is not the link that was clicked.
    // e2e-frame-actions: native -- a single click on the link is the gesture under test
    await link.click({ position: { x: 3, y: 6 } });
    await link.evaluate((element) => element.replaceWith(element.cloneNode(true)));
    await page.waitForTimeout(1_500);
    await expect(recordCard(page)).toHaveCount(0);
    await showCard(page, TITLE);
    // A link the card took away while its click waited for a possible second click opens nothing.
    // e2e-frame-actions: native -- a single click on the link is the gesture under test
    await link.click({ position: { x: 3, y: 6 } });
    await link.evaluate((element) => element.remove());
    await page.waitForTimeout(1_500);
    await expect(recordCard(page)).toHaveCount(0);
    await expect(shownCard(page, TITLE)).toBeVisible();
    // The same key drawn by the window itself, in the card's title.
    const heading = taskKeyLinks(shownCard(page, TITLE)).first();
    await expect(heading).toHaveText(key);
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
    // The first press after the loss takes the channel up again; a drag after that copies.
    await keepClipboard(app);
    let recovered = false;
    for (let attempt = 0; attempt < 5 && !recovered; attempt += 1) {
      // Words left selected would turn the next press into a drag of them.
      await page.mouse.click(5, 5);
      await dragAcross(page, description);
      await page.waitForTimeout(1_000);
      recovered = (await clipboardText(app)) !== KEPT;
    }
    expect(recovered, "a drag copies again once the channel is taken up").toBe(true);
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
