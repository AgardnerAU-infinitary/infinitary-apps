import koffi from "koffi";
import { hostPlatform } from "../core/platform";

/** The words around a misspelled word: `at` is where the word starts in `text`. */
export type NearbyText = { text: string; at: number };

/**
 * macOS's own spelling guesses for a misspelled word, for the window's
 * right-click menu (docs/keyboard.md, "Spelling in a text field"). Empty off
 * macOS or where AppKit cannot load.
 *
 * Electron often leaves its `dictionarySuggestions` empty on a Mac whose spelling
 * is set to Automatic by Language, the system's default: Chromium first asks
 * macOS whether the lone word is misspelled without naming a language, and
 * macOS cannot tell one word's language, so it answers that the word is
 * spelled right and Chromium fetches no guesses. The underline comes from a
 * check of the whole text, which macOS can place, so the word is still
 * underlined and named as misspelled. Where Electron does give guesses, it
 * reads the lone word too, so a German word in an English draft gets English
 * guesses; the menu asks here on every Mac instead.
 *
 * The guesses are in the language macOS reads the word in among `nearby`, the
 * words around it, as the underline was; without them, or where macOS names
 * none, in the spell checker's own language, which under Automatic by Language
 * may be Multilingual. A caller may name the language instead, such as `en`,
 * without changing the person's preference.
 */
export function darwinSpellingGuesses(
  word: string,
  { nearby, language }: { nearby?: NearbyText; language?: string } = {},
): string[] {
  if (hostPlatform() !== "darwin" || !word) return [];
  const fits =
    nearby !== undefined &&
    Number.isSafeInteger(nearby.at) &&
    nearby.at >= 0 &&
    nearby.at + word.length <= nearby.text.length &&
    nearby.text.slice(nearby.at, nearby.at + word.length) === word;
  try {
    binding ??= bindSpellChecker();
    const guess = binding;
    return (
      (fits ? guess(word, nearby, language) : null) ??
      guess(word, { text: word, at: 0 }, language) ??
      []
    );
  } catch {
    return [];
  }
}

/** `NSTextCheckingTypeSpelling`. */
const SPELLING_CHECK = 2;

/** The guesses, or null where AppKit's copy of `around.text` is not the same text. */
type Binding = (word: string, around: NearbyText, language?: string) => string[] | null;

/** One binding per process: koffi declares each signature and struct once. */
let binding: Binding | undefined;

function bindSpellChecker(): Binding {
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
  // checkString:range:types:options:inSpellDocumentWithTag:orthography:wordCount:
  const sendCheck = objc.func("objc_msgSend", "void *", [
    "void *",
    "void *",
    "void *",
    range,
    "uint64",
    "void *",
    "long",
    // i18n-exempt: a koffi type, read by no person
    "_Out_ void **",
    // i18n-exempt: a koffi type, read by no person
    "_Out_ long *",
  ]);
  // languageForWordRange:inString:orthography:
  const sendLanguage = objc.func("objc_msgSend", "void *", [
    "void *",
    "void *",
    range,
    "void *",
    "void *",
  ]);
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
  const nsString = (value: string) =>
    sendCString(send(NSString, selector("alloc")), selector("initWithUTF8String:"), value);

  /**
   * The language macOS reads the word in among the words around it. It needs
   * the orthography a check of those words finds, and names none without one.
   */
  const languageAround = (text: unknown, wordRange: { location: number; length: number }) => {
    const orthography: unknown[] = [null];
    sendCheck(
      checker,
      selector("checkString:range:types:options:inSpellDocumentWithTag:orthography:wordCount:"),
      text,
      { location: 0, length: Number(sendLong(text, selector("length"))) },
      SPELLING_CHECK,
      null,
      0,
      orthography,
      [0],
    );
    if (orthography[0] == null) return null;
    return sendLanguage(
      checker,
      selector("languageForWordRange:inString:orthography:"),
      wordRange,
      text,
      orthography[0],
    );
  };

  return (word, around, language) => {
    const text = nsString(around.text);
    if (text == null) return null;
    const named = language ? nsString(language) : null;
    try {
      // The C string AppKit reads ends at a NUL and loses an unpaired
      // surrogate, so a range is only sent where its NSString kept every unit.
      if (Number(sendLong(text, selector("length"))) !== around.text.length) return null;
      // NSString counts UTF-16 units, as a JavaScript string's length and offsets do.
      const wordRange = { location: around.at, length: word.length };
      const read =
        named ?? (around.text.length > word.length ? languageAround(text, wordRange) : null);
      const guesses = sendGuesses(
        checker,
        selector("guessesForWordRange:inString:language:inSpellDocumentWithTag:"),
        wordRange,
        text,
        read ?? send(checker, selector("language")),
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
      if (named != null) send(named, selector("release"));
    }
  };
}
