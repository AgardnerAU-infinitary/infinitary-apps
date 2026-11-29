import type { Appearance } from "@shared/preferences";
import { describe, expect, it } from "vitest";
import type { CoreServices } from "../coreServices";
import { ShellPreferencesService } from "../preferences/shellPreferences";
import { setAppearanceSettlingCopies } from "./crewGroupingHandlers";

// Intent (the captain's Off decision, INA-41): a turn-off's pause ends at its own save, saved or refused,
// so no window copies between the save and the end of the pause, and a refused save gives copying back.
describe("a turn-off of Copy on select, through the core's own preferences writer", () => {
  const arrange = (opts: { on: boolean; refuse?: boolean }) => {
    const log: string[] = [];
    let saved = { copyOnSelect: opts.on } as Appearance;
    const settings = {
      getAppearance: () => saved,
      getLayout: () => ({}),
      getPersonalPanels: () => ({}),
      setAppearance: (next: Appearance) => {
        if (opts.refuse) throw new Error("The save was refused.");
        saved = next;
        log.push("saved");
      },
    };
    const preferences = new ShellPreferencesService(settings as never, (() => {}) as never);
    preferences.subscribe((value) => log.push(`heard ${value.appearance.copyOnSelect}`));
    const services = {
      settings,
      preferences,
      copying: {
        stop: async () => void log.push("stopped"),
        resume: () => void log.push("resumed"),
      },
    } as unknown as CoreServices;
    return { log, services };
  };
  const off = { copyOnSelect: false } as Appearance;

  it("stops copying, saves and publishes Off, and only then gives copying back", async () => {
    const { log, services } = arrange({ on: true });
    await setAppearanceSettlingCopies(services, off);
    expect(log).toEqual(["stopped", "saved", "heard false", "resumed"]);
  });

  it("gives copying back when the save is refused", async () => {
    const { log, services } = arrange({ on: true, refuse: true });
    await expect(setAppearanceSettlingCopies(services, off)).rejects.toThrow("refused");
    expect(log).toEqual(["stopped", "resumed"]);
  });

  it("stops nothing when copying is already off", async () => {
    const { log, services } = arrange({ on: false });
    await setAppearanceSettlingCopies(services, off);
    expect(log).toEqual(["saved", "heard false"]);
  });
});
