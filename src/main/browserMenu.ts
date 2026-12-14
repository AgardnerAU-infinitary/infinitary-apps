import * as m from "@shared/i18n/messages.generated";
import type { BrowserMenuPick } from "@shared/taskBrowser";
import {
  BrowserWindow,
  type ContextMenuParams,
  Menu,
  type MenuItemConstructorOptions,
  type PopupOptions,
  type WebContents,
} from "electron";
import { darwinSpellingGuesses } from "./darwinSpelling";

/**
 * How long after the menu closes its pick may still arrive: macOS runs a
 * picked item's click after it tells the menu closed.
 */
const PICK_WAIT_MS = 200;

/** An item of the window's own edit menu: the task browser's three and the window's Cut. */
export type EditPick = BrowserMenuPick | "cut";

/**
 * An item of the window's own menu: an edit, a spelling suggestion that
 * replaces the misspelled word, or adding that word to the dictionary.
 */
export type WindowPick = EditPick | "add-to-dictionary" | { replaceWith: string };

const LABELS: Record<EditPick | "add-to-dictionary", () => string> = {
  cut: m.menuEditCut,
  copy: m.menuBrowserCopy,
  paste: m.menuBrowserPaste,
  "select-all": m.menuBrowserSelectAll,
  "add-to-dictionary": m.menuSpellingAddToDictionary,
};

/**
 * The most spelling suggestions the menu lists, as Chromium's own spelling
 * menu lists (`spellcheck::kMaxSuggestions`); macOS may guess many more.
 */
const MOST_SUGGESTIONS = 5;

/**
 * One row of an edit menu: an item that may be greyed out, the greyed-out
 * line saying a misspelled word has no suggestions, or a separator line.
 */
export type WindowMenuRow<P extends WindowPick = WindowPick> =
  | { pick: P; enabled: boolean }
  | "no-suggestions"
  | "separator";

/** What a right click in the window tells of the place it landed (Electron's `context-menu` params). */
export type RightClickFacts = Pick<
  ContextMenuParams,
  "selectionText" | "isEditable" | "misspelledWord" | "dictionarySuggestions"
> & {
  editFlags: Pick<
    ContextMenuParams["editFlags"],
    "canCut" | "canCopy" | "canPaste" | "canSelectAll"
  >;
};

/**
 * The window's right-click menu for where the click landed (docs/keyboard.md,
 * "Copy with the pointer" and "Spelling in a text field"): a text field's
 * Cut, Copy, Paste and Select all, each as the field's own edit flags allow,
 * led on a misspelled word by its suggestions, or a greyed-out line saying it
 * has none, and Add to Dictionary; Copy alone over selected words anywhere
 * else; and no menu, an empty list, for a click on nothing selected.
 */
export function windowMenuRows(facts: RightClickFacts): WindowMenuRow[] {
  const flags = facts.editFlags;
  if (facts.isEditable)
    return [
      ...spellingRows(facts),
      { pick: "cut", enabled: flags.canCut },
      { pick: "copy", enabled: flags.canCopy },
      { pick: "paste", enabled: flags.canPaste },
      "separator",
      { pick: "select-all", enabled: flags.canSelectAll },
    ];
  if (facts.selectionText.trim()) return [{ pick: "copy", enabled: true }];
  return [];
}

function spellingRows(facts: RightClickFacts): WindowMenuRow[] {
  if (!facts.misspelledWord) return [];
  const suggestions = facts.dictionarySuggestions.slice(0, MOST_SUGGESTIONS);
  return [
    ...(suggestions.length > 0
      ? suggestions.map((word) => ({ pick: { replaceWith: word }, enabled: true }))
      : ["no-suggestions" as const]),
    { pick: "add-to-dictionary", enabled: true },
    "separator",
  ];
}

function menuItem<P extends WindowPick>(
  row: WindowMenuRow<P>,
  onPick: (pick: P) => void,
): MenuItemConstructorOptions {
  if (row === "separator") return { type: "separator" };
  if (row === "no-suggestions")
    return { id: row, label: m.menuSpellingNoSuggestions(), enabled: false };
  const { pick } = row;
  return typeof pick === "object"
    ? {
        id: `replace:${pick.replaceWith}`,
        label: pick.replaceWith,
        enabled: row.enabled,
        click: () => onPick(pick),
      }
    : { id: pick, label: LABELS[pick](), enabled: row.enabled, click: () => onPick(pick) };
}

