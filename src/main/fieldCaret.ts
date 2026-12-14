import type { WebContents, WebFrameMain } from "electron";
import type { NearbyText } from "./darwinSpelling";

/**
 * How many characters on each side of a misspelled word macOS reads to tell
 * its language: a sentence or two, never a whole draft.
 */
const NEARBY_REACH = 200;

/** How long a frame may take to answer before the menu opens without its answer. */
const FRAME_WAIT_MS = 500;

/**
 * Runs `script` in `frame`, answering null when the frame is gone, throws or
 * takes longer than `FRAME_WAIT_MS`. A card's frame runs its own author's
 * script, so its answer is only words to read, never trusted.
 */
async function askFrame(frame: WebFrameMain, script: string): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      frame.executeJavaScript(script),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), FRAME_WAIT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The text field that holds focus in a frame's page, its words and where its
 * selection starts and ends, as a page script: a field's own value, or the
 * text node an editable element's selection is in; null with none focused.
 */
const FOCUSED_TEXT = `
  const field = document.activeElement;
  let value = "";
  let start = 0;
  let end = 0;
  let node = null;
  if (
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && ["text", "search", "url", "email"].includes(field.type))
  ) {
    value = field.value;
    start = field.selectionStart ?? 0;
    end = field.selectionEnd ?? start;
  } else if (field instanceof HTMLElement && field.isContentEditable) {
    const selection = getSelection();
    node = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).startContainer : null;
    if (!node || node.nodeType !== Node.TEXT_NODE) return null;
    const range = selection.getRangeAt(0);
    value = node.textContent ?? "";
    start = range.startOffset;
    end = range.endContainer === node ? range.endOffset : start;
  } else return null;
`;

/**
 * The words around `word` in the field focused in `frame`, for macOS to tell
 * the word's language from: the occurrence the selection holds, which a Mac's
 * right click on the word selects, or else the one nearest the caret.
 * `selected` says whether the selection still holds just the word, which it
 * no longer does once the person moved on to other words or another field.
 */
export async function nearbyText(
  frame: WebFrameMain | null,
  word: string,
): Promise<(NearbyText & { selected: boolean }) | undefined> {
  if (!frame || frame.isDestroyed()) return undefined;
  const answer = await askFrame(
    frame,
    `(() => {${FOCUSED_TEXT}
      const word = ${JSON.stringify(word)};
      let at = value.slice(start, start + word.length) === word ? start : -1;
      if (at < 0) {
        const before = value.lastIndexOf(word, start);
        const after = value.indexOf(word, start);
        at = before < 0 ? after : after < 0 ? before : start - before <= after - start ? before : after;
      }
      if (at < 0) return null;
      const from = Math.max(0, at - ${NEARBY_REACH});
      return {
        text: value.slice(from, at + word.length + ${NEARBY_REACH}),
        at: at - from,
        selected: value.slice(start, end) === word,
      };
    })()`,
  );
  if (typeof answer !== "object" || answer === null) return undefined;
  const { text, at, selected } = answer as { text?: unknown; at?: unknown; selected?: unknown };
  if (typeof text !== "string" || typeof at !== "number" || typeof selected !== "boolean")
    return undefined;
  if (text.length > word.length + 2 * NEARBY_REACH) return undefined;
  return { text, at, selected };
}

/** A point in a page's own viewport, in CSS pixels. */
type Point = { x: number; y: number };

const asPoint = (answer: unknown): Point | null => {
  if (typeof answer !== "object" || answer === null) return null;
  const { x, y } = answer as { x?: unknown; y?: unknown };
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x + y) ? { x, y } : null;
};

/**
 * Selects the word the caret touches in the field focused in the frame's
 * page and answers the word's middle, or the caret's own between words, in
 * that page's viewport. Chromium leaves a caret where it is when a right
 * click lands on it, as the middle of a short word can, so the word is
 * selected first and the click lands inside the selection, which keeps it.
 * A text field draws no box per character, so its words are laid out again
 * in a hidden copy of the field with the same computed style, scrolled as
 * the field is. A point the field itself is not drawn at, covered or
 * scrolled out of view, answers null.
 */
