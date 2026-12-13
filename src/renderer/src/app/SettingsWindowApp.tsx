import type { PlaceReceipt, SettingsArrival } from "@shared/settingsWindow";
import { useEffect, useRef } from "react";
import { guardStrayFileDrops } from "../attachments/strayDrops";
import { markShellPainted } from "../design/reveals";
import { guardFrameActivation } from "../plugins/frames/frameActivation";
import { guardFrameFocus } from "../plugins/frames/frameFocus";
import { PeekSummary } from "../plugins/point/PeekSummary";
import { cancelArrival, drawArrival, resumeArrival } from "../settings/arrivalReceipt";
import { SettingsScreen } from "../settings/SettingsScreen";
import { applyWindowWork, retireWindowWork } from "../settings/settingsArrival";
import { CommandSearch } from "./CommandSearch";
import { followDictationKey } from "./dictationKey";
import { guardHeldPresses } from "./heldKeys";
import { KeyReminder } from "./KeyReminder";
import { NextKeysHint } from "./NextKeysHint";
import { followNotTypingKeys, typingTarget } from "./notTypingKeys";
import { applyTheme } from "./preferences";
import { followShellCommands } from "./shellCommands";
import { useShellStore } from "./store";
import { TopBar } from "./TopBar";

/**
 * The Settings window's page (docs/settings-window.md): Settings alone, with
 * the main window's own reads, theme, keys and command search, and none of
 * its board, crew, music or rails. Its close control stands where Back does
 * in the main window, and Escape, Cmd+W and Ctrl+W close the window.
 */
export function SettingsWindowApp() {
  const theme = useShellStore((s) => s.theme);
  const init = useShellStore((s) => s.init);
  const backRef = useRef<HTMLButtonElement>(null);
  // A Mac that controls another and cannot control it shows none of its settings either (docs/view.md).
  const controlOff = useShellStore(
    (s) => s.thisMac?.role === "view" && s.thisMac.controlOff === true,
  );

  useEffect(() => guardStrayFileDrops(), []);
  useEffect(() => guardFrameFocus(), []);
  useEffect(() => guardFrameActivation(), []);
  useEffect(() => guardHeldPresses(), []);
  useEffect(() => followShellCommands(), []);
  useEffect(() => followNotTypingKeys(), []);
  useEffect(() => followDictationKey(), []);
  useEffect(() => {
    markShellPainted();
    init();
  }, [init]);
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // The place that opened the window, then every later one while it stays open. Each is said back
  // once the page shows it and has run its work (`drawArrival`), which is what an open waiting on
  // it answers to.
  useEffect(() => {
    const api = window.infinitary.settingsWindow;
    let live = true;
    const answer = (delivery: number, how: PlaceReceipt) =>
      void api.applied(delivery, how).catch(() => {});
    const draw = (arrival: SettingsArrival) => {
      if (drawArrival(arrival, useShellStore.setState, answer)) applyWindowWork(arrival);
    };
    resumeArrival(useShellStore.setState);
    void api
      .state()
      .then((read) => {
        if (live && read.arrival) draw(read.arrival);
      })
      .catch(() => {});
    const stop = api.onArrive(draw);
    const stopCancel = api.onCancel((delivery) => {
      cancelArrival(delivery);
      retireWindowWork(delivery);
    });
    return () => {
      live = false;
      stop();
      stopCancel();
    };
  }, []);

  // Nothing in this window draws the board: a press that would go home sends its place to the main
  // window, which comes forward, and Settings stays as it was (`goHome`).
  useEffect(
    () =>
      useShellStore.subscribe((state, before) => {
        if (before.view !== "settings" || state.view === "settings") return;
        useShellStore.setState({ view: "settings" });
        void window.infinitary.settingsWindow.showMain({}).catch(() => {});
      }),
    [],
  );

  useEffect(() => {
    if (controlOff) void window.infinitary.settingsWindow.close("control-lost");
  }, [controlOff]);

  // An Escape nothing else used closes the window.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const store = useShellStore.getState();
      if (store.pickingDictationKey || store.recording || store.recordingKeys) return;
      // Escape in a field is the field's own: it leaves the window open.
      if (event.composedPath().some(typingTarget)) return;
      void window.infinitary.settingsWindow.close();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);

  // Focus lands on the first tab, so a keyboard user is not stranded in an empty window.
  useEffect(() => {
    let tries = 0;
    const land = window.setInterval(() => {
      tries += 1;
      const tab = document.querySelector<HTMLElement>("[data-settings-tabs] [role=tab]");
      if (tab || tries > 40) {
        window.clearInterval(land);
        // Only where nothing took focus first: an arrival's row, its field or the language picker keeps it.
        const focused = document.activeElement;
        if (!focused || focused === document.body) tab?.focus();
      }
    }, 50);
    return () => window.clearInterval(land);
  }, []);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        background: "transparent",
        overflow: "hidden",
        fontFamily: "var(--font-ui)",
      }}
    >
      <div data-stage="" tabIndex={-1} style={{ position: "absolute", inset: 0 }}>
        <SettingsScreen />
      </div>
      <div data-summary-overlay-root="" />
      <PeekSummary />
      <TopBar
        ownWindow
        view="settings"
        onSettings={() => {}}
        onBack={() => void window.infinitary.settingsWindow.close()}
        backButtonRef={backRef}
      />
      <KeyReminder />
      <NextKeysHint />
      <CommandSearch />
    </div>
  );
}
