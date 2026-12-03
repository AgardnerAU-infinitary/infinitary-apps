import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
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
import { atRest } from "./layout";
import { mainProcessSettled } from "./mainProcess";
import { promptInput } from "./prompt";
import { feedLine, hideRecord, linkedTaskKeys, recordCard, taskKeyLinks } from "./rails";
import { ADD_PANEL_PROMPT_MARKER, installPanel } from "./scenarios/installPanel";
import { showCard, shownCard, stageAtRest } from "./stack";
import { pressKey } from "./windowKeys";
import {
  clipboardWords,
  DISPOSABLE_DESKTOP,
  holdOnClipboard,
  pickInMenu,
  rightClickAt,
  shownMenus,
  watchWindowMenus,
} from "./windowMenu";

const earlier = "Invoice copied before entering Settings";

async function openAppearance(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
  await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
  return page.getByRole("switch", { name: m.settingsAppearanceCopyOnSelect(), exact: true });
}

async function enable(page: Page): Promise<void> {
  const control = await openAppearance(page);
  await pressKey(control, "Space");
  await expect(control).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(control).toHaveCount(0);
}

async function drag(page: Page, words: Locator, startInset = 1, endInset = 0): Promise<void> {
  await atRest(words);
  const box = await words.boundingBox();
  if (!box) throw new Error("The text to select is not visible");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + startInset, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - endInset, y, { steps: 12 });
  await page.mouse.up();
}

// Intent: the focused opt-in Appearance switch defaults Off, copies on release while On, and stops when switched Off.
test("Copy on select copies a drag and double-click only while enabled", async () => {
  test.skip(!DISPOSABLE_DESKTOP, "requires the private system clipboard of a Linux CI desktop");
  const { page, app, close } = await launchApp();
  try {
    await mainProcessSettled(app);
    await watchWindowMenus(app);
    const control = await openAppearance(page);
    const description = m.settingsAppearanceCopyOnSelectDescription();
    const words = page.getByText(description, { exact: true });
    await expect(control).not.toBeChecked();
    await holdOnClipboard(app, earlier);
    await drag(page, words);
    expect(await clipboardWords(app)).toBe(earlier);

    await pressKey(control, "Space");
    await expect(control).toBeChecked();
    await page.mouse.click(5, 5);
    expect(await clipboardWords(app)).toBe(earlier);
    await page.mouse.move(5, 5);
    await page.mouse.down();
    await page.mouse.move(40, 5, { steps: 8 });
    await page.mouse.up();
    expect(await clipboardWords(app)).toBe(earlier);
    await drag(page, words);
    await expect.poll(() => clipboardWords(app)).toBe(description);
    expect(await words.evaluate(() => getSelection()?.toString())).toBe(description);

    const label = page.getByText(m.settingsAppearanceCopyOnSelect(), { exact: true });
    await holdOnClipboard(app, earlier);
    await label.dblclick({ position: { x: 4, y: 8 } });
    await expect.poll(() => clipboardWords(app)).toBe("Copy");

    await pressKey(control, "Space");
    await expect(control).not.toBeChecked();
    await holdOnClipboard(app, earlier);
    await drag(page, words);
    expect(await clipboardWords(app)).toBe(earlier);
  } finally {
    await close();
  }
});

// Intent: the focused setting copies precisely the draft selection made with the pointer, never a keyboard selection.
test("a draft drag and the Copy key preserve the same trailing space", async () => {
  test.skip(!DISPOSABLE_DESKTOP, "requires the private system clipboard of a Linux CI desktop");
  const { page, app, close } = await launchApp({ withMockProvider: true });
  try {
    await mainProcessSettled(app);
    await watchWindowMenus(app);
    await enable(page);
    const draft = "Remind me to send the invoice ";
    const prompt = promptInput(page);
    await prompt.fill(draft);
    await holdOnClipboard(app, earlier);
    await prompt.press("Home");
    await prompt.press("Shift+End");
    expect(await clipboardWords(app)).toBe(earlier);
    await page.mouse.click(5, 5);
    expect(await clipboardWords(app)).toBe(earlier);

    await prompt.press("Home");
    const left = await prompt.evaluate((element) =>
      parseFloat(getComputedStyle(element).paddingLeft),
    );
    await drag(page, prompt, left + 1, 2);
    const selection = await prompt.evaluate((element) => {
      const field = element as HTMLTextAreaElement;
      return field.value.slice(field.selectionStart, field.selectionEnd);
    });
    expect(selection).toBe(draft);
    await expect.poll(() => clipboardWords(app)).toBe(draft);
    await holdOnClipboard(app, earlier);
    await prompt.press("ControlOrMeta+C");
    await expect.poll(() => clipboardWords(app)).toBe(draft);
  } finally {
    await close();
  }
});

