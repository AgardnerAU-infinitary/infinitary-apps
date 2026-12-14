import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody, cardBodyElement } from "./frames";
import { writeHunspellDictionary } from "./hunspellDictionary";
import { launchApp } from "./launch";
import { mainProcessSettled } from "./mainProcess";
import { promptInput } from "./prompt";
import { focusFrameAfterStage, showCard } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { focusOn, pressWindowKey, runFromSearch, typeAtWindow } from "./windowKeys";
import {
  DISPOSABLE_DESKTOP,
  pickInMenu,
  pickNextMenuByKeys,
  type ShownRow,
  shownMenus,
  shownPlacements,
  watchWindowMenus,
} from "./windowMenu";

/** The menu Show spelling suggestions opens by its key, ⌘;, once it has opened. */
async function menuByKey(app: ElectronApplication): Promise<ShownRow[]> {
  const before = (await shownMenus(app)).length;
  await pressWindowKey(app, ";", ["meta"]);
  await expect.poll(async () => (await shownMenus(app)).length).toBe(before + 1);
  return (await shownMenus(app)).at(-1) ?? [];
}

/**
 * Waits until the page has run every idle callback asked before this one. Chromium checks the
 * words just typed in an idle callback of the page's own, asked as the typing ends, and leaves
 * unchecked a word the caret touches when it runs. Its answer arrives later still, so the menu is
 * read until it holds the suggestions.
 */
async function typingChecked(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => requestIdleCallback(() => done())));
}

/**
 * How a journey reads the menu until the word is marked. A word the check above missed is marked
 * when Chromium checks the whole field again, a second after the last edit or selection change,
 * and each try selects the word, so tries are spaced past that second.
 */
const UNTIL_MARKED = { intervals: [2000], timeout: 15_000 };

/**
 * Puts the caret at the end, `words` words back from there, then `into` letters into that word,
 * as a person moves it by the keyboard: Command+Down and Option+Left on a Mac, Control+End and
 * Control+Left elsewhere.
 */
async function caretBack(page: Page, words: number, into = 0): Promise<void> {
  const mac = process.platform === "darwin";
  await page.keyboard.press(mac ? "Meta+ArrowDown" : "Control+End");
  for (let word = 0; word < words; word++)
    await page.keyboard.press(mac ? "Alt+ArrowLeft" : "Control+ArrowLeft");
  for (let letter = 0; letter < into; letter++) await page.keyboard.press("ArrowRight");
}

/**
 * Intent: infinitary-labs/infinitary-apps#1425: the message box underlines a misspelled word but
 * gave no way to fix it. The review settled that a Mac reaches the suggestions from the keyboard
 * ("Every feature works from the keyboard", docs/keyboard.md), and the person chose "Use nearby
 * text to choose the language" for a draft that mixes languages. Show spelling suggestions opens
 * the window's menu for the word at the caret in the real message box, by its key and from command
 * search, and a suggestion picked in it replaces the word: in the real native menu by Down and
 * Return, and in a watched menu for the rest.
 * Mac only: macOS's own spell checker marks and guesses the words; the Linux case is below.
 */
