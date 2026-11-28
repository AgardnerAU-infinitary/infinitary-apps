import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { FM_THREAD_CARD_TITLE, FM_THREAD_DEFAULT_LABEL } from "./crewCards";
import { conversation } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { encodePng } from "./pictureFixtures";
import { dropFiles, promptInput } from "./prompt";
import { FM_THREAD_PROMPT_MARKER, firstmateThread } from "./scenarios/firstmateThread";
import { cardReply, closeOpenCards, SHOWN_ENTRY, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * Files given to the main input and to a card's reply (docs/composer.md,
 * "Files"). The drops here carry real File objects the browser built from
 * files on disk (`dropFiles`), so Electron's `webUtils.getPathForFile`
 * answers with their true paths. The picker is the real handler with the
 * system sheet stubbed.
 */

let launched: LaunchedApp;
let files: string;

test.beforeAll(async () => {
  files = scratchDir("infinitary-file-drop-files-");
  launched = await launchApp({
    scenarios: [firstmateThread],
    withMockProvider: true,
    userDataDir: scratchDir("infinitary-file-drop-"),
  });
});

test.afterAll(async () => {
  await launched.close();
});

const PNG = encodePng(8, 8, () => [40, 120, 200]);
/** A PDF-shaped file: binary bytes, so it is an unsupported format whatever its name says. */
const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n%"),
  Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0, 1, 2]),
]);
const ZIP = Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0xff, 0xfe]);

function put(name: string, content: Buffer | string): string {
  const path = join(files, name);
  writeFileSync(path, content);
  return path;
}

/** A generated File - what a clipboard or a web page hands over - with no place on disk. */
async function dropGenerated(target: Locator, name: string, bytes: number[]): Promise<void> {
  await target.evaluate(
    (element, { name, bytes }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name));
      for (const type of ["dragenter", "dragover", "drop"]) {
        element.dispatchEvent(
          new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }),
        );
      }
    },
    { name, bytes },
  );
}

const shell = (page: Page) => page.locator("[data-voice-input-shell]");

function sentTexts(): string[] {
  return (launched.mockProvider?.requestBodies() ?? []).flatMap((body) => {
    if (!body.trimStart().startsWith("{")) return [];
    const request = JSON.parse(body) as { messages?: Array<{ role: string; content?: unknown }> };
    return (request.messages ?? []).flatMap((message) => {
      if (message.role !== "user") return [];
      if (typeof message.content === "string") return [message.content];
      if (!Array.isArray(message.content)) return [];
      return message.content.flatMap((part: { type?: string; text?: string }) =>
        part.type === "text" && part.text ? [part.text] : [],
      );
    });
  });
}

