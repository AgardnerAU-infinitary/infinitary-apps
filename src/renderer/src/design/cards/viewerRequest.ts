/**
 * The window's one viewer owner. Every viewer (the picture viewer, a log, an
 * expanded part) claims a ticket when the person presses, not when its dialog
 * mounts, and a request that has to wait (typefaces to load, a viewer still
 * fading out) opens only while it is still the latest, once no viewer is left.
 * A closing dialog lets clicks through, so a press during its fade is handed
 * on, never opened beside it.
 */
let latest = 0;
let mounted = 0;
let waiting: { ticket: number; open: () => void } | null = null;

export function claimViewer(): number {
  return ++latest;
}

export function isLatestViewer(ticket: number): boolean {
  return ticket === latest;
}

/** Called by a viewer's shell while it is mounted, fading out included; the returned function ends it. */
export function viewerMounted(): () => void {
  mounted++;
  return () => {
    mounted--;
    if (mounted > 0) return;
    const next = waiting;
    waiting = null;
    if (next && isLatestViewer(next.ticket)) next.open();
  };
}

/** Whether a latest request waits for the viewer on screen to go, so closing it must not restore focus over it. */
export function hasWaitingViewer(): boolean {
  return waiting !== null && isLatestViewer(waiting.ticket);
}

/** Opens now when no viewer is on screen, else when the last one has gone; never when superseded. */
export function openWhenFree(ticket: number, open: () => void): void {
  if (!isLatestViewer(ticket)) return;
  if (mounted === 0) {
    open();
    return;
  }
  waiting = { ticket, open };
}

/** Claims the viewer at the press, then opens it with what `prepare` gives once it is the latest and the viewer is free. */
export function requestViewer<T>(prepare: () => T | Promise<T>, open: (prepared: T) => void): void {
  const ticket = claimViewer();
  const prepared = prepare();
  if (!(prepared instanceof Promise)) {
    openWhenFree(ticket, () => open(prepared));
    return;
  }
  void prepared.then((value) => openWhenFree(ticket, () => open(value)));
}