/**
 * The one native edit menu both right-click menus pop, the window's own and
 * the task browser's: `rows` in the shared words, each picked item handed to
 * `onPick`, popped over `window` with `placement`.
 */
function popEditMenu<P extends WindowPick>(
  window: BrowserWindow,
  rows: WindowMenuRow<P>[],
  onPick: (pick: P) => void,
  placement: Omit<PopupOptions, "window"> = {},
): void {
  Menu.buildFromTemplate(rows.map((row) => menuItem(row, onPick))).popup({
    window,
    ...placement,
  });
}

/**
 * Shows the window's own menu for a right click the page left to it, which
 * Electron otherwise answers with none. A view that draws its own menu (the
 * picture viewer, the task's Browser tab) or keeps the right click for itself
 * (the knowledge graph) cancels the page's `contextmenu`, so Electron never
 * tells this one. Each pick runs the window's own edit command in the frame
 * holding focus, which the right click gave the frame it landed in, so the
 * window never reads the clipboard on its own (./security/permissions.ts).
 * A spelling suggestion replaces the misspelled word in that frame, and Add
 * to Dictionary adds the word to the window's spelling dictionary, which on a
 * Mac is the system's own.
 */
export function followWindowMenu(win: BrowserWindow): void {
  const contents = win.webContents;
  const edits: Record<EditPick, () => void> = {
    cut: () => contents.cut(),
    copy: () => contents.copy(),
    paste: () => contents.paste(),
    "select-all": () => contents.selectAll(),
  };
  contents.on("context-menu", (_event, params) => {
    const word = params.misspelledWord;
    const rows = windowMenuRows({
      selectionText: params.selectionText,
      isEditable: params.isEditable,
      editFlags: params.editFlags,
      misspelledWord: word,
      dictionarySuggestions:
        word && params.dictionarySuggestions.length === 0
          ? darwinSpellingGuesses(word)
          : params.dictionarySuggestions,
    });
    const run = (pick: WindowPick) => {
      if (typeof pick === "object") contents.replaceMisspelling(pick.replaceWith);
      else if (pick === "add-to-dictionary") contents.session.addWordToSpellCheckerDictionary(word);
      else edits[pick]();
    };
    if (rows.length === 0) return;
    // Shift+F10 or the menu key on Windows and Linux opens it at the selection, not the pointer.
    const keyboard = params.menuSourceType === "keyboard";
    popEditMenu(
      win,
      rows,
      (pick) => {
        if (!contents.isDestroyed()) run(pick);
      },
      { ...(keyboard ? { x: params.x, y: params.y } : {}), sourceType: params.menuSourceType },
    );
  });
}

/**
 * The window's own Copy, Paste and Select all for a right click a task's
 * page left to the browser (docs/task-browser.md, "Copy"), at the pointer.
 * Only the person's pick in this menu acts, so the window never reads the
 * clipboard on its own (./security/permissions.ts): Paste pastes into the
 * window, whose task browser view hears it as its own paste and carries
 * the words. Answers the pick, or null when the menu closed with none.
 */
export function showBrowserMenu(sender: WebContents): Promise<BrowserMenuPick | null> {
  const window = BrowserWindow.fromWebContents(sender);
  if (!window) return Promise.resolve(null);
  return new Promise((resolve) => {
    const rows: WindowMenuRow<BrowserMenuPick>[] = [
      { pick: "copy", enabled: true },
      { pick: "paste", enabled: true },
      "separator",
      { pick: "select-all", enabled: true },
    ];
    popEditMenu(
      window,
      rows,
      (pick) => {
        if (pick === "paste" && !sender.isDestroyed()) sender.paste();
        resolve(pick);
      },
      { callback: () => setTimeout(() => resolve(null), PICK_WAIT_MS) },
    );
  });
}

/**
 * The card's Copy beside Annotate (docs/card-threads.md, "Pointing at a
 * card"): the window's own copy command, the one its copy key runs, in the
 * frame holding focus, which the press leaves on the card's frame.
 */
export function copyInWindow(sender: WebContents): { ok: true } {
  if (!sender.isDestroyed()) sender.copy();
  return { ok: true };
}
