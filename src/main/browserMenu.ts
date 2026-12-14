import * as m from "@shared/i18n/messages.generated";
import type { BrowserMenuPick } from "@shared/taskBrowser";
import {
  BrowserWindow,
  type ContextMenuParams,
  Menu,
  type MenuItemConstructorOptions,
  type PopupOptions,
  type WebContents,
  type WebFrameMain,
} from "electron";
import { hostPlatform } from "../core/platform";
import { darwinMisspelled, darwinSpellingGuesses } from "./darwinSpelling";
import { caretWord, inTime, nearbyText, onMenuTarget, onMenuWord } from "./fieldCaret";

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
  const { pick, enabled } = row;
  const click = () => onPick(pick);
  const item: WindowPick = pick;
  return typeof item === "object"
    ? { id: `replace:${item.replaceWith}`, label: item.replaceWith, enabled, click }
    : { id: item, label: LABELS[item](), enabled, click };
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

/** Each window's newest menu request: a newer one leaves an older one's word behind. */
const latestMenus = new WeakMap<WebContents, number>();

/**
 * Starts a menu request in `contents`, answering whether it is still current:
 * the newest request, with focus still in the frame it started in.
 */
function menuRequest(contents: WebContents): () => boolean {
  const request = (latestMenus.get(contents) ?? 0) + 1;
  latestMenus.set(contents, request);
  const focused = contents.focusedFrame;
  return () =>
    latestMenus.get(contents) === request &&
    !contents.isDestroyed() &&
    contents.focusedFrame === focused;
}

/**
 * Pops the window's menu for `facts`, its spelling rows for `facts.misspelledWord`, which the
 * field in `frame` confirmed it is on, or none when it is empty. Each pick acts only while the
 * request is `current`; a spelling pick only while that field still holds the same occurrence.
 */
function showWindowMenu(
  win: BrowserWindow,
  frame: WebFrameMain | null,
  facts: RightClickFacts,
  current: () => boolean,
  placement: Omit<PopupOptions, "window">,
): void {
  const contents = win.webContents;
  const edits: Record<EditPick, () => void> = {
    cut: () => contents.cut(),
    copy: () => contents.copy(),
    paste: () => contents.paste(),
    "select-all": () => contents.selectAll(),
  };
  const word = facts.misspelledWord;
  const rows = windowMenuRows(facts);
  const run = async (pick: WindowPick) => {
    if (typeof pick !== "object" && pick !== "add-to-dictionary") return edits[pick]();
    if (!(await onMenuWord(frame, word))) return;
    if (!current() || !contents.session.isSpellCheckerEnabled()) return;
    // A suggestion replaces the occurrence the field confirmed, in the page's own step that
    // rechecks it, rather than the word Chromium marked misspelled (`replaceMisspelling`) or
    // the window's selection (`replace`): the keyboard's menu checks the word itself, and a word
    // typed a moment ago is not marked yet, and the selection may move to another editor of the
    // frame before a second step lands.
    if (typeof pick === "object") await onMenuWord(frame, word, pick);
    else contents.session.addWordToSpellCheckerDictionary(word);
  };
  if (rows.length === 0 || win.isDestroyed() || !current()) return;
  popEditMenu(
    win,
    rows,
    (pick) => {
      if (current()) void run(pick);
    },
    placement,
  );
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
  contents.on("context-menu", (_event, params) => {
    const current = menuRequest(contents);
    void (async () => {
      const word = params.misspelledWord;
      const read = word
        ? await nearbyText(
            params.frame,
            word,
            { x: params.x, y: params.y },
            contents.isDestroyed() ? 1 : contents.getZoomFactor(),
          )
        : undefined;
      if (read && !read.onWord) return;
      // Spelling rows act on a word only once its field confirmed it is on that word, where the
      // menu opened, and is still there after its frame was placed in the window, so a frame that
      // gave no answer gets the edit rows alone, and a field that moved on meanwhile no menu. Focus
      // may have moved to another field of the frame while it gave no answer, and the window's
      // edits act on whichever field holds focus, so Cut and Paste stay greyed out then; a late
      // first read may even have kept that other field as the target, so only a field confirmed
      // by both reads keeps them.
      const still = read?.onWord ? await onMenuTarget(params.frame, word) : undefined;
      if (still === "moved") return;
      const answered = !word || !!still;
      const nearby = read?.onWord && still?.on === "word" ? read.nearby : undefined;
      const confirmed = nearby ? word : "";
      const guesses =
        confirmed && hostPlatform() === "darwin"
          ? darwinSpellingGuesses(confirmed, { nearby })
          : [];
      // Shift+F10 or the menu key on Windows and Linux open it at the selection, not the pointer.
      const keyboard = params.menuSourceType === "keyboard";
      showWindowMenu(
        win,
        params.frame,
        {
          selectionText: params.selectionText,
          isEditable: params.isEditable,
          editFlags: {
            ...params.editFlags,
            canCut: params.editFlags.canCut && answered && still?.editable !== false,
            canPaste: params.editFlags.canPaste && answered && still?.editable !== false,
          },
          misspelledWord: confirmed,
          dictionarySuggestions: guesses.length > 0 ? guesses : params.dictionarySuggestions,
        },
        current,
        {
          ...(keyboard ? { x: params.x, y: params.y } : {}),
          sourceType: params.menuSourceType,
        },
      );
    })();
  });
}