const CARET_WORD_POINT = `(() => {${FOCUSED_TEXT}
  const inWord = (character) => /[\\p{L}\\p{M}\\p{N}'’]/u.test(character ?? "");
  let from = Math.min(start, end);
  let to = Math.max(start, end);
  while (from > 0 && inWord(value[from - 1])) from -= 1;
  while (to < value.length && inWord(value[to])) to += 1;
  const middle = (box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
  const onField = (point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit && (hit === field || field.contains(hit)) ? point : null;
  };
  if (node) {
    if (to > from) getSelection().setBaseAndExtent(node, from, node, to);
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const box = range.getBoundingClientRect();
    return box.height > 0 ? onField(middle(box)) : null;
  }
  if (to > from) field.setSelectionRange(from, to);
  const style = getComputedStyle(field);
  const copy = document.createElement("div");
  for (const name of Array.from(style)) copy.style.setProperty(name, style.getPropertyValue(name));
  const box = field.getBoundingClientRect();
  Object.assign(copy.style, {
    position: "fixed",
    left: box.left + "px",
    top: box.top + "px",
    margin: "0",
    visibility: "hidden",
    pointerEvents: "none",
    overflow: "hidden",
    whiteSpace: field instanceof HTMLInputElement ? "pre" : "pre-wrap",
  });
  const word = document.createElement("span");
  word.textContent = value.slice(from, to) || "\\u200b";
  copy.append(value.slice(0, from), word, value.slice(to) || "\\u200b");
  document.documentElement.append(copy);
  copy.scrollTop = field.scrollTop;
  copy.scrollLeft = field.scrollLeft;
  const point = middle(word.getBoundingClientRect());
  copy.remove();
  return onField(point);
})()`;

/**
 * `point` in `frame`'s own viewport as a point in its parent's page, found
 * by the frame's name: null unless the parent draws the frame's iframe there,
 * inside its content box and uncovered. The parent places the point, so a
 * frame's script never directs a click outside its own frame.
 */
async function intoParent(frame: WebFrameMain, point: Point): Promise<Point | null> {
  const parent = frame.parent;
  if (!parent || !frame.name) return null;
  return asPoint(
    await askFrame(
      parent,
      `(() => {
        const name = ${JSON.stringify(frame.name)};
        const point = ${JSON.stringify(point)};
        const element = Array.from(document.querySelectorAll("iframe")).find((f) => f.name === name);
        if (!element) return null;
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) return null;
        const x = box.left + element.clientLeft + parseFloat(style.paddingLeft) + point.x;
        const y = box.top + element.clientTop + parseFloat(style.paddingTop) + point.y;
        return document.elementFromPoint(x, y) === element ? { x, y } : null;
      })()`,
    ),
  );
}

/**
 * The window point, in the coordinates `sendInputEvent` takes, of the word
 * the caret touches in the field that holds focus anywhere in the window, a
 * card's or a panel's frame included; null with no text field focused, with
 * the word not drawn where each frame's parent places it, or with focus
 * moved to another frame meanwhile.
 */
export async function caretWordPoint(contents: WebContents): Promise<Point | null> {
  if (contents.isDestroyed()) return null;
  const focused = contents.focusedFrame ?? contents.mainFrame;
  let frame: WebFrameMain | null = focused;
  let point = asPoint(await askFrame(focused, CARET_WORD_POINT));
  while (point && frame && frame !== contents.mainFrame) {
    point = await intoParent(frame, point);
    frame = frame.parent;
  }
  // Focus that moved while the frames answered leaves the point on another field.
  if (!point || contents.isDestroyed()) return null;
  if ((contents.focusedFrame ?? contents.mainFrame) !== focused) return null;
  // The page lays out in CSS pixels, which the window's size setting zooms.
  const zoom = contents.getZoomFactor();
  return { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
}
