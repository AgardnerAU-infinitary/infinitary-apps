import koffi from "koffi";
import { hostPlatform } from "../core/platform";

/**
 * macOS's own spelling guesses for a misspelled word, in the spell checker's
 * current language, for the window's right-click menu (docs/keyboard.md,
 * "Spelling in a text field"). Empty off macOS or where AppKit cannot load.
 *
 * Electron leaves its `dictionarySuggestions` empty on a Mac whose spelling
 * is set to Automatic by Language, the system's default: Chromium first asks
 * macOS whether the lone word is misspelled without naming a language, and
 * macOS cannot tell one word's language, so it answers that the word is
 * spelled right and Chromium fetches no guesses. The underline comes from a
 * check of the whole text, which macOS can place, so the word is still
 * underlined and named as misspelled. The guesses here name the spell
 * checker's language, as Chromium's own guess list does.
 */
export function darwinSpellingGuesses(word: string): string[] {
  if (hostPlatform() !== "darwin" || !word) return [];
  try {
    binding ??= bindSpellChecker();
    return binding(word);
  } catch {
    return [];
  }
}

/** One binding per process: koffi declares each signature and struct once. */
let binding: ((word: string) => string[]) | undefined;

function bindSpellChecker(): (word: string) => string[] {
  const objc = koffi.load("/usr/lib/libobjc.A.dylib");
  koffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  const range = koffi.struct("InfinitarySpellingRange", { location: "ulong", length: "ulong" });
  const getClass = objc.func("objc_getClass", "void *", ["str"]);
  const selector = objc.func("sel_registerName", "void *", ["str"]);
  const send = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
  const sendLong = objc.func("objc_msgSend", "long", ["void *", "void *"]);
  const sendCString = objc.func("objc_msgSend", "void *", ["void *", "void *", "str"]);
  const sendIndex = objc.func("objc_msgSend", "void *", ["void *", "void *", "ulong"]);
  const utf8 = objc.func("objc_msgSend", "str", ["void *", "void *"]);
  // guessesForWordRange:inString:language:inSpellDocumentWithTag:
  const sendGuesses = objc.func("objc_msgSend", "void *", [
    "void *",
    "void *",
    range,
    "void *",
    "void *",
    "long",
  ]);

  const NSString = getClass("NSString");
  const checker = send(getClass("NSSpellChecker"), selector("sharedSpellChecker"));
  if (checker == null) throw new Error("AppKit gave no spell checker");

  return (word) => {
    const text = sendCString(
      send(NSString, selector("alloc")),
      selector("initWithUTF8String:"),
      word,
    );
    if (text == null) return [];
    try {
      // NSString counts UTF-16 units, as a JavaScript string's length does.
      const guesses = sendGuesses(
        checker,
        selector("guessesForWordRange:inString:language:inSpellDocumentWithTag:"),
        { location: 0, length: word.length },
        text,
        send(checker, selector("language")),
        0,
      );
      if (guesses == null) return [];
      const count = Number(sendLong(guesses, selector("count")));
      const found: string[] = [];
      for (let at = 0; at < count; at++)
        found.push(
          String(utf8(sendIndex(guesses, selector("objectAtIndex:"), at), selector("UTF8String"))),
        );
      return found;
    } finally {
      send(text, selector("release"));
    }
  };
}