/**
 * The world Electron runs the window's preload in, apart from its page
 * (`contextIsolation`), where the preload keeps the window's spell checker.
 */
const PRELOAD_WORLD = 999;

/**
 * Whether the window's own spell checker marks `word` misspelled, and its
 * suggestions, read from the window's preload: Windows' and Linux's main
 * process has no spell checker of its own. Not misspelled when the preload
 * gives no answer in time (`inTime`).
 */
async function windowSpelling(
  contents: WebContents,
  word: string,
): Promise<{ misspelled: boolean; suggestions: string[] }> {
  try {
    const answer: unknown = await inTime(
      contents.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD, [
        // i18n-exempt: a preload script, read by no person
        { code: `globalThis[Symbol.for("infinitary.spelling")](${JSON.stringify(word)})` },
      ]),
    );
    const { misspelled, suggestions } = (answer ?? {}) as Record<string, unknown>;
    return misspelled === true && Array.isArray(suggestions)
      ? {
          misspelled,
          suggestions: suggestions.filter((one): one is string => typeof one === "string"),
        }
      : { misspelled: false, suggestions: [] };
  } catch {
    return { misspelled: false, suggestions: [] };
  }
}

/**
 * Show spelling suggestions (`spelling.suggest`, docs/keyboard.md, "Spelling
 * in a text field"): opens the window's own menu for the word the caret
 * touches in the focused text field, in the window's page or a card's or a
 * panel's frame, as a right click on that word opens it, so a Mac, which has
 * no key that opens a right click's menu, and a card's or a panel's frame,
 * which no key the window presses reaches on Windows and Linux, reach a
 * misspelled word's suggestions and Add to Dictionary from the keyboard. The
 * system's spell checker says whether the word is misspelled (macOS's own on
 * a Mac, the window's elsewhere), and the menu opens at the word, with no
 * input sent to the page and the selection left as it is; spelling rows show
 * only where the window and the field let the spell checker check it, as a
 * right click's do. With no text field focused it does nothing, and it opens
 * no menu once focus or the selection moved while it read the field and the
 * word, as the person went on meanwhile, or when the field does not answer in
 * time.
 */
export async function openWindowMenuAtCaret(contents: WebContents): Promise<void> {
  if (contents.isDestroyed()) return;
  const win = BrowserWindow.fromWebContents(contents);
  if (!win) return;
  const current = menuRequest(contents);
  const read = await caretWord(contents);
  if (!read || !current()) return;
  const checked =
    read.editable && read.spellcheck && !!read.word && contents.session.isSpellCheckerEnabled();
  let confirmed = "";
  let suggestions: string[] = [];
  if (checked && hostPlatform() === "darwin") {
    if (darwinMisspelled(read.word, read.nearby)) {
      confirmed = read.word;
      suggestions = darwinSpellingGuesses(confirmed, { nearby: read.nearby });
    }
  } else if (checked) {
    const spelling = await windowSpelling(contents, read.word);
    if (!current()) return;
    if (spelling.misspelled) {
      confirmed = read.word;
      suggestions = spelling.suggestions;
    }
  }
  const still = await onMenuTarget(read.frame, confirmed);
  if (!still || still === "moved" || !current()) return;
  if (still.on !== "word" || !contents.session.isSpellCheckerEnabled()) {
    confirmed = "";
    suggestions = [];
  }
  showWindowMenu(
    win,
    read.frame,
    {
      selectionText: read.word,
      isEditable: true,
      editFlags: {
        canCut: still.editable && still.selected,
        canCopy: still.selected,
        canPaste: still.editable,
        canSelectAll: true,
      },
      misspelledWord: confirmed,
      dictionarySuggestions: suggestions,
    },
    current,
    { ...(read.at ?? {}), sourceType: "keyboard" },
  );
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
