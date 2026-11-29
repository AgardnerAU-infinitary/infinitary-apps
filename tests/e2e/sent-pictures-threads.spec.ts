import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { FM_THREAD_CARD_TITLE } from "./crewCards";
import {
  THREAD_CARD_DEFAULT_LABEL,
  THREAD_CARD_TITLE,
  THREAD_PROMPT_MARKER,
  THREAD_PROSE_REPLY,
} from "./crewScripts";
import { conversation } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { encodePng } from "./pictureFixtures";
import { dropFiles, promptInput } from "./prompt";
import { FM_THREAD_PROMPT_MARKER, firstmateThread } from "./scenarios/firstmateThread";
import { threadSettle } from "./scenarios/threadSettle";
import { cardReply, closeOpenCards, shownCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * Pictures a captain sent under a crewmate's card, reopened from its live and past threads and from
 * Everything (INA-18 part 1). The first mate's own card is covered in file-drop.spec.ts; these
 * journeys use the crewmate's card, its closed card, a copy gone from disk or late to arrive, Copy,
 * a picture-only reply on a card with settings, and a round saved before pictures were linked.
 */

let launched: LaunchedApp;
let files: string;
const OLD_CARD = "older-picture-card";
const OLD_WORDS = "this was sent before copies were kept";
const OLD_LINE = `${OLD_WORDS}\n[attached 1 picture: before.png]`;

// Each picture is a different colour, so the exact picture is told by its bytes.
const PICTURES = {
  a: encodePng(8, 8, () => [10, 200, 10]),
  b: encodePng(8, 8, () => [220, 220, 20]),
  form: encodePng(8, 8, () => [120, 40, 160]),
};
const src = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

function put(name: string, content: Buffer): string {
  const path = join(files, name);
  writeFileSync(path, content);
  return path;
}

test.beforeAll(async () => {
  files = scratchDir("infinitary-sent-pictures-files-");
  const userDataDir = scratchDir("infinitary-sent-pictures-");
  // A card closed before pictures were linked: its reply names the file in words only.
  const db = openDatabase(userDataDir);
  const store = new CardStore(db);
  store.upsert({
    id: OLD_CARD,
    title: "An earlier question",
    author: "firstmate",
    priority: 50,
    meta: "firstmate",
    body: "<p>Which one?</p>",
    status: "ready",
    createdAt: Date.now() - 86_400_000,
    actions: [{ id: "this", label: "This one", default: true }],
  });
  store.appendMessage({
    cardId: OLD_CARD,
    who: "captain",
    text: OLD_LINE,
    at: Date.now() - 80_000_000,
  });
  store.resolve(OLD_CARD, "this");
  db.close();
  launched = await launchApp({
    scenarios: [threadSettle, firstmateThread],
    withMockProvider: true,
    userDataDir,
  });
});

test.afterAll(async () => {
  await launched.close();
});

const viewer = (page: Page) =>
  page.getByRole("dialog", { name: m.uiPictureViewerPicturesFrom({ title: THREAD_CARD_TITLE }) });
/** Everything's viewer is titled for the pictures sent, not a card. */
const everyViewer = (page: Page) => page.locator("[data-picture-viewer]");
const sentViewer = (page: Page) => page.getByRole("dialog", { name: m.uiPictureViewerSent() });
const everyShown = (page: Page) => everyViewer(page).locator("img").first();
const shownPicture = (page: Page) => viewer(page).locator("img").first();

/** The saved copy of a picture, found by its bytes: the folder names belong to the app. */
function savedCopy(png: Buffer): string {
  const root = join(launched.userDataDir, "attachments");
  const found = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path).equals(png));
  expect(found).toHaveLength(1);
  return found[0] ?? "";
}

/** Holds the core's read of one picture of a line until the returned release is called. */
async function holdRead(app: ElectronApplication, n: number): Promise<() => Promise<void>> {
  await app.evaluate(({ ipcMain }, held) => {
    const channel = "inf:conversation:picture";
    const handlers = (
      ipcMain as typeof ipcMain & {
        _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
      }
    )._invokeHandlers;
    const original = handlers.get(channel);
    if (!original) throw new Error(`Missing handler: ${channel}`);
    const gate = globalThis as typeof globalThis & { releasePicture?: () => void };
    const open = new Promise<void>((resolve) => {
      gate.releasePicture = resolve;
    });
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      if ((args[0] as { n?: number } | undefined)?.n === held) await open;
      return original(event, ...args);
    });
  }, n);
  return () =>
    app.evaluate(() => {
      (globalThis as typeof globalThis & { releasePicture?: () => void }).releasePicture?.();
    });
}

