import { type AttachmentRef, attachmentRefSchema } from "@shared/attachments";
import { TURN_IMAGES_MAX } from "@shared/cards";
import type { SentPicture } from "@shared/sentPictures";

/**
 * The pictures a saved line names (docs/card-threads.md, "Pictures you
 * sent"). A message keeps its copies' references in `captain_asks.images_json`
 * beside entries that name no copy; a line under a crewmate's card keeps them
 * alone in `card_messages.pictures_json`. An entry that is not a reference is
 * passed over, and a window is told about at most the first four.
 */
/**
 * The references a pressed button's record kept for what waited in the card's
 * field (`choice-attachments.md`), as the same JSON list a message keeps.
 */
export function carriedPicturesOf(payloadJson: string): string | null {
  try {
    const pictures = (JSON.parse(payloadJson) as { carried?: { pictures?: unknown } } | null)
      ?.carried?.pictures;
    return Array.isArray(pictures) ? JSON.stringify(pictures) : null;
  } catch {
    return null;
  }
}

export function sentPicturesOf(json: string | null): { ref: AttachmentRef; shown: SentPicture }[] {
  if (!json) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const refs: AttachmentRef[] = [];
  for (const entry of parsed) {
    const ref = attachmentRefSchema.safeParse(entry);
    if (ref.success) refs.push(ref.data);
  }
  return refs.slice(0, TURN_IMAGES_MAX).map((ref, index) => ({
    ref,
    shown: { n: index + 1, name: ref.name, mimeType: ref.mimeType, bytes: ref.bytes },
  }));
}
