import { afterEach, expect, test } from "vitest";
import { SceneReads } from "../../src/renderer/src/character/crew/sceneReads";

/**
 * INA-167's approved layout rule: the crew scene reads the page only while a
 * glide runs or something it depends on changed. Each cause is driven on its
 * own against the real reader: a rail's glide (the room's custom property
 * transitioning), the reach the frame writes, and the reader's own key.
 */

const registered = new Set<string>();
function register(name: string) {
  if (registered.has(name)) return;
  registered.add(name);
  CSS.registerProperty({ name, syntax: "<length>", inherits: true, initialValue: "0px" });
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup) undo();
  cleanup = [];
});

function mount() {
  for (const name of [
    "--crew-room-left",
    "--crew-room-right",
    "--crew-reach-left",
    "--crew-reach-right",
  ])
    register(name);
  const parent = document.createElement("div");
  const wrap = document.createElement("div");
  wrap.style.cssText =
    "position:absolute;top:10px;height:50px;width:calc(100px + var(--crew-reach-left));left:calc(20px + var(--crew-room-left))";
  parent.append(wrap);
  document.body.append(parent);
  const reads = new SceneReads();
  const stop = reads.watch(wrap);
  cleanup.push(() => {
    stop();
    parent.remove();
  });
  // Counts the scene's own style and box reads.
  let count = 0;
  const computed = window.getComputedStyle;
  window.getComputedStyle = ((el: Element, ...rest: [string?]) => {
    if (el === wrap) count++;
    return computed.call(window, el, ...rest);
  }) as typeof window.getComputedStyle;
  cleanup.push(() => {
    window.getComputedStyle = computed;
  });
  return { reads, wrap, count: () => count };
}

test("a stationary scene is read once and again only when its fallback second is due", () => {
  const { reads, wrap, count } = mount();
  reads.take(wrap, "k", 0);
  reads.take(wrap, "k", 16);
  reads.take(wrap, "k", 900);
  expect(count()).toBe(1);
  reads.take(wrap, "k", 1100);
  expect(count()).toBe(2);
});

test("a changed key, a new reach written by the frame and an invalidated room each read once more", () => {
  const { reads, wrap, count } = mount();
  reads.take(wrap, "k", 0);
  reads.take(wrap, "other window", 16);
  expect(count(), "a new window size").toBe(2);
  const revision = reads.revision;
  wrap.style.setProperty("--crew-reach-left", "40px");
  reads.take(wrap, "other window", 32);
  expect(count(), "a reach write").toBe(3);
  expect(reads.revision, "a reach write that moved the scene's box").toBe(revision + 1);
  reads.take(wrap, "other window", 48);
  expect(count(), "nothing new").toBe(3);
  reads.invalidate();
  reads.take(wrap, "other window", 64);
  expect(count(), "an invalidated room").toBe(4);
  expect(reads.revision, "the same page read again").toBe(revision + 1);
});

test("a rail's glide of the room is read on every take until it ends, and the end is read", async () => {
  const { reads, wrap, count } = mount();
  reads.take(wrap, "k", 0);
  const before = count();
  wrap.style.transition = "--crew-room-left 300ms linear";
  wrap.style.setProperty("--crew-room-left", "80px");
  await expect.poll(() => reads.gliding, { timeout: 2000 }).toBe(true);
  reads.take(wrap, "k", 16);
  reads.take(wrap, "k", 32);
  expect(count() - before, "reads while the rail glides").toBe(2);
  await expect.poll(() => reads.gliding, { timeout: 4000 }).toBe(false);
  reads.take(wrap, "k", 48);
  expect(reads.glide.rails.left, "the room after the glide").toBe(80);
  const after = count();
  reads.take(wrap, "k", 64);
  expect(count() - after, "reads once it has ended").toBe(0);
});
