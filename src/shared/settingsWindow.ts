import { z } from "zod";

/**
 * Settings in a window of its own (docs/settings-window.md): the arguments
 * and marks that make a window's page the Settings page, and the arrival a
 * card's Settings button hands to it.
 */

/**
 * What a refused open says when the window was closed on purpose while the open waited for its
 * page to draw: the person (or Escape, Cmd/Ctrl+W, the window's close control) ended it, so no
 * caller draws Settings in the main window or writes an error. A page that reloads, fails to load
 * or stops, or a close made because this computer lost control, refuse with their own errors.
 */
export const SETTINGS_WINDOW_CLOSED_BY_PERSON = "settings-window-closed-by-person";

/** Whether an open ended only because the window was closed on purpose. */
export function closedByPerson(error: unknown): boolean {
  return error instanceof Error && error.message.includes(SETTINGS_WINDOW_CLOSED_BY_PERSON);
}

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
 * Where the Settings window opens: the section a card, command or pointing names, and no row in
 * it. A card's arrival is the section alone, and what a section does on arrival (a sign-in
 * started, a device's link) stays with Settings drawn in place. A command or Usage's Wrapped view
 * also names the read-only view or control it opens at (`wrapped`, `focus`, the sheets).
 */
export const settingsArrivalSchema = z.strictObject({
  /** The number the host gives an arrival it hands the window, which the page says back once drawn (`inf:settings-window:applied`). */
  delivery: z.number().int().positive().optional(),
  /** When the host stops waiting for the receipt (milliseconds since the epoch): a page that reads the arrival later does not show it. */
  expiresAt: z.number().int().positive().optional(),
  /** The section to show; left out, the window keeps the section it shows. */
  settingsSection: z.string().optional(),
  /** The row of that section a command or pointing names (Find a setting, show-settings), which the window lands on. Never a card's. */
  item: z.string().optional(),
  /** Usage's Wrapped view, which the Wrapped door, its command and a card's Wrapped button ask for. */
  wrapped: z.enum(["elsewhere", "door"]).optional(),
  /** What takes focus once the section draws, for a command that names a control (`openSettingsAt`). */
  focus: z
    .strictObject({
      place: z.string(),
      mode: z.enum(["ring", "focus", "click", "checked", "section"]),
    })
    .optional(),
  /** A command's allowance reader or budget sheet, opened on the account it names. Never a card's. */
  readerSheet: z.strictObject({ account: z.string(), draft: z.string().optional() }).optional(),
  budgetSheet: z.strictObject({ account: z.string() }).optional(),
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
 * How the page answers for a delivery: it drew the section the arrival named, a newer arrival
 * replaced it first, or the section never came up (one not offered).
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