test("dropping files on the main input: supported files become chips, unsupported ones become editable paths, and nothing sends", async () => {
  const { page } = launched;
  const input = promptInput(page);
  const notes = "﻿naïve ✓ — résumé\r\n".repeat(4_400).slice(0, 78_438);
  expect(notes.length).toBe(78_438);
  const notesPath = put("notes.csv", notes);
  const picturePath = put("shot.png", PNG);
  const pdfPath = put("My Report été.pdf", PDF);
  const zipPath = put("archive.zip", ZIP);

  await input.click();
  await input.fill("look at these:");
  const before = sentTexts().length;
  await dropFiles(page, shell(page), [pdfPath, notesPath, picturePath, zipPath]);

  await expect(shell(page).locator("[data-voice-input-paste]")).toHaveCount(1);
  await expect(shell(page).locator("[data-voice-input-paste]")).toContainText("notes.csv");
  await expect(shell(page).locator("[data-voice-input-attachment]")).toContainText("shot.png");
  await expect(input).toHaveValue(`look at these:\n${pdfPath}\n${zipPath}`);
  expect(sentTexts().length).toBe(before);

  await input.press("ControlOrMeta+z");
  await expect(input).not.toHaveValue(new RegExp(pdfPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await input.press("ControlOrMeta+Shift+z");
  await expect(input).toHaveValue(`look at these:\n${pdfPath}\n${zipPath}`);

  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect
    .poll(() => sentTexts().some((text) => text.includes("[attached file: notes.csv]")), {
      timeout: 30_000,
    })
    .toBe(true);
  const sent = sentTexts().find((text) => text.includes("[attached file: notes.csv]")) ?? "";
  expect(sent).toContain(pdfPath);
  expect(sent).toContain(zipPath);
  const pointer = /full text: (\S+\.txt)\]/.exec(sent)?.[1];
  expect(pointer).toBeTruthy();
  // The complete bytes, line endings and BOM included, through the managed pointer.
  expect(readFileSync(pointer ?? "").equals(Buffer.from(notes, "utf8"))).toBe(true);

  // The accepted picture has a message-owned copy, private to the app.
  const attachments = join(launched.userDataDir, "attachments");
  await expect.poll(() => existsSync(attachments)).toBe(true);
  const [message] = readdirSync(attachments);
  const [copy] = readdirSync(join(attachments, message ?? ""));
  expect(statSync(join(attachments, message ?? "", copy ?? "")).mode & 0o777).toBe(0o600);
  expect(existsSync(pdfPath) && existsSync(notesPath) && existsSync(picturePath)).toBe(true);
});

test("a file with no place on disk gets an honest note, never a made-up path", async () => {
  const { page } = launched;
  const input = promptInput(page);
  await input.fill("");
  await dropGenerated(shell(page), "clip.pdf", [0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
  await expect(page.locator('[data-composer-notice="file-not-local"]')).toBeVisible();
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "Dismiss notice" }).click();
});

test("the picker follows the same rule, and cancelling it changes nothing", async () => {
  const { page, app } = launched;
  const input = promptInput(page);
  await input.fill("picked:");
  const docPath = put("Q3 plan é.docx", ZIP);
  const textPath = put("log.txt", "one\r\ntwo\r\n");
  await app.evaluate(({ dialog }) => {
    (globalThis as { __pickerCalls?: number }).__pickerCalls = 0;
    dialog.showOpenDialog = (async () => {
      (globalThis as { __pickerCalls?: number }).__pickerCalls =
        ((globalThis as { __pickerCalls?: number }).__pickerCalls ?? 0) + 1;
      return { canceled: true, filePaths: [] };
    }) as typeof dialog.showOpenDialog;
  });
  await page.getByRole("button", { name: "Add files" }).click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __pickerCalls?: number }).__pickerCalls))
    .toBe(1);
  await expect(input).toHaveValue("picked:");
  await expect(shell(page).locator("[data-voice-input-paste]")).toHaveCount(0);

  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: paths,
      })) as typeof dialog.showOpenDialog;
    },
    [docPath, textPath],
  );
  await page.getByRole("button", { name: "Add files" }).click();
  await expect(shell(page).locator("[data-voice-input-paste]")).toContainText("log.txt");
  await expect(input).toHaveValue(`picked:\n${docPath}`);
  // Clear the draft for the next test.
  await shell(page)
    .getByRole("button", { name: /Remove log.txt/ })
    .click();
  await input.fill("");
});

test("a drop that lands elsewhere never navigates or opens the file", async () => {
  const { page } = launched;
  const url = page.url();
  await dropFiles(page, page.locator("body"), [put("stray.txt", "stray")]);
  expect(page.url()).toBe(url);
  await expect(shell(page).locator("[data-voice-input-paste]")).toHaveCount(0);
  await expect(promptInput(page)).toHaveValue("");
});

test("a drop on a card's reply goes to that reply alone, while the main draft stays", async () => {
  const { page } = launched;
  await closeOpenCards(page);
  const main = promptInput(page);
  await main.fill(FM_THREAD_PROMPT_MARKER);
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toBeVisible({
    timeout: 30_000,
  });
  await main.fill("main draft stays");
  const reply = cardReply(page);
  await reply.field.fill("reply words");
  const pdfPath = put("reply doc.pdf", PDF);
  const textPath = put("reply notes.txt", "hello\r\n");
  await dropFiles(page, reply.row, [pdfPath, textPath]);

  await expect(reply.field).toHaveValue(`reply words\n${pdfPath}`);
  await expect(reply.row.locator("[data-voice-input-paste]")).toContainText("reply notes.txt");
  await expect(main).toHaveValue("main draft stays");
  await expect(shell(page).locator("[data-voice-input-paste]")).toHaveCount(0);
  expect(
    sentTexts().some((text) => text.includes(pdfPath) || text.includes("reply notes.txt")),
  ).toBe(false);
  await expect(reply.row.getByRole("button", { name: "Add files to this reply" })).toBeVisible();
});

