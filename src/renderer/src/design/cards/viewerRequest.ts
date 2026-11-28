/**
 * The window's one viewer owner. Every viewer (the picture viewer, a log, an
 * expanded part) claims a ticket when the person presses, not when its dialog
 * mounts, and a request that has to wait (typefaces to load, a viewer still
 * fading out) opens only while it is still the latest, once no viewer is left.
 * A closing dialog lets clicks through, so a press during its fade is handed
 * on, never opened beside it. An open that has been scheduled holds the slot
 * until its dialog registers, so two requests ready before that cannot both open.
 */
let latest = 0;
let mounted = 0;
let reserved: ReturnType<typeof setTimeout> | null = null;
let waiting: {
  ticket: number;
  open: () => boolean | undefined | void;
  valid: () => boolean;
} | null = null;

/** Longest a scheduled open holds the slot, for an owner that left before its dialog mounted. */
const RESERVE_MS = 1_000;

export function claimViewer(): number {
  return ++latest;
}

export function isLatestViewer(ticket: number): boolean {
  return ticket === latest;
}

function flush() {
  if (mounted > 0 || reserved !== null) return;
  const next = waiting;
  waiting = null;
  if (next && isLatestViewer(next.ticket) && next.valid()) start(next.open);
}

function start(open: () => boolean | undefined | void) {
  if (open() === false) {
    flush();
    return;
  }
  reserved = setTimeout(() => {
    reserved = null;
    flush();
  }, RESERVE_MS);
}

/** Called by a viewer's shell while it is mounted, fading out included; the returned function ends it. */
export function viewerMounted(): () => void {
  mounted++;
  if (reserved !== null) {
    clearTimeout(reserved);
    reserved = null;
  }
  return () => {
    mounted--;
    flush();
  };
}

/** Whether a request that can still open waits for the viewer on screen to go, so closing it must not restore focus over it. */
export function hasWaitingViewer(): boolean {
  return waiting !== null && isLatestViewer(waiting.ticket) && waiting.valid();
}

/**
 * Opens now when no viewer is on screen or about to be, else when the last one has gone; never when
 * superseded or when `valid` says its source has left. `open` returns false when it opened nothing.
 */
export function openWhenFree(
  ticket: number,
  open: () => boolean | undefined | void,
  valid: () => boolean = () => true,
): void {
  if (!isLatestViewer(ticket) || !valid()) return;
  if (mounted === 0 && reserved === null) {
    start(open);
    return;
  }
  waiting = { ticket, open, valid };
}

/** Claims the viewer at the press, then opens it with what `prepare` gives once it is the latest and the viewer is free. */
export function requestViewer<T>(
  prepare: () => T | Promise<T>,
  open: (prepared: T) => void,
  valid?: () => boolean,
): void {
  const ticket = claimViewer();
  const prepared = prepare();
  if (!(prepared instanceof Promise)) {
    openWhenFree(ticket, () => open(prepared), valid);
    return;
  }
  void prepared.then((value) => openWhenFree(ticket, () => open(value), valid));
}
