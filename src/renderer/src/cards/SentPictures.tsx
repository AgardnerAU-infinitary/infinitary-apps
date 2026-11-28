import * as m from "@shared/i18n/messages.generated";
import type { SentPicture, SentPictureBytes, SentPictureRead } from "@shared/sentPictures";
import type React from "react";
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

/**
 * Whether the row is on screen or about to be. A conversation page holds up
 * to thirty rounds, so the originals are read as their rows come near, never
 * all at once; a window with no observer reads at once.
 */
function useNear(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (near || !element) return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          watch.disconnect();
        }
      },
      { rootMargin: "400px" },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [near, ref]);
  return near;
}

function useCopies(
  from: SentPicturesFrom,
  pictures: readonly SentPicture[],
  near: boolean,
): Copy[] {
  const [sources, setSources] = useState<Record<number, string | null>>({});
  const fromKey = JSON.stringify(from);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again only when the line changes
  useEffect(() => {
    if (!near) return;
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
  }, [fromKey, pictures.length, near]);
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
  const row = useRef<HTMLDivElement>(null);
  const copies = useCopies(from, pictures, useNear(row));
  // The picture the viewer rests on, by its number: copies that finish
  // loading later join the viewer without moving it off that picture.
  const [open, setOpen] = useState<number | null>(null);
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
  const viewable: ViewerPicture[] = kept.map((copy) => ({
    src: copy.src,
    alt: copy.picture.name,
    width: 0,
    height: 0,
  }));
  const keptNumbers = useRef<number[]>([]);
  keptNumbers.current = kept.map((copy) => copy.picture.n);
  const rest = useCallback((index: number) => {
    const n = keptNumbers.current[index];
    if (n !== undefined) setOpen(n);
  }, []);
  const close = useCallback(() => {
    setOpen(null);
    opener.current?.focus();
  }, []);
  return (
    <div ref={row} className="inf-sent-pictures" data-sent-pictures="">
      {copies.map((copy) => {
        if (copy.src === undefined)
          return <span key={copy.picture.n} className="inf-sent-slot" aria-hidden="true" />;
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
              setOpen(copy.picture.n);
            }}
          >
            <img src={src} alt="" />
          </button>
        );
      })}
      {open !== null && viewable.length > 0 && (
        <PictureViewer
          title={title ?? m.uiPictureViewerSent()}
          label={title === undefined ? m.uiPictureViewerSent() : undefined}
          key={viewable.length}
          pictures={viewable}
          index={Math.max(
            0,
            kept.findIndex((copy) => copy.picture.n === open),
          )}
          onIndex={rest}
          menu={menu}
          onClose={close}
        />
      )}
    </div>
  );
}
