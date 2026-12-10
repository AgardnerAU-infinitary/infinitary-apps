import { CARD_SEEN_UPDATE_SINCE, FOLDED_INTO_16_SINCE } from "@shared/contractFeatures";
import { describe, expect, it } from "vitest";
import { homeCardReads, settingsPressUnsupported } from "./homeCardReads";

// INF-10325's plan, part health-checks-once: a view's cards take from `ThisMac` what its home's
// welcome lists. The rule, from docs/view.md ("What the cards there read") and each change's page:
// a fact is there exactly when the welcome lists its change, or for notes and the exact update seen,
// when the home speaks the major that folded the change in.

const NAMED = {
  cardAnnotations: "card-annotations",
  notePlaces: "card-note-places",
  choiceAttachments: "choice-attachments",
  crewmateFiles: "crewmate-tab-files",
  seenUpdates: "card-current-update-seen",
  cardDrafts: "card-drafts",
  settingsPress: "card-settings-press-apart",
} as const;
type Fact = keyof typeof NAMED;

/** The major from which each folded fact needs no name, typed from its page. */
const FOLDED: Partial<Record<Fact, number>> = { cardAnnotations: 16, seenUpdates: 13 };

const VERSIONS = [null, "12.0.0", "13.0.0", "15.4.0", "16.0.0", "17.2.1", "not-a-version"];

function expected(version: string | null, changes: readonly string[] | null) {
  const major = version === null ? Number.NaN : Number(version.split(".")[0]);
  const facts: Partial<Record<Fact, true>> = {};
  for (const fact of Object.keys(NAMED) as Fact[]) {
    const since = FOLDED[fact];
    if ((changes ?? []).includes(NAMED[fact]) || (since !== undefined && major >= since))
      facts[fact] = true;
  }
  return facts;
}

describe("the card requests a view's home takes", () => {
  it("reads the folded majors from the constants the contract owns", () => {
    expect(Number(FOLDED_INTO_16_SINCE.split(".")[0])).toBe(FOLDED.cardAnnotations);
    expect(Number(CARD_SEEN_UPDATE_SINCE.split(".")[0])).toBe(FOLDED.seenUpdates);
  });

  // Bounded check: every subset of the seven names, with an unrelated name or none, under each version.
  it("holds a fact exactly when the welcome lists its change or a major that folded it in", () => {
    const names = Object.values(NAMED);
    let cases = 0;
    for (const version of VERSIONS) {
      expect(homeCardReads(version, null)).toEqual(expected(version, null));
      for (let mask = 0; mask < 1 << names.length; mask++) {
        const listed = names.filter((_, bit) => mask & (1 << bit));
        for (const changes of [listed, [...listed, "home-reset"]]) {
          expect(homeCardReads(version, changes), `${version} ${changes.join(",")}`).toEqual(
            expected(version, changes),
          );
          cases++;
        }
      }
    }
    expect(cases).toBe(VERSIONS.length * (1 << names.length) * 2);
  });
});

// docs/settings-window.md, "What opens it": a chrome press that asks to show Settings apart from
// its answer is refused at the send when the home's welcome does not list the change, while a
// body's reply holding the same field stays an ordinary answer on every home.
describe("settingsPressUnsupported", () => {
  const press = ["card", "action", "chrome", { navigate: true }];
  const bodyReply = ["card", "action", "body", { navigate: true }];
  const ordinary = ["card", "action", "chrome", { choice: "yes" }];
  const current = ["card-settings-press-apart"];
  const older: string[] = [];

  it("refuses the chrome's press against an older home, paired or local", () => {
    expect(settingsPressUnsupported(press, older, { requireWelcome: true })).toBe(true);
    expect(settingsPressUnsupported(press, older, { requireWelcome: false })).toBe(true);
  });
  it("lets a home that lists the change take the press", () => {
    expect(settingsPressUnsupported(press, current, { requireWelcome: true })).toBe(false);
  });
  it("leaves a body's reply and an ordinary choice alone on an older home", () => {
    expect(settingsPressUnsupported(bodyReply, older, { requireWelcome: true })).toBe(false);
    expect(settingsPressUnsupported(ordinary, older, { requireWelcome: true })).toBe(false);
  });
  it("waits for a welcome only where the link is paired", () => {
    expect(settingsPressUnsupported(press, null, { requireWelcome: true })).toBe(true);
    expect(settingsPressUnsupported(press, null, { requireWelcome: false })).toBe(false);
  });
});
