import { SETTINGS_WINDOW_ATTRIBUTE } from "@shared/settingsWindow";

/** Whether this page is the Settings window's, as its preload marked it (src/preload/index.ts). */
export function isSettingsWindowPage(): boolean {
  // Read where no page draws too, such as a command's unit test.
  return (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute(SETTINGS_WINDOW_ATTRIBUTE)
  );
}
