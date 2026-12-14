import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { launchApp } from "./launch";
import { mainProcessSettled } from "./mainProcess";
import { promptInput } from "./prompt";
import { MAC_ONLY_TAG } from "./tags";
import { focusOn, pressWindowKey, runFromSearch, typeAtWindow } from "./windowKeys";
import {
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
 * Puts the caret at the end with Command+Down, `words` words back from there with Option+Left,
 * then `into` letters into that word, as a person moves it by the keyboard.
 */
async function caretBack(page: Page, words: number, into = 0): Promise<void> {
  await page.keyboard.press("Meta+ArrowDown");
  for (let word = 0; word < words; word++) await page.keyboard.press("Alt+ArrowLeft");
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
 * Mac only: macOS's own spell checker marks and guesses the words. On Linux, Chromium's spell
 * checker loads its dictionary from the network on first use, which a journey never reaches.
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
      await pickInMenu(a.app, "replace:Fehler");
      await expect(prompt).toHaveValue("We worked late. Danach haben wir einen Fehler gefunden ");
    } finally {
      await a.close();
    }
  });
});
