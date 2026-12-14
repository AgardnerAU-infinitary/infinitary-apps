import type { SceneReach } from "./sceneFrame";

/**
 * What the crew scene's frame reads off the page, kept between frames: the
 * room and the reach as the stylesheet's glide has reached them
 * (./scene.css), the scene's own box and its parent's box. Both are style or layout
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

/** The transitions that can move or resize the scene; an element's fade or delayed visibility cannot. */
const MOVES_SCENE =
  /^(--crew-|top$|left$|right$|bottom$|inset|width$|height$|transform$|translate$|scale$|margin|padding)/;

export class SceneReads {
  glide: SceneGlide = { rails: { left: 0, right: 0 }, reach: { left: 0, right: 0 } };
  parent: DOMRect | null = null;
  /** The scene's own box, whose center is the origin a pointer's place is measured from. */
  box: DOMRect | null = null;
  /** How many times a read found the page changed: what a reading's users key their own caches on. */
  revision = 0;
  private readonly running = new Set<string>();
  private readonly ids = new WeakMap<EventTarget, number>();
  private nextId = 0;
  private dirty = true;
  private key = "";
  private written = "";
  private read = "";
  private at = 0;

  /** The room changed in a way no transition or observer hears: read again on the next frame. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Whether the scene, or any element holding it, runs a transition. */
  get gliding(): boolean {
    return this.running.size > 0;
  }

  private mark(target: EventTarget, property: string): string {
    let id = this.ids.get(target);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(target, id);
    }
    return `${id}:${property}`;
  }

  /**
   * Hears the transitions of the scene and of every element holding it, such
   * as the stage's vertical lift, which move the scene's box without
   * resizing it, and the parent's size; returns the stop.
   */
  watch(wrap: HTMLElement): () => void {
    const holds = (e: Event) => e.target instanceof Node && e.target.contains(wrap);
    const moves = (e: Event) =>
      holds(e) && MOVES_SCENE.test((e as TransitionEvent).propertyName ?? "");
    const begin = (e: Event) => {
      if (!moves(e) || !e.target) return;
      this.running.add(this.mark(e.target, (e as TransitionEvent).propertyName));
      this.dirty = true;
    };
    const end = (e: Event) => {
      if (!moves(e) || !e.target) return;
      this.running.delete(this.mark(e.target, (e as TransitionEvent).propertyName));
      this.dirty = true;
    };
    document.addEventListener("transitionrun", begin, true);
    document.addEventListener("transitionend", end, true);
    document.addEventListener("transitioncancel", end, true);
    const parent = wrap.parentElement;
    const observer = parent ? new ResizeObserver(() => (this.dirty = true)) : null;
    if (parent) observer?.observe(parent);
    return () => {
      document.removeEventListener("transitionrun", begin, true);
      document.removeEventListener("transitionend", end, true);
      document.removeEventListener("transitioncancel", end, true);
      observer?.disconnect();
      this.running.clear();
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
      !this.gliding &&
      this.key === key &&
      this.written === written &&
      real - this.at <= SCENE_READ_EVERY_MS
    )
      return;
    this.glide = sceneGlide(wrap);
    this.parent = wrap.parentElement?.getBoundingClientRect() ?? null;
    this.box = wrap.getBoundingClientRect();
    const read = JSON.stringify([this.glide, this.parent, this.box]);
    // A read that found the same page leaves what is placed from it where it is.
    if (read !== this.read) this.revision++;
    this.read = read;
    this.dirty = false;
    this.key = key;
    this.written = written;
    this.at = real;
  }
}
