/**
 * The window's one viewer owner. Every viewer (the picture viewer, a log, an
 * expanded part) claims a ticket when the person presses, not when its dialog
 * mounts, and a request that has to wait (typefaces to load, a viewer still
 * fading out) opens only while it is still the latest, once no viewer is left.
 * A closing dialog lets clicks through, so a press during its fade is handed
 * on, never opened beside it. An open that has been scheduled holds the slot
 * until its dialog registers or its source cancels it, so two requests ready
 * before that cannot both open.
 */
type Open = () => boolean | undefined | void;
type Scheduled = { ticket: number; valid: () => boolean };

let latest = 0;
let mounted = 0;
let reserved: Scheduled | null = null;
let waiting: (Scheduled & { open: Open }) | null = null;

export function claimViewer(): number {
  return ++latest;
}

export function isLatestViewer(ticket: number): boolean {
  return ticket === latest;
}

/**
 * Whether a viewer is on screen, or an open already handed to its source is about to be. The
 * source's render is scheduled by then, so only the dialog registering or `cancelViewer` ends it.
 */
function busy(): boolean {
  return mounted > 0 || reserved !== null;
}

function flush() {
  if (busy()) return;
  const next = waiting;
  waiting = null;
  if (next && isLatestViewer(next.ticket) && next.valid()) start(next);
}

function start(request: Scheduled & { open: Open }) {
  if (request.open() === false) {
    flush();
    return;
  }
  reserved = { ticket: request.ticket, valid: request.valid };
}

/**
 * Called by a viewer's shell while it is mounted, fading out included; the returned function ends it.
 * The hand-on waits a microtask: a development remount unmounts and mounts in one commit.
 */
export function viewerMounted(): () => void {
  mounted++;
  reserved = null;
  return () => {
    mounted--;
    queueMicrotask(flush);
  };
}

/** A source that leaves before its scheduled dialog attached gives the slot back. */
export function cancelViewer(ticket: number): void {
  if (reserved?.ticket === ticket) reserved = null;
  if (waiting?.ticket === ticket) waiting = null;
  flush();
}

/** Whether the open this ticket scheduled has not yet attached its dialog, so its source leaving can still discard it. */
export function isReserved(ticket: number): boolean {
  return reserved?.ticket === ticket;
}

/** Whether a request that can still open waits for the viewer on screen to go, so closing it must not restore focus over it. */
export function hasWaitingViewer(): boolean {
  return waiting !== null && isLatestViewer(waiting.ticket) && waiting.valid();
}

/**
 * Opens now when no viewer is on screen or about to be, else when the last one has gone; never when
 * superseded or when `valid` says its source has left. `open` returns false when it opened nothing.
 */
export function openWhenFree(ticket: number, open: Open, valid: () => boolean = () => true): void {
  if (!isLatestViewer(ticket) || !valid()) return;
  const request = { ticket, open, valid };
  if (busy()) waiting = request;
  else start(request);
}

/**
 * Claims the viewer at the press, then opens it with what `prepare` gives once it is the latest and the
 * viewer is free. `open` gets the ticket that scheduled it, for `cancelViewer`; the ticket answered here
 * is the claim, which a request still waiting may lose to a newer one.
 */
export function requestViewer<T>(
  prepare: () => T | Promise<T>,
  open: (prepared: T, ticket: number) => boolean | undefined | void,
  valid?: () => boolean,
): number {
  const ticket = claimViewer();
  const prepared = prepare();
  if (!(prepared instanceof Promise)) {
    openWhenFree(ticket, () => open(prepared, ticket), valid);
    return ticket;
  }
  void prepared.then((value) => openWhenFree(ticket, () => open(value, ticket), valid));
  return ticket;
}
