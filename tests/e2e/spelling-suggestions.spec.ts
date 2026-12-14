import { copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { mainProcessSettled } from "./mainProcess";
import { promptInput } from "./prompt";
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
    } finally {
      await a.close();
    }
  });
});

/** Chromium's own en-US Hunspell dictionary as it downloads it, with SCOWL's license beside it. */
const DICTIONARY = join(import.meta.dirname, "../fixtures/spelling/en-US-10-1.bdic");

/**
 * Intent: infinitary-labs/infinitary-apps#1425 on Linux, where the review asked to see the command
 * open the edit menu with spelling rows and correct a marked word by keys in the real native menu,
 * and open no menu outside a text field or once focus left the field before the press arrived.
 * Chromium checks the words with Hunspell there: it reads the dictionary from the window's
 * `Dictionaries` folder and downloads it only when it is missing, so the journey seeds the
 * dictionary and points downloads at a closed local port, and never reaches the network. The
 * native menu is picked by keys only on `DISPOSABLE_DESKTOP`.
 */
test.describe("spelling suggestions from the keyboard on Linux", () => {
  test.skip(process.platform !== "linux", "Chromium's Hunspell marks the words on Linux");

  test("Show spelling suggestions corrects the word at the caret, and does nothing outside a text field", async () => {
    const userDataDir = scratchDir("infinitary-spelling-");
    mkdirSync(join(userDataDir, "Dictionaries"));
    copyFileSync(DICTIONARY, join(userDataDir, "Dictionaries", "en-US-10-1.bdic"));
    const a = await launchApp({ withMockProvider: true, userDataDir });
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

      // Data: the misspelled word of the request's own picture, typed key by key, with the caret
      // moved back inside it by the keyboard, and the real menu picked by Down and Enter. Each try
      // opens the menu again until the word is marked.
      await focusOn(prompt);
      await typeAtWindow(a.app, "In parallell what ");
      await typingChecked(a.page);
      await expect
        .poll(async () => {
          const value = await prompt.inputValue();
          if (value !== "In parallell what " || !DISPOSABLE_DESKTOP) return value;
          await pickNextMenuByKeys(a.app, "replace:parallel");
          await caretBack(a.page, 2, 4);
          await pressWindowKey(a.app, ";", ["meta"]);
          return prompt.inputValue();
        }, UNTIL_MARKED)
        .toBe(DISPOSABLE_DESKTOP ? "In parallel what " : "In parallell what ");

      // The menu leads with the word's suggestions, and Shift+F10 opens it where the keyboard is,
      // at the selection, not at the pointer.
      await watchWindowMenus(a.app);
      await prompt.fill("");
      await focusOn(prompt);
      await typeAtWindow(a.app, "In parallell what ");
      await typingChecked(a.page);
      await caretBack(a.page, 2, 4);
      await expect
        .poll(async () => await menuByKey(a.app), UNTIL_MARKED)
        .toContainEqual({ id: "replace:parallel", enabled: true });
      expect((await shownPlacements(a.app)).at(-1)).toEqual({
        x: expect.any(Number),
        y: expect.any(Number),
        sourceType: "keyboard",
      });

      // With a button holding focus and words outside a field selected, Shift+F10 opens the
      // window's menu with Copy.
      const button = await a.page
        .getByRole("button")
        .filter({ visible: true })
        .first()
        .elementHandle();
      await a.page.evaluate((button) => {
        (globalThis as { offField?: () => void }).offField = () => {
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
        };
      }, button);

      // Focus that leaves the field before the press arrives opens no menu: here the page moves
      // it off the field as the press reaches it, before the press's own default opens the menu.
      await caretBack(a.page, 2, 4);
      await a.page.evaluate(() => {
        const away = (event: KeyboardEvent) => {
          if (event.key !== "F10") return;
          removeEventListener("keydown", away, true);
          (globalThis as { offField?: () => void }).offField?.();
        };
        addEventListener("keydown", away, true);
      });
      const beforeMove = (await shownMenus(a.app)).length;
      await pressWindowKey(a.app, ";", ["meta"]);
      await expect
        .poll(() => a.page.evaluate(() => document.activeElement?.tagName))
        .toBe("BUTTON");
      await mainProcessSettled(a.app);
      await typingChecked(a.page);
      await mainProcessSettled(a.app);
      expect((await shownMenus(a.app)).length).toBe(beforeMove);

      // Outside a text field the command presses nothing, so the page never sees F10. An empty
      // page gives focus back to the message box, so a button holds it.
      await a.page.evaluate(() => {
        const seen: string[] = [];
        (globalThis as { keysSeen?: string[] }).keysSeen = seen;
        document.addEventListener("keydown", (event) => seen.push(event.key), true);
        (globalThis as { offField?: () => void }).offField?.();
      });
      expect(
        await a.page.evaluate(() => ({
          focused: document.activeElement?.tagName,
          selected: getSelection()?.toString().trim() !== "",
        })),
      ).toEqual({ focused: "BUTTON", selected: true });
      const opened = (await shownMenus(a.app)).length;
      await pressWindowKey(a.app, ";", ["meta"]);
      await mainProcessSettled(a.app);
      await typingChecked(a.page);
      await mainProcessSettled(a.app);
      expect(
        await a.page.evaluate(() => (globalThis as { keysSeen?: string[] }).keysSeen),
      ).not.toContain("F10");
      expect((await shownMenus(a.app)).length).toBe(opened);
    } finally {
      await a.close();
    }
  });
});
