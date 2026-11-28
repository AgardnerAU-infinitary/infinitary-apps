import * as m from "@shared/i18n/messages.generated";
import type { SentPicture, SentPictureBytes, SentPictureRead } from "@shared/sentPictures";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCommandKeys } from "../app/keyHints";
import { PictureViewer, type ViewerPicture } from "../design/cards/PictureViewer";
import {
  cancelViewer,
  claimViewer,
  hasWaitingViewer,
  isLatestViewer,
  openWhenFree,
} from "../design/cards/viewerRequest";
import { pictureMenu } from "./pictureMenu";
import { useStageFocusable } from "./SurfaceReveal";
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
type Job = {
  id: string;
  alives: Set<() => boolean>;
  start: () => void;
};
const key = (from: SentPicturesFrom, n: number) => JSON.stringify({ ...from, n });
const reads = new Map<string, { promise: Promise<SentPictureBytes | null>; job: Job }>();

/**
 * Full-size reads outstanding across every row. Each answer crosses the paired
 * link as one base64 message, so a burst of nearby rows could pass the home's
 * message limit; two at a time keeps it under, and a pressed copy goes first.
 */
const MAX_READS = 2;
let running = 0;
const queue: Job[] = [];

/**
 * The latest press on any copy, in any row: its read goes first, and a press
 * still loading opens only while it is the latest, so a later press anywhere
 * supersedes it. Derived from the press itself, so a retried read keeps it.
 */
let pressedRead: string | null = null;
let pressedTicket = 0;
let pressedOwner: object | null = null;
let pressedAlive: (() => boolean) | null = null;

/** Lets go of the press (and the row its closure holds), so a detached row never keeps its pictures alive. */
function releasePress(owner?: object): void {
  if (owner && pressedOwner !== owner) return;
  pressedRead = null;
  pressedOwner = null;
  pressedAlive = null;
}

/**
 * The read to serve first: the press that is still the latest viewer request
 * and whose row is still on the stage. The same ticket decides opening, so a
 * press a card part superseded stops delaying other copies at once.
 */
function pressedNow(): string | null {
  if (pressedAlive && isLatestViewer(pressedTicket) && pressedAlive()) return pressedRead;
  releasePress();
  return null;
}

function press(
  from: SentPicturesFrom,
  n: number | null,
  owner: object,
  alive: () => boolean,
): number {
  const ticket = claimViewer();
  if (n === null) releasePress();
  else {
    pressedRead = key(from, n);
    pressedTicket = ticket;
    pressedOwner = owner;
    pressedAlive = alive;
  }
  return ticket;
}

function pump(): void {
  while (running < MAX_READS && queue.length > 0) {
    const pressed = pressedNow();
    const at = queue.findIndex((job) => job.id === pressed);
    const [job] = queue.splice(Math.max(at, 0), 1);
    running++;
    job?.start();
  }
}

/** Rejects when the read failed or no view wanted it any more by its turn. */
function readPicture(
  from: SentPicturesFrom,
  n: number,
  alive: () => boolean,
): Promise<SentPictureBytes | null> {
  const read: SentPictureRead = { ...from, n };
  const id = key(from, n);
  const existing = reads.get(id);
  if (existing) {
    existing.job.alives.add(alive);
    return existing.promise;
  }
  const job: Job = { id, alives: new Set([alive]), start: () => {} };
  const promise = new Promise<SentPictureBytes | null>((resolve, reject) => {
    job.start = () => {
      const settle = () => {
        running--;
        reads.delete(id);
        pump();
      };
      if (![...job.alives].some((wanted) => wanted())) {
        settle();
        reject(new Error("no view wants this picture now"));
        return;
      }
      window.infinitary.conversation.picture(read).then(
        (bytes) => {
          settle();
          resolve(bytes);
        },
        (error) => {
          settle();
          reject(error);
        },
      );
    };
    queue.push(job);
    pump();
  });
  reads.set(id, { promise, job });
  return promise;
}

