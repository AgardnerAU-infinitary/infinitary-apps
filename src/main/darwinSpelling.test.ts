import { describe, expect, it } from "vitest";
import { darwinSpellingGuesses } from "./darwinSpelling";

// Intent: infinitary-labs/infinitary-apps#1425: an underlined word offers its spelling
// suggestions. On a Mac set to Automatic by Language, Electron names the misspelled word but
// gives no suggestions, so the menu asks macOS's own spell checker for its guesses.
// Data: the misspelled word from the request's own message.
describe.skipIf(process.platform !== "darwin")("macOS spelling guesses", () => {
  it("guesses the right spelling of a misspelled word", () => {
    expect(darwinSpellingGuesses("parallell")).toContain("parallel");
  });
});