async function sendReply(page: Page, words: string, pictures: Buffer[], names: string[]) {
  const reply = cardReply(page);
  await reply.field.fill(words);
  await dropFiles(
    page,
    reply.row,
    pictures.map((png, i) => put(names[i] ?? `p${i}.png`, png)),
  );
  await expect(reply.pictures).toHaveCount(pictures.length);
  await reply.send.click();
}

test("a crewmate's card thread, its past thread and Everything reopen the exact pictures sent", async () => {
  test.setTimeout(240_000);
  const { page, app } = launched;
  let cardId = "";

  await test.step("a crewmate card's thread opens a sent picture by mouse, pages, and again by keyboard, under the card's title", async () => {
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${THREAD_PROMPT_MARKER}`);
    await input.press("Enter");
    await expect(shownCard(page, THREAD_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    cardId = (await cardReply(page).row.getAttribute("data-card-reply")) ?? "";
    expect(cardId).toBeTruthy();

    await sendReply(
      page,
      `${THREAD_PROSE_REPLY}\n\ntwo for you`,
      [PICTURES.a, PICTURES.b],
      ["a.png", "b.png"],
    );
    const line = shownEntry(page).locator("[data-thread-message]", { hasText: "two for you" });
    const copies = line.locator("[data-sent-picture]");
    await expect(copies).toHaveCount(2, { timeout: 30_000 });

    await copies.first().click();
    await expect(viewer(page)).toBeVisible();
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.a));
    await page.keyboard.press("ArrowRight");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(copies.first()).toBeFocused();

    // Tab from the first copy reaches the second, which Enter opens at its own picture.
    await page.keyboard.press("Tab");
    await expect(copies.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(copies.nth(1)).toBeFocused();
  });

  await test.step("Copy puts the shown picture, after paging, on the native clipboard", async () => {
    // The clipboard is the disposable Linux CI desktop's, never this computer's (card-pictures.spec.ts).
    // Elsewhere only this step is left out: the rest of the journey needs no clipboard.
    if (!(process.platform === "linux" && process.env.CI === "true")) {
      console.log("NATIVE COPY: left out (not the Linux CI desktop)");
      return;
    }
    const copies = shownEntry(page)
      .locator("[data-thread-message]", { hasText: "two for you" })
      .locator("[data-sent-picture]");
    await copies.first().click();
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.a));
    await page.keyboard.press("ArrowRight");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    const box = await shownPicture(page).boundingBox();
    if (!box) throw new Error("The viewer drew no picture");
    await app.evaluate(({ clipboard }) => clipboard.clear());
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await page
      .getByRole("menu", { name: m.uiPictureViewerMenu() })
      .getByRole("menuitem", { name: m.uiPictureViewerCopyPicture() })
      .click();
    await expect(viewer(page).locator("[data-picture-hint]")).toHaveText(m.uiPictureViewerCopied());
    const onClipboard = () =>
      app.evaluate(({ clipboard }) => {
        const image = clipboard.readImage();
        return { size: image.getSize(), pixels: image.toBitmap().toString("base64") };
      });
    const decoded = (png: Buffer) =>
      app.evaluate(({ nativeImage }, data) => {
        const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
        return { size: image.getSize(), pixels: image.toBitmap().toString("base64") };
      }, png.toString("base64"));
    const second = await decoded(PICTURES.b);
    expect(second.pixels).not.toBe("");
    expect(await decoded(PICTURES.a)).not.toEqual(second);
    await expect.poll(onClipboard).toEqual(second);
    console.log("NATIVE COPY: ran; the clipboard held the second picture's pixels");
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
  });

  await test.step("Everything opens the exact picture from the crewmate card's reply round", async () => {
    await runFromSearch(app, page, "firstmate.reply");
    const round = conversation(page).locator('[data-conversation-round][data-kind="reply"]', {
      has: page.locator("[data-conversation-you]", { hasText: "two for you" }),
    });
    const copies = round.locator("[data-sent-picture]");
    await expect(copies).toHaveCount(2, { timeout: 30_000 });
    await copies.nth(1).click();
    await expect(sentViewer(page)).toBeVisible();
    await expect(everyShown(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("ArrowLeft");
    await expect(everyShown(page)).toHaveAttribute("src", src(PICTURES.a));
    await page.keyboard.press("Escape");
    await expect(everyViewer(page)).toHaveCount(0);
    await expect(copies.nth(1)).toBeFocused();
  });

  await test.step("the closed card's past thread opens the exact pictures by mouse and keyboard under the card's title", async () => {
    await page.keyboard.press("Escape");
    await expect(conversation(page)).toHaveCount(0);
    await shownEntry(page)
      .getByRole("button", { name: THREAD_CARD_DEFAULT_LABEL, exact: true })
      .click();
    await expect(shownCard(page, THREAD_CARD_TITLE)).toHaveCount(0, { timeout: 30_000 });
    await page.evaluate((id) => window.infinitary.cards.showPast(id), cardId);
    const past = page.locator(`[data-past-card="${cardId}"]`);
    await expect(past).toBeVisible();
    const copies = page.locator(
      `[data-past-thread][data-card-thread="${cardId}"] [data-sent-picture]`,
    );
    await expect(copies).toHaveCount(2, { timeout: 30_000 });
    await copies.first().click();
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.a));
    await page.keyboard.press("ArrowRight");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(copies.first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(copies.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(copies.nth(1)).toBeFocused();
  });

  const pastThread = () => page.locator(`[data-past-thread][data-card-thread="${cardId}"]`);
  const showPastAgain = async () => {
    await page.reload();
    await page.evaluate((id) => window.infinitary.cards.showPast(id), cardId);
    await expect(pastThread()).toBeVisible();
  };

  await test.step("a copy that arrives after the viewer opened becomes pageable and the selected picture stays", async () => {
    await page.keyboard.press("Escape");
    // The first picture's read is held, so the second opens alone and the first arrives behind it.
    const release = await holdRead(app, 1);
    await showPastAgain();
    const second = pastThread().locator('[data-sent-picture="2"]');
    await expect(second).toBeVisible({ timeout: 30_000 });
    await expect(pastThread().locator('[data-sent-pending="1"]')).toHaveCount(1);
    await second.click();
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    // A replacement dialog would lose this mark: the late copy must join the open viewer.
    await viewer(page).evaluate((dialog) => dialog.setAttribute("data-test-same-dialog", "yes"));
    await release();
    await expect(pastThread().locator('[data-sent-picture="1"]')).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(viewer(page)).toHaveAttribute("data-test-same-dialog", "yes");
    // The picture on show is the one pressed, whatever arrived before it in the line.
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("ArrowLeft");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.a));
    await page.keyboard.press("ArrowRight");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.b));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
  });

  await test.step("a copy removed from disk shows the quiet tile in the thread and opens nothing", async () => {
    rmSync(savedCopy(PICTURES.b));
    await showPastAgain();
    await expect(pastThread().getByText(m.cardThreadPictureGone())).toBeVisible({
      timeout: 30_000,
    });
    // The other copy of the line still opens; the removed one has nothing to open.
    await expect(pastThread().locator("[data-sent-picture]")).toHaveCount(1);
    await expect(pastThread().locator('[data-sent-picture="1"]')).toBeVisible();
    await expect(pastThread().locator('[data-sent-picture="2"]')).toHaveCount(0);
    await pastThread().getByText(m.cardThreadPictureGone()).click({ force: true });
    await expect(everyViewer(page)).toHaveCount(0);
    await pressKey(pastThread().locator('[data-sent-picture="1"]'), "Enter");
    await expect(shownPicture(page)).toHaveAttribute("src", src(PICTURES.a));
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
  });

  await test.step("Everything keeps a picture-only reply's settings and opens its exact picture; an older round reads as before", async () => {
    await page.reload();
    await closeOpenCards(page);
    const main = promptInput(page);
    await main.fill(FM_THREAD_PROMPT_MARKER);
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    const reply = cardReply(page);
    await dropFiles(page, reply.row, [put("form.png", PICTURES.form)]);
    await expect(reply.pictures).toHaveCount(1);
    await reply.send.click();
    await expect(shownEntry(page).locator("[data-sent-picture]")).toHaveCount(1, {
      timeout: 30_000,
    });
    await runFromSearch(app, page, "firstmate.reply");
    const rounds = conversation(page).locator('[data-conversation-round][data-kind="reply"]');
    // A round saved before copies were kept reads exactly as it did: its words and receipt, nothing to open.
    const older = rounds.filter({ hasText: OLD_WORDS });
    await expect(older).toHaveCount(1);
    await expect(older.locator("[data-conversation-you]")).toHaveText(OLD_LINE);
    await expect(older.locator("[data-sent-picture], [data-sent-pending]")).toHaveCount(0);
    // A picture-only reply on a card with settings keeps the settings and opens its exact picture.
    const form = rounds.filter({ hasText: FM_THREAD_CARD_TITLE });
    await expect(form).toHaveCount(1);
    await expect(form).toContainText('tone: "calm"');
    await expect(form.locator("[data-conversation-you]", { hasText: "attached" })).toHaveCount(0);
    await expect(form.locator("[data-sent-picture]")).toHaveCount(1);
    await pressKey(form.locator("[data-sent-picture]"), "Enter");
    await expect(everyShown(page)).toHaveAttribute("src", src(PICTURES.form));
    await page.keyboard.press("Escape");
    await expect(everyViewer(page)).toHaveCount(0);
  });
});
