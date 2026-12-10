import { z } from "zod";
import type { DeviceArrival } from "./deviceArrival";

/**
 * Settings in a window of its own (docs/settings-window.md): the arguments
 * and marks that make a window's page the Settings page, and the arrival a
 * card's Settings button hands to it.
 */

/** The preload's argument that makes a window's page the Settings window's. */
const SETTINGS_WINDOW_ARG = "--inf-settings-window";
/** The `<html data-settings-window>` mark the preload sets on that page before its first paint. */
export const SETTINGS_WINDOW_ATTRIBUTE = "data-settings-window";

export function settingsWindowArgument(): string {
  return SETTINGS_WINDOW_ARG;
}

export function isSettingsWindowArgv(argv: readonly string[]): boolean {
  return argv.includes(SETTINGS_WINDOW_ARG);
}

/**
 * Where a person lands in Settings and what the section does on arrival: the
 * store fields a card's open effect, the first mate's show-settings or a
 * panel's point.openSettings sets in place, carried to the window instead.
 * Every field is optional. A section or place left out stays as it is; a one-shot action field
 * left out clears any such action an earlier arrival left unfinished (`applyArrival`).
 */
export const settingsArrivalSchema = z.strictObject({
  /** The number the host gives an arrival it hands the window, which the page says back once drawn (`inf:settings-window:applied`). */
  delivery: z.number().int().positive().optional(),
  /** When the host stops waiting for the receipt (milliseconds since the epoch): a page that reads the arrival later does not carry it out. */
  expiresAt: z.number().int().positive().optional(),
  settingsSection: z.string().nullable().optional(),
  settingsItem: z.strictObject({ section: z.string(), item: z.string() }).nullable().optional(),
  accountArrival: z
    .strictObject({
      group: z.string(),
      accountId: z.string().optional(),
      providerId: z.string().optional(),
    })
    .nullable()
    .optional(),
  pendingUseSavedReset: z.string().nullable().optional(),
  pendingUseSavedResets: z.string().nullable().optional(),
  pendingForgeSignIn: z.string().nullable().optional(),
  pendingDeviceArrival: z
    .custom<DeviceArrival>((value) => typeof value === "object" && value !== null)
    .nullable()
    .optional(),
  pendingPrivateSite: z.string().nullable().optional(),
  pendingDeviceForgeSignIn: z
    .strictObject({ deviceId: z.string(), host: z.string() })
    .nullable()
    .optional(),
  /** A crewmate's reader opens its sheet filled in for review. */
  readerSheet: z.strictObject({ account: z.string(), draft: z.string().optional() }).optional(),
  /** A crewmate's budget sheet opens on this account. */
  budgetSheet: z.strictObject({ account: z.string() }).optional(),
  /** Usage's Wrapped view, asked before the tab draws; "door" when the top bar's door asked. */
  wrapped: z.enum(["elsewhere", "door"]).optional(),
  /** What takes focus once the section draws `place`, and how (`focusSettingsPlace`). */
  focus: z
    .strictObject({
      place: z.string(),
      mode: z.enum(["ring", "focus", "click", "checked", "section"]),
    })
    .optional(),
});
export type SettingsArrival = z.infer<typeof settingsArrivalSchema>;

/**
 * Where a press in the Settings window goes on the main window, which comes
 * forward there: a card on the stack, or as it closed, a task's decision or
 * record, or the top bar's Wrapped door.
 */
export const homeDestinationSchema = z.union([
  z.strictObject({ card: z.string(), past: z.boolean().optional() }),
  z.strictObject({ task: z.string() }),
  // A task's record opened from its key, the way a task link opens it.
  z.strictObject({ record: z.string() }),
  // A window command only the main window can carry out, by its id.
  z.strictObject({ command: z.string() }),
  // A message-box draft only the main window has a box for: Move from another tool in Secrets
  // and the first mate's migration ask in Projects.
  // `reply` is the host's receipt number: the main window answers it with the draft's outcome.
  z.strictObject({
    draft: z.enum(["secrets-move", "firstmate-move"]),
    reply: z.number().int().positive().optional(),
  }),
  z.strictObject({ door: z.literal(true) }),
  z.strictObject({}),
]);
export type HomeDestination = z.infer<typeof homeDestinationSchema>;

/**
 * How the page answers for a delivery: it drew the place and ran the work the arrival named,
 * a newer arrival replaced it first, or its place never came up (a section not offered, a row
 * that did not appear).
 */
export const placeReceiptSchema = z.enum(["drawn", "replaced", "stalled"]);
export type PlaceReceipt = z.infer<typeof placeReceiptSchema>;

/** What a draft the main window was asked for came to: the Settings window that asked draws it. */
export const draftOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("drafted") }),
  z.strictObject({ kind: z.literal("cancelled") }),
  // The main window's page went (closed, stopped or reloaded) before it answered.
  z.strictObject({ kind: z.literal("unreached") }),
  z.strictObject({ kind: z.literal("refused"), text: z.string() }),
]);
export type DraftOutcome = z.infer<typeof draftOutcomeSchema>;

/** The store fields an arrival sets, which the window that hands one over also clears. */
export const ARRIVAL_STORE_FIELDS = [
  "settingsSection",
  "settingsItem",
  "accountArrival",
  "pendingUseSavedReset",
  "pendingUseSavedResets",
  "pendingForgeSignIn",
  "pendingDeviceArrival",
  "pendingPrivateSite",
  "pendingDeviceForgeSignIn",
] as const satisfies readonly (keyof SettingsArrival)[];

/**
 * Whether Settings is open in its window of its own now, pushed to every app
 * window. The Settings window's own page, as it starts, also reads the
 * arrival that opened it (`arrival`), which the host hands over once.
 */
export const settingsWindowStateSchema = z.strictObject({
  open: z.boolean(),
  arrival: settingsArrivalSchema.optional(),
});
export type SettingsWindowState = z.infer<typeof settingsWindowStateSchema>;
