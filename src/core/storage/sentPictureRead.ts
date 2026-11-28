import type { SentPictureBytes, SentPictureRead } from "@shared/sentPictures";
import { AttachmentUnavailableError, loadImages } from "../attachments";
import type { AppDatabase } from "./db";
import { carriedPicturesOf, sentPicturesOf } from "./sentPictureRefs";
import { prepared } from "./statements";

/**
 * One picture a captain sent, read back for a window to draw (docs/card-threads.md,
 * "Pictures you sent"). The line is found the way the thread and the
 * conversation find it, so a window can only ask for a picture those reads
 * named; the bytes are checked against the size, digest and type saved when
 * the copy was kept. Null when the line, the picture or its copy is gone or
 * has changed: the window shows a quiet tile and opens nothing.
 */

// i18n-exempt: SQL, never shown to a person
const ASK = "SELECT images_json FROM captain_asks WHERE rowid = ?";
// i18n-exempt: SQL, never shown to a person
const LINE = `SELECT m.pictures_json,
  (SELECT a.images_json FROM captain_asks a
    WHERE a.typed_card_id = m.card_id AND a.typed_line = m.id
    ORDER BY a.rowid LIMIT 1) AS ask_images_json
  FROM card_messages m WHERE m.id = ? AND m.who = 'captain'`;
// i18n-exempt: SQL, never shown to a person
const LINE_OF_CARD = `${LINE} AND m.card_id = ?`;

// i18n-exempt: SQL, never shown to a person
const PRESS =
  "SELECT payload_json FROM card_observations WHERE seq = ? AND kind = 'action' AND actor = 'captain'";

/** A conversation round's id: its record's letter, then its row number padded to a fixed width. */
const ROUND = /^([amo]):(\d{19})$/;

export function readSentPicture(db: AppDatabase, read: SentPictureRead): SentPictureBytes | null {
  const json = savedPictures(db, read);
  const picture = sentPicturesOf(json).find((entry) => entry.shown.n === read.n);
  if (!picture) return null;
  try {
    const [image] = loadImages([picture.ref]);
    return image ? { mimeType: picture.ref.mimeType, data: image.data } : null;
  } catch (caught) {
    if (caught instanceof AttachmentUnavailableError) return null;
    throw caught;
  }
}

function savedPictures(db: AppDatabase, read: SentPictureRead): string | null {
  if ("cardId" in read) {
    const row = prepared(db, LINE_OF_CARD).get(read.line, read.cardId) as LineRow | undefined;
    return row ? (row.pictures_json ?? row.ask_images_json) : null;
  }
  const round = ROUND.exec(read.round);
  if (!round) return null;
  const row = Number(round[2]);
  if (round[1] === "a") {
    const ask = prepared(db, ASK).get(row) as { images_json: string | null } | undefined;
    return ask?.images_json ?? null;
  }
  if (round[1] === "o") {
    const press = prepared(db, PRESS).get(row) as { payload_json: string } | undefined;
    return press ? carriedPicturesOf(press.payload_json) : null;
  }
  const line = prepared(db, LINE).get(row) as LineRow | undefined;
  return line ? (line.pictures_json ?? line.ask_images_json) : null;
}

type LineRow = { pictures_json: string | null; ask_images_json: string | null };
