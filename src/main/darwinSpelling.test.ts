import { describe, expect, it } from "vitest";
import { darwinSpellingGuesses } from "./darwinSpelling";

// Intent: infinitary-labs/infinitary-apps#1425: an underlined word offers its spelling
// suggestions. On a Mac set to Automatic by Language, Electron names the misspelled word but
// gives no suggestions, so the menu asks macOS's own spell checker for its guesses.
describe.skipIf(process.platform !== "darwin")("macOS spelling guesses", () => {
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
});
