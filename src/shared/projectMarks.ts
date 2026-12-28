import { z } from "zod";

/**
 * A project's mark (docs/project-marks.md): a color drawn as a small rounded
 * box behind the project's letters in its cards' task keys, an emoji drawn
 * beside the key, or both, so a person tells their projects apart at a
 * glance. A person chooses it; nothing in the app acts on it.
 */

/** The colors a mark takes, by name; each theme gives the name its own shade (projectMark.css). */
export const PROJECT_COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export const projectColorSchema = z.enum(PROJECT_COLORS);
export type ProjectColor = z.infer<typeof projectColorSchema>;

/** Where the emoji stands beside the key. */
export const EMOJI_SIDES = ["left", "right", "both"] as const;
export const emojiSideSchema = z.enum(EMOJI_SIDES);
export type EmojiSide = z.infer<typeof emojiSideSchema>;

/** Where a new emoji stands until a side is chosen. */
export const DEFAULT_EMOJI_SIDE: EmojiSide = "right";

/** Emoji style: turns a character that has a plain text form, such as a heart, into its emoji. */
const EMOJI_STYLE = "\u{FE0F}";

/**
 * Held as text and built when asked: the `v` flag has no literal at the
 * compiler's target, and a reader that never checks an emoji may lack it.
 */
const ONE_EMOJI = "^\\p{RGI_Emoji}$";

/**
 * The one emoji `text` holds, in its emoji form, or null for anything else:
 * no emoji, two of them, or words. A flag, a skin tone and a joined family
 * are each one emoji.
 */
export function oneEmoji(text: string): string | null {
  const whole = new RegExp(ONE_EMOJI, "v");
  const trimmed = text.trim();
  return [trimmed, `${trimmed}${EMOJI_STYLE}`].find((form) => whole.test(form)) ?? null;
}

/**
 * A project's mark as its view carries it. A color or a side this build does
 * not know, from a newer home, reads as none rather than failing the list.
 */
export const projectMarkSchema = z.object({
  color: projectColorSchema.optional().catch(undefined),
  emoji: z.string().optional(),
  /** With an emoji alone; absent reads `DEFAULT_EMOJI_SIDE`. */
  side: emojiSideSchema.optional().catch(undefined),
});
export type ProjectMark = z.infer<typeof projectMarkSchema>;

/**
 * A change to a project's mark (`inf:projects:mark`), Settings' and the
 * first mate's alike: each part named is set, or taken away with null, and a
 * part left out stays as it is.
 */
export const projectMarkChangeSchema = z.strictObject({
  projectId: z.string().min(1),
  color: projectColorSchema.nullable().optional(),
  emoji: z
    .string()
    .refine((text) => oneEmoji(text) !== null, "Give one emoji.") // i18n-exempt: a refusal served to the first mate; Settings checks an emoji in its own words first
    .nullable()
    .optional(),
  side: emojiSideSchema.optional(),
});
export type ProjectMarkChange = z.infer<typeof projectMarkChangeSchema>;

/**
 * What a change answers: the project, its mark before and after, and the
 * sequence of the first board that carries it (`TaskBoard.seq`), so a window
 * tells a board built before the change from one that shows it.
 */
export const projectMarkChangeResultSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  was: projectMarkSchema,
  mark: projectMarkSchema,
  seq: z.number(),
});
export type ProjectMarkChangeResult = z.infer<typeof projectMarkChangeResultSchema>;

/** `mark` with `change` made to it: a side stands only beside an emoji. */
export function markAfter(mark: ProjectMark, change: Omit<ProjectMarkChange, "projectId">) {
  const color = change.color === undefined ? mark.color : change.color;
  const emoji = change.emoji === undefined ? mark.emoji : change.emoji && oneEmoji(change.emoji);
  const side = change.side ?? mark.side ?? DEFAULT_EMOJI_SIDE;
  return {
    ...(color ? { color } : {}),
    ...(emoji ? { emoji, side } : {}),
  } satisfies ProjectMark;
}