const RETRY_MS = [1_000, 2_000, 4_000, 8_000];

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
    const timers = new Set<ReturnType<typeof setTimeout>>();
    // Only an answer of null says a copy is gone; a read that failed (a link
    // that dropped) is asked again, slower each time.
    const load = (n: number, attempt: number) => {
      readPicture(from, n, () => live).then(
        (bytes) => {
          if (!live) return;
          const src = bytes ? `data:${bytes.mimeType};base64,${bytes.data}` : null;
          if (src === null) missing.current.add(n);
          setSources((now) => ({ ...now, [n]: src }));
        },
        () => {
          if (!live) return;
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              load(n, attempt + 1);
            },
            RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)],
          );
          timers.add(timer);
        },
      );
    };
    for (const picture of pictures) {
      if (!missing.current.has(picture.n)) load(picture.n, 0);
    }
    return () => {
      live = false;
      for (const timer of timers) clearTimeout(timer);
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
  const [wanted, setWanted] = useState<{
    n: number;
    token: number;
    button: HTMLElement;
    live: () => boolean;
  } | null>(null);
  const lastFocus = useRef<number | null>(null);
  // The picture the viewer was pressed on, by its number; the viewer itself
  // follows the picture it rests on as copies join it.
  const [open, setOpen] = useState<number | null>(null);
  const copies = useCopies(from, pictures, near || focused || open !== null);
  const opener = useRef<HTMLElement | null>(null);
  // The stage's own lifecycle: the entry is shown and ready, or this row's visit is over.
  const active = useStageFocusable();
  const activeRef = useRef(active);
  activeRef.current = active;
  const alive = useCallback(() => Boolean(row.current?.isConnected && activeRef.current), []);
  // One number per visit: the stage can show this mount again, and a press from before the
  // departure must stay dead then. It moves in a layout effect, before any dialog's cleanup runs.
  const visit = useRef(0);
  const scheduled = useRef<number | null>(null);
  const copiesRef = useRef<Copy[]>([]);
  copiesRef.current = copies;
  const pressLive = () => {
    const seen = visit.current;
    return () => visit.current === seen && alive();
  };
  // A queued press opens only while this row still holds its picture's bytes.
  const holds = useCallback(
    (n: number, live: () => boolean) => () =>
      live() && typeof copiesRef.current.find((c) => c.picture.n === n)?.src === "string",
    [],
  );
  const giveUpSlot = useCallback(() => {
    if (scheduled.current !== null) cancelViewer(scheduled.current);
    scheduled.current = null;
  }, []);
  useLayoutEffect(() => {
    if (!active) {
      visit.current++;
      giveUpSlot();
    }
  }, [active, giveUpSlot]);
  useLayoutEffect(() => giveUpSlot, [giveUpSlot]);
  const { keys: saveKeys, "aria-keyshortcuts": saveShortcuts } =
    useCommandKeys("viewer.save-picture");
  const menu = useMemo(
    () => pictureMenu({ keys: saveKeys, "aria-keyshortcuts": saveShortcuts }),
    [saveKeys, saveShortcuts],
  );
  useEffect(() => {
    if (wanted !== null) {
      const copy = copies.find((c) => c.picture.n === wanted.n);
      if (copy && copy.src !== undefined) {
        setWanted(null);
        releasePress(row);
        if (copy.src !== null)
          openWhenFree(
            wanted.token,
            () => {
              scheduled.current = wanted.token;
              opener.current = wanted.button;
              setOpen(wanted.n);
            },
            holds(wanted.n, wanted.live),
          );
      }
    }
    // A focused button whose copy proved missing is gone: keep focus in the row.
    // Only when the removed button held focus: focus leaving the row clears lastFocus.
    const lost = copies.find((c) => c.src === null && c.picture.n === lastFocus.current);
    if (lost && (document.activeElement === document.body || !document.activeElement)) {
      lastFocus.current = null;
      const next = row.current?.querySelector<HTMLElement>("button");
      (next ?? row.current)?.focus();
    }
  }, [copies, wanted, holds]);
  // The card leaving the stage ends this row's visit, even when the stage
  // later brings the same drawing back: a press still loading is dropped and an
  // open viewer closes with it (the design rule for every viewer).
  useEffect(() => {
    if (active) return;
    releasePress(row);
    setWanted(null);
    setOpen(null);
  }, [active]);
  useEffect(() => () => releasePress(row), []);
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
  // The picture pressed is gone (its bytes went before the dialog drew): nothing mounts, so the slot goes back.
  const targetGone = open !== null && !kept.some((copy) => copy.picture.n === open);
  useEffect(() => {
    if (!targetGone) return;
    setOpen(null);
    giveUpSlot();
  }, [targetGone, giveUpSlot]);
  const close = useCallback(() => {
    // A newer press waits for this viewer to go and then owns focus's return.
    const handedOn = hasWaitingViewer();
    setOpen(null);
    if (!handedOn) opener.current?.focus();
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
        if (!to || !event.currentTarget.contains(to)) {
          setFocused(false);
          lastFocus.current = null;
        }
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
                setFocused(true);
                const live = pressLive();
                setWanted({
                  n: copy.picture.n,
                  token: press(from, copy.picture.n, row, live),
                  button: event.currentTarget,
                  live,
                });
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
              const button = event.currentTarget;
              // This press is the latest: a loading copy pressed before it must not reopen later.
              const live = pressLive();
              const ticket = press(from, null, row, live);
              setWanted(null);
              openWhenFree(
                ticket,
                () => {
                  scheduled.current = ticket;
                  opener.current = button;
                  setOpen(copy.picture.n);
                },
                holds(copy.picture.n, live),
              );
            }}
          >
            <img src={src} alt="" />
          </button>
        );
      })}
      {open !== null && kept.some((copy) => copy.picture.n === open) && (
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
