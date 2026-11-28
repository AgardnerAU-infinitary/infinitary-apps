import { z } from "zod";
import { IMAGE_TYPES } from "./attachments.ts";

/**
 * The pictures a captain sent with a line (docs/card-threads.md, "Pictures
 * you sent"): what a window needs to draw a small copy and ask for its
 * bytes. The path and the digest stay in the core, which checks them when
 * the bytes are read.
 */

export const sentPictureSchema = z.strictObject({
  /** Which of the line's pictures this is, counted from 1: the read names it. */
  n: z.number().int().min(1),
  name: z.string().max(120),
  mimeType: z.enum(IMAGE_TYPES),
  bytes: z.number().int().nonnegative(),
});
export type SentPicture = z.infer<typeof sentPictureSchema>;

export const sentPicturesSchema = z.array(sentPictureSchema).min(1);

/**
 * Which line's picture a window asks for: a conversation round by its id, or
 * a line under a card by the card and the line's number.
 */
export const sentPictureReadSchema = z.union([
  z.strictObject({
    round: z.string().min(1).max(200),
    n: z.number().int().min(1),
  }),
  z.strictObject({
    cardId: z.string().min(1).max(200),
    line: z.number().int().positive(),
    n: z.number().int().min(1),
  }),
]);
export type SentPictureRead = z.infer<typeof sentPictureReadSchema>;

/** A picture's bytes, base64, after the core checked them against what it recorded. */
export const sentPictureBytesSchema = z.strictObject({
  mimeType: z.enum(IMAGE_TYPES),
  data: z.string(),
});
export type SentPictureBytes = z.infer<typeof sentPictureBytesSchema>;

/**
 * Where the app's own `[attached ...]` line starts in a thread line's text,
 * so a window that draws the copies leaves it out and one that cannot keeps
 * the words. The writer puts it on a line of its own at the end, so it is the
 * first "[attached N picture(s): " words of the last line, and a file name
 * that holds "[attached " cannot move it. A line saved before that, whose
 * pictures alone followed card settings with no break, has no boundary the
 * text can name: it is left whole. The offset takes the line break before it.
 */
const ATTACHED_WORDS = /^\[attached \d+ pictures?: /;
export function attachedLineAt(text: string): number | undefined {
  if (!text.endsWith("]")) return undefined;
  const lineStart = text.lastIndexOf("\n") + 1;
  if (!ATTACHED_WORDS.test(text.slice(lineStart))) return undefined;
  return lineStart > 0 ? lineStart - 1 : 0;
}