// Intent: the opt-in setting is saved independently of other Appearance choices, including a later Off.
test("Copy on select preserves both saved states across desktop restarts", async () => {
  const userDataDir = scratchDir("infinitary-copy-on-select-");
  let a = await launchApp({ userDataDir });
  try {
    const control = await openAppearance(a.page);
    await expect(control).not.toBeChecked();
    await pressKey(control, "Space");
    await expect(control).toBeChecked();
    const names = a.page.getByRole("switch", {
      name: m.settingsAppearanceCrewModelNames(),
      exact: true,
    });
    await names.click();
    await expect(names).not.toBeChecked();
  } finally {
    await a.close();
  }
  a = await launchApp({ userDataDir });
  try {
    const control = await openAppearance(a.page);
    await expect(control).toBeChecked();
    await expect(
      a.page.getByRole("switch", { name: m.settingsAppearanceCrewModelNames(), exact: true }),
    ).not.toBeChecked();
    await pressKey(control, "Space");
    await expect(control).not.toBeChecked();
  } finally {
    await a.close();
  }
  a = await launchApp({ userDataDir });
  try {
    await expect(await openAppearance(a.page)).not.toBeChecked();
  } finally {
    await a.close();
  }
});

const taskId = "reconcile-invoice";
const cardTitle = "Reconcile the invoice";
const cardWords = "Match the payment to the invoice.";
const panelWords = "Outstanding invoices by month";

// Intent: the focused setting leaves authored frames and the app's existing task links to their normal interactions.
test("card and panel text keep regular Copy and task links still open", async () => {
  test.skip(!DISPOSABLE_DESKTOP, "requires the private system clipboard of a Linux CI desktop");
  const userDataDir = scratchDir("infinitary-copy-on-select-frames-");
  const db = openDatabase(userDataDir);
  let key: string;
  try {
    const task = seedTask(new TaskService({ db, strict: true }), {
      id: taskId,
      title: cardTitle,
      status: "queued",
      startPolicy: "on-request",
    });
    key = task.key;
    new CardStore(db).upsert({
      id: "reconcile-invoice-card",
      taskId: task.id,
      author: "crewmate",
      priority: 20,
      title: `${key} ${cardTitle}`,
      meta: "crewmate 1",
      body: `<p><span>${cardWords}</span></p><p>Open ${key} for details.</p>`,
      status: "ready",
      createdAt: Date.now(),
      actions: [],
    });
  } finally {
    db.close();
  }

  const title = `${key} ${cardTitle}`;
  const { page, app, close } = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [installPanel],
  });
  try {
    await mainProcessSettled(app);
    await watchWindowMenus(app);
    const folder = join(scratchDir("infinitary-copy-on-select-panel-"), "invoices");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "manifest.json"),
      JSON.stringify({ name: "Invoices", version: "1.0.0", title: "Payments" }),
    );
    writeFileSync(
      join(folder, "panel.tsx"),
      `export default function Panel() { return <span>${panelWords}</span>; }`,
    );
    const prompt = promptInput(page);
    await prompt.fill(`${ADD_PANEL_PROMPT_MARKER}${folder}`);
    await pressKey(prompt, "Enter");
    await showCard(page, panelConsentTitle("Payments", "Invoices"));
    await page.getByRole("button", { name: "Add it", exact: true }).click();
    await expect(feedLine(page, panelAddedLine("Payments", "Invoices"))).toBeVisible();
    await enable(page);
    await showCard(page, title);
    await stageAtRest(page);

    const cardText = cardBody(page, title).getByText(cardWords, { exact: true });
    await holdOnClipboard(app, earlier);
    await drag(page, cardText);
    expect(await cardText.evaluate(() => getSelection()?.toString())).toBe(cardWords);
    expect(await clipboardWords(app)).toBe(earlier);
    await page.getByRole("button", { name: new RegExp(`^${m.cardNoteCopy()}`) }).click();
    await expect(
      page.getByRole("button", { name: new RegExp(`^${m.cardNoteCopied()}`) }),
    ).toBeVisible();
    await expect.poll(() => clipboardWords(app)).toBe(cardWords);
    expect(await cardText.evaluate(() => getSelection()?.toString())).toBe(cardWords);

    await holdOnClipboard(app, earlier);
    const box = await cardText.boundingBox();
    if (!box) throw new Error("The card's selection is not visible");
    await rightClickAt(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await expect.poll(() => shownMenus(app)).toEqual([[{ id: "copy", enabled: true }]]);
    await pickInMenu(app, "copy");
    await expect.poll(() => clipboardWords(app)).toBe(cardWords);

    const panelText = panelBody(page, "invoices").getByText(panelWords, { exact: true });
    await holdOnClipboard(app, earlier);
    await drag(page, panelText);
    expect(await panelText.evaluate(() => getSelection()?.toString())).toBe(panelWords);
    expect(await clipboardWords(app)).toBe(earlier);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboardWords(app)).toBe(panelWords);

    await holdOnClipboard(app, earlier);
    const framed = linkedTaskKeys(cardBody(page, title)).first();
    await expect(framed).toHaveText(key);
    await pressKey(framed, "Enter");
    await expect(recordCard(page)).toHaveAttribute("data-task-record", taskId);
    expect(await clipboardWords(app)).toBe(earlier);
    await hideRecord(page).click();
    await showCard(page, title);
    await stageAtRest(page);
    const drawn = taskKeyLinks(shownCard(page, title)).first();
    await expect(drawn).toHaveText(key);
    await drawn.click();
    await expect(recordCard(page)).toHaveAttribute("data-task-record", taskId);
    expect(await clipboardWords(app)).toBe(earlier);
  } finally {
    await close();
  }
});
