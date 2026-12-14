import koffi from "koffi";
import { beforeAll, describe, expect, it } from "vitest";
import { darwinSpellingGuesses } from "./darwinSpelling";

/**
 * Sets this test process's spelling to Automatic by Language, the system's default, in the
 * argument domain of its own defaults, which lives in the process and is never saved, so the
 * cases below do not follow the runner's own spelling settings. AppKit reads the setting when
 * it first makes its spell checker, so it is set before any guess and read back.
 */
function spellAutomaticallyInThisProcess(): boolean {
  const objc = koffi.load("/usr/lib/libobjc.A.dylib");
  koffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  const getClass = objc.func("objc_getClass", "void *", ["str"]);
  const selector = objc.func("sel_registerName", "void *", ["str"]);
  const send = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
  const sendBool = objc.func("objc_msgSend", "bool", ["void *", "void *"]);
  const sendString = objc.func("objc_msgSend", "void *", ["void *", "void *", "str"]);
  const sendNumber = objc.func("objc_msgSend", "void *", ["void *", "void *", "bool"]);
  const sendTwo = objc.func("objc_msgSend", "void", ["void *", "void *", "void *", "void *"]);
  const string = (value: string) =>
    sendString(getClass("NSString"), selector("stringWithUTF8String:"), value);
  const settings = send(getClass("NSMutableDictionary"), selector("dictionary"));
  sendTwo(
    settings,
    selector("setObject:forKey:"),
    sendNumber(getClass("NSNumber"), selector("numberWithBool:"), true),
    string("NSSpellCheckerAutomaticallyIdentifiesLanguages"),
  );
  sendTwo(
    send(getClass("NSUserDefaults"), selector("standardUserDefaults")),
    selector("setVolatileDomain:forName:"),
    settings,
    string("NSArgumentDomain"),
  );
  const checker = send(getClass("NSSpellChecker"), selector("sharedSpellChecker"));
  return sendBool(checker, selector("automaticallyIdentifiesLanguages"));
}

// Intent: infinitary-labs/infinitary-apps#1425: an underlined word offers its spelling
// suggestions. On a Mac set to Automatic by Language, Electron names the misspelled word but
// gives no suggestions, so the menu asks macOS's own spell checker for its guesses.
describe.skipIf(process.platform !== "darwin")("macOS spelling guesses", () => {
  beforeAll(() => {
    expect(spellAutomaticallyInThisProcess()).toBe(true);
  });

  // Data: the misspelled word from the request's own message, checked in English so the result
  // does not follow this Mac's spelling language.
  it("guesses the right spelling of a misspelled word", () => {
    expect(darwinSpellingGuesses("parallell", { language: "en" })).toContain("parallel");
  });

  // Intent: the review's question on a mixed-language draft, where the person chose "Use
  // nearby text to choose the language": macOS reads the word in its own sentence's language.
  // Data: a German sentence after an English one, as a draft that mixes the two reads.
  it("guesses in the language of the sentence around the word", () => {
    const text = "We checked it together. Danach haben wir in der Rechnung einen Fehlr gefunden.";
    const nearby = { text, at: text.indexOf("Fehlr") };
    expect(darwinSpellingGuesses("Fehlr", { nearby })).toContain("Fehler");
  });

  // Intent: the review found that nearby text AppKit cannot copy whole, such as a field's text
  // holding a NUL, would send AppKit a word range past the end of its copy. Such text gets the
  // lone word's guesses instead.
  // Data: the German sentence with a NUL before the word, as a pasted control character leaves it.
  it("guesses for the lone word when AppKit cannot copy the words around it", () => {
    const text = "Danach haben wir in der Rechnung\u0000 einen Fehlr gefunden.";
    const nearby = { text, at: text.indexOf("Fehlr") };
    const lone = darwinSpellingGuesses("Fehlr");
    expect(lone.length).toBeGreaterThan(0);
    expect(darwinSpellingGuesses("Fehlr", { nearby })).toEqual(lone);
  });
});
