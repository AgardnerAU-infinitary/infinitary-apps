import * as m from "@shared/i18n/messages.generated";
import type { SentPicture, SentPictureBytes, SentPictureRead } from "@shared/sentPictures";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCommandKeys } from "../app/keyHints";
import { PictureViewer, type ViewerPicture } from "../design/cards/PictureViewer";
import { pictureMenu } from "./pictureMenu";
import "./sentPictures.css";

/**
 * The small copies of the pictures a captain sent with a line, under their
 * words (docs/card-threads.md, "Pictures you sent"). Each copy is read when
 * its line first draws and kept by the line and number, never carried in the
 * thread or conversation read. A press, Enter or Space opens the picture
 * viewer at it, paging between that line's pictures; a copy the app no
 * longer keeps shows a quiet tile and opens nothing.
 */

/** The line a picture was sent with: a conversation round, or a line under a card. */
export type SentPicturesFrom = { round: string } | { cardId: string; line: number };

/**
 * Reads under way, so two views of one line share one. A read is forgotten
 * once it settles: the bytes live only in the views drawing them, and a line
 * drawn again asks again, so a copy that has since gone shows its tile.
 */
const reads = new Map<string, Promise<SentPictureBytes | null>>();

function readPicture(from: SentPicturesFrom, n: number): Promise<SentPictureBytes | null> {
  const read: SentPictureRead = { ...from, n };
  const key = JSON.stringify(read);
  let pending = reads.get(key);
  if (!pending) {
    pending = window.infinitary.conversation.picture(read).catch(() => null);
    reads.set(key, pending);
    void pending.then(() => {
      if (reads.get(key) === pending) reads.delete(key);
    });
  }
  return pending;
}

type Copy = { picture: SentPicture; src: string | null | undefined };

function useCopies(from: SentPicturesFrom, pictures: readonly SentPicture[]): Copy[] {
  const [sources, setSources] = useState<Record<number, string | null>>({});
  const fromKey = JSON.stringify(from);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again only when the line changes
  useEffect(() => {
    let live = true;
    setSources({});
    for (const picture of pictures) {
      void readPicture(from, picture.n).then((bytes) => {
        if (!live) return;
        const src = bytes ? `data:${bytes.mimeType};base64,${bytes.data}` : null;
        setSources((now) => ({ ...now, [picture.n]: src }));
      });
    }
    return () => {
      live = false;
    };
  }, [fromKey, pictures.length]);
  return pictures.map((picture) => ({ picture, src: sources[picture.n] }));
}

export function SentPictures({
  from,
  pictures,
  title,
}: {
  from: SentPicturesFrom;
  pictures: readonly SentPicture[];
  /** The card's title when the line sits under a card; absent in the conversation. */
  title?: string | undefined;
}) {
  const copies = useCopies(from, pictures);
  // The pictures the viewer was opened on, as they were then: a copy that
  // finishes loading later never moves the viewer to another picture.
  const [open, setOpen] = useState<{ pictures: ViewerPicture[]; index: number } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const { keys: saveKeys, "aria-keyshortcuts": saveShortcuts } =
    useCommandKeys("viewer.save-picture");
  const menu = useMemo(
    () => pictureMenu({ keys: saveKeys, "aria-keyshortcuts": saveShortcuts }),
    [saveKeys, saveShortcuts],
  );
  const kept = copies.filter(
    (copy): copy is Copy & { src: string } => typeof copy.src === "string",
  );
  const viewable = (): ViewerPicture[] =>
    kept.map((copy) => ({ src: copy.src, alt: copy.picture.name, width: 0, height: 0 }));
  const close = useCallback(() => {
    setOpen(null);
    opener.current?.focus();
  }, []);
  return (
    <div className="inf-sent-pictures" data-sent-pictures="">
      {copies.map((copy) => {
        if (copy.src === undefined) return null;
        if (copy.src === null)
          return (
            <span
              key={copy.picture.n}
              className="inf-sent-picture-gone"
              data-sent-picture-gone={copy.picture.n}
            >
              {m.cardThreadPictureGone()}
            </span>
          );
        const src = copy.src;
        return (
          <button
            key={copy.picture.n}
            type="button"
            className="inf-sent-picture"
            data-sent-picture={copy.picture.n}
            aria-label={m.cardThreadOpenPicture({ name: copy.picture.name })}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setOpen({
                pictures: viewable(),
                index: Math.max(
                  0,
                  kept.findIndex((entry) => entry.picture.n === copy.picture.n),
                ),
              });
            }}
          >
            <img src={src} alt="" />
          </button>
        );
      })}
      {open !== null && (
        <PictureViewer
          title={title ?? m.uiPictureViewerSent()}
          label={title === undefined ? m.uiPictureViewerSent() : undefined}
          pictures={open.pictures}
          index={open.index}
          menu={menu}
          onClose={close}
        />
      )}
    </div>
  );
}
