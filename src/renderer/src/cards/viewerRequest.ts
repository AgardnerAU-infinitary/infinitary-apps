/**
 * The one latest request to open a viewer (the picture viewer, a log, an
 * expanded part), claimed when the person presses, not when the dialog mounts.
 * A request that waits for its bytes or typefaces opens only while it is still
 * the latest, so an older press never opens over a newer one.
 */
let latest = 0;

export function claimViewer(): number {
  return ++latest;
}

export function isLatestViewer(ticket: number): boolean {
  return ticket === latest;
}

/**
 * Claims the viewer at the press, then opens it with what `prepare` gives. A
 * request that has to wait (typefaces to load) opens only while it is still the
 * latest; one that needs no waiting opens at once.
 */
export function requestViewer<T>(prepare: () => T | Promise<T>, open: (prepared: T) => void): void {
  const ticket = claimViewer();
  const prepared = prepare();
  if (!(prepared instanceof Promise)) {
    open(prepared);
    return;
  }
  void prepared.then((value) => {
    if (isLatestViewer(ticket)) open(value);
  });
}