test.describe("spelling suggestions from the keyboard", { tag: MAC_ONLY_TAG }, () => {
  test.skip(process.platform !== "darwin", "macOS's own spell checker marks the words");

  test("Show spelling suggestions corrects the word at the caret in the message box", async () => {
    const a = await launchApp({ withMockProvider: true });
    try {
      const prompt = promptInput(a.page);
      await expect(prompt).toBeVisible();
      await mainProcessSettled(a.app);

      // Data: a misspelled word of the request's own picture, typed key by key as a person types
      // it, so the field marks it as it does while the person writes. The caret goes back inside
      // the word, where it lands when a person arrows back to fix it, and the real menu is picked
      // by Down and Return. Each try opens the menu again until the word is marked.
      await focusOn(prompt);
      await typeAtWindow(a.app, "In parallell what ");
      await typingChecked(a.page);
      await expect
        .poll(async () => {
          const value = await prompt.inputValue();
          if (value !== "In parallell what ") return value;
          await pickNextMenuByKeys(a.app, "replace:parallel");
          await caretBack(a.page, 2, 4);
          await pressWindowKey(a.app, ";", ["meta"]);
          return prompt.inputValue();
        }, UNTIL_MARKED)
        .toBe("In parallel what ");

      // A German sentence in an English draft gets German guesses, here from command search.
      await watchWindowMenus(a.app);
      await prompt.fill("");
      await focusOn(prompt);
      await typeAtWindow(a.app, "We worked late. Danach haben wir einen Fehlr gefunden ");
      await typingChecked(a.page);
      await caretBack(a.page, 2);
      await expect
        .poll(async () => await menuByKey(a.app), UNTIL_MARKED)
        .toContainEqual({ id: "add-to-dictionary", enabled: true });
      const byKey = (await shownMenus(a.app)).at(-1) ?? [];
      // The window leads its menu with the suggestions and Add to Dictionary, and opens it at the
      // word, where the keyboard is, not at the pointer.
      const add = byKey.findIndex((row) => row !== "separator" && row.id === "add-to-dictionary");
      expect(add).toBeGreaterThan(0);
      expect(
        byKey.slice(0, add).every((row) => row !== "separator" && row.id.startsWith("replace:")),
      ).toBe(true);
      expect(byKey[add + 1]).toBe("separator");
      expect((await shownPlacements(a.app)).at(-1)).toEqual({
        x: expect.any(Number),
        y: expect.any(Number),
        sourceType: "keyboard",
      });
      const opened = (await shownMenus(a.app)).length;
      await runFromSearch(a.app, a.page, "spelling.suggest");
      await expect.poll(async () => (await shownMenus(a.app)).length).toBe(opened + 1);
      expect((await shownMenus(a.app)).at(-1)).toContainEqual({
        id: "replace:Fehler",
        enabled: true,
      });
      // A bug this journey found: a pick made while the page was busy past the half second the
      // menu waits for it did nothing. The page here stays busy for 800 ms as the pick arrives.
      await a.page.evaluate(() => {
        setTimeout(() => {
          const until = Date.now() + 800;
          while (Date.now() < until);
        });
      });
      await pickInMenu(a.app, "replace:Fehler");
      await expect(prompt).toHaveValue("We worked late. Danach haben wir einen Fehler gefunden ");

      // A bug this journey found: a suggestion picked for a word typed a moment ago, before
      // Chromium marked it, did nothing. Here the menu opens and its pick lands right after typing.
      await prompt.fill("");
      await focusOn(prompt);
      await typeAtWindow(a.app, "In parallell what ");
      await caretBack(a.page, 2, 4);
      expect(await menuByKey(a.app)).toContainEqual({ id: "replace:parallel", enabled: true });
      await pickInMenu(a.app, "replace:parallel");
      await expect(prompt).toHaveValue("In parallel what ");
    } finally {
      await a.close();
    }
  });
});

/** Waits until the main process and the page have handled what the command sent them. */
async function windowSettled(app: ElectronApplication, page: Page): Promise<void> {
  await mainProcessSettled(app);
  await typingChecked(page);
  await mainProcessSettled(app);
}

type HeldSpelling = {
  asked: number;
  meanwhile: string | null;
  waiting: (() => void)[];
  restore: () => void;
};

/**
 * Holds the window's own spell checker's answers to Show spelling suggestions on their way back to
 * the main process, counting each one asked: each waits until the page has run the script last
 * named by `spellingMeanwhile`, or, with none named, until `releaseSpelling`. So the journey moves
 * the caret or focus while the command waits for an answer. The spell checker still answers at
 * once.
 */
async function holdSpelling(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const own = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().startsWith("file:"),
    );
    if (!own) throw new Error("App window missing");
    const contents = own.webContents;
    const original = contents.executeJavaScriptInIsolatedWorld.bind(contents);
    const held: HeldSpelling = {
      asked: 0,
      meanwhile: null,
      waiting: [],
      restore: () => {
        contents.executeJavaScriptInIsolatedWorld = original;
      },
    };
    (globalThis as { heldSpelling?: HeldSpelling }).heldSpelling = held;
    contents.executeJavaScriptInIsolatedWorld = (world, scripts, userGesture) => {
      // Electron refuses an undefined gesture.
      const answer =
        userGesture === undefined
          ? original(world, scripts)
          : original(world, scripts, userGesture);
      if (!scripts.some((script) => script.code.includes("infinitary.spelling"))) return answer;
      held.asked += 1;
      if (held.meanwhile !== null)
        return contents.mainFrame.executeJavaScript(held.meanwhile).then(() => answer);
      return new Promise((resolve, reject) =>
        held.waiting.push(() => void answer.then(resolve, reject)),
      );
    };
  });
}

async function spellingMeanwhile(app: ElectronApplication, script: string | null): Promise<void> {
  await app.evaluate((_electron, script) => {
    const held = (globalThis as { heldSpelling?: HeldSpelling }).heldSpelling;
    if (held) held.meanwhile = script;
  }, script);
}

async function spellingAsked(app: ElectronApplication): Promise<number | undefined> {
  return app.evaluate(() => (globalThis as { heldSpelling?: HeldSpelling }).heldSpelling?.asked);
}

async function releaseSpelling(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const held = (globalThis as { heldSpelling?: HeldSpelling }).heldSpelling;
    for (const go of held?.waiting.splice(0) ?? []) go();
    held?.restore();
  });
}

