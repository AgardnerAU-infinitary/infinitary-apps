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
 * The whole word the selection or caret is in, as `from` and `to` in the
 * focused field's `value`, as a page script that follows `FOCUSED_TEXT`: a
 * selection already holding just a word keeps it.
 */
const SELECTION_WORD = `
  const inWord = (character) => /[\\p{L}\\p{M}\\p{N}'’]/u.test(character ?? "");
  let from = Math.min(start, end);
  let to = Math.max(start, end);
  while (from > 0 && inWord(value[from - 1])) from -= 1;
  while (to < value.length && inWord(value[to])) to += 1;
`;

/**
 * Where a frame's page keeps the field, or an editable element's text node,
 * whose word the window's menu last opened for, and where the word starts
 * and ends in it, so a pick in that menu acts only on that occurrence. The
 * page can read and change it, as it can its own field, so it says only
 * which of the page's own words that was.
 */
const MENU_TARGET = `globalThis[Symbol.for("infinitary.spellingMenuTarget")]`;

/**
 * Whether the field focused in `frame` is on `word`, and if so the words
 * around it, for macOS to tell the word's language from; undefined when the
 * frame gave no answer in time. A right click on a misspelled word selects
 * it, so a selection or caret that left the word, or focus that left the
 * field, means the person went on typing or to another field while the frame
 * answered. A field on the word is kept as the menu's target (`onMenuWord`).
 */
export async function nearbyText(
  frame: WebFrameMain | null,
  word: string,
): Promise<{ onWord: false } | { onWord: true; nearby: NearbyText } | undefined> {
  if (!frame || frame.isDestroyed()) return undefined;
  const answer = await askFrame(
    frame,
    `(() => {
      const read = (() => {${FOCUSED_TEXT}${SELECTION_WORD}
        if (value.slice(from, to) !== ${JSON.stringify(word)}) return null;
        ${MENU_TARGET} = { target: node ?? field, from, to };
        const around = Math.max(0, from - ${NEARBY_REACH});
        return { text: value.slice(around, to + ${NEARBY_REACH}), at: from - around };
      })();
      return read ? { onWord: true, ...read } : { onWord: false };
    })()`,
  );
  if (typeof answer !== "object" || answer === null) return undefined;
  const { onWord, text, at } = answer as { onWord?: unknown; text?: unknown; at?: unknown };
  if (onWord === false) return { onWord };
  if (onWord !== true || typeof text !== "string" || typeof at !== "number") return undefined;
  if (text.length > word.length + 2 * NEARBY_REACH) return undefined;
  return { onWord, nearby: { text, at } };
}

/**
 * Whether the field `nearbyText` kept as the menu's target still holds focus
 * in `frame` and its selection or caret is still on the same occurrence of
 * `word`, at the same place in the field, read when a spelling pick arrives:
 * the picked suggestion is for that occurrence, not for the same typo
 * elsewhere. False when the frame gives no answer in time.
 */
