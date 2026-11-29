import { afterEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "./store";
import { resetShell } from "./storeTestKit";

describe("appearance saves", () => {
  const SAVED = {
    theme: "dark",
    size: 100,
    washStrength: 0,
    showCrewModelNames: true,
  } as const;

  function arrange(write: (appearance: Record<string, unknown>) => Promise<unknown>) {
    const sent: Record<string, unknown>[] = [];
    const wash: string[] = [];
    vi.stubGlobal("document", {
      documentElement: {
        style: { setProperty: (_name: string, value: string) => wash.push(value) },
      },
    });
    vi.stubGlobal("window", {
      infinitary: {
        settings: {
          getAppearance: async () => SAVED,
          setAppearance: (appearance: Record<string, unknown>) => {
            sent.push(appearance);
            return write(appearance);
          },
        },
      },
    });
    useShellStore.getState().applyAppearance(SAVED);
    return { sent, wash };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    resetShell();
  });

  it("says why a theme was refused beside Theme and shows the saved theme again", async () => {
    arrange(async () => {
      throw new Error("Could not save this setting: Locked.");
    });
    useShellStore.getState().setTheme("light");
    expect(useShellStore.getState().theme).toBe("light");
    await vi.waitFor(() =>
      expect(useShellStore.getState().appearanceError).toEqual({
        choice: "theme",
        message: "Could not save this setting: Locked.",
      }),
    );
    expect(useShellStore.getState().theme).toBe("dark");
  });

  // The Size picker once waited for the core's answer before showing a
  // choice, so a pill clicked while the save was unanswered fell back to the
  // old size; a journey that checked it right after the click failed
  // ("Clicking the checkbox did not change its state").
  it("shows a chosen size at once, and the saved size again when it is refused", async () => {
    let refuse!: (error: Error) => void;
    arrange(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    useShellStore.getState().setSize(150);
    const atOnce = useShellStore.getState().size;
    await vi.waitFor(() => expect(refuse).toBeDefined());
    const unanswered = useShellStore.getState().size;
    // Answered before any assertion, so a failure here never holds the next test's write.
    refuse(new Error("Could not save this setting: Locked."));
    await vi.waitFor(() =>
      expect(useShellStore.getState().appearanceError).toEqual({
        choice: "size",
        message: "Could not save this setting: Locked.",
      }),
    );
    expect(atOnce, "the picker shows the size as it is clicked").toBe(150);
    expect(unanswered, "the size stays shown while its save is unanswered").toBe(150);
    expect(useShellStore.getState().size, "a refused size shows the saved one again").toBe(
      SAVED.size,
    );
  });

  it("writes the next choice over the saved look, and a saved write clears the refusal", async () => {
    let refuse = true;
    const { sent, wash } = arrange(async (appearance) => {
      if (refuse) {
        refuse = false;
        throw new Error("Could not save this setting: Locked.");
      }
      return appearance;
    });
    useShellStore.getState().setTheme("light");
    useShellStore.getState().setWashStrength(40);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    // The refused light theme is never carried into the wash's write.
    expect(sent[1]).toMatchObject({ theme: "dark", washStrength: 40 });
    await vi.waitFor(() => expect(useShellStore.getState().appearanceError).toBeNull());
    expect(useShellStore.getState()).toMatchObject({ theme: "dark", washStrength: 40 });
    expect(wash.at(-1)).toBe("40%");
  });

  it("lets a push behind the window's own write give way to that write's answer", async () => {
    let answer!: (appearance: unknown) => void;
    arrange(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    useShellStore.getState().setShowCrewModelNames(false);
    await vi.waitFor(() => expect(answer).toBeDefined());
    // An echo of an older look while the write is unanswered changes nothing shown.
    useShellStore.getState().applyAppearance(SAVED);
    expect(useShellStore.getState().showCrewModelNames).toBe(false);
    answer({ ...SAVED, showCrewModelNames: false });
    await vi.waitFor(() => expect(useShellStore.getState().showCrewModelNames).toBe(false));
    useShellStore.getState().applyAppearance({ ...SAVED, theme: "light" });
    expect(useShellStore.getState()).toMatchObject({ theme: "light", showCrewModelNames: true });
  });

  // Intent (INA-32 "off behaves as before"): Settings shows Off only once the windows have stopped copying.
  describe("turning Copy on select off", () => {
    function pausing(pause: (paused: boolean) => Promise<unknown>) {
      const sent = arrange(async () => ({}));
      const pauses: boolean[] = [];
      (
        globalThis as unknown as { window: { infinitary: Record<string, unknown> } }
      ).window.infinitary.app = {
        pauseCopyOnSelect: (paused: boolean) => {
          pauses.push(paused);
          return pause(paused);
        },
      };
      useShellStore.setState({ copyOnSelect: true });
      return { ...sent, pauses };
    }

    it("keeps the switch on, and writes nothing, until the pause has answered", async () => {
      let answer!: () => void;
      const { sent, pauses } = pausing((paused) =>
        paused
          ? new Promise((done) => {
              answer = () => done({ ok: true });
            })
          : Promise.resolve({ ok: true }),
      );
      useShellStore.getState().setCopyOnSelect(false);
      await vi.waitFor(() => expect(answer).toBeDefined());
      expect(useShellStore.getState().copyOnSelect, "still on while a copy may be on its way").toBe(
        true,
      );
      expect(sent).toEqual([]);
      answer();
      await vi.waitFor(() => expect(useShellStore.getState().copyOnSelect).toBe(false));
      await vi.waitFor(() => expect(sent.length).toBe(1));
      // The pause is given back at its own save's boundary, after the Off is saved.
      await vi.waitFor(() => expect(pauses).toEqual([true, false]));
    });

    it("starts a second turn-off's pause only after the first one's save has ended, so the first save's resume ends no other pause", async () => {
      const answers: Array<(appearance: unknown) => void> = [];
      arrange(() => new Promise((resolve) => answers.push(resolve)));
      const pauses: boolean[] = [];
      (
        globalThis as unknown as { window: { infinitary: Record<string, unknown> } }
      ).window.infinitary.app = {
        pauseCopyOnSelect: (paused: boolean) => {
          pauses.push(paused);
          return Promise.resolve({ ok: true });
        },
      };
      useShellStore.setState({ copyOnSelect: true });
      useShellStore.getState().setCopyOnSelect(false);
      await vi.waitFor(() => expect(answers.length).toBe(1));
      useShellStore.getState().setCopyOnSelect(false);
      await new Promise((done) => setTimeout(done, 20));
      expect(pauses, "the second pause waits for the first save").toEqual([true]);
      answers[0]?.({ ...SAVED, copyOnSelect: false });
      await vi.waitFor(() => expect(pauses).toEqual([true, false, true]));
      await vi.waitFor(() => expect(answers.length).toBe(2));
      answers[1]?.({ ...SAVED, copyOnSelect: false });
      await vi.waitFor(() => expect(pauses).toEqual([true, false, true, false]));
    });

    it("saves an On pressed behind two queued turn-offs after both, so the later choice stays", async () => {
      const saved: unknown[] = [];
      const answers: Array<(appearance: unknown) => void> = [];
      arrange((change) => {
        saved.push((change as { copyOnSelect?: boolean }).copyOnSelect);
        return new Promise((resolve) => answers.push(resolve));
      });
      (
        globalThis as unknown as { window: { infinitary: Record<string, unknown> } }
      ).window.infinitary.app = { pauseCopyOnSelect: () => Promise.resolve({ ok: true }) };
      useShellStore.setState({ copyOnSelect: true });
      useShellStore.getState().setCopyOnSelect(false);
      useShellStore.getState().setCopyOnSelect(false);
      useShellStore.getState().setCopyOnSelect(true);
      await vi.waitFor(() => expect(answers.length).toBe(1));
      answers[0]?.({ ...SAVED, copyOnSelect: false });
      await vi.waitFor(() => expect(answers.length).toBe(2));
      answers[1]?.({ ...SAVED, copyOnSelect: false });
      await vi.waitFor(() => expect(answers.length).toBe(3));
      answers[2]?.({ ...SAVED, copyOnSelect: true });
      await vi.waitFor(() => expect(useShellStore.getState().copyOnSelect).toBe(true));
      expect(saved).toEqual([false, false, true]);
    });

    it("keeps the switch on, says why and gives the windows their copying back when the pause failed", async () => {
      const { sent, pauses } = pausing((paused) =>
        paused
          ? Promise.reject(new Error("A window did not answer."))
          : Promise.resolve({ ok: true }),
      );
      useShellStore.getState().setCopyOnSelect(false);
      await vi.waitFor(() =>
        expect(useShellStore.getState().appearanceError).toEqual({
          choice: "copyOnSelect",
          message: "A window did not answer.",
        }),
      );
      expect(useShellStore.getState().copyOnSelect).toBe(true);
      expect(sent).toEqual([]);
      expect(pauses).toEqual([true, false]);
    });
  });
});
