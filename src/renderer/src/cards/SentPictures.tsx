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
 * words (docs/card-threads.md, "Pictures you sent"). Each picture has a
 * button in its slot from the first draw, so Tab reaches it before it loads.
 * Its bytes are read while its row is within a screen of the window, or focus
 * is in the row, and let go again when the row or focus leaves, so a long history
 * holds the originals of the rows near the reader only (and of an open
 * viewer). A press, Enter or Space opens the picture viewer at it, paging
 * between that line's pictures; a copy the app no longer keeps shows a quiet
 * tile that is no Tab stop and opens nothing.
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
 * to thirty rounds, so originals are read as their rows come near and let go
 * as they leave; a window with no observer reads at once.
 */
function useNear(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setNear(last.isIntersecting);
      },
      { rootMargin: "400px" },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [ref]);
  return near;
}

function useCopies(
  from: SentPicturesFrom,
  pictures: readonly SentPicture[],
  near: boolean,
): Copy[] {
  const [sources, setSources] = useState<Record<number, string | null>>({});
  const fromKey = JSON.stringify(from);
  // A confirmed missing copy stays missing while the row is drawn, so letting
  // go of the bytes never turns its tile back into a Tab stop.
  const missing = useRef(new Set<number>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again only when the line changes
  useEffect(() => {
    const gone = () =>
      Object.fromEntries([...missing.current].map((n) => [n, null])) as Record<number, null>;
    if (!near) {
      setSources(gone());
      return;
    }
    let live = true;
    setSources(gone());
    for (const picture of pictures) {
      if (missing.current.has(picture.n)) continue;
      void readPicture(from, picture.n).then((bytes) => {
        if (!live) return;
        const src = bytes ? `data:${bytes.mimeType};base64,${bytes.data}` : null;
        if (src === null) missing.current.add(picture.n);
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
  const near = useNear(row);
  // Focus in the row asks for the reads too, for a button Tab reached before
  // its row was near; focus leaving the row lets the bytes go again.
  const [focused, setFocused] = useState(false);
  // A press on a copy still loading: it opens when its bytes arrive.
  const [wanted, setWanted] = useState<number | null>(null);
  const lastFocus = useRef<number | null>(null);
  // The picture the viewer was pressed on, by its number; the viewer itself
  // follows the picture it rests on as copies join it.
  const [open, setOpen] = useState<number | null>(null);
  const copies = useCopies(from, pictures, near || focused || open !== null);
  const opener = useRef<HTMLElement | null>(null);
  const { keys: saveKeys, "aria-keyshortcuts": saveShortcuts } =
    useCommandKeys("viewer.save-picture");
  const menu = useMemo(
    () => pictureMenu({ keys: saveKeys, "aria-keyshortcuts": saveShortcuts }),
    [saveKeys, saveShortcuts],
  );
  useEffect(() => {
    if (wanted !== null) {
      const copy = copies.find((c) => c.picture.n === wanted);
      if (copy && copy.src !== undefined) {
        setWanted(null);
        if (copy.src !== null) setOpen(wanted);
      }
    }
    // A focused button whose copy proved missing is gone: keep focus in the row.
    const lost = copies.find((c) => c.src === null && c.picture.n === lastFocus.current);
    if (lost && (document.activeElement === document.body || !document.activeElement)) {
      lastFocus.current = null;
      const next = row.current?.querySelector<HTMLElement>("button");
      (next ?? row.current)?.focus();
    }
  }, [copies, wanted]);
  const kept = copies.filter(
    (copy): copy is Copy & { src: string } => typeof copy.src === "string",
  );
  const viewable: ViewerPicture[] = kept.map((copy) => ({
    key: String(copy.picture.n),
    src: copy.src,
    alt: copy.picture.name,
    width: 0,
    height: 0,
  }));
  const close = useCallback(() => {
    setOpen(null);
    opener.current?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the row only watches focus entering and leaving its buttons; it is no control
    <div
      ref={row}
      className="inf-sent-pictures"
      data-sent-pictures=""
      tabIndex={-1}
      onFocus={(event) => {
        if (event.target === row.current) return;
        setFocused(true);
        const n = (event.target as HTMLElement).closest("[data-sent-pending],[data-sent-picture]");
        const at = n?.getAttribute("data-sent-pending") ?? n?.getAttribute("data-sent-picture");
        lastFocus.current = at ? Number(at) : null;
      }}
      onBlur={(event) => {
        const to = event.relatedTarget as Node | null;
        if (!to || !event.currentTarget.contains(to)) setFocused(false);
      }}
    >
      {copies.map((copy) => {
        if (copy.src === undefined)
          return (
            <button
              key={copy.picture.n}
              type="button"
              className="inf-sent-picture inf-sent-slot"
              data-sent-pending={copy.picture.n}
              aria-label={m.cardThreadOpenPicture({ name: copy.picture.name })}
              aria-busy="true"
              onClick={(event) => {
                opener.current = event.currentTarget;
                setFocused(true);
                setWanted(copy.picture.n);
              }}
            />
          );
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
          pictures={viewable}
          index={Math.max(
            0,
            kept.findIndex((copy) => copy.picture.n === open),
          )}
          menu={menu}
          onClose={close}
        />
      )}
    </div>
  );
}