/**
 * The journey's own en-US dictionary: the words it types, spelled right, and `parallels`, so the
 * misspelled `parallell` gets two suggestions, `parallel` first (one letter too many), then
 * `parallels` (one letter changed), and picking the second takes a Down in the menu.
 */
const WORDS = ["in", "parallel", "parallels", "what"];
const RULES = ["TRY esianrtolcdugmphbyfvkwzESIANRTOLCDUGMPHBYFVKWZ'"];

/**
 * A first mate card whose body holds a text field, a field in a card's own frame, and a second
 * card behind it, whose page the stage prepares while the first one shows, as with any card that
 * is not the last one.
 */
const CARD_TITLE = "Note the survey's start";

function seedCards(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    cards.upsert({
      id: "survey-questions",
      author: "firstmate",
      meta: "firstmate",
      title: "Survey questions ready",
      priority: 20,
      status: "ready",
      createdAt: Date.now(),
      body: "<p>The survey asks three questions.</p>",
      actions: [],
    });
    cards.upsert({
      id: "survey-note",
      author: "firstmate",
      meta: "firstmate",
      title: CARD_TITLE,
      priority: 20,
      status: "ready",
      createdAt: Date.now(),
      body: '<label>Where it starts <textarea name="start" rows="3"></textarea></label>',
      actions: [{ id: "go", label: "Start the survey", default: true }],
    });
  } finally {
    db.close();
  }
}

/**
 * Intent: infinitary-labs/infinitary-apps#1425 on Linux, where the review asked to see the command
 * open the edit menu with spelling rows and correct a marked word by keys in the real native menu,
 * in the message box and in a card's own frame, which no key the window presses reaches, and open
 * no menu outside a text field. Chromium checks the words with Hunspell there: it reads the
 * dictionary from the window's `Dictionaries` folder and downloads it only when it is missing, so
 * the journey seeds the dictionary and points downloads at a closed local port, and never reaches
 * the network. The app runs on its own screen, where the native menu is picked by keys only on
 * `DISPOSABLE_DESKTOP`.
 */