const FIRST_PNG = encodePng(8, 8, () => [10, 200, 10]);
const SECOND_PNG = encodePng(8, 8, () => [220, 220, 20]);
const PRESSED_PNG = encodePng(8, 8, () => [200, 60, 40]);

// Intent: the captain asked to open a picture he sent in the chat again (INA-18 part 1).
// One journey: the button press needs the card the reply step leaves open, and the stand-in serves that card once.
test("a picture sent in a card's reply, and one sent with a button press, open again from the thread and from Everything", async () => {
  // Two journeys' worth of waits: each had its own minute before they were joined.
  test.setTimeout(120_000);
  const { page } = launched;
  const viewer = page.locator("[data-picture-viewer]");
  const entry = page.locator(SHOWN_ENTRY);
  const reply = cardReply(page);

  await test.step("a reply's picture shows as a copy in the thread, opens by Enter and gives focus back", async () => {
    // This journey owns its card: a fresh one from the first mate, with an empty reply.
    await closeOpenCards(page);
    const main = promptInput(page);
    await main.fill(FM_THREAD_PROMPT_MARKER);
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    // The reply's drafts are kept by card, so clear what an earlier journey left in it.
    for (const chip of await reply.row.locator("[data-voice-input-paste]").all())
      await chip.getByRole("button", { name: /^Remove/ }).click();
    await expect(reply.row.locator("[data-voice-input-paste]")).toHaveCount(0);
    await reply.field.fill("is this the right one?");
    await dropFiles(page, reply.row, [put("sent-again.png", PNG)]);
    await expect(reply.pictures).toHaveCount(1);
    await reply.send.click();

    const copy = entry.locator("[data-sent-picture]");
    await expect(copy).toHaveCount(1, { timeout: 30_000 });
    await expect(entry.locator("[data-thread-message=captain]").last()).not.toContainText(
      "[attached 1 picture",
    );
    await pressKey(copy, "Enter");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img").first()).toHaveAttribute(
      "src",
      `data:image/png;base64,${PNG.toString("base64")}`,
    );
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(copy).toBeFocused();

    // A second reply with two pictures: a mouse press opens one, and the arrow keys page to the other.
    await reply.field.fill("or one of these?");
    await dropFiles(page, reply.row, [put("a.png", FIRST_PNG), put("b.png", SECOND_PNG)]);
    await expect(reply.pictures).toHaveCount(2);
    await reply.send.click();
    // The reply's own line in the thread, not the previous reply's: both copies must be there.
    const thread = entry
      .locator("[data-thread-message]", { hasText: "or one of these?" })
      .locator("[data-sent-picture]");
    await expect(thread).toHaveCount(2, { timeout: 30_000 });
    const firstOfTwo = thread.first();
    const image = viewer.locator("img").first();
    await firstOfTwo.click();
    await expect(image).toHaveAttribute(
      "src",
      `data:image/png;base64,${FIRST_PNG.toString("base64")}`,
    );
    await page.keyboard.press("ArrowRight");
    await expect(image).toHaveAttribute(
      "src",
      `data:image/png;base64,${SECOND_PNG.toString("base64")}`,
    );
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(firstOfTwo).toBeFocused();
  });

  await test.step("a picture left in the reply and sent with a button press opens from Everything", async () => {
    await dropFiles(page, reply.row, [put("pressed.png", PRESSED_PNG)]);
    await expect(reply.pictures).toHaveCount(1);
    await entry.getByRole("button", { name: FM_THREAD_DEFAULT_LABEL }).click();
    await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toHaveCount(0, { timeout: 30_000 });

    // The line above the message box shows the press; any press there opens Everything.
    await page.locator("[data-last-turn-words]", { hasText: FM_THREAD_DEFAULT_LABEL }).click();
    // The copy is looked for in the round that records the press, not among all loaded copies.
    const round = conversation(page).locator('[data-conversation-round][data-kind="choice"]', {
      has: page.getByText(m.shellConversationChose({ label: FM_THREAD_DEFAULT_LABEL })),
    });
    // The reply's own round shows its two pictures too, and opens the first.
    const replied = conversation(page).locator('[data-conversation-round][data-kind="reply"]', {
      has: page.locator("[data-conversation-you]", { hasText: "or one of these?" }),
    });
    // Both pictures survive in the reply's round, not only the first.
    await expect(replied.locator("[data-sent-picture]")).toHaveCount(2, { timeout: 30_000 });
    await pressKey(replied.locator("[data-sent-picture]").first(), "Enter");
    await expect(viewer.locator("img").first()).toHaveAttribute(
      "src",
      `data:image/png;base64,${FIRST_PNG.toString("base64")}`,
    );
    await page.keyboard.press("ArrowRight");
    await expect(viewer.locator("img").first()).toHaveAttribute(
      "src",
      `data:image/png;base64,${SECOND_PNG.toString("base64")}`,
    );
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    const pressed = round.locator("[data-sent-picture]");
    await expect(pressed).toHaveCount(1, { timeout: 30_000 });
    await pressKey(pressed, "Enter");
    await expect(viewer).toBeVisible();
    // The pressed picture's own bytes, which differ from the reply's.
    await expect(viewer.locator("img").first()).toHaveAttribute(
      "src",
      `data:image/png;base64,${PRESSED_PNG.toString("base64")}`,
    );
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(pressed).toBeFocused();
  });

  await test.step("the pressed copy removed from disk shows the quiet tile and opens nothing", async () => {
    // A copy is found by its bytes: the folder names belong to the app.
    const root = join(launched.userDataDir, "attachments");
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => readFileSync(path).equals(PRESSED_PNG));
    expect(files).toHaveLength(1);
    rmSync(files[0] ?? "");
    // A fresh window reads the copy again, as a visit to a past conversation does.
    await page.reload();
    await page.locator("[data-last-turn-words]", { hasText: FM_THREAD_DEFAULT_LABEL }).click();
    const round = conversation(page).locator('[data-conversation-round][data-kind="choice"]', {
      has: page.getByText(m.shellConversationChose({ label: FM_THREAD_DEFAULT_LABEL })),
    });
    await expect(round.getByText(m.cardThreadPictureGone())).toBeVisible({ timeout: 30_000 });
    await expect(round.locator("[data-sent-picture]")).toHaveCount(0);
  });

  await test.step("a message with two pictures shows both in Everything and pages between them", async () => {
    const input = promptInput(page);
    await input.click();
    await input.fill("two screens for you");
    await dropFiles(page, shell(page), [
      put("first.png", FIRST_PNG),
      put("second.png", SECOND_PNG),
    ]);
    await expect(shell(page).locator("[data-voice-input-attachment]")).toHaveCount(2);
    await input.press("Enter");
    const round = conversation(page).locator('[data-conversation-round][data-kind="message"]', {
      has: page.locator("[data-conversation-you]", { hasText: "two screens for you" }),
    });
    const copies = round.locator("[data-sent-picture]");
    await expect(copies).toHaveCount(2, { timeout: 30_000 });
    await pressKey(copies.first(), "Enter");
    const image = viewer.locator("img").first();
    await expect(image).toHaveAttribute(
      "src",
      `data:image/png;base64,${FIRST_PNG.toString("base64")}`,
    );
    await page.keyboard.press("ArrowRight");
    await expect(image).toHaveAttribute(
      "src",
      `data:image/png;base64,${SECOND_PNG.toString("base64")}`,
    );
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(copies.first()).toBeFocused();

    // A message of a picture alone shows the copy in place of the words.
    await dropFiles(page, shell(page), [put("alone.png", PNG)]);
    await expect(shell(page).locator("[data-voice-input-attachment]")).toHaveCount(1);
    await input.press("Enter");
    const aloneRound = conversation(page)
      .locator('[data-conversation-round][data-kind="message"]')
      .last();
    const alone = aloneRound.locator("[data-sent-picture]");
    await expect(alone).toHaveCount(1, { timeout: 30_000 });
    // The copy stands in for the words: the "A picture" placeholder is not drawn beside it.
    await expect(
      aloneRound.locator("[data-conversation-you]", { hasText: m.shellLastTurnPictureOnly() }),
    ).toHaveCount(0);
    await pressKey(alone, "Enter");
    await expect(image).toHaveAttribute("src", `data:image/png;base64,${PNG.toString("base64")}`);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  });
});
