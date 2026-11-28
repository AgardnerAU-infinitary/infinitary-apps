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
