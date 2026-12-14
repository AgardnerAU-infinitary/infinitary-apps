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
 * Defines, as a page script that follows `SELECTION_WORD`, `wordBox()`: where
 * `value.slice(from, to)`, or the caret's own place between words, is drawn in
 * the page's viewport, or null where it is drawn nowhere. A text field draws
 * no box per character, so its words are laid out again in a hidden copy of
 * the field with the same computed style, scrolled as the field is.
 */
const WORD_BOX = `
  const wordBox = () => {
    const edges = (box) => ({ left: box.left, top: box.top, width: box.width, height: box.height });
    if (node) {
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, to);
      const box = range.getBoundingClientRect();
      return box.height > 0 ? edges(box) : null;
    }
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
    const drawn = edges(word.getBoundingClientRect());
    copy.remove();
    return drawn;
  };
`;

/**
 * As a page script that follows `WORD_BOX`: keeps the word as the menu's
 * target (`MENU_TARGET`) and answers it with the words around it and where it
 * is drawn.
 */
const KEEP_WORD = `
  ${MENU_TARGET} = { target: node ?? field, from, to };
  const around = Math.max(0, from - ${NEARBY_REACH});
  return {
    word: value.slice(from, to),
    text: value.slice(around, to + ${NEARBY_REACH}),
    at: from - around,
    box: wordBox(),
    editable: !!node || !(field.readOnly || field.disabled),
  };
`;

/** A box in a page's own viewport, in CSS pixels. */
type Box = { left: number; top: number; width: number; height: number };

/** A frame's answer to `KEEP_WORD`, checked for shape and size. */
type KeptWord = { word: string; nearby: NearbyText; box: Box | null; editable: boolean };

function asKeptWord(answer: unknown): KeptWord | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { word, text, at, box, editable } = answer as Record<string, unknown>;
  if (typeof word !== "string" || typeof text !== "string" || typeof at !== "number") return null;
  if (text.length > word.length + 2 * NEARBY_REACH) return null;
  return { word, nearby: { text, at }, box: asBox(box), editable: editable === true };
}

function asBox(answer: unknown): Box | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { left, top, width, height } = answer as Record<string, unknown>;
  const edges = [left, top, width, height];
  if (!edges.every((edge) => typeof edge === "number" && Number.isFinite(edge))) return null;
  return { left, top, width, height } as Box;
}

/**
 * Whether the field focused in `frame` is on `word`, at the place a right
 * click at `click` opened the menu for, and if so the words around it, for
 * macOS to tell the word's language from; undefined when the frame gave no
 * answer in time or the word it is on is not the one at `click`. A right
 * click on a misspelled word selects it, so a selection or caret that left
 * the word, or focus that left the field, means the person went on typing or
 * to another field while the frame answered. `click` is where the window
 * says the right click landed, or where Shift+F10 opened the menu, at the
 * selection's left edge, in window points: the same typo elsewhere in the
 * field, selected meanwhile, is drawn elsewhere and is not confirmed. A field
 * on the word is kept as the menu's target (`onMenuWord`).
 */
export async function nearbyText(
  frame: WebFrameMain | null,
  word: string,
  click: Point,
  zoom: number,
): Promise<{ onWord: false } | { onWord: true; nearby: NearbyText } | undefined> {
  if (!frame || frame.isDestroyed()) return undefined;
  const answer = await askFrame(
    frame,
    // i18n-exempt: a page script, read by no person
    `(() => {
      const read = (() => {${FOCUSED_TEXT}${SELECTION_WORD}${WORD_BOX}
        if (value.slice(from, to) !== ${JSON.stringify(word)}) return null;
        ${KEEP_WORD}
      })();
      return read ?? { onWord: false };
    })()`,
  );
  if (typeof answer === "object" && answer !== null && "onWord" in answer)
    return (answer as { onWord: unknown }).onWord === false ? { onWord: false } : undefined;
  const kept = asKeptWord(answer);
  if (!kept?.box || kept.word !== word) return undefined;
  const drawn = await inWindow(frame, kept.box);
  if (!drawn) return undefined;
  // One CSS pixel each way: the window reports the click in whole points.
  const x = click.x / zoom;
  const y = click.y / zoom;
  const inside =
    x >= drawn.left - 1 &&
    x <= drawn.left + drawn.width + 1 &&
    y >= drawn.top - 1 &&
    y <= drawn.top + drawn.height + 1;
  return inside ? { onWord: true, nearby: kept.nearby } : undefined;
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
 * box there. The parent places the point, so a frame's script never places
 * its word outside its own frame.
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
 * `box` in `frame`'s own viewport as a box in the window's page, in CSS
 * pixels, placed by its middle through each parent page in turn
 * (`intoParent`): null when its middle is outside a frame's content box.
 */
async function inWindow(frame: WebFrameMain, box: Box): Promise<Box | null> {
  let point: Point | null = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  let at: WebFrameMain | null = frame;
  while (point && at?.parent) {
    point = await intoParent(at, point);
    at = at.parent;
  }
  if (!point) return null;
  return { ...box, left: point.x - box.width / 2, top: point.y - box.height / 2 };
}

/**
 * The word the caret touches in the field that holds focus anywhere in the
 * window, a card's or a panel's frame included, selected, as a Mac's right
 * click on it selects it, and kept as the menu's target (`onMenuWord`): with
 * the frame, the words around it, whether the field takes edits, and the
 * window point at the word's middle to open the menu at, or null where it is
 * drawn outside a frame. Null with no text field focused, or with focus moved
 * to another frame meanwhile.
 */
export async function caretWord(contents: WebContents): Promise<{
  frame: WebFrameMain;
  word: string;
  nearby: NearbyText;
  editable: boolean;
  at: Point | null;
} | null> {
  if (contents.isDestroyed()) return null;
  const frame = contents.focusedFrame ?? contents.mainFrame;
  const kept = asKeptWord(
    await askFrame(
      frame,
      // i18n-exempt: a page script, read by no person
      `(() => {${FOCUSED_TEXT}${SELECTION_WORD}${WORD_BOX}
        if (to > from) {
          if (node) getSelection().setBaseAndExtent(node, from, node, to);
          else field.setSelectionRange(from, to);
        }
        ${KEEP_WORD}
      })()`,
    ),
  );
  if (!kept) return null;
  const drawn = kept.box && (await inWindow(frame, kept.box));
  if (contents.isDestroyed() || (contents.focusedFrame ?? contents.mainFrame) !== frame)
    return null;
  // The page lays out in CSS pixels, which the window's size setting zooms; a menu
  // opens at window points.
  const zoom = contents.getZoomFactor();
  const at = drawn && {
    x: Math.round((drawn.left + drawn.width / 2) * zoom),
    y: Math.round((drawn.top + drawn.height / 2) * zoom),
  };
  return { frame, word: kept.word, nearby: kept.nearby, editable: kept.editable, at };
}
