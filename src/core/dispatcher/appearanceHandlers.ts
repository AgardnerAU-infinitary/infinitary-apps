import type {
  CoreInvokeChannel,
  InvokeRequest,
  InvokeResponse,
} from "@shared/ipc";
import { ownThemesRead } from "@shared/ownColorThemes";
import type { Appearance } from "@shared/preferences";
import type { CoreServices } from "../coreServices";

type AppearanceHandlers = {
  [
    C in Extract<
      CoreInvokeChannel,
      | "inf:settings:appearance:get"
      | "inf:settings:own-themes:get"
      | "inf:settings:appearance:set"
    >
  ]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * The look and the own themes worked out from it (docs/themes.md). Every
 * preference write goes through the one writer, which pushes the whole value
 * back as `inf:shell:preferences` (talk-to-personalize Step 1).
 */
export function appearanceHandlers(services: CoreServices): AppearanceHandlers {
  return {
    "inf:settings:appearance:get": () => services.settings.getAppearance(),
    "inf:settings:own-themes:get": () =>
      ownThemesRead(services.settings.getAppearance()),
    "inf:settings:appearance:set": (appearance) =>
      setAppearanceSettlingCopies(services, appearance),
  };
}

/**
 * Turning Copy on select off waits for the windows beside this core to settle the copies on their way,
 * so no route (Settings, the first mate, a panel) confirms Off while one can still land; a refused
 * settling or save gives copying back.
 */
export async function setAppearanceSettlingCopies(
  services: CoreServices,
  appearance: Appearance,
): Promise<Appearance> {
  const turningOff =
    appearance.copyOnSelect === false &&
    services.settings.getAppearance().copyOnSelect === true;
  try {
    if (turningOff) await services.copying?.stop();
    return await services.preferences.setAppearance(appearance);
  } finally {
    // The save ends this turn-off, saved or refused: the pause is given back at its own boundary.
    if (turningOff) services.copying?.resume();
  }
}
