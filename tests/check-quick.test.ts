import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkSteps, fixSteps, phoneGenerators } from "../scripts/check-quick.ts";
import { HOST_MODULES } from "../scripts/phone-card-modules.ts";

// The intent: `pnpm check:quick` ends in about 30 seconds, so it generates phone files only when the change touches
// what their generator reads, and it never runs the typecheck or a test.
const modules = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", HOST_MODULES), "utf8"),
) as Record<string, string[]>;

describe("check:quick's phone generators", () => {
  it("generates the card files for every file the card hosts are built from", () => {
    const carried = [...new Set(Object.values(modules).flat())];
    expect(carried.length).toBeGreaterThan(0);
    expect(
      carried.filter((path) => !phoneGenerators([path], modules).includes("generate-phone-cards")),
    ).toEqual([]);
  });

  it("generates nothing for a change to docs, a release note and the app's own core", () => {
    expect(
      phoneGenerators(
        ["docs/forge.md", "release-notes/changes/quiet-wakes.json", "src/main/index.ts"],
        modules,
      ),
    ).toEqual([]);
  });

  it("generates the files that bundle the catalog when a message changes", () => {
    expect(phoneGenerators(["src/shared/i18n/messages/en/cards.json"], modules)).toEqual(
      expect.arrayContaining(["generate-phone-cards", "generate-phone-settings"]),
    );
  });

  it("generates a file again when its output was edited by hand", () => {
    expect(
      phoneGenerators(["ios/Infinitary/InfinitaryApp/SettingsWords.generated.js"], modules),
    ).toContain("generate-phone-settings");
  });
});

describe("check:quick's steps", () => {
  it("run no typecheck and no test", () => {
    const steps = [
      ...fixSteps(["src/main/index.ts"]),
      ...checkSteps({
        generators: phoneGenerators(["package.json"], modules),
        base: "HEAD",
        committed: true,
      }),
    ];
    const ran = steps.map((step) => [step.command, ...step.args].join(" "));
    expect(
      ran.filter((command) =>
        /typecheck|\btsc\b|tsrs|vitest|playwright|unit-repeats|test-phone|pnpm (run )?test/.test(
          command,
        ),
      ),
    ).toEqual([]);
  });
});