export async function onMenuWord(frame: WebFrameMain | null, word: string): Promise<boolean> {
  if (!frame || frame.isDestroyed()) return false;
  const answer = await askFrame(
    frame,
    // i18n-exempt: a page script, read by no person
    `(() => {${FOCUSED_TEXT}${SELECTION_WORD}
      const kept = ${MENU_TARGET};
      return !!kept && kept.target === (node ?? field) && kept.from === from && kept.to === to &&
        value.slice(from, to) === ${JSON.stringify(word)};
    })()`,
  );
  return answer === true;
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
 * the field is.
 */
const CARET_WORD_POINT = `(() => {${FOCUSED_TEXT}${SELECTION_WORD}
  const middle = (box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
  if (node) {
    if (to > from) getSelection().setBaseAndExtent(node, from, node, to);
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const box = range.getBoundingClientRect();
    return box.height > 0 ? middle(box) : null;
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
  return point;
})()`;

/**
 * Defines, as a page script, `frameBox(name)`: where the page's one iframe
 * named `name` draws its own page, as the origin and size of its content box
 * in the page's viewport, or null unless exactly one iframe has that name;
 * and `inBox(point, box)`, whether a point in that frame's page is inside it.
 */
const FRAME_BOX = `
  const frameBox = (name) => {
    const frames = Array.from(document.querySelectorAll("iframe")).filter((f) => f.name === name);
    if (frames.length !== 1) return null;
    const element = frames[0];
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const left = parseFloat(style.paddingLeft);
    const top = parseFloat(style.paddingTop);
    return {
      element,
      x: box.left + element.clientLeft + left,
      y: box.top + element.clientTop + top,
      width: element.clientWidth - left - parseFloat(style.paddingRight),
      height: element.clientHeight - top - parseFloat(style.paddingBottom),
    };
  };
  const inBox = (point, box) =>
    point.x >= 0 && point.y >= 0 && point.x <= box.width && point.y <= box.height;
`;

/**
 * `point` in `frame`'s own viewport as a point in its parent's page, found
 * by the frame's name: null unless the point is inside the frame's content
 * box there. The parent places the point, so a frame's script never directs
 * a click outside its own frame.
 */
async function intoParent(frame: WebFrameMain, point: Point): Promise<Point | null> {
  if (!frame.parent || !frame.name) return null;
  return asPoint(
    await askFrame(
      frame.parent,
      `(() => {${FRAME_BOX}
        const point = ${JSON.stringify(point)};
        const box = frameBox(${JSON.stringify(frame.name)});
        return box && inBox(point, box) ? { x: box.x + point.x, y: box.y + point.y } : null;
      })()`,
    ),
  );
}

/**
 * One frame's part of where a click at `at` in its page goes: the point in
 * `next`'s page when this page finds `next`'s iframe uncovered there and the
 * point inside its content box, true when `next` is null and this page finds
 * its focused field there, and null otherwise.
 */
async function landsIn(
  frame: WebFrameMain,
  next: WebFrameMain | undefined,
  at: Point,
): Promise<Point | true | null> {
  const where = JSON.stringify(at);
  if (!next) {
    const onField = await askFrame(
      frame,
      // i18n-exempt: a page script, read by no person
      `(() => {${FOCUSED_TEXT}
        const point = ${where};
        const hit = document.elementFromPoint(point.x, point.y);
        return !!hit && (hit === field || field.contains(hit));
      })()`,
    );
    return onField === true ? true : null;
  }
  return asPoint(
    await askFrame(
      frame,
      `(() => {${FRAME_BOX}
        const point = ${where};
        const box = frameBox(${JSON.stringify(next.name)});
        if (!box || document.elementFromPoint(point.x, point.y) !== box.element) return null;
        const inner = { x: point.x - box.x, y: point.y - box.y };
        return inBox(inner, box) ? inner : null;
      })()`,
    ),
  );
}

/**
 * Whether a click at `point` in the window's page reaches the focused field
 * through `frames`, the window's page first and the focused frame last
 * (`landsIn`). Each frame learns its point only from its parent's answer, so
 * the frames answer one after another, and a scroll or resize meanwhile can
 * move a frame already passed; every frame is then asked again at once with
 * the same points, and each must give the same answer.
 */
async function landsOnField(frames: WebFrameMain[], point: Point): Promise<boolean> {
  const points = [point];
  for (const [index, frame] of frames.entries()) {
    const answer = await landsIn(frame, frames[index + 1], points[index] as Point);
    if (answer === null) return false;
    if (answer !== true) points.push(answer);
  }
  const again = await Promise.all(
    frames.map((frame, index) => landsIn(frame, frames[index + 1], points[index] as Point)),
  );
  return again.every((answer, index) =>
    answer === true
      ? index === frames.length - 1
      : answer !== null && JSON.stringify(answer) === JSON.stringify(points[index + 1]),
  );
}

/**
 * The window point, in the coordinates `sendInputEvent` takes, of the word
 * the caret touches in the field that holds focus anywhere in the window, a
 * card's or a panel's frame included; null with no text field focused, with
 * a click at that point not landing on the field (`landsOnField`), or with
 * focus moved to another frame meanwhile.
 */
export async function caretWordPoint(contents: WebContents): Promise<Point | null> {
  if (contents.isDestroyed()) return null;
  const focused = contents.focusedFrame ?? contents.mainFrame;
  const frames = [focused];
  let frame: WebFrameMain | null = focused;
  let point = asPoint(await askFrame(focused, CARET_WORD_POINT));
  while (point && frame && frame !== contents.mainFrame) {
    point = await intoParent(frame, point);
    frame = frame.parent;
    if (frame) frames.unshift(frame);
  }
  if (!point || contents.isDestroyed()) return null;
  // The page lays out in CSS pixels, which the window's size setting zooms, and
  // `sendInputEvent` takes whole window points, which can land beside a point a
  // page found: the checks run at the point sent.
  const zoom = contents.getZoomFactor();
  const sent = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
  if (!(await landsOnField(frames, { x: sent.x / zoom, y: sent.y / zoom }))) return null;
  // Focus that moved while the frames answered leaves the point on another field.
  if (contents.isDestroyed() || contents.getZoomFactor() !== zoom) return null;
  if ((contents.focusedFrame ?? contents.mainFrame) !== focused) return null;
  return sent;
}