test.describe("spelling suggestions from the keyboard on Linux", () => {
  test.skip(process.platform !== "linux", "Chromium's Hunspell marks the words on Linux");

  test("Show spelling suggestions corrects the word at the caret, in a card too, and does nothing outside a text field", async () => {
    const userDataDir = scratchDir("infinitary-spelling-");
    mkdirSync(join(userDataDir, "Dictionaries"));
    // Chromium names the en-US dictionary it reads by its own version of it.
    writeHunspellDictionary(join(userDataDir, "Dictionaries", "en-US-10-1.bdic"), WORDS, RULES);
    seedCards(userDataDir);
    const a = await launchApp({ withMockProvider: true, userDataDir, ownScreen: true });
    try {
      // Chromium reads the seeded folder only where it is the window's own userData.
      const used = await a.app.evaluate(({ app }) => app.getPath("userData"));
      expect(realpathSync(used)).toBe(realpathSync(userDataDir));
      await a.app.evaluate(({ BrowserWindow }) => {
        const own = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().startsWith("file:"),
        );
        if (!own) throw new Error("App window missing");
        own.webContents.session.setSpellCheckerDictionaryDownloadURL("http://127.0.0.1:9/");
        own.webContents.session.setSpellCheckerLanguages(["en-US"]);
      });
      const prompt = promptInput(a.page);
      await expect(prompt).toBeVisible();
      await mainProcessSettled(a.app);
      const fixed = DISPOSABLE_DESKTOP ? "In parallels what " : "In parallell what ";

      // Data: the misspelled word of the request's own picture, typed key by key, with the caret
      // moved back inside it by the keyboard, and the real menu's second suggestion picked by Down
      // and Enter, so a menu the arrows never moved in picks the first one instead. Each try opens
      // the menu again until the word is marked.
      await focusOn(prompt);
      await typeAtWindow(a.app, "In parallell what ");
      await typingChecked(a.page);
      await expect
        .poll(async () => {
          const value = await prompt.inputValue();
          if (value !== "In parallell what " || !DISPOSABLE_DESKTOP) return value;
          await pickNextMenuByKeys(a.app, "replace:parallels");
          await caretBack(a.page, 2, 4);
          await pressWindowKey(a.app, ";", ["meta"]);
          return prompt.inputValue();
        }, UNTIL_MARKED)
        .toBe(fixed);

      // The same in the field of a card's own frame, typed there by the keyboard.
      await showCard(a.page, CARD_TITLE);
      await focusFrameAfterStage(a.page, cardBodyElement(a.page, CARD_TITLE));
      const cardField = cardBody(a.page, CARD_TITLE).getByRole("textbox", {
        name: "Where it starts",
      });
      await focusOn(cardField);
      await cardField.pressSequentially("In parallell what ");
      await cardField.evaluate(
        () => new Promise<void>((done) => requestIdleCallback(() => done())),
      );
      await expect
        .poll(async () => {
          const value = await cardField.inputValue();
          if (value !== "In parallell what " || !DISPOSABLE_DESKTOP) return value;
          await pickNextMenuByKeys(a.app, "replace:parallels");
          await caretBack(a.page, 2, 4);
          await pressWindowKey(a.app, ";", ["meta"]);
          return cardField.inputValue();
        }, UNTIL_MARKED)
        .toBe(fixed);

      // The menu leads with the word's suggestions, the one picked above second, and opens where
      // the keyboard is, at the word, not at the pointer.
      await watchWindowMenus(a.app);
      await prompt.fill("");
      await focusOn(prompt);
      await typeAtWindow(a.app, "In parallell what ");
      await typingChecked(a.page);
      await caretBack(a.page, 2, 4);
      await expect
        .poll(async () => await menuByKey(a.app), UNTIL_MARKED)
        .toContainEqual({ id: "replace:parallel", enabled: true });
      expect((await shownMenus(a.app)).at(-1)?.slice(0, 2)).toEqual([
        { id: "replace:parallel", enabled: true },
        { id: "replace:parallels", enabled: true },
      ]);
      expect((await shownPlacements(a.app)).at(-1)).toEqual({
        x: expect.any(Number),
        y: expect.any(Number),
        sourceType: "keyboard",
      });

      // The window's spell checker answers late. The menu opens only while the field is still
      // where the command read it: with the caret moved to the field's end, or focus moved to a
      // button of the same page, while the command waits, none opens; with nothing moved, it leads
      // with the suggestions; and with no answer within half a second it offers the edit rows
      // alone.
      await holdSpelling(a.app);
      const pressHeld = async (asked: number, meanwhile: string | null) => {
        await spellingMeanwhile(a.app, meanwhile);
        await focusOn(prompt);
        await caretBack(a.page, 2, 4);
        const shown = (await shownMenus(a.app)).length;
        await pressWindowKey(a.app, ";", ["meta"]);
        await expect.poll(async () => await spellingAsked(a.app)).toBe(asked);
        if (meanwhile === null)
          await expect.poll(async () => (await shownMenus(a.app)).length).toBe(shown + 1);
        await windowSettled(a.app, a.page);
        return (await shownMenus(a.app)).slice(shown);
      };
      expect((await pressHeld(1, "0")).map((menu) => menu[0])).toEqual([
        { id: "replace:parallel", enabled: true },
      ]);
      const toEnd = `(() => {
        const field = document.activeElement;
        field.setSelectionRange(field.value.length, field.value.length);
      })()`;
      expect(await pressHeld(2, toEnd)).toEqual([]);
      expect(await prompt.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(
        "In parallell what ".length,
      );
      const toButton = `[...document.querySelectorAll("button")]
        .find((button) => !button.disabled && button.checkVisibility())
        ?.focus()`;
      expect(await pressHeld(3, toButton)).toEqual([]);
      expect(await a.page.evaluate(() => document.activeElement?.tagName)).toBe("BUTTON");
      const late = await pressHeld(4, null);
      await releaseSpelling(a.app);
      expect(late).toHaveLength(1);
      // The command leaves the caret as it was, with nothing selected to cut.
      expect(late[0]?.[0]).toEqual({ id: "cut", enabled: false });
      expect(await prompt.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(
        "In para".length,
      );
      expect(await prompt.evaluate((field: HTMLTextAreaElement) => field.selectionEnd)).toBe(
        "In para".length,
      );
      expect(late[0]).not.toContainEqual({ id: "add-to-dictionary", enabled: true });

      // Outside a text field the command opens nothing: with a button holding focus and words
      // selected, a menu would offer Copy. An empty page gives focus back to the message box, so
      // a button holds it.
      const button = await a.page
        .getByRole("button")
        .filter({ visible: true })
        .first()
        .elementHandle();
      await a.page.evaluate((button) => {
        (button as HTMLElement | null)?.focus();
        const words = [...document.querySelectorAll("body *")].find(
          (element) =>
            element.children.length === 0 &&
            element.textContent?.trim() &&
            element.checkVisibility() &&
            !element.closest("textarea, input, [contenteditable], button"),
        );
        if (!words) throw new Error("no words on the page to select");
        getSelection()?.selectAllChildren(words);
      }, button);
      expect(
        await a.page.evaluate(() => ({
          focused: document.activeElement?.tagName,
          selected: getSelection()?.toString().trim() !== "",
        })),
      ).toEqual({ focused: "BUTTON", selected: true });
      const opened = (await shownMenus(a.app)).length;
      await pressWindowKey(a.app, ";", ["meta"]);
      await windowSettled(a.app, a.page);
      expect((await shownMenus(a.app)).length).toBe(opened);
    } finally {
      await a.close();
    }
  });
});
