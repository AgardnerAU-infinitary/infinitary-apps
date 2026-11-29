import { describe, expect, it } from "vitest";
import type { CoreServices } from "../coreServices";
import { setAppearanceSettlingCopies } from "./crewGroupingHandlers";

// Intent (the captain's Off decision, INA-41): a turn-off's pause ends at its own save, saved or refused, never before the save settles.
describe("a turn-off of Copy on select", () => {
  it("gives the windows their copying back only once its save has settled", async () => {
    const log: string[] = [];
    let saved: (look: object) => void = () => {};
    const services = {
      settings: { getAppearance: () => ({ copyOnSelect: true }) },
      copying: {
        stop: async () => void log.push("stopped"),
        resume: () => void log.push("resumed"),
      },
      preferences: {
        setAppearance: (look: object) =>
          new Promise<object>((done) => {
            log.push("saving");
            saved = () => {
              log.push("saved");
              done(look);
            };
          }),
      },
    } as unknown as CoreServices;
    const turning = setAppearanceSettlingCopies(services, { copyOnSelect: false } as never);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log).toEqual(["stopped", "saving"]);
    saved({});
    await turning;
    expect(log).toEqual(["stopped", "saving", "saved", "resumed"]);
  });
});
