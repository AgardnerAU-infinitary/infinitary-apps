import { describe, expect, it, vi } from "vitest";
import { type RightClickFacts, windowMenuRows } from "./browserMenu";

vi.mock("electron", () => ({ BrowserWindow: {}, Menu: {} }));

/**
 * Intent: INF-7969's approved plan, part pointer-copy: the window's right-click menu offers Copy
 * over selected words, Cut, Copy, Paste and Select all in a text field as its edit flags allow,
 * and no menu over nothing selected. Each reading is Electron's own `context-menu` facts, read in
 * the app's window from a right click on that place.
 */
describe("the window's right-click menu", () => {
  it("offers Copy alone over words selected in a card", () => {
    const words: RightClickFacts = {
      selectionText: "The Windows installer step stopped after the signing tool answered",
      isEditable: false,
      misspelledWord: "",
      dictionarySuggestions: [],
      editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: true },
    };
    expect(windowMenuRows(words)).toEqual([{ pick: "copy", enabled: true }]);
  });

  it("offers no menu over a card with nothing selected", () => {
    const nothing: RightClickFacts = {
      selectionText: "",
      isEditable: false,
      misspelledWord: "",
      dictionarySuggestions: [],
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
    };
    expect(windowMenuRows(nothing)).toEqual([]);
  });

  it("offers a text field's four edits, greying out what its flags refuse", () => {
    const field: RightClickFacts = {
      selectionText: "",
      isEditable: true,
      misspelledWord: "",
      dictionarySuggestions: [],
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
    };
    expect(windowMenuRows(field)).toEqual([
      { pick: "cut", enabled: false },
      { pick: "copy", enabled: false },
      { pick: "paste", enabled: false },
      "separator",
      { pick: "select-all", enabled: true },
    ]);
  });
});

/**
 * Intent: infinitary-labs/infinitary-apps#1425: a text field underlines a misspelled word but gave
 * no way to fix it, so a right click on the word offers its spelling suggestions and Add to
 * Dictionary above the field's edits. The facts are row-builder fixtures shaped like the
 * `context-menu` facts Electron gave on a Mac for a right click on the underlined word in a plain
 * text field the end-to-end probe added to the main page, with the guesses macOS's spell checker
 * gave for that word in English; a Mac's right click selects the word first, so Cut and Copy can
 * be picked.
 */
describe("the window's right-click menu on a misspelled word", () => {
  const onTheWord = {
    selectionText: "parallell",
    isEditable: true,
    misspelledWord: "parallell",
    editFlags: { canCut: true, canCopy: true, canPaste: false, canSelectAll: true },
  };
  const edits = [
    { pick: "cut", enabled: true },
    { pick: "copy", enabled: true },
    { pick: "paste", enabled: false },
    "separator",
    { pick: "select-all", enabled: true },
  ];

  it("leads with the word's suggestions and Add to Dictionary", () => {
    const misspelled: RightClickFacts = {
      ...onTheWord,
      dictionarySuggestions: ["parallel", "parallels", "parallel's"],
    };
    expect(windowMenuRows(misspelled)).toEqual([
      { pick: { replaceWith: "parallel" }, enabled: true },
      { pick: { replaceWith: "parallels" }, enabled: true },
      { pick: { replaceWith: "parallel's" }, enabled: true },
      { pick: "add-to-dictionary", enabled: true },
      "separator",
      ...edits,
    ]);
  });

  it("says so when the word has no suggestions, and still offers Add to Dictionary", () => {
    const noGuesses: RightClickFacts = { ...onTheWord, dictionarySuggestions: [] };
    expect(windowMenuRows(noGuesses)).toEqual([
      "no-suggestions",
      { pick: "add-to-dictionary", enabled: true },
      "separator",
      ...edits,
    ]);
  });
});
