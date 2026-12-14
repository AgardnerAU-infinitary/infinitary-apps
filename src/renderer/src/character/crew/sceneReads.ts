import type { SceneReach } from "./sceneFrame";

/**
 * What the crew scene's frame reads off the page, kept between frames: the
 * room and the reach as the stylesheet's glide has reached them
 * (./scene.css) and the scene's parent's box. Both are style or layout
 * reads, which force a pass each, so a frame takes them anew only while a
 * glide runs, when its own writes or the room changed, and at least once a
 * second for a move nothing here hears.
 */
export type SceneGlide = { rails: SceneReach; reach: SceneReach };

/** The longest a read stands with no glide, write or resize to end it. */
export const SCENE_READ_EVERY_MS = 1000;

/** The px each rail holding an expanded panel takes, and how far the scene reaches each side. */
export function sceneGlide(wrap: HTMLElement | null): SceneGlide {
  if (!wrap) return { rails: { left: 0, right: 0 }, reach: { left: 0, right: 0 } };
  const styles = getComputedStyle(wrap);
  const read = (name: string) => {
    const value = Number.parseFloat(styles.getPropertyValue(name));
    return Number.isFinite(value) ? value : 0;
  };
  return {
    rails: { left: read("--crew-room-left"), right: read("--crew-room-right") },
    reach: { left: read("--crew-reach-left"), right: read("--crew-reach-right") },
  };
}

export class SceneReads {
  glide: SceneGlide = { rails: { left: 0, right: 0 }, reach: { left: 0, right: 0 } };
  parent: DOMRect | null = null;
  private readonly gliding = new Set<string>();
  private dirty = true;
  private key = "";
  private written = "";
  private at = 0;

  /** Hears the scene's transitions and its parent's size; returns the stop. */
  watch(wrap: HTMLElement): () => void {
    const begin = (e: Event) => {
      if (e.target !== wrap) return;
      this.gliding.add((e as TransitionEvent).propertyName);
      this.dirty = true;
    };
    const end = (e: Event) => {
      if (e.target !== wrap) return;
      this.gliding.delete((e as TransitionEvent).propertyName);
      this.dirty = true;
    };
    wrap.addEventListener("transitionrun", begin);
    wrap.addEventListener("transitionend", end);
    wrap.addEventListener("transitioncancel", end);
    const parent = wrap.parentElement;
    const observer = parent ? new ResizeObserver(() => (this.dirty = true)) : null;
    if (parent) observer?.observe(parent);
    return () => {
      wrap.removeEventListener("transitionrun", begin);
      wrap.removeEventListener("transitionend", end);
      wrap.removeEventListener("transitioncancel", end);
      observer?.disconnect();
    };
  }

  /**
   * Reads again when a glide runs, `key` (the window, the room and the
   * formation's size) changed, or the reach and scale the frame wrote
   * changed, which starts a glide; else keeps the last reading.
   */
  take(wrap: HTMLElement, key: string, real: number): void {
    const style = wrap.style;
    const written = `${style.getPropertyValue("--crew-reach-left")}:${style.getPropertyValue("--crew-reach-right")}:${style.getPropertyValue("--crew-rest-scale")}`;
    if (
      !this.dirty &&
      this.gliding.size === 0 &&
      this.key === key &&
      this.written === written &&
      real - this.at <= SCENE_READ_EVERY_MS
    )
      return;
    this.glide = sceneGlide(wrap);
    this.parent = wrap.parentElement?.getBoundingClientRect() ?? null;
    this.dirty = false;
    this.key = key;
    this.written = written;
    this.at = real;
  }
}
