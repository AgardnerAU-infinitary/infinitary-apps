import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { type Appearance, switchNeutral } from "@shared/preferences";
import { crewGroupingValue } from "@shared/settingValues";
import type { CoreServices } from "../coreServices";

/** The dispatcher's write of the whole look. */
type LookWrite = (channel: "inf:settings:appearance:set", rawArgs: unknown) => Promise<Appearance>;

type CrewGroupingHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    | "inf:settings:crew-grouping:get"
    | "inf:settings:crew-grouping:set"
    | "inf:settings:copy-on-select:set"
    | "inf:settings:appearance:set"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/** Channels that change the look from the look as it stands, so each waits its turn in the settings queue. */
export const QUEUED_LOOK_CHANNELS: ReadonlySet<string> = new Set([
  "inf:settings:copy-on-select:set",
]);

/**
 * The look's crew grouping alone (docs/crew-orbits.md, "Grouping by
 * project"), which the phone's Appearance reads and sets. A set goes through
 * `setLook`, the look's own dispatched write, so every window hears the new
 * look and the trail says the change once, as a window's own switch does.
 * Copy on select's own channel works the same way for its one field: the
 * look is read and written in one step here, never by the window that asks,
 * so no other setting changed meanwhile is written back.
 */
export function crewGroupingHandlers(
  services: CoreServices,
  dispatchers: () => { queued: LookWrite; now: LookWrite },
): CrewGroupingHandlers {
  const setLook = (look: Appearance) => dispatchers().queued("inf:settings:appearance:set", [look]);
  const setLookNow = (look: Appearance) => dispatchers().now("inf:settings:appearance:set", [look]);
  return {
    "inf:settings:appearance:set": (appearance) =>
      setAppearanceSettlingCopies(services, appearance),
    // Runs in a turn of the settings queue (`QUEUED_LOOK_CHANNELS`), so the look is read and written
    // with no other write between: `setLookNow` is the write without joining the queue again.
    "inf:settings:copy-on-select:set": ({ on }) =>
      setLookNow({ ...services.settings.getAppearance(), copyOnSelect: on }),
    "inf:settings:crew-grouping:get": () => crewGroupingValue(services.settings.getAppearance()),
    // The look is read before the write waits its turn, so it leaves the switch out: an omitted
    // switch keeps whatever is saved when the write lands, never what it was at the read.
    "inf:settings:crew-grouping:set": async ({ grouping }) =>
      crewGroupingValue(
        await setLook({
          ...switchNeutral(services.settings.getAppearance()),
          crewGrouping: grouping,
        }),
      ),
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
    appearance.copyOnSelect === false && services.settings.getAppearance().copyOnSelect === true;
  try {
    if (turningOff) await services.copying?.stop();
    return await services.preferences.setAppearance(appearance);
  } finally {
    // The save ends this turn-off, saved or refused: the pause is given back at its own boundary.
    if (turningOff) services.copying?.resume();
  }
}
